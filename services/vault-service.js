"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.VaultService = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const electron_1 = require("electron");
const DEFAULT_VAULT_ID = 'default';
const DEFAULT_VAULT_NAME = 'Default 密钥库';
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
    autoBackup: {
        enabled: false,
        directory: '',
        intervalMinutes: 60,
        retentionCount: 7,
        passwordConfigured: false,
    },
};
class VaultService {
    store;
    sessionKey = null;
    /** 创建绑定到 electron-store 的密码库服务实例。 */
    constructor(store) {
        this.store = store;
    }
    /** 初始化系统库密钥、盐值，并迁移旧版明文记录。 */
    ensureReady() {
        this.ensureVaultStorage();
        const settings = this.getSettings();
        if (settings.security && !settings.security.salt) {
            const salt = node_crypto_1.default.randomBytes(16).toString('hex');
            settings.security.salt = salt;
            const rawSettings = this.store.get('appSettings');
            if (isRecord(rawSettings) && isRecord(rawSettings.security)) {
                this.store.set('appSettings', {
                    ...rawSettings,
                    security: {
                        ...rawSettings.security,
                        salt,
                    },
                });
            }
        }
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
                    salt: node_crypto_1.default.randomBytes(16).toString('hex'),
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
            if (!settings.security.salt) {
                const unlockedSettings = this.getSettings();
                this.saveSettings({
                    ...unlockedSettings,
                    security: {
                        ...unlockedSettings.security,
                        salt: node_crypto_1.default.randomBytes(16).toString('hex'),
                    },
                });
            }
            this.migrateLegacyRecords();
            return;
        }
    }
    /** 返回当前密码库锁定状态、记录数量和 Provider 配置状态。 */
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
    /** 读取并规范化应用配置，同时按会话密钥解密 API Key。 */
    getSettings() {
        const raw = this.store.get('appSettings');
        const settings = normalizeAppSettings(raw, this.sessionKey);
        settings.autoBackup.passwordConfigured = this.hasAutoBackupPassword();
        return settings;
    }
    /** 保存配置并将云端 API Key 以本地会话密钥加密落盘。 */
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
    /** 保留旧版主密码接口，当前系统模式由操作系统安全存储托管。 */
    async setupMasterPassword(passphrase) {
        this.ensureReady();
        return true;
    }
    /** 保留旧版解锁接口，并确保系统保护的库密钥已载入。 */
    async unlock(passphrase) {
        void passphrase;
        this.ensureReady();
        return true;
    }
    /** 清除当前会话密钥；系统模式随后会按设计自动重新解锁。 */
    lock() {
        this.sessionKey = null;
        this.ensureReady();
        return true;
    }
    /** 按文本、标签和数量限制查询不含密钥明文的记录摘要。 */
    listRecordSummaries(query) {
        this.ensureReady();
        const text = query?.text?.trim().toLowerCase() ?? '';
        const tagSet = new Set((query?.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean));
        const limit = Math.max(1, Math.min(query?.limit ?? 200, 500));
        return sortStoredRecords(this.getStoredRecords())
            .filter((record) => !query?.vaultId || (record.vaultId ?? DEFAULT_VAULT_ID) === query.vaultId)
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
    /** 返回指定密码库中的全部标签，去重后按本地化排序供编辑器复用。 */
    listVaultTags(vaultId = DEFAULT_VAULT_ID) {
        this.ensureReady();
        return Array.from(new Set(this.getStoredRecords()
            .filter((record) => (record.vaultId ?? DEFAULT_VAULT_ID) === vaultId)
            .flatMap((record) => record.tags ?? [])
            .map((tag) => tag.trim())
            .filter(Boolean))).sort((left, right) => left.localeCompare(right, 'zh-CN'));
    }
    /** 根据 ID 读取并解密单条记录供本地编辑器使用。 */
    getRecordById(id) {
        this.ensureReady();
        const record = this.getStoredRecords().find((item) => item.id === id);
        if (!record) {
            return null;
        }
        return normalizePasswordRecord(this.decryptStoredRecord(record));
    }
    /** 按更新时间返回全部本地解密记录。 */
    getDecryptedRecords() {
        this.ensureReady();
        return sortStoredRecords(this.getStoredRecords()).map((record) => normalizePasswordRecord(this.decryptStoredRecord(record)));
    }
    /** 读取磁盘中的加密记录集合，不改变原始数据。 */
    getStoredRecords() {
        return this.store.get('pwdRecords', []);
    }
    /** 确保旧版本数据拥有默认密码库，并为记录和会话补齐归属关系。 */
    ensureVaultStorage() {
        const now = new Date().toISOString();
        const rawVaults = this.store.get('vaults');
        const vaults = Array.isArray(rawVaults)
            ? rawVaults.map(normalizeVault).filter((vault) => vault !== null)
            : [];
        if (!vaults.some((vault) => vault.id === DEFAULT_VAULT_ID)) {
            vaults.unshift(createDefaultVault(now));
        }
        if (!Array.isArray(rawVaults) || vaults.length !== rawVaults.length) {
            this.store.set('vaults', vaults);
        }
        const validVaultIds = new Set(vaults.map((vault) => vault.id));
        const rawRecords = this.store.get('pwdRecords', []);
        const records = Array.isArray(rawRecords)
            ? rawRecords.map((record) => ({
                ...record,
                vaultId: validVaultIds.has(record.vaultId ?? '') ? record.vaultId : DEFAULT_VAULT_ID,
                isPinned: Boolean(record.isPinned),
            }))
            : [];
        if (JSON.stringify(records) !== JSON.stringify(rawRecords)) {
            this.store.set('pwdRecords', records);
        }
        const rawSessions = this.store.get('assistantSessions', []);
        const sessions = Array.isArray(rawSessions)
            ? rawSessions.map((session) => ({
                ...session,
                vaultId: validVaultIds.has(session.vaultId ?? '') ? session.vaultId : DEFAULT_VAULT_ID,
                isPinned: Boolean(session.isPinned),
            }))
            : [];
        if (JSON.stringify(sessions) !== JSON.stringify(rawSessions)) {
            this.store.set('assistantSessions', sessions);
        }
    }
    /** 返回所有密码库，默认密码库始终排在首位。 */
    listVaults() {
        this.ensureReady();
        return this.readVaults();
    }
    /** 新增或更新密码库的名称、备注和图标。 */
    saveVault(vault) {
        this.ensureReady();
        const normalized = normalizeVault(vault);
        if (!normalized) {
            throw new Error('密码库信息无效');
        }
        const vaults = this.readVaults();
        const index = vaults.findIndex((item) => item.id === normalized.id);
        if (index === -1) {
            vaults.push(normalized);
        }
        else {
            vaults[index] = {
                ...vaults[index],
                ...normalized,
                isDefault: vaults[index].isDefault,
                updatedAt: new Date().toISOString(),
            };
        }
        this.store.set('vaults', sortVaults(vaults));
        return index === -1 ? normalized : vaults[index];
    }
    /** 删除非默认密码库，并将其记录和会话安全迁移到默认库。 */
    deleteVault(id) {
        this.ensureReady();
        if (id === DEFAULT_VAULT_ID) {
            throw new Error('默认密码库不能删除');
        }
        const vaults = this.readVaults();
        if (!vaults.some((vault) => vault.id === id)) {
            return false;
        }
        this.store.set('vaults', vaults.filter((vault) => vault.id !== id));
        this.store.set('pwdRecords', this.getStoredRecords().map((record) => (record.vaultId === id ? { ...record, vaultId: DEFAULT_VAULT_ID } : record)));
        this.store.set('assistantSessions', this.getAssistantSessions().map((session) => (session.vaultId === id ? { ...session, vaultId: DEFAULT_VAULT_ID } : session)));
        return true;
    }
    /** 返回当前密码库的规范化存储内容，避免内部调用触发初始化递归。 */
    readVaults() {
        return sortVaults(this.store.get('vaults', [createDefaultVault(new Date().toISOString())]));
    }
    /** 读取最近的助手会话，并过滤掉损坏或不完整的本地数据。 */
    getAssistantSessions(vaultId) {
        this.ensureReady();
        const rawSessions = this.store.get('assistantSessions', []);
        if (!Array.isArray(rawSessions)) {
            return [];
        }
        return rawSessions
            .map(normalizeAssistantSession)
            .filter((session) => session !== null)
            .filter((session) => !vaultId || (session.vaultId ?? DEFAULT_VAULT_ID) === vaultId)
            .sort(compareAssistantSessions)
            .slice(0, 50);
    }
    /** 保存一条助手会话，限制本地历史数量避免会话记录无限增长。 */
    saveAssistantSession(session) {
        this.ensureReady();
        const normalized = normalizeAssistantSession(session);
        if (!normalized) {
            throw new Error('助手会话数据无效');
        }
        const sessions = this.getAssistantSessions().filter((item) => item.id !== normalized.id);
        sessions.push(normalized);
        this.store.set('assistantSessions', sessions.sort(compareAssistantSessions).slice(0, 50));
        return normalized;
    }
    /** 保存自动备份密码的系统保护副本，不把密码明文写入应用配置。 */
    setAutoBackupPassword(password) {
        if (!password.trim()) {
            throw new Error('自动备份密码不能为空');
        }
        if (!electron_1.safeStorage.isEncryptionAvailable()) {
            throw new Error('当前系统不支持安全存储，无法配置自动备份密码');
        }
        this.store.set('autoBackupPasswordEncrypted', electron_1.safeStorage.encryptString(password).toString('base64'));
        return true;
    }
    /** 判断当前设备是否已经配置自动备份密码。 */
    hasAutoBackupPassword() {
        return typeof this.store.get('autoBackupPasswordEncrypted') === 'string';
    }
    /** 读取系统保护的自动备份密码，仅供主进程创建自动备份使用。 */
    getAutoBackupPassword() {
        const encrypted = this.store.get('autoBackupPasswordEncrypted');
        if (typeof encrypted !== 'string' || !encrypted) {
            throw new Error('尚未配置自动备份密码');
        }
        if (!electron_1.safeStorage.isEncryptionAvailable()) {
            throw new Error('当前系统不支持安全存储，无法读取自动备份密码');
        }
        return electron_1.safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    }
    /** 杩斿洖褰撳墠 Electron 杩愯鏃跺疄闄呮敮鎸佺殑澶囦唤鍔犲瘑绠楁硶銆?*/
    getSupportedVaultAlgorithms() {
        const supported = ['aes-256-gcm'];
        if (node_crypto_1.default.getCiphers().includes('chacha20-poly1305')) {
            supported.push('chacha20-poly1305');
        }
        if (node_crypto_1.default.getCiphers().includes('aes-256-ctr')) {
            supported.push('aes-256-ctr-hmac-sha256');
        }
        if (node_crypto_1.default.getCiphers().includes('aes-256-cbc')) {
            supported.push('aes-256-cbc-hmac-sha256');
        }
        return supported;
    }
    /** 返回当前支持的导出密钥派生方式，供用户按安全性和兼容性选择。 */
    getSupportedVaultKeyDerivations() {
        return ['scrypt', 'pbkdf2-sha512', 'pbkdf2-sha512-high'];
    }
    /** 设置记录的置顶状态，并保持密钥内容不变。 */
    setVaultRecordPinned(id, pinned) {
        this.ensureReady();
        const records = this.getStoredRecords();
        const index = records.findIndex((record) => record.id === id);
        if (index === -1) {
            return false;
        }
        records[index] = { ...records[index], isPinned: pinned };
        this.store.set('pwdRecords', sortStoredRecords(records));
        return true;
    }
    /** 删除指定的助手会话，并返回本次是否确实删除了记录。 */
    deleteAssistantSession(id) {
        this.ensureReady();
        const sessions = this.getAssistantSessions();
        const nextSessions = sessions.filter((session) => session.id !== id);
        if (nextSessions.length === sessions.length) {
            return false;
        }
        this.store.set('assistantSessions', nextSessions);
        return true;
    }
    /**
     * 将当前密码库序列化为带密码保护的导出载荷。
     *
     * password: 用户为导出文件设置的独立密码，不会写入配置文件。
     * algorithm: 导出文件使用的 AEAD 加密算法。
     * 返回值: 可直接写入磁盘的 JSON 字符串。
     */
    async createEncryptedExport(password, algorithm, keyDerivation = 'scrypt', vaultIds = []) {
        if (!password) {
            throw new Error('导出密码不能为空');
        }
        this.ensureReady();
        const selectedAlgorithm = this.getSupportedVaultAlgorithms().includes(algorithm)
            ? algorithm
            : 'aes-256-gcm';
        if (!this.getSupportedVaultAlgorithms().includes(selectedAlgorithm)) {
            throw new Error('当前 Electron 运行环境不支持所选加密方式');
        }
        const availableVaultIds = new Set(this.readVaults().map((vault) => vault.id));
        const selectedVaultSet = new Set(vaultIds);
        if (selectedVaultSet.size === 0 || Array.from(selectedVaultSet).some((id) => !availableVaultIds.has(id))) {
            throw new Error('请选择有效的密码库后再导出');
        }
        const records = this.getDecryptedRecords().filter((record) => selectedVaultSet.has(record.vaultId ?? DEFAULT_VAULT_ID));
        if (records.some((record) => record.secretStatus === 'unavailable')) {
            throw new Error('当前密码库包含无法解密的记录，请先修复后再导出');
        }
        const vaults = this.readVaults().filter((vault) => selectedVaultSet.has(vault.id));
        const assistantSessions = this.getAssistantSessions().filter((session) => selectedVaultSet.has(session.vaultId ?? DEFAULT_VAULT_ID));
        const salt = node_crypto_1.default.randomBytes(16);
        const key = await deriveKey(password, salt.toString('hex'), keyDerivation);
        const plaintext = Buffer.from(JSON.stringify({
            version: 4,
            exportedAt: new Date().toISOString(),
            vaults,
            records,
            assistantSessions,
        }), 'utf8');
        const encrypted = encryptExportPayload(selectedAlgorithm, key, plaintext);
        return JSON.stringify({
            format: 'pwd-note-vault',
            version: 2,
            algorithm: selectedAlgorithm,
            kdf: keyDerivation,
            salt: salt.toString('hex'),
            iv: encrypted.iv.toString('hex'),
            authTag: encrypted.authTag.toString('hex'),
            ciphertext: encrypted.ciphertext.toString('hex'),
        }, null, 2);
    }
    /** 鍒涘缓瀹氭椂鑷姩瀵煎嚭鐢ㄧ殑鏈湴鍔犲瘑瀛樺偍蹇収锛屽瘑閽ュ唴瀹逛繚鎸佸湪瀛樺偍灞傚姞瀵嗙姸鎬併€?*/
    async createAutomaticBackup() {
        this.ensureReady();
        const password = this.getAutoBackupPassword();
        const records = this.getDecryptedRecords();
        if (records.some((record) => record.secretStatus === 'unavailable')) {
            throw new Error('存在无法解密的密钥记录，无法创建自动备份');
        }
        const salt = node_crypto_1.default.randomBytes(16);
        const key = await deriveKey(password, salt.toString('hex'), 'scrypt');
        const plaintext = Buffer.from(JSON.stringify({
            version: 1,
            exportedAt: new Date().toISOString(),
            vaults: this.readVaults(),
            records,
            assistantSessions: this.getAssistantSessions(),
        }), 'utf8');
        const encrypted = encryptExportPayload('aes-256-gcm', key, plaintext);
        return JSON.stringify({
            format: 'pwd-note-auto-backup',
            version: 2,
            algorithm: 'aes-256-gcm',
            kdf: 'scrypt',
            salt: salt.toString('hex'),
            iv: encrypted.iv.toString('hex'),
            authTag: encrypted.authTag.toString('hex'),
            ciphertext: encrypted.ciphertext.toString('hex'),
        }, null, 2);
    }
    /** 解密自动备份并以快照内容替换当前密码库数据。 */
    async restoreAutomaticBackup(raw, password) {
        if (!password.trim()) {
            throw new Error('恢复密码不能为空');
        }
        const payload = JSON.parse(raw);
        if (payload.format !== 'pwd-note-auto-backup' || payload.version !== 2) {
            throw new Error('不是受支持的自动备份文件');
        }
        const salt = readHexField(payload.salt, 'salt');
        const iv = readHexField(payload.iv, 'iv');
        const authTag = readHexField(payload.authTag, 'authTag');
        const ciphertext = readHexField(payload.ciphertext, 'ciphertext');
        const key = await deriveKey(password, salt.toString('hex'), 'scrypt');
        const parsed = JSON.parse(decryptExportPayload('aes-256-gcm', key, iv, authTag, ciphertext).toString('utf8'));
        const vaults = Array.isArray(parsed.vaults)
            ? parsed.vaults.map(normalizeVault).filter((vault) => vault !== null)
            : [];
        const records = Array.isArray(parsed.records)
            ? parsed.records.map(normalizeImportedPasswordRecord).filter((record) => record !== null)
            : [];
        const sessions = Array.isArray(parsed.assistantSessions)
            ? parsed.assistantSessions.map(normalizeAssistantSession).filter((session) => session !== null)
            : [];
        if (!vaults.some((vault) => vault.id === DEFAULT_VAULT_ID)) {
            vaults.unshift(createDefaultVault(new Date().toISOString()));
        }
        this.store.set('vaults', sortVaults(vaults));
        this.store.set('pwdRecords', []);
        this.store.set('assistantSessions', []);
        records.forEach((record) => this.saveRecord(record));
        sessions.forEach((session) => this.saveAssistantSession(session));
        return {
            vaultsRestored: vaults.length,
            recordsRestored: records.length,
            sessionsRestored: sessions.length,
        };
    }
    /**
     * 解密导入文件并返回其中的已加密记录，调用方负责与当前库合并。
     * raw: 导入文件的完整文本。
     * password: 导出时设置的独立密码。
     * 返回值: 经过结构校验的记录数组。
     */
    async decryptEncryptedExport(raw, password) {
        if (!password) {
            throw new Error('导入密码不能为空');
        }
        const payload = JSON.parse(raw);
        if (payload.format !== 'pwd-note-vault') {
            throw new Error('不是受支持的 Pwd Note 加密导出文件');
        }
        const algorithm = isVaultEncryptionAlgorithm(payload.algorithm) ? payload.algorithm : 'aes-256-gcm';
        if (!this.getSupportedVaultAlgorithms().includes(algorithm)) {
            throw new Error('当前 Electron 运行环境不支持该导出文件使用的加密方式');
        }
        const keyDerivation = isVaultKeyDerivation(payload.kdf) ? payload.kdf : 'scrypt';
        const salt = readHexField(payload.salt, 'salt');
        const iv = readHexField(payload.iv, 'iv');
        const authTag = readHexField(payload.authTag, 'authTag');
        const ciphertext = readHexField(payload.ciphertext, 'ciphertext');
        const key = await deriveKey(password, salt.toString('hex'), keyDerivation);
        const decrypted = decryptExportPayload(algorithm, key, iv, authTag, ciphertext);
        const parsed = JSON.parse(decrypted.toString('utf8'));
        if (!Array.isArray(parsed.records)) {
            throw new Error('导出文件中没有有效记录');
        }
        const records = parsed.records
            .map(normalizeImportedPasswordRecord)
            .filter((record) => record !== null);
        const vaults = Array.isArray(parsed.vaults)
            ? parsed.vaults.map(normalizeVault).filter((vault) => vault !== null)
            : [createDefaultVault(new Date().toISOString())];
        const assistantSessions = Array.isArray(parsed.assistantSessions)
            ? parsed.assistantSessions.map(normalizeAssistantSession).filter((session) => session !== null)
            : [];
        return { vaults, records, assistantSessions };
    }
    /**
     * 将已通过导出密码解密的明文记录重新使用当前密码库密钥保存。
     * records: 从加密导出文件解密出的记录。
     * 返回值: 实际写入或更新的记录数。
     */
    mergeDecryptedRecords(records) {
        this.ensureReady();
        let merged = 0;
        records.forEach((record) => {
            const current = this.getRecordById(record.id);
            if (!current || Date.parse(record.updateTime ?? record.createTime) >= Date.parse(current.updateTime ?? current.createTime)) {
                this.saveRecord(record);
                merged += 1;
            }
        });
        return merged;
    }
    /** 合并加密导入中的密码库、记录和会话，并兼容旧版单库导出文件。 */
    importEncryptedSnapshot(snapshot, strategy = 'duplicate') {
        this.ensureReady();
        const existingVaults = new Map(this.readVaults().map((vault) => [vault.id, vault]));
        const vaultIdMap = new Map();
        const result = {
            vaultsCreated: 0,
            vaultsOverwritten: 0,
            vaultsSkipped: 0,
            recordsImported: 0,
            recordsOverwritten: 0,
            recordsSkipped: 0,
            sessionsImported: 0,
            sessionsOverwritten: 0,
            sessionsSkipped: 0,
        };
        snapshot.vaults.forEach((vault) => {
            const existing = existingVaults.get(vault.id);
            if (!existing) {
                this.saveVault(vault);
                existingVaults.set(vault.id, vault);
                vaultIdMap.set(vault.id, vault.id);
                result.vaultsCreated += 1;
                return;
            }
            if (strategy === 'skip') {
                vaultIdMap.set(vault.id, null);
                result.vaultsSkipped += 1;
                return;
            }
            if (strategy === 'overwrite') {
                this.saveVault({ ...vault, id: existing.id, isDefault: existing.isDefault });
                vaultIdMap.set(vault.id, existing.id);
                result.vaultsOverwritten += 1;
                return;
            }
            const duplicateId = node_crypto_1.default.randomUUID();
            const duplicate = { ...vault, id: duplicateId, isDefault: false };
            this.saveVault(duplicate);
            existingVaults.set(duplicateId, duplicate);
            vaultIdMap.set(vault.id, duplicateId);
            result.vaultsCreated += 1;
        });
        snapshot.records.forEach((record) => {
            const targetVaultId = vaultIdMap.get(record.vaultId ?? DEFAULT_VAULT_ID);
            if (!targetVaultId) {
                result.recordsSkipped += 1;
                return;
            }
            const current = this.getRecordById(record.id);
            if (current && strategy === 'skip') {
                result.recordsSkipped += 1;
                return;
            }
            const nextRecord = current && strategy === 'duplicate'
                ? { ...record, id: node_crypto_1.default.randomUUID(), vaultId: targetVaultId }
                : { ...record, vaultId: targetVaultId };
            this.saveRecord(nextRecord);
            if (current && strategy === 'overwrite') {
                result.recordsOverwritten += 1;
            }
            else {
                result.recordsImported += 1;
            }
        });
        const existingSessions = new Map(this.getAssistantSessions().map((session) => [session.id, session]));
        snapshot.assistantSessions.forEach((session) => {
            const targetVaultId = vaultIdMap.get(session.vaultId ?? DEFAULT_VAULT_ID);
            if (!targetVaultId) {
                result.sessionsSkipped += 1;
                return;
            }
            const current = existingSessions.get(session.id);
            if (current && strategy === 'skip') {
                result.sessionsSkipped += 1;
                return;
            }
            const nextSession = current && strategy === 'duplicate'
                ? { ...session, id: node_crypto_1.default.randomUUID(), vaultId: targetVaultId }
                : { ...session, vaultId: targetVaultId };
            this.saveAssistantSession(nextSession);
            if (current && strategy === 'overwrite') {
                result.sessionsOverwritten += 1;
            }
            else {
                result.sessionsImported += 1;
            }
        });
        return result;
    }
    /**
     * 解析用户定义的批量文本格式并把有效记录写入密码库。
     * raw: UTF-8 文本，首行必须为 PWD-NOTE-BATCH/1。
     * 返回值: 成功导入数与跳过数。
     */
    importBatchText(raw, vaultId = DEFAULT_VAULT_ID) {
        this.ensureReady();
        const blocks = raw.split(/\r?\n---\r?\n/);
        if (blocks.shift()?.trim() !== 'PWD-NOTE-BATCH/1') {
            throw new Error('批量文本格式错误：首行必须为 PWD-NOTE-BATCH/1');
        }
        let imported = 0;
        let skipped = 0;
        blocks.forEach((block) => {
            const values = {};
            block.split(/\r?\n/).forEach((line) => {
                const separator = line.indexOf(':');
                if (separator <= 0) {
                    return;
                }
                values[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
            });
            if (!values.content) {
                if (block.trim()) {
                    skipped += 1;
                }
                return;
            }
            this.saveRecord({
                id: node_crypto_1.default.randomUUID(),
                createTime: new Date().toISOString(),
                isModify: false,
                updateTime: null,
                account: values.account ?? '',
                content: values.content,
                description: values.description ?? '',
                url: values.url ?? '',
                rules: detectPasswordRules(values.content),
                length: {
                    minLength: values.minlength ?? values.content.length,
                    maxLength: values.maxlength ?? values.content.length,
                },
                tags: (values.tags ?? '').split(',').map((tag) => tag.trim()).filter(Boolean),
                userName: values.username ?? 'default',
                vaultId,
            });
            imported += 1;
        });
        return { imported, skipped };
    }
    /**
     * 返回供 AI 工具使用的不可逆密钥指纹，避免把密钥明文发送给模型。
     * id: 目标记录 ID。
     * 返回值: 以 vault salt 为密钥计算的 SHA-256 HMAC，记录不存在或不可解密时返回 null。
     */
    getSecretFingerprint(id) {
        const record = this.getRecordById(id);
        const salt = this.getSettings().security?.salt;
        if (!record || !record.content || !salt || record.secretStatus === 'unavailable') {
            return null;
        }
        return node_crypto_1.default.createHmac('sha256', Buffer.from(salt, 'hex')).update(record.content, 'utf8').digest('hex');
    }
    /** 新增一条记录并使用当前库密钥加密其密钥内容。 */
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
    /** 更新已存在记录，并刷新修改时间和密文。 */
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
    /** 统一处理新建与更新，返回写入后的规范化记录。 */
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
    /** 按记录 ID 删除密码库条目。 */
    deleteRecordById(id) {
        const list = this.getStoredRecords();
        const nextList = list.filter((item) => item.id !== id);
        if (nextList.length === list.length) {
            return false;
        }
        this.store.set('pwdRecords', nextList);
        return true;
    }
    /** 按记录对象 ID 删除密码库条目。 */
    deleteRecord(record) {
        return this.deleteRecordById(record.id);
    }
    /** 返回兼容旧页面的本地明文视图，不返回存储层密文结构。 */
    getVisibleStore() {
        this.ensureReady();
        return {
            pwdRecords: this.getDecryptedRecords(),
            appSettings: this.getSettings(),
        };
    }
    /** 替换兼容旧导入流程使用的存储层记录集合。 */
    replaceRecords(records) {
        this.store.set('pwdRecords', sortStoredRecords(records));
    }
    /** 根据密钥内容检测字符规则，供旧页面复用。 */
    detectPasswordRules(content) {
        return detectPasswordRules(content);
    }
    /** 将旧版明文记录一次性迁移为当前 AES-GCM 密文。 */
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
    /** 构造不含明文 content 的存储记录。 */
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
            vaultId: record.vaultId ?? DEFAULT_VAULT_ID,
            isPinned: Boolean(record.isPinned),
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
    /** 解密存储记录；失败时保留元数据并返回可解释的不可用状态。 */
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
    /** 获取当前库密钥，锁定状态下抛出明确错误。 */
    requireSessionKey() {
        if (!this.sessionKey) {
            throw new Error('Vault is locked');
        }
        return this.sessionKey;
    }
}
exports.VaultService = VaultService;
/** 使用选定的 AEAD 或 AES-加密后认证方式创建导出载荷。 */
function encryptExportPayload(algorithm, key, plaintext) {
    const isAead = algorithm === 'aes-256-gcm' || algorithm === 'chacha20-poly1305';
    const iv = node_crypto_1.default.randomBytes(isAead ? 12 : 16);
    const cipher = node_crypto_1.default.createCipheriv(algorithm === 'chacha20-poly1305' ? algorithm : algorithm.replace('-hmac-sha256', ''), key, iv, algorithm === 'chacha20-poly1305' ? { authTagLength: 16 } : undefined);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = isAead
        ? cipher.getAuthTag()
        : node_crypto_1.default.createHmac('sha256', key).update(Buffer.concat([iv, ciphertext])).digest();
    return { iv, authTag, ciphertext };
}
/** 校验并解密导出载荷，HMAC 模式使用加密后认证防止篡改。 */
function decryptExportPayload(algorithm, key, iv, authTag, ciphertext) {
    const isAead = algorithm === 'aes-256-gcm' || algorithm === 'chacha20-poly1305';
    if (!isAead) {
        const expectedTag = node_crypto_1.default.createHmac('sha256', key).update(Buffer.concat([iv, ciphertext])).digest();
        if (expectedTag.length !== authTag.length || !node_crypto_1.default.timingSafeEqual(expectedTag, authTag)) {
            throw new Error('导出文件认证失败，密码错误或文件已被修改');
        }
    }
    const decipher = node_crypto_1.default.createDecipheriv(algorithm === 'chacha20-poly1305' ? algorithm : algorithm.replace('-hmac-sha256', ''), key, iv, algorithm === 'chacha20-poly1305' ? { authTagLength: 16 } : undefined);
    if (isAead) {
        decipher.setAuthTag(authTag);
    }
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
/**
 * 从导出 JSON 中读取十六进制字段并转换为字节数组。
 * value: 未信任的字段值。
 * fieldName: 用于生成可读错误信息的字段名。
 * 返回值: 非空且格式正确的 Buffer。
 */
function readHexField(value, fieldName) {
    if (typeof value !== 'string' || !/^[0-9a-f]+$/i.test(value) || value.length % 2 !== 0) {
        throw new Error(`导出文件字段无效：${fieldName}`);
    }
    return Buffer.from(value, 'hex');
}
/**
 * 将导入数据规范化为带明文内容的密码记录，拒绝缺少核心字段的对象。
 * raw: 导入文件中的未知对象。
 * 返回值: 合法 PasswordRecord 或 null。
 */
function normalizeImportedPasswordRecord(raw) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.createTime !== 'string' || typeof raw.content !== 'string') {
        return null;
    }
    return {
        id: raw.id,
        createTime: raw.createTime,
        isModify: Boolean(raw.isModify),
        updateTime: typeof raw.updateTime === 'string' ? raw.updateTime : null,
        account: typeof raw.account === 'string' ? raw.account : '',
        description: typeof raw.description === 'string' ? raw.description : '',
        url: typeof raw.url === 'string' ? raw.url : '',
        rules: Array.isArray(raw.rules) ? raw.rules : ['custom'],
        length: isRecord(raw.length)
            ? { minLength: raw.length.minLength ?? 0, maxLength: raw.length.maxLength ?? 0 }
            : { minLength: 0, maxLength: 0 },
        tags: Array.isArray(raw.tags) ? raw.tags.map((tag) => String(tag)) : [],
        userName: typeof raw.userName === 'string' ? raw.userName : 'default',
        vaultId: typeof raw.vaultId === 'string' ? raw.vaultId : DEFAULT_VAULT_ID,
        isPinned: Boolean(raw.isPinned),
        content: raw.content,
    };
}
/** 根据用户选择的 KDF 从导出密码派生 256 位密钥，提升离线暴力破解成本。 */
async function deriveKey(passphrase, salt, keyDerivation = 'scrypt') {
    if (keyDerivation === 'scrypt') {
        return new Promise((resolve, reject) => {
            node_crypto_1.default.scrypt(passphrase, Buffer.from(salt, 'hex'), 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (error, key) => {
                if (error) {
                    reject(error);
                    return;
                }
                resolve(Buffer.from(key));
            });
        });
    }
    const iterations = keyDerivation === 'pbkdf2-sha512-high' ? 1_200_000 : 600_000;
    return new Promise((resolve, reject) => {
        node_crypto_1.default.pbkdf2(passphrase, Buffer.from(salt, 'hex'), iterations, 32, 'sha512', (error, key) => {
            if (error) {
                reject(error);
                return;
            }
            resolve(Buffer.from(key));
        });
    });
}
/** 将任意版本的配置数据补齐为当前应用配置模型。 */
function normalizeAppSettings(raw, sessionKey) {
    const current = isRecord(raw) ? raw : {};
    const currentAssistant = isRecord(current.assistant) ? current.assistant : {};
    const currentCloud = isRecord(currentAssistant.cloud) ? currentAssistant.cloud : {};
    const currentOllama = isRecord(currentAssistant.ollama) ? currentAssistant.ollama : {};
    const currentAutoBackup = isRecord(current.autoBackup) ? current.autoBackup : {};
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
                ? Math.max(1, Math.min(currentAssistant.maxToolRounds, 99))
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
        autoBackup: {
            enabled: typeof currentAutoBackup.enabled === 'boolean'
                ? currentAutoBackup.enabled
                : DEFAULT_APP_SETTINGS.autoBackup.enabled,
            directory: typeof currentAutoBackup.directory === 'string'
                ? currentAutoBackup.directory.trim()
                : DEFAULT_APP_SETTINGS.autoBackup.directory,
            intervalMinutes: typeof currentAutoBackup.intervalMinutes === 'number'
                ? Math.max(1, Math.min(Math.round(currentAutoBackup.intervalMinutes), 10080))
                : DEFAULT_APP_SETTINGS.autoBackup.intervalMinutes,
            retentionCount: typeof currentAutoBackup.retentionCount === 'number'
                ? Math.max(1, Math.min(Math.round(currentAutoBackup.retentionCount), 100))
                : DEFAULT_APP_SETTINGS.autoBackup.retentionCount,
            passwordConfigured: Boolean(currentAutoBackup.passwordConfigured),
        },
    };
}
/** 生成适合 electron-store 保存的配置对象并加密 API Key。 */
function serializeSettingsForStore(settings, sessionKey) {
    const apiKeyPayload = settings.security && sessionKey && settings.assistant.cloud.apiKey
        ? encryptInlineSecret(settings.assistant.cloud.apiKey, settings.security.keyVersion, sessionKey)
        : null;
    return {
        security: settings.security,
        autoBackup: settings.autoBackup,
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
/** 清理记录字段、补齐默认值并根据内容重新计算规则。 */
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
        vaultId: record.vaultId ?? DEFAULT_VAULT_ID,
        isPinned: Boolean(record.isPinned),
        secretStatus: record.secretStatus === 'unavailable' ? 'unavailable' : 'ready',
        secretKeyVersion: typeof record.secretKeyVersion === 'number' ? record.secretKeyVersion : null,
        secretError: typeof record.secretError === 'string' ? record.secretError : undefined,
    };
}
/** 检测大写、小写、数字和符号字符规则。 */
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
/** 将存储记录转换为不含密钥内容的目录摘要。 */
function toSummary(record) {
    return {
        id: record.id,
        title: record.account ? maskAccount(record.account) : buildRecordTitle(record),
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
        vaultId: record.vaultId ?? DEFAULT_VAULT_ID,
        isPinned: Boolean(record.isPinned),
        hasSecret: Boolean(record.secret || record.content),
    };
}
/** 按账户、网址或标签推导稳定的记录标题。 */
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
/** 对列表标题中的账号进行长度控制和脱敏，保留少量可识别信息。 */
function maskAccount(account) {
    if (!account) {
        return '未命名密钥';
    }
    const fix_len = Math.floor(account.length * 0.3);
    const prefix = account.slice(0, Math.min(3, fix_len));
    const suffix = account.slice(account.length - Math.min(3, fix_len), account.length);
    const available = Math.max(4, account.length - prefix.length - suffix.length);
    // console.log(prefix,suffix,available)
    const stars = '*'.repeat(Math.min(8, available));
    return `${prefix}${stars}${suffix}`;
}
/** 清理标签空白并去重，保持用户输入顺序。 */
function uniqueTags(tags) {
    return Array.from(new Set(tags.map((tag) => tag.trim()).filter(Boolean)));
}
/** 按更新时间倒序复制排序，避免修改原始数组。 */
function sortStoredRecords(records) {
    return [...records].sort((left, right) => {
        if (Boolean(left.isPinned) !== Boolean(right.isPinned)) {
            return left.isPinned ? -1 : 1;
        }
        const leftTime = Date.parse(left.updateTime ?? left.createTime);
        const rightTime = Date.parse(right.updateTime ?? right.createTime);
        return rightTime - leftTime;
    });
}
/** 创建默认密码库，兼容首次启动和旧版本迁移。 */
function createDefaultVault(now) {
    return {
        id: DEFAULT_VAULT_ID,
        name: DEFAULT_VAULT_NAME,
        description: '旧版本密钥和未指定归属的记录会自动保存到这里。',
        icon: '🔐',
        createdAt: now,
        updatedAt: now,
        isDefault: true,
    };
}
/** 将用户编辑的密码库字段限制为可安全保存的结构。 */
function normalizeVault(raw) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string') {
        return null;
    }
    const now = new Date().toISOString();
    return {
        id: raw.id.trim() || DEFAULT_VAULT_ID,
        name: raw.name.trim() || DEFAULT_VAULT_NAME,
        description: typeof raw.description === 'string' ? raw.description.trim() : '',
        icon: typeof raw.icon === 'string' && raw.icon ? raw.icon : '🔐',
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
        isDefault: raw.id === DEFAULT_VAULT_ID || Boolean(raw.isDefault),
    };
}
/** 将默认密码库固定在列表顶部，其余库按最近修改时间排序。 */
function sortVaults(vaults) {
    return [...vaults].sort((left, right) => {
        if (left.isDefault !== right.isDefault) {
            return left.isDefault ? -1 : 1;
        }
        return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    });
}
/** 判断未知值是否为支持的导出加密算法。 */
function isVaultEncryptionAlgorithm(value) {
    return value === 'aes-256-gcm' ||
        value === 'chacha20-poly1305' ||
        value === 'aes-256-ctr-hmac-sha256' ||
        value === 'aes-256-cbc-hmac-sha256';
}
/** 判断未知值是否为支持的导出密钥派生方式。 */
function isVaultKeyDerivation(value) {
    return value === 'scrypt' || value === 'pbkdf2-sha512' || value === 'pbkdf2-sha512-high';
}
/** 使用 AES-GCM 加密配置中的短敏感字段。 */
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
/** 尝试解密配置中的短敏感字段，格式或认证失败时返回 null。 */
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
/** 生成旧密钥版本无法解密时展示给用户的诊断信息。 */
function buildSecretUnavailableMessage(secretKeyVersion, currentKeyVersion) {
    if (secretKeyVersion && currentKeyVersion && secretKeyVersion !== currentKeyVersion) {
        return `这条记录使用旧的本地密钥版本 ${secretKeyVersion} 加密，当前应用只持有版本 ${currentKeyVersion}。原密钥内容暂时无法解密，请从旧配置或备份恢复，或手动录入新的密钥后再保存。`;
    }
    return '这条记录的密钥内容暂时无法从本地解密。请从旧配置或备份恢复，或手动录入新的密钥后再保存。';
}
/** 将未知安全模式收敛到当前支持的模式集合。 */
function normalizeProtectionMode(mode) {
    if (mode === 'system' || mode === 'master' || mode === 'none') {
        return mode;
    }
    return 'system';
}
/** 使用 Electron safeStorage 包装本地密码库主密钥。 */
function wrapSystemKey(key) {
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        throw new Error('当前系统不支持安全存储，请先启用系统级安全存储能力');
    }
    return electron_1.safeStorage.encryptString(key.toString('base64')).toString('base64');
}
/** 从 Electron safeStorage 解包本地密码库主密钥。 */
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
/** 判断未知值是否为可读取属性的普通对象。 */
function isRecord(value) {
    return typeof value === 'object' && value !== null;
}
/** 将持久化内容规范化为可安全回放的助手会话。 */
function normalizeAssistantSession(raw) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.title !== 'string') {
        return null;
    }
    const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString();
    const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : createdAt;
    const messages = Array.isArray(raw.messages)
        ? raw.messages.map(normalizeAssistantMessage).filter((message) => message !== null)
        : [];
    return {
        id: raw.id,
        title: raw.title.trim() || '新会话',
        createdAt,
        updatedAt,
        messages,
        vaultId: typeof raw.vaultId === 'string' ? raw.vaultId : DEFAULT_VAULT_ID,
        isPinned: Boolean(raw.isPinned),
    };
}
/** 将单条助手消息过滤为不会破坏渲染器的最小消息结构。 */
function normalizeAssistantMessage(raw) {
    if (!isRecord(raw) || !['system', 'user', 'assistant', 'tool'].includes(raw.role) || typeof raw.content !== 'string') {
        return null;
    }
    const actions = Array.isArray(raw.actions)
        ? raw.actions.map(normalizeAssistantAction).filter((action) => action !== null)
        : [];
    const toolTrace = Array.isArray(raw.toolTrace)
        ? raw.toolTrace.map(normalizeAssistantToolTrace).filter((trace) => trace !== null)
        : [];
    return {
        role: raw.role,
        content: raw.content,
        ...(typeof raw.toolCallId === 'string' ? { toolCallId: raw.toolCallId } : {}),
        ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        ...(toolTrace.length > 0 ? { toolTrace } : {}),
        ...(isAssistantProvider(raw.provider) ? { provider: raw.provider } : {}),
        ...(typeof raw.model === 'string' ? { model: raw.model } : {}),
    };
}
/** 规范化助手消息中的跳转动作，确保恢复后的按钮仍然安全可用。 */
function normalizeAssistantAction(raw) {
    if (!isRecord(raw) || typeof raw.type !== 'string' || typeof raw.label !== 'string') {
        return null;
    }
    if (raw.type === 'open-record' && typeof raw.recordId === 'string') {
        return { type: 'open-record', recordId: raw.recordId, label: raw.label };
    }
    if (raw.type === 'filter-records' && isRecord(raw.query)) {
        return {
            type: 'filter-records',
            query: {
                ...(typeof raw.query.text === 'string' ? { text: raw.query.text } : {}),
                ...(Array.isArray(raw.query.tags) ? { tags: raw.query.tags.filter((tag) => typeof tag === 'string') } : {}),
                ...(typeof raw.query.limit === 'number' ? { limit: raw.query.limit } : {}),
                ...(typeof raw.query.vaultId === 'string' ? { vaultId: raw.query.vaultId } : {}),
            },
            label: raw.label,
        };
    }
    return null;
}
/** 规范化助手工具调用轨迹，保留恢复会话时的执行说明。 */
function normalizeAssistantToolTrace(raw) {
    if (!isRecord(raw) || typeof raw.tool !== 'string' || typeof raw.summary !== 'string') {
        return null;
    }
    return {
        tool: raw.tool,
        args: isRecord(raw.args) ? raw.args : {},
        summary: raw.summary,
    };
}
/** 判断持久化的 Provider 值是否属于当前支持范围。 */
function isAssistantProvider(value) {
    return value === 'auto' || value === 'cloud' || value === 'ollama';
}
/** 按最后更新时间倒序排列助手会话。 */
function compareAssistantSessions(left, right) {
    if (Boolean(left.isPinned) !== Boolean(right.isPinned)) {
        return left.isPinned ? -1 : 1;
    }
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
}
