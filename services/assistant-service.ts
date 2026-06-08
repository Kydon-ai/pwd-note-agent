import crypto from 'node:crypto';
import type {
  AppSettings,
  AssistantAction,
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantProviderKind,
  AssistantToolTrace,
  PasswordRecord,
  VaultQuery,
  VaultRecordSummary,
} from '../types/models';
import { VaultService } from './vault-service';

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

interface ProviderResponse {
  model: string;
  content: string;
  toolCalls: ToolCall[];
}

interface CloudChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'vault_search_records',
    description: '根据账号、网址、说明、标签搜索密码记录，返回候选记录列表。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词，例如 github、支付、工作邮箱',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '要求同时匹配的标签列表',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 12,
          description: '最多返回多少条记录',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vault_get_record',
    description: '读取单条密码记录的详细信息。只有在当前隐私策略允许时才会返回密钥明文。',
    parameters: {
      type: 'object',
      properties: {
        recordId: {
          type: 'string',
          description: '记录 ID',
        },
        includeSecret: {
          type: 'boolean',
          description: '是否尝试获取密钥明文',
        },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_overview',
    description: '获取密码库的总体概况、标签分布和最近更新情况。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

export class AssistantService {
  constructor(private readonly vaultService: VaultService) {}

  async runChat(request: AssistantChatRequest): Promise<AssistantChatResponse> {
    const settings = this.vaultService.getSettings();
    const provider = resolveProvider(request.provider, settings);
    const maxToolRounds = settings.assistant.maxToolRounds;
    const toolTrace: AssistantToolTrace[] = [];
    const actionState = {
      openRecords: [] as Array<{ id: string; label: string }>,
      filters: [] as Array<{ query: VaultQuery; label: string }>,
    };
    const messages: CloudChatMessage[] = [
      {
        role: 'system',
        content: settings.assistant.systemPrompt,
      },
      ...request.messages.map((message) => ({
        role: message.role,
        content: message.content,
        name: message.name,
      })),
    ];

    for (let round = 0; round < maxToolRounds; round += 1) {
      const response = await this.callProvider(provider, settings, messages);

      if (response.toolCalls.length === 0) {
        return {
          provider,
          model: response.model,
          reply: response.content,
          actions: uniqueActions(toAssistantActions(actionState)),
          toolTrace,
        };
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        tool_calls: response.toolCalls.map((toolCall) => ({
          id: toolCall.id,
          type: 'function',
          function: {
            name: toolCall.name,
            arguments: JSON.stringify(toolCall.arguments),
          },
        })),
      });

      for (const toolCall of response.toolCalls) {
        const execution = await this.executeTool(toolCall, provider, settings);

        toolTrace.push({
          tool: toolCall.name,
          args: toolCall.arguments,
          summary: execution.summary,
        });

        if (toolCall.name === 'vault_search_records' && Array.isArray(execution.payload.records)) {
          actionState.filters.push({
            query: execution.payload.query as VaultQuery,
            label: '查看筛选结果',
          });

          for (const record of execution.payload.records as VaultRecordSummary[]) {
            actionState.openRecords.push({
              id: record.id,
              label: `打开 ${record.title}`,
            });
          }
        }

        const executionRecord = isPlainObject(execution.payload.record) ? execution.payload.record : null;
        if (toolCall.name === 'vault_get_record' && executionRecord && typeof executionRecord.id === 'string') {
          actionState.openRecords.push({
            id: executionRecord.id as string,
            label: `编辑 ${String(executionRecord.account || executionRecord.url || executionRecord.id)}`,
          });
        }

        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          name: toolCall.name,
          content: JSON.stringify(execution.payload),
        });
      }
    }

    return {
      provider,
      model: provider === 'cloud' ? settings.assistant.cloud.model : settings.assistant.ollama.model,
      reply: '已达到最大工具轮次，请缩小查询范围后重试。',
      actions: uniqueActions(toAssistantActions(actionState)),
      toolTrace,
    };
  }

  private async callProvider(
    provider: AssistantProviderKind,
    settings: AppSettings,
    messages: CloudChatMessage[],
  ): Promise<ProviderResponse> {
    if (provider === 'cloud') {
      return callCloudProvider(settings, messages);
    }

    return callOllamaProvider(settings, messages);
  }

  private async executeTool(
    toolCall: ToolCall,
    provider: AssistantProviderKind,
    settings: AppSettings,
  ): Promise<{ payload: Record<string, unknown>; summary: string }> {
    if (toolCall.name === 'vault_search_records') {
      const query: VaultQuery = {
        text: typeof toolCall.arguments.query === 'string' ? toolCall.arguments.query : '',
        tags: Array.isArray(toolCall.arguments.tags)
          ? toolCall.arguments.tags.map((tag) => String(tag)).filter(Boolean)
          : [],
        limit: typeof toolCall.arguments.limit === 'number' ? toolCall.arguments.limit : 6,
      };
      const records = this.vaultService.listRecordSummaries(query);

      return {
        payload: {
          query,
          records,
        },
        summary: `搜索到 ${records.length} 条候选记录`,
      };
    }

    if (toolCall.name === 'vault_get_record') {
      const recordId = String(toolCall.arguments.recordId ?? '');
      const includeSecret = Boolean(toolCall.arguments.includeSecret);
      const record = this.vaultService.getRecordById(recordId);

      if (!record) {
        return {
          payload: {
            recordId,
            found: false,
          },
          summary: '未找到目标记录',
        };
      }

      const canExposeSecret = canExposeSecretMaterial(provider, settings);
      const payloadRecord: Partial<PasswordRecord> & { id: string } = includeSecret && canExposeSecret
        ? record
        : {
            ...record,
            content: includeSecret ? '[secret withheld by privacy policy]' : '[secret not requested]',
          };

      return {
        payload: {
          found: true,
          record: payloadRecord,
          secretExposed: includeSecret && canExposeSecret,
        },
        summary: includeSecret && canExposeSecret ? '已读取记录详情与密钥明文' : '已读取记录详情',
      };
    }

    if (toolCall.name === 'vault_overview') {
      const records = this.vaultService.listRecordSummaries({ limit: 200 });
      const tagCounts = new Map<string, number>();

      records.forEach((record) => {
        record.tags.forEach((tag) => {
          tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        });
      });

      const topTags = Array.from(tagCounts.entries())
        .sort((left, right) => right[1] - left[1])
        .slice(0, 8)
        .map(([tag, count]) => ({ tag, count }));

      return {
        payload: {
          recordCount: records.length,
          topTags,
          recentRecords: records.slice(0, 6),
        },
        summary: '已返回密码库概况',
      };
    }

    return {
      payload: {
        error: `unknown tool: ${toolCall.name}`,
      },
      summary: '工具未识别',
    };
  }
}

