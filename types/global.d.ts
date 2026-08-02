declare global {
  type PasswordRule = import('./models').PasswordRule;
  type PasswordLength = import('./models').PasswordLength;
  type SecretMaterialStatus = import('./models').SecretMaterialStatus;
  type PasswordRecord = import('./models').PasswordRecord;
  type StoredPasswordRecord = import('./models').StoredPasswordRecord;
  type PasswordStoreData = import('./models').PasswordStoreData;
  type ConfirmMessage = import('./models').ConfirmMessage;
  type VaultStatus = import('./models').VaultStatus;
  type VaultRecordSummary = import('./models').VaultRecordSummary;
  type VaultQuery = import('./models').VaultQuery;
  type AppSettings = import('./models').AppSettings;
  type AutoBackupSettings = import('./models').AutoBackupSettings;
  type AssistantChatMessage = import('./models').AssistantChatMessage;
  type AssistantSessionMessage = import('./models').AssistantSessionMessage;
  type AssistantSession = import('./models').AssistantSession;
  type AssistantChatRequest = import('./models').AssistantChatRequest;
  type AssistantChatResponse = import('./models').AssistantChatResponse;
  type AssistantAction = import('./models').AssistantAction;
  type AssistantToolTrace = import('./models').AssistantToolTrace;
  type AssistantProviderKind = import('./models').AssistantProviderKind;
  type AssistantStreamEvent = import('./models').AssistantStreamEvent;
  type BatchImportResult = import('./models').BatchImportResult;
  type VaultExportOptions = import('./models').VaultExportOptions;
  type VaultImportOptions = import('./models').VaultImportOptions;
  type VaultImportConflictStrategy = import('./models').VaultImportConflictStrategy;
  type VaultImportResult = import('./models').VaultImportResult;
  type VaultEncryptionAlgorithm = import('./models').VaultEncryptionAlgorithm;
  type VaultKeyDerivation = import('./models').VaultKeyDerivation;
  type AutoBackupFile = import('./models').AutoBackupFile;
  type AutoBackupRestoreResult = import('./models').AutoBackupRestoreResult;
  type PasswordVault = import('./models').PasswordVault;
  type TipType = 'success' | 'error' | 'warn';

  interface ElectronAPI {
    sendMessage: (message: string) => void;
    storeGet: <T = unknown>(key: string) => Promise<T | undefined>;
    storeSet: (key: string, value: unknown) => void;
    showStore: () => Promise<PasswordStoreData>;
    showTip: (type: TipType, message: string) => void;
    getUUID: () => string;
    addPwdRecord: (record: PasswordRecord) => Promise<boolean>;
    modifyPwdRecord: (record: PasswordRecord) => Promise<boolean>;
    deletePwdRecord: (record: PasswordRecord) => Promise<boolean>;
    openListWindow: (dataList: PasswordRecord[] | null) => Promise<void>;
    onInit: (cb: (data: unknown) => void) => void;
    openAddPasswordWindow: (data: PasswordRecord | null) => Promise<void>;
    exportPasswords: (passwords: PasswordRecord[]) => Promise<boolean>;
    importPasswords: () => Promise<boolean>;
    onInitAddPwdItem: (cb: (data: PasswordRecord | null) => void) => void;
    resetStore: () => Promise<boolean>;
    showConfirm: (msg: ConfirmMessage) => Promise<boolean>;
    isDevEnvironment: () => Promise<boolean>;
    getVaultStatus: () => Promise<VaultStatus>;
    setupMasterPassword: (passphrase: string) => Promise<boolean>;
    unlockVault: (passphrase: string) => Promise<boolean>;
    lockVault: () => Promise<boolean>;
    getVaultSettings: () => Promise<AppSettings>;
    getSupportedVaultAlgorithms: () => Promise<VaultEncryptionAlgorithm[]>;
    getSupportedVaultKeyDerivations: () => Promise<VaultKeyDerivation[]>;
    saveVaultSettings: (settings: AppSettings) => Promise<AppSettings>;
    chooseAutoBackupDirectory: () => Promise<string | null>;
    setAutoBackupPassword: (password: string) => Promise<boolean>;
    listAutoBackups: (directory?: string) => Promise<AutoBackupFile[]>;
    restoreAutoBackup: (filePath: string, password: string) => Promise<AutoBackupRestoreResult>;
    listVaultRecords: (query?: VaultQuery) => Promise<VaultRecordSummary[]>;
    listVaultTags: (vaultId?: string) => Promise<string[]>;
    getVaultRecord: (id: string) => Promise<PasswordRecord | null>;
    saveVaultRecord: (record: PasswordRecord, vaultId?: string) => Promise<PasswordRecord>;
    deleteVaultRecordById: (id: string) => Promise<boolean>;
    setVaultRecordPinned: (id: string, pinned: boolean) => Promise<boolean>;
    runAssistantChat: (request: AssistantChatRequest) => Promise<AssistantChatResponse>;
    exportVault: (options: VaultExportOptions) => Promise<boolean>;
    importVault: (options: VaultImportOptions) => Promise<VaultImportResult | null>;
    importBatchPasswords: () => Promise<BatchImportResult>;
    importBatchText: (raw: string, vaultId?: string) => Promise<BatchImportResult>;
    startAssistantChat: (request: AssistantChatRequest) => Promise<{ requestId: string }>;
    onAssistantStream: (cb: (event: AssistantStreamEvent) => void) => () => void;
    listAssistantSessions: (vaultId?: string) => Promise<AssistantSession[]>;
    saveAssistantSession: (session: AssistantSession) => Promise<AssistantSession>;
    deleteAssistantSession: (id: string) => Promise<boolean>;
    listVaults: () => Promise<PasswordVault[]>;
    saveVault: (vault: PasswordVault) => Promise<PasswordVault>;
    deleteVault: (id: string) => Promise<boolean>;
  }

  interface Window {
    electronAPI: ElectronAPI;
  }
}

export {};
