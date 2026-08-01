import { BUILT_IN_VAULT_ICONS } from '../constants';

/** URL 编辑器使用的协议类型。 */
export type UrlProtocol = 'https://' | 'http://';

/** 随机密码生成器支持的字符规则。 */
export type GeneratedRule = 'uppercaseChars' | 'lowercaseChars' | 'numberChars' | 'symbolChars';

/** 密码记录编辑器使用的本地草稿结构。 */
export interface RecordDraft {
  id: string;
  createTime: string;
  updateTime: string | null;
  isModify: boolean;
  account: string;
  content: string;
  description: string;
  urlProtocol: UrlProtocol;
  urlAddress: string;
  tagsText: string;
  userName: string;
  vaultId: string;
  minLength: number;
  maxLength: number;
  secretStatus?: SecretMaterialStatus;
  secretKeyVersion?: number | null;
  secretError?: string;
}

/** 随机密码生成器的选项。 */
export interface GeneratorOptions {
  minLength: number;
  maxLength: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
}

/** 按字符规则生成指定范围内的随机密钥。 */
export function buildGeneratedPassword(options: GeneratorOptions):
  | { ok: true; password: string; rules: PasswordRule[] }
  | { ok: false; message: string } {
  if (options.minLength > options.maxLength) {
    return { ok: false, message: '最小长度不能大于最大长度' };
  }

  if (options.minLength < 4 || options.maxLength > 128) {
    return { ok: false, message: '密码长度范围应在 4-128 之间' };
  }

  const pools: Array<{ enabled: boolean; chars: string; rule: GeneratedRule }> = [
    { enabled: options.uppercase, chars: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', rule: 'uppercaseChars' },
    { enabled: options.lowercase, chars: 'abcdefghijklmnopqrstuvwxyz', rule: 'lowercaseChars' },
    { enabled: options.numbers, chars: '0123456789', rule: 'numberChars' },
    { enabled: options.symbols, chars: '!@#$%^&*()_+-=[]{}|;:,.<>?~', rule: 'symbolChars' },
  ];
  const enabledPools = pools.filter((pool) => pool.enabled);

  if (enabledPools.length === 0) {
    return { ok: false, message: '请至少选择一种字符类型' };
  }
  if (options.minLength < enabledPools.length) {
    return {
      ok: false,
      message: `最小长度至少需要 ${enabledPools.length} 位，才能容纳所有已选字符类型`,
    };
  }

  const targetLength = Math.floor(Math.random() * (options.maxLength - options.minLength + 1)) + options.minLength;
  let password = '';
  let charSet = '';
  const rules: PasswordRule[] = [];

  enabledPools.forEach((pool) => {
    charSet += pool.chars;
    rules.push(pool.rule);
    password += pool.chars[Math.floor(Math.random() * pool.chars.length)];
  });
  for (let i = password.length; i < targetLength; i += 1) {
    password += charSet[Math.floor(Math.random() * charSet.length)];
  }

  return {
    ok: true,
    password: password.split('').sort(() => Math.random() - 0.5).join(''),
    rules,
  };
}

/** 将生成结果和当前草稿元数据组合成密码记录。 */
export function createGeneratedRecord(input: {
  draft: RecordDraft;
  password: string;
  index: number;
  count: number;
  generatorOptions: GeneratorOptions;
}): PasswordRecord {
  const now = new Date().toISOString();
  const baseAccount = input.draft.account.trim() || '随机密钥';
  const account = input.count > 1 ? `${baseAccount} #${input.index + 1}` : baseAccount;
  const tags = Array.from(new Set([
    ...input.draft.tagsText.split(',').map((tag) => tag.trim()).filter(Boolean),
    '自动生成',
  ]));

  return {
    id: window.electronAPI.getUUID(),
    createTime: now,
    updateTime: null,
    isModify: false,
    account,
    content: input.password,
    description: input.draft.description.trim(),
    url: buildUrl(input.draft.urlProtocol, input.draft.urlAddress),
    rules: ['custom'],
    length: {
      minLength: input.generatorOptions.minLength,
      maxLength: input.generatorOptions.maxLength,
    },
    tags,
    userName: input.draft.userName,
    vaultId: input.draft.vaultId,
  };
}

/** 将密码目录滚动到可见区域，方便批量操作后继续浏览。 */
export function scrollSidebarIntoView(sidebar: HTMLElement | null): void {
  sidebar?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** 创建编辑器使用的空记录草稿。 */
export function createEmptyDraft(vaultId = 'default'): RecordDraft {
  return {
    id: window.electronAPI.getUUID(),
    createTime: new Date().toISOString(),
    updateTime: null,
    isModify: false,
    account: '',
    content: '',
    description: '',
    urlProtocol: 'https://',
    urlAddress: '',
    tagsText: '',
    userName: 'default',
    vaultId,
    minLength: 1,
    maxLength: -1,
    secretStatus: 'ready',
    secretKeyVersion: null,
  };
}

/** 创建新密码库的默认编辑草稿。 */
export function createEmptyVaultDraft(): PasswordVault {
  const now = new Date().toISOString();
  return {
    id: window.electronAPI.getUUID(),
    name: '',
    description: '',
    icon: BUILT_IN_VAULT_ICONS[0],
    createdAt: now,
    updatedAt: now,
    isDefault: false,
  };
}

/** 创建默认密码库的前端兜底对象。 */
export function createDefaultVaultDraft(): PasswordVault {
  const now = new Date().toISOString();
  return {
    id: 'default',
    name: 'Default 密钥库',
    description: '',
    icon: '🔐',
    createdAt: now,
    updatedAt: now,
    isDefault: true,
  };
}

/** 将主进程返回的记录转换为表单草稿。 */
export function recordToDraft(record: PasswordRecord): RecordDraft {
  const { protocol, address } = splitUrl(record.url);
  const minLength = Number(record.length?.minLength);
  const maxLength = Number(record.length?.maxLength);
  const contentLength = Math.max(record.content.length, 1);

  return {
    id: record.id,
    createTime: record.createTime,
    updateTime: record.updateTime ?? null,
    isModify: record.isModify,
    account: record.account,
    content: record.content,
    description: record.description,
    urlProtocol: protocol,
    urlAddress: address,
    tagsText: record.tags.join(', '),
    userName: record.userName ?? 'default',
    vaultId: record.vaultId ?? 'default',
    minLength: Number.isFinite(minLength) && minLength > 0 ? minLength : contentLength,
    maxLength: Number.isFinite(maxLength) && maxLength > 0 ? maxLength : -1,
    secretStatus: record.secretStatus ?? 'ready',
    secretKeyVersion: typeof record.secretKeyVersion === 'number' ? record.secretKeyVersion : null,
    secretError: record.secretError,
  };
}

/** 将表单草稿转换为保存接口使用的密码记录。 */
export function draftToRecord(draft: RecordDraft): PasswordRecord {
  return {
    id: draft.id,
    createTime: draft.createTime,
    updateTime: draft.isModify ? new Date().toISOString() : null,
    isModify: draft.isModify,
    account: draft.account.trim(),
    content: draft.content,
    description: draft.description.trim(),
    url: buildUrl(draft.urlProtocol, draft.urlAddress),
    rules: ['custom'],
    length: {
      minLength: draft.minLength,
      maxLength: draft.maxLength,
    },
    tags: draft.tagsText.split(',').map((tag) => tag.trim()).filter(Boolean),
    userName: draft.userName,
    vaultId: draft.vaultId,
  };
}

/** 拆分带协议或不带协议的网址。 */
export function splitUrl(url: string): { protocol: UrlProtocol; address: string } {
  const match = url.trim().match(/^(https?):\/\/(.*)$/i);
  if (!match) {
    return { protocol: 'https://', address: url.trim() };
  }
  return {
    protocol: `${match[1].toLowerCase()}://` as UrlProtocol,
    address: match[2],
  };
}

/** 组合协议和地址，并保留用户显式输入的其他协议。 */
export function buildUrl(protocol: UrlProtocol, address: string): string {
  const trimmed = address.trim();
  if (!trimmed) {
    return '';
  }
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `${protocol}${trimmed}`;
}

/** 将 ISO 时间格式化为适合目录卡片显示的短时间。 */
export function formatTime(time: string): string {
  const parsed = Date.parse(time);
  if (Number.isNaN(parsed)) {
    return time;
  }

  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}
