export type PasswordRule = 'uppercaseChars' | 'lowercaseChars' | 'numberChars' | 'symbolChars' | 'custom';
export type AssistantProviderKind = 'auto' | 'cloud' | 'ollama';
export type AssistantRole = 'system' | 'user' | 'assistant' | 'tool';
export type VaultProtectionMode = 'system' | 'master' | 'none';
export type SecretMaterialStatus = 'ready' | 'unavailable';
export type VaultEncryptionAlgorithm = 'aes-256-gcm' | 'chacha20-poly1305';

export interface PasswordLength {
  minLength: number | string;
  maxLength: number | string;
}

export interface PasswordRecordBase {
  id: string;
  createTime: string;
  isModify: boolean;
  updateTime?: string | null;
  account: string;
  description: string;
  url: string;
  rules: PasswordRule[];
  length: PasswordLength;
  tags: string[];
  userName?: string;
}

export interface PasswordRecord extends PasswordRecordBase {
  content: string;
  secretStatus?: SecretMaterialStatus;
  secretKeyVersion?: number | null;
  secretError?: string;
}

export interface EncryptedSecretPayload {
  algorithm: 'aes-256-gcm';
  iv: string;
  authTag: string;
  ciphertext: string;
  keyVersion: number;
}

export interface StoredPasswordRecord extends PasswordRecordBase {
  content?: string;
  secret?: EncryptedSecretPayload;
}

export interface VaultRecordSummary extends PasswordRecordBase {
  title: string;
  preview: string;
  hasSecret: boolean;
}

export interface SecurityConfig {
  mode: VaultProtectionMode;
  keyVersion: number;
  wrappedKey?: string;
  kdf?: 'scrypt';
  salt?: string;
  verifier?: string;
}

export interface VaultTransferOptions {
  password: string;
  algorithm: VaultEncryptionAlgorithm;
}

export interface BatchImportResult {
  imported: number;
  skipped: number;
}

export interface CloudProviderSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface OllamaProviderSettings {
  enabled: boolean;
  baseUrl: string;
  model: string;
  keepAlive: string;
}

export interface AssistantSettings {
  preferredProvider: AssistantProviderKind;
  systemPrompt: string;
  maxToolRounds: number;
  allowSecretMaterialToCloud: boolean;
  allowSecretMaterialToLocal: boolean;
  cloud: CloudProviderSettings;
  ollama: OllamaProviderSettings;
}

export interface AutoBackupSettings {
  enabled: boolean;
  directory: string;
  intervalMinutes: number;
}

export interface AppSettings {
  security: SecurityConfig | null;
  assistant: AssistantSettings;
  autoBackup: AutoBackupSettings;
}

export interface VaultStatus {
  protectionMode: VaultProtectionMode;
  requiresUnlock: boolean;
  unlocked: boolean;
  recordCount: number;
  keyVersion: number | null;
  providers: {
    cloudConfigured: boolean;
    ollamaConfigured: boolean;
  };
}

export interface VaultQuery {
  text?: string;
  tags?: string[];
  limit?: number;
}

export interface AssistantChatMessage {
  role: AssistantRole;
  content: string;
  toolCallId?: string;
  name?: string;
}

export interface AssistantSessionMessage extends AssistantChatMessage {
  actions?: AssistantAction[];
  toolTrace?: AssistantToolTrace[];
  provider?: AssistantProviderKind;
  model?: string;
}

export interface AssistantSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: AssistantSessionMessage[];
}

export interface AssistantToolTrace {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

export interface AssistantActionOpenRecord {
  type: 'open-record';
  recordId: string;
  label: string;
}

export interface AssistantActionFilterRecords {
  type: 'filter-records';
  query: VaultQuery;
  label: string;
}

export type AssistantAction = AssistantActionOpenRecord | AssistantActionFilterRecords;

export interface AssistantChatRequest {
  provider: AssistantProviderKind;
  messages: AssistantChatMessage[];
}

export interface AssistantChatResponse {
  provider: AssistantProviderKind;
  model: string;
  reply: string;
  actions: AssistantAction[];
  toolTrace: AssistantToolTrace[];
}

export interface AssistantStreamEvent {
  requestId: string;
  type: 'delta' | 'done' | 'error';
  delta?: string;
  response?: AssistantChatResponse;
  error?: string;
}

export interface PasswordStoreData {
  pwdRecords?: PasswordRecord[];
  appSettings?: AppSettings;
  [key: string]: unknown;
}

export interface StoredAppState {
  pwdRecords?: StoredPasswordRecord[];
  appSettings?: AppSettings;
  assistantSessions?: AssistantSession[];
  [key: string]: unknown;
}

export interface ConfirmMessage {
  title?: string;
  message?: string;
  detail?: string;
}
