"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AssistantService = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const TOOL_DEFINITIONS = [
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
class AssistantService {
    vaultService;
    /** 创建绑定到密码库服务的助手编排器。 */
    constructor(vaultService) {
        this.vaultService = vaultService;
    }
    /**
     * 执行一次完整助手对话并等待最终结果。
     * request: Provider 与历史消息。
     * 返回值: 包含最终回复、工具轨迹和可操作动作的响应。
     */
    async runChat(request) {
        return this.runChatInternal(request);
    }
    /**
     * 执行流式助手对话，在模型输出片段到达时立即回调。
     * request: Provider 与历史消息。
     * onEvent: 接收文本增量和最终响应事件的回调。
     * 返回值: Promise<void>；最终响应通过 done 事件传递。
     */
    async runChatStream(request, onEvent) {
        const response = await this.runChatInternal(request, (delta) => onEvent({ type: 'delta', delta }));
        onEvent({ type: 'done', response });
    }
    /**
     * 执行助手工具循环，统一承载同步和流式两种入口。
     * request: Provider 与历史消息。
     * onDelta: 可选的模型文本增量回调。
     * 返回值: 助手最终结构化响应。
     */
    async runChatInternal(request, onDelta) {
        const settings = this.vaultService.getSettings();
        const provider = resolveProvider(request.provider, settings);
        const maxToolRounds = settings.assistant.maxToolRounds;
        const toolTrace = [];
        const actionState = {
            openRecords: [],
            filters: [],
        };
        const messages = [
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
            const response = await this.callProvider(provider, settings, messages, onDelta);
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
                const execution = await this.executeTool(toolCall, request.vaultId ?? 'default');
                toolTrace.push({
                    tool: toolCall.name,
                    args: toolCall.arguments,
                    summary: execution.summary,
                });
                if (toolCall.name === 'vault_search_records' && Array.isArray(execution.payload.records)) {
                    actionState.filters.push({
                        query: execution.payload.query,
                        label: '查看筛选结果',
                    });
                    for (const record of execution.payload.records) {
                        actionState.openRecords.push({
                            id: record.id,
                            label: `打开 ${record.title}`,
                        });
                    }
                }
                const executionRecord = isPlainObject(execution.payload.record) ? execution.payload.record : null;
                if (toolCall.name === 'vault_get_record' && executionRecord && typeof executionRecord.id === 'string') {
                    actionState.openRecords.push({
                        id: executionRecord.id,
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
    /** 根据抽象 Provider 名称调用对应的云端或本地流式适配器。 */
    async callProvider(provider, settings, messages, onDelta) {
        if (provider === 'cloud') {
            return callCloudProvider(settings, messages, onDelta);
        }
        return callOllamaProvider(settings, messages, onDelta);
    }
    /** 调度一个模型工具调用到本地密码库能力，并返回模型可读结果。 */
    async executeTool(toolCall, vaultId) {
        if (toolCall.name === 'vault_search_records') {
            const query = {
                text: typeof toolCall.arguments.query === 'string' ? toolCall.arguments.query : '',
                tags: Array.isArray(toolCall.arguments.tags)
                    ? toolCall.arguments.tags.map((tag) => String(tag)).filter(Boolean)
                    : [],
                limit: typeof toolCall.arguments.limit === 'number' ? toolCall.arguments.limit : 6,
                vaultId,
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
            if (!record || (record.vaultId ?? 'default') !== vaultId) {
                return {
                    payload: {
                        recordId,
                        found: false,
                    },
                    summary: '未找到目标记录',
                };
            }
            const secretFingerprint = this.vaultService.getSecretFingerprint(recordId);
            const payloadRecord = {
                ...record,
                content: '[secret withheld; only salted fingerprint is available to the assistant]',
                secretFingerprint,
            };
            return {
                payload: {
                    found: true,
                    record: payloadRecord,
                    secretExposed: false,
                },
                summary: includeSecret ? '已读取记录详情与加盐指纹，密钥明文不会发送给模型' : '已读取记录详情',
            };
        }
        if (toolCall.name === 'vault_overview') {
            const records = this.vaultService.listRecordSummaries({ limit: 200, vaultId });
            const tagCounts = new Map();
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
exports.AssistantService = AssistantService;
/** 根据用户请求、首选配置和可用模型选择 Provider。 */
function resolveProvider(requested, settings) {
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
/**
 * 调用 OpenAI 兼容的云端 Chat Completions 接口。
 * settings: 当前助手配置。
 * messages: 包含系统消息、用户消息和工具结果的上下文。
 * onDelta: 存在时启用 SSE 流式读取并逐段回调文本。
 * 返回值: 规范化后的模型回复与工具调用。
 */
async function callCloudProvider(settings, messages, onDelta) {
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
            stream: Boolean(onDelta),
            temperature: 0.2,
            messages,
            tools: TOOL_DEFINITIONS.map((tool) => ({
                type: 'function',
                function: tool,
            })),
            tool_choice: 'auto',
        }),
    });
    if (!response.ok) {
        const payload = (await response.json());
        throw new Error(String(payload.error?.message ?? payload.message ?? '云端 LLM 请求失败'));
    }
    if (onDelta) {
        return readCloudStream(response, onDelta, cloud.model);
    }
    const payload = (await response.json());
    const message = payload.choices?.[0]?.message ?? {};
    return {
        model: payload.model ?? cloud.model,
        content: normalizeMessageContent(message.content),
        toolCalls: normalizeToolCalls(message.tool_calls),
    };
}
/**
 * 调用 Ollama Chat API，兼容其逐行 JSON 流和非流式响应。
 * settings: 当前助手配置。
 * messages: 包含系统消息、用户消息和工具结果的上下文。
 * onDelta: 存在时启用 NDJSON 流式读取并逐段回调文本。
 * 返回值: 规范化后的模型回复与工具调用。
 */
async function callOllamaProvider(settings, messages, onDelta) {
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
            stream: Boolean(onDelta),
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
    if (!response.ok) {
        const payload = (await response.json());
        throw new Error(String(payload.error ?? 'Ollama 请求失败'));
    }
    if (onDelta) {
        return readOllamaStream(response, onDelta, ollama.model);
    }
    const payload = (await response.json());
    const message = payload.message ?? {};
    return {
        model: payload.model ?? ollama.model,
        content: normalizeMessageContent(message.content),
        toolCalls: normalizeToolCalls(message.tool_calls),
    };
}
/**
 * 读取 OpenAI 兼容服务的 SSE 流并拼接可能被拆分的工具调用。
 * response: fetch 返回的流式响应。
 * onDelta: 文本增量回调。
 * fallbackModel: 服务未返回 model 时的本地模型名。
 * 返回值: 完整 ProviderResponse。
 */
async function readCloudStream(response, onDelta, fallbackModel) {
    const reader = requireResponseBody(response).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let model = fallbackModel;
    let content = '';
    const toolCalls = new Map();
    while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
            break;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        lines.forEach((line) => {
            const payload = line.startsWith('data:') ? line.slice(5).trim() : '';
            if (!payload || payload === '[DONE]') {
                return;
            }
            const parsed = safeJsonParse(payload);
            model = typeof parsed.model === 'string' ? parsed.model : model;
            const choice = parsed.choices?.[0] ?? {};
            const delta = choice.delta ?? {};
            const text = normalizeMessageContent(delta.content);
            if (text) {
                content += text;
                onDelta(text);
            }
            if (Array.isArray(delta.tool_calls)) {
                delta.tool_calls.forEach((raw, index) => {
                    const slot = typeof raw.index === 'number' ? raw.index : index;
                    const current = toolCalls.get(slot) ?? { id: node_crypto_1.default.randomUUID(), name: '', arguments: '' };
                    if (typeof raw.id === 'string')
                        current.id = raw.id;
                    if (typeof raw.function?.name === 'string')
                        current.name += raw.function.name;
                    if (typeof raw.function?.arguments === 'string')
                        current.arguments += raw.function.arguments;
                    toolCalls.set(slot, current);
                });
            }
        });
    }
    return {
        model,
        content,
        toolCalls: normalizeToolCalls(Array.from(toolCalls.values()).map((toolCall) => ({
            id: toolCall.id,
            type: 'function',
            function: { name: toolCall.name, arguments: toolCall.arguments },
        }))),
    };
}
/**
 * 读取 Ollama 的 NDJSON 流并拼接文本与工具调用。
 * response: fetch 返回的流式响应。
 * onDelta: 文本增量回调。
 * fallbackModel: 服务未返回 model 时的本地模型名。
 * 返回值: 完整 ProviderResponse。
 */
async function readOllamaStream(response, onDelta, fallbackModel) {
    const reader = requireResponseBody(response).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let model = fallbackModel;
    let content = '';
    const rawToolCalls = [];
    while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
            break;
        }
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        lines.forEach((line) => {
            if (!line.trim()) {
                return;
            }
            const parsed = safeJsonParse(line);
            model = typeof parsed.model === 'string' ? parsed.model : model;
            const text = normalizeMessageContent(parsed.message?.content);
            if (text) {
                content += text;
                onDelta(text);
            }
            if (Array.isArray(parsed.message?.tool_calls)) {
                rawToolCalls.push(...parsed.message.tool_calls);
            }
        });
    }
    return { model, content, toolCalls: normalizeToolCalls(rawToolCalls) };
}
/**
 * 确保流式响应包含可读取的 body。
 * response: fetch 返回的响应对象。
 * 返回值: 非空 ReadableStream，否则抛出网络响应错误。
 */
function requireResponseBody(response) {
    if (!response.body) {
        throw new Error('模型服务未返回可读取的流');
    }
    return response.body;
}
/** 将不同 Provider 的工具调用格式统一为内部 ToolCall。 */
function normalizeToolCalls(rawToolCalls) {
    if (!Array.isArray(rawToolCalls)) {
        return [];
    }
    return rawToolCalls
        .map((item) => {
        const raw = typeof item === 'object' && item !== null ? item : {};
        const fn = typeof raw.function === 'object' && raw.function !== null ? raw.function : raw;
        const argsValue = fn.arguments;
        const args = typeof argsValue === 'string'
            ? safeJsonParse(argsValue)
            : typeof argsValue === 'object' && argsValue !== null
                ? argsValue
                : {};
        if (typeof fn.name !== 'string') {
            return null;
        }
        return {
            id: typeof raw.id === 'string' ? raw.id : node_crypto_1.default.randomUUID(),
            name: fn.name,
            arguments: isPlainObject(args) ? args : {},
        };
    })
        .filter((item) => item !== null);
}
/** 将字符串或多模态文本数组规范化为纯文本。 */
function normalizeMessageContent(content) {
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
/** 解析模型工具参数，解析失败时返回空对象。 */
function safeJsonParse(value) {
    try {
        return JSON.parse(value);
    }
    catch {
        return {};
    }
}
/** 拼接 Provider 基础地址与 API 路径。 */
function joinUrl(baseUrl, pathName) {
    return `${baseUrl.replace(/\/+$/, '')}${pathName}`;
}
/** 将工具执行轨迹转换为可点击的记录跳转和筛选动作。 */
function toAssistantActions(state) {
    const actions = [];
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
/** 去除重复的助手动作，保持第一次出现的顺序。 */
function uniqueActions(actions) {
    const seen = new Set();
    return actions.filter((action) => {
        const key = action.type === 'open-record'
            ? `${action.type}:${action.recordId}`
            : `${action.type}:${JSON.stringify(action.query)}`;
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}
/** 判断值是否为非数组普通对象。 */
function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