function resolveProvider(requested: AssistantProviderKind, settings: AppSettings): AssistantProviderKind {
  if (requested === 'cloud' || requested === 'ollama') {
    return requested;
  }

  if (settings.assistant.preferredProvider === 'cloud' || settings.assistant.preferredProvider === 'ollama') {
    return settings.assistant.preferredProvider;
  }

  if (settings.assistant.ollama.enabled && settings.assistant.ollama.model) {
    return 'ollama';
  }

  return 'cloud';
}

function canExposeSecretMaterial(provider: AssistantProviderKind, settings: AppSettings): boolean {
  if (provider === 'cloud') {
    return settings.assistant.allowSecretMaterialToCloud;
  }

  return settings.assistant.allowSecretMaterialToLocal;
}

async function callCloudProvider(settings: AppSettings, messages: CloudChatMessage[]): Promise<ProviderResponse> {
  const cloud = settings.assistant.cloud;
  if (!cloud.baseUrl || !cloud.apiKey || !cloud.model) {
    throw new Error('云端 LLM 配置不完整');
  }

  const response = await fetch(joinUrl(cloud.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cloud.apiKey}`,
    },
    body: JSON.stringify({
      model: cloud.model,
      temperature: 0.2,
      messages,
      tools: TOOL_DEFINITIONS.map((tool) => ({
        type: 'function',
        function: tool,
      })),
      tool_choice: 'auto',
    }),
  });

  const payload = (await response.json()) as Record<string, any>;
  if (!response.ok) {
    throw new Error(String(payload.error?.message ?? payload.message ?? '云端 LLM 请求失败'));
  }

  const message = payload.choices?.[0]?.message ?? {};
  return {
    model: payload.model ?? cloud.model,
    content: normalizeMessageContent(message.content),
    toolCalls: normalizeToolCalls(message.tool_calls),
  };
}

async function callOllamaProvider(settings: AppSettings, messages: CloudChatMessage[]): Promise<ProviderResponse> {
  const ollama = settings.assistant.ollama;
  if (!ollama.baseUrl || !ollama.model) {
    throw new Error('Ollama 配置不完整');
  }

  const response = await fetch(joinUrl(ollama.baseUrl, '/api/chat'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: ollama.model,
      stream: false,
      keep_alive: ollama.keepAlive,
      messages,
      tools: TOOL_DEFINITIONS.map((tool) => ({
        type: 'function',
        function: tool,
      })),
      options: {
        temperature: 0.2,
      },
    }),
  });

  const payload = (await response.json()) as Record<string, any>;
  if (!response.ok) {
    throw new Error(String(payload.error ?? 'Ollama 请求失败'));
  }

  const message = payload.message ?? {};
  return {
    model: payload.model ?? ollama.model,
    content: normalizeMessageContent(message.content),
    toolCalls: normalizeToolCalls(message.tool_calls),
  };
}

function normalizeToolCalls(rawToolCalls: unknown): ToolCall[] {
  if (!Array.isArray(rawToolCalls)) {
    return [];
  }

  return rawToolCalls
    .map((item) => {
      const raw = typeof item === 'object' && item !== null ? (item as Record<string, any>) : {};
      const fn = typeof raw.function === 'object' && raw.function !== null ? raw.function : raw;
      const argsValue = fn.arguments;
      const args =
        typeof argsValue === 'string'
          ? safeJsonParse(argsValue)
          : typeof argsValue === 'object' && argsValue !== null
            ? argsValue
            : {};

      if (typeof fn.name !== 'string') {
        return null;
      }

      return {
        id: typeof raw.id === 'string' ? raw.id : crypto.randomUUID(),
        name: fn.name,
        arguments: isPlainObject(args) ? args : {},
      };
    })
    .filter((item): item is ToolCall => item !== null);
}

function normalizeMessageContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item?.text === 'string' ? item.text : ''))
      .join('\n')
      .trim();
  }

  return '';
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function joinUrl(baseUrl: string, pathName: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${pathName}`;
}

function toAssistantActions(state: {
  openRecords: Array<{ id: string; label: string }>;
  filters: Array<{ query: VaultQuery; label: string }>;
}): AssistantAction[] {
  const actions: AssistantAction[] = [];

  state.openRecords.slice(0, 6).forEach((record) => {
    actions.push({
      type: 'open-record',
      recordId: record.id,
      label: record.label,
    });
  });

  state.filters.slice(0, 2).forEach((item) => {
    actions.push({
      type: 'filter-records',
      query: item.query,
      label: item.label,
    });
  });

  return actions;
}

function uniqueActions(actions: AssistantAction[]): AssistantAction[] {
  const seen = new Set<string>();

  return actions.filter((action) => {
    const key =
      action.type === 'open-record'
        ? `${action.type}:${action.recordId}`
        : `${action.type}:${JSON.stringify(action.query)}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
