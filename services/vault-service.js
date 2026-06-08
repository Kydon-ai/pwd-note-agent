"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.VaultService = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const electron_1 = require("electron");
const DEFAULT_ASSISTANT_SETTINGS = {
    preferredProvider: 'auto',
    systemPrompt: '你是一个密码库整理助手。优先使用工具理解密码记录的结构、标签、网址和说明，再给出精炼建议。除非用户明确要求，并且当前策略允许，否则不要请求或暴露密钥明文。',
    maxToolRounds: 4,
    allowSecretMaterialToCloud: false,
    allowSecretMaterialToLocal: true,
    cloud: {
        enabled: false,
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: '',
    },
    ollama: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:11434',
        model: '',
        keepAlive: '5m',
    },
};
const DEFAULT_APP_SETTINGS = {
    security: null,
    assistant: DEFAULT_ASSISTANT_SETTINGS,
};
class VaultService {
    store;
    sessionKey = null;
    constructor(store) {
        this.store = store;
    }
    ensureReady() {
        const settings = this.getSettings();
        if (!settings.security) {
            const keyVersion = Date.now();
            const nextKey = node_crypto_1.default.randomBytes(32);
            this.sessionKey = nextKey;
            this.saveSettings({
                ...settings,
                security: {
                    mode: 'system',
                    keyVersion,
                    wrappedKey: wrapSystemKey(nextKey),
                },
            });
            this.migrateLegacyRecords();
            return;
        }
        if (settings.security.mode === 'system') {
            if (this.sessionKey) {
                return;
            }
            this.sessionKey = unwrapSystemKey(settings.security.wrappedKey);
            this.migrateLegacyRecords();
            return;
        }
    }
    getStatus() {
        this.ensureReady();
        const settings = this.getSettings();
        const rawSettings = this.store.get('appSettings');
        const rawCloud = isRecord(rawSettings) && isRecord(rawSettings.assistant) && isRecord(rawSettings.assistant.cloud)
            ? rawSettings.assistant.cloud
            : {};
        const recordCount = this.getStoredRecords().length;
        return {
            protectionMode: settings.security?.mode ?? 'none',
            requiresUnlock: settings.security?.mode === 'master' && this.sessionKey === null,
            unlocked: settings.security === null || this.sessionKey !== null,
            recordCount,
            keyVersion: settings.security?.keyVersion ?? null,
            providers: {
                cloudConfigured: Boolean(settings.assistant.cloud.baseUrl &&
                    settings.assistant.cloud.model &&
                    (typeof rawCloud.apiKey === 'string' ? rawCloud.apiKey : rawCloud.apiKeyEncrypted)),
                ollamaConfigured: Boolean(settings.assistant.ollama.baseUrl && settings.assistant.ollama.model),
            },
        };
    }
    getSettings() {
        const raw = this.store.get('appSettings');
        return normalizeAppSettings(raw, this.sessionKey);
    }
    saveSettings(next) {
        if (next.security?.mode === 'system' && !next.security.wrappedKey && this.sessionKey) {
            next = {
                ...next,
                security: {
                    ...next.security,
                    wrappedKey: wrapSystemKey(this.sessionKey),
                },
            };
        }
        const normalized = normalizeAppSettings(next, this.sessionKey);
        this.store.set('appSettings', serializeSettingsForStore(normalized, this.sessionKey));
        return normalized;
    }
    async setupMasterPassword(passphrase) {
        this.ensureReady();
        return true;
    }
    async unlock(passphrase) {
        void passphrase;
        this.ensureReady();
        return true;
    }
    lock() {
        this.sessionKey = null;
        this.ensureReady();
        return true;
    }
    listRecordSummaries(query) {
        this.ensureReady();
        const text = query?.text?.trim().toLowerCase() ?? '';
        const tagSet = new Set((query?.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean));
        const limit = Math.max(1, Math.min(query?.limit ?? 200, 500));
        return sortStoredRecords(this.getStoredRecords())
            .map((record) => toSummary(record))
            .filter((record) => {
            if (tagSet.size > 0) {
                const recordTags = new Set(record.tags.map((tag) => tag.toLowerCase()));
                for (const tag of tagSet) {
                    if (!recordTags.has(tag)) {
                        return false;
                    }
                }
            }
            if (!text) {
                return true;
            }
            return [record.account, record.description, record.url, record.userName ?? '', record.tags.join(' ')]
                .join(' ')
                .toLowerCase()
                .includes(text);
        })
            .slice(0, limit);
    }
    getRecordById(id) {
        this.ensureReady();
        const record = this.getStoredRecords().find((item) => item.id === id);
        if (!record) {
            return null;
        }
        return normalizePasswordRecord(this.decryptStoredRecord(record));
    }
    getDecryptedRecords() {
        this.ensureReady();
        return sortStoredRecords(this.getStoredRecords()).map((record) => normalizePasswordRecord(this.decryptStoredRecord(record)));
    }
    getStoredRecords() {
        return this.store.get('pwdRecords', []);
    }
    addRecord(record) {
        this.ensureReady();
        const list = this.getStoredRecords();
        if (list.some((item) => item.id === record.id)) {
            return false;
        }
        list.push(this.encryptRecord({
            ...normalizePasswordRecord(record),
            isModify: false,
            updateTime: null,
        }));
        this.store.set('pwdRecords', sortStoredRecords(list));
        return true;
    }
    modifyRecord(record) {
        this.ensureReady();
        const list = this.getStoredRecords();
        const index = list.findIndex((item) => item.id === record.id);
        if (index === -1) {
            return false;
        }
        list[index] = this.encryptRecord({
            ...normalizePasswordRecord(record),
            isModify: true,
            updateTime: new Date().toISOString(),
        });
        this.store.set('pwdRecords', sortStoredRecords(list));
        return true;
    }
    saveRecord(record) {
        this.ensureReady();
        const normalized = normalizePasswordRecord(record);
        const list = this.getStoredRecords();
        const index = list.findIndex((item) => item.id === normalized.id);
        const nextRecord = index === -1
            ? {
                ...normalized,
                isModify: false,
                updateTime: null,
            }
            : {
                ...normalized,
                isModify: true,
                updateTime: new Date().toISOString(),
            };
        const nextStored = this.encryptRecord(nextRecord);
        if (index === -1) {
            list.push(nextStored);
        }
        else {
            list[index] = nextStored;
        }
        this.store.set('pwdRecords', sortStoredRecords(list));
        return nextRecord;
    }
    deleteRecordById(id) {
        const list = this.getStoredRecords();
        const nextList = list.filter((item) => item.id !== id);
        if (nextList.length === list.length) {
            return false;
        }
        this.store.set('pwdRecords', nextList);
        return true;
    }
    deleteRecord(record) {
        return this.deleteRecordById(record.id);
    }
    getVisibleStore() {
        this.ensureReady();
        return {
            pwdRecords: this.getDecryptedRecords(),
            appSettings: this.getSettings(),
        };
    }
    replaceRecords(records) {
        this.store.set('pwdRecords', sortStoredRecords(records));
    }
    detectPasswordRules(content) {
        return detectPasswordRules(content);
    }
    migrateLegacyRecords() {
        if (!this.getSettings().security || !this.sessionKey) {
            return;
        }
        const list = this.getStoredRecords();
        let changed = false;
        const nextList = list.map((record) => {
            if (record.secret || typeof record.content !== 'string') {
                return record;
            }
            changed = true;
            return this.encryptRecord({
                ...record,
                content: record.content,
            });
        });
        if (changed) {
            this.store.set('pwdRecords', sortStoredRecords(nextList));
        }
    }
    encryptRecord(record) {
        const baseRecord = {
            id: record.id,
            createTime: record.createTime,
            isModify: record.isModify,
            updateTime: record.updateTime ?? null,
            account: record.account,
            description: record.description,
            url: record.url,
            rules: detectPasswordRules(record.content),
            length: record.length,
            tags: uniqueTags(record.tags),
            userName: record.userName ?? 'default',
        };
        const security = this.getSettings().security;
        if (!security) {
            return {
                ...baseRecord,
                content: record.content,
            };
        }
        const key = this.requireSessionKey();
        const iv = node_crypto_1.default.randomBytes(12);
        const cipher = node_crypto_1.default.createCipheriv('aes-256-gcm', key, iv);
        const encrypted = Buffer.concat([cipher.update(record.content, 'utf8'), cipher.final()]);
        const authTag = cipher.getAuthTag();
        return {
            ...baseRecord,
            secret: {
                algorithm: 'aes-256-gcm',
                iv: iv.toString('hex'),
                authTag: authTag.toString('hex'),
                ciphertext: encrypted.toString('hex'),
                keyVersion: security.keyVersion,
            },
        };
    }
    decryptStoredRecord(record) {
        if (record.secret) {
            const key = this.requireSessionKey();
            const secretKeyVersion = Number(record.secret.keyVersion) || null;
            try {
                const decipher = node_crypto_1.default.createDecipheriv(record.secret.algorithm, key, Buffer.from(record.secret.iv, 'hex'));
                decipher.setAuthTag(Buffer.from(record.secret.authTag, 'hex'));
                const decrypted = Buffer.concat([
                    decipher.update(Buffer.from(record.secret.ciphertext, 'hex')),
                    decipher.final(),
                ]).toString('utf8');
                return {
                    ...record,
                    content: decrypted,
                    secretStatus: 'ready',
                    secretKeyVersion,
                };
            }
            catch {
                const currentKeyVersion = this.getSettings().security?.keyVersion ?? null;
                return {
                    ...record,
                    content: '',
                    secretStatus: 'unavailable',
                    secretKeyVersion,
                    secretError: buildSecretUnavailableMessage(secretKeyVersion, currentKeyVersion),
                };
            }
        }
        return {
            ...record,
            content: record.content ?? '',
            secretStatus: 'ready',
            secretKeyVersion: null,
        };
    }
    requireSessionKey() {
        if (!this.sessionKey) {
            throw new Error('Vault is locked');
        }
        return this.sessionKey;
    }
}
exports.VaultService = VaultService;
async function deriveKey(passphrase, salt) {
    return new Promise((resolve, reject) => {
        node_crypto_1.default.scrypt(passphrase, Buffer.from(salt, 'hex'), 32, (error, key) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(Buffer.from(key));
        });
    });
}
function normalizeAppSettings(raw, sessionKey) {
    const current = isRecord(raw) ? raw : {};
    const currentAssistant = isRecord(current.assistant) ? current.assistant : {};
    const currentCloud = isRecord(currentAssistant.cloud) ? currentAssistant.cloud : {};
    const currentOllama = isRecord(currentAssistant.ollama) ? currentAssistant.ollama : {};
    const security = isRecord(current.security) ? current.security : null;
    const decryptedApiKey = decryptInlineSecret(currentCloud.apiKeyEncrypted, sessionKey);
    return {
        security: security &&
            typeof security.mode === 'string' &&
            typeof security.keyVersion === 'number'
            ? {
                mode: normalizeProtectionMode(security.mode),
                keyVersion: security.keyVersion,
                wrappedKey: typeof security.wrappedKey === 'string' ? security.wrappedKey : undefined,
                kdf: security.kdf === 'scrypt' ? 'scrypt' : undefined,
                salt: typeof security.salt === 'string' ? security.salt : undefined,
                verifier: typeof security.verifier === 'string' ? security.verifier : undefined,
            }
            : null,
        assistant: {
            preferredProvider: currentAssistant.preferredProvider === 'cloud' ||
                currentAssistant.preferredProvider === 'ollama' ||
                currentAssistant.preferredProvider === 'auto'
                ? currentAssistant.preferredProvider
                : DEFAULT_ASSISTANT_SETTINGS.preferredProvider,
            systemPrompt: typeof currentAssistant.systemPrompt === 'string'
                ? currentAssistant.systemPrompt
                : DEFAULT_ASSISTANT_SETTINGS.systemPrompt,
            maxToolRounds: typeof currentAssistant.maxToolRounds === 'number'
                ? Math.max(1, Math.min(currentAssistant.maxToolRounds, 8))
                : DEFAULT_ASSISTANT_SETTINGS.maxToolRounds,
            allowSecretMaterialToCloud: typeof currentAssistant.allowSecretMaterialToCloud === 'boolean'
                ? currentAssistant.allowSecretMaterialToCloud
                : DEFAULT_ASSISTANT_SETTINGS.allowSecretMaterialToCloud,
            allowSecretMaterialToLocal: typeof currentAssistant.allowSecretMaterialToLocal === 'boolean'
                ? currentAssistant.allowSecretMaterialToLocal
                : DEFAULT_ASSISTANT_SETTINGS.allowSecretMaterialToLocal,
            cloud: {
                enabled: typeof currentCloud.enabled === 'boolean' ? currentCloud.enabled : DEFAULT_ASSISTANT_SETTINGS.cloud.enabled,
                baseUrl: typeof currentCloud.baseUrl === 'string'
                    ? currentCloud.baseUrl
                    : DEFAULT_ASSISTANT_SETTINGS.cloud.baseUrl,
                apiKey: decryptedApiKey ??
                    (typeof currentCloud.apiKey === 'string' ? currentCloud.apiKey : DEFAULT_ASSISTANT_SETTINGS.cloud.apiKey),
                model: typeof currentCloud.model === 'string' ? currentCloud.model : DEFAULT_ASSISTANT_SETTINGS.cloud.model,
            },
            ollama: {
                enabled: typeof currentOllama.enabled === 'boolean'
                    ? currentOllama.enabled
                    : DEFAULT_ASSISTANT_SETTINGS.ollama.enabled,
                baseUrl: typeof currentOllama.baseUrl === 'string'
                    ? currentOllama.baseUrl
                    : DEFAULT_ASSISTANT_SETTINGS.ollama.baseUrl,
                model: typeof currentOllama.model === 'string'
                    ? currentOllama.model
                    : DEFAULT_ASSISTANT_SETTINGS.ollama.model,
                keepAlive: typeof currentOllama.keepAlive === 'string'
                    ? currentOllama.keepAlive
                    : DEFAULT_ASSISTANT_SETTINGS.ollama.keepAlive,
            },
        },
    };
}
function serializeSettingsForStore(settings, sessionKey) {
    const apiKeyPayload = settings.security && sessionKey && settings.assistant.cloud.apiKey
        ? encryptInlineSecret(settings.assistant.cloud.apiKey, settings.security.keyVersion, sessionKey)
        : null;
    return {
        security: settings.security,
        assistant: {
            ...settings.assistant,
            cloud: {
                ...settings.assistant.cloud,
                apiKey: settings.security ? '' : settings.assistant.cloud.apiKey,
                apiKeyEncrypted: apiKeyPayload,
            },
        },
    };
}
function normalizePasswordRecord(record) {
    const content = String(record.content ?? '');
    return {
        id: String(record.id),
        createTime: record.createTime || new Date().toISOString(),
        isModify: Boolean(record.isModify),
        updateTime: record.updateTime ?? null,
        content,
        account: String(record.account ?? '').trim(),
        description: String(record.description ?? '').trim(),
        url: String(record.url ?? '').trim(),
        rules: detectPasswordRules(content),
        length: {
            minLength: record.length?.minLength ?? content.length,
            maxLength: record.length?.maxLength ?? content.length,
        },
        tags: uniqueTags(record.tags ?? []),
        userName: record.userName ?? 'default',
        secretStatus: record.secretStatus === 'unavailable' ? 'unavailable' : 'ready',
        secretKeyVersion: typeof record.secretKeyVersion === 'number' ? record.secretKeyVersion : null,
        secretError: typeof record.secretError === 'string' ? record.secretError : undefined,
    };
}
function detectPasswordRules(content) {
    const rules = [];
    if (/[A-Z]/.test(content)) {
        rules.push('uppercaseChars');
    }
    if (/[a-z]/.test(content)) {
        rules.push('lowercaseChars');
    }
    if (/\d/.test(content)) {
        rules.push('numberChars');
    }
    if (/[^A-Za-z0-9]/.test(content)) {
        rules.push('symbolChars');
    }
    return rules.length > 0 ? rules : ['custom'];
}
function toSummary(record) {
    return {
        id: record.id,
        title: buildRecordTitle(record),
        preview: record.description || record.url || record.tags.join(' / ') || '未补充说明',
        createTime: record.createTime,
        isModify: record.isModify,
        updateTime: record.updateTime ?? null,
        account: record.account,
        description: record.description,
        url: record.url,
        rules: record.rules,
        length: record.length,
        tags: record.tags,
        userName: record.userName,
        hasSecret: Boolean(record.secret || record.content),
    };
}
function buildRecordTitle(record) {
    if (record.account) {
        return record.account;
    }
    if (record.url) {
        return record.url.replace(/^https?:\/\//, '');
    }
    if (record.tags.length > 0) {
        return record.tags[0];
    }
    return '未命名密钥';
}
function uniqueTags(tags) {
    return Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean)));
}
function sortStoredRecords(records) {
    return [...records].sort((left, right) => {
        const leftTime = Date.parse(left.updateTime ?? left.createTime);
        const rightTime = Date.parse(right.updateTime ?? right.createTime);
        return rightTime - leftTime;
    });
}
function encryptInlineSecret(content, keyVersion, key) {
    const iv = node_crypto_1.default.randomBytes(12);
    const cipher = node_crypto_1.default.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
        algorithm: 'aes-256-gcm',
        iv: iv.toString('hex'),
        authTag: authTag.toString('hex'),
        ciphertext: ciphertext.toString('hex'),
        keyVersion,
    };
}
function decryptInlineSecret(raw, key) {
    if (!isRecord(raw) || !key) {
        return null;
    }
    if (typeof raw.algorithm !== 'string' ||
        typeof raw.iv !== 'string' ||
        typeof raw.authTag !== 'string' ||
        typeof raw.ciphertext !== 'string') {
        return null;
    }
    try {
        const decipher = node_crypto_1.default.createDecipheriv(raw.algorithm, key, Buffer.from(raw.iv, 'hex'));
        decipher.setAuthTag(Buffer.from(raw.authTag, 'hex'));
        return Buffer.concat([
            decipher.update(Buffer.from(raw.ciphertext, 'hex')),
            decipher.final(),
        ]).toString('utf8');
    }
    catch {
        return null;
    }
}
function buildSecretUnavailableMessage(secretKeyVersion, currentKeyVersion) {
    if (secretKeyVersion && currentKeyVersion && secretKeyVersion !== currentKeyVersion) {
        return `这条记录使用旧的本地密钥版本 ${secretKeyVersion} 加密，当前应用只持有版本 ${currentKeyVersion}。原密钥内容暂时无法解密，请从旧配置或备份恢复，或手动录入新的密钥后再保存。`;
    }
    return '这条记录的密钥内容暂时无法从本地解密。请从旧配置或备份恢复，或手动录入新的密钥后再保存。';
}
function normalizeProtectionMode(mode) {
    if (mode === 'system' || mode === 'master' || mode === 'none') {
        return mode;
    }
    return 'system';
}
function wrapSystemKey(key) {
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        throw new Error('当前系统不支持安全存储，请先启用系统级安全存储能力');
    }
    return electron_1.safeStorage.encryptString(key.toString('base64')).toString('base64');
}
function unwrapSystemKey(wrappedKey) {
    if (!wrappedKey) {
        throw new Error('缺少系统保护的库密钥');
    }
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        throw new Error('当前系统不支持安全存储，请先启用系统级安全存储能力');
    }
    const decrypted = electron_1.safeStorage.decryptString(Buffer.from(wrappedKey, 'base64'));
    return Buffer.from(decrypted, 'base64');
}
function isRecord(value) {
    return typeof value === 'object' && value !== null;
}
