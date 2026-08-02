import { contextBridge, ipcRenderer } from 'electron';
import { randomUUID } from 'node:crypto';
import { Notyf } from 'notyf';

/** 在渲染进程展示统一的成功、警告或错误提示。 */
function showNotyf(type: TipType, message: string): void {
  const notyf = new Notyf({
    duration: 1500,
    position: { x: 'center', y: 'top' },
    ripple: true,
  });

  if (type === 'success') {
    notyf.success(message);
    return;
  }

  if (type === 'error' || type === 'warn') {
    notyf.error(message);
    return;
  }

  notyf.error('未知消息类型！');
}

const electronAPI: ElectronAPI = {
  sendMessage: (message) => {
    ipcRenderer.send('message', message);
  },
  storeGet: (key) => ipcRenderer.invoke('store-get', key),
  storeSet: (key, value) => {
    ipcRenderer.send('store-set', key, value);
  },
  showStore: () => ipcRenderer.invoke('show-store'),
  showTip: (type, message) => showNotyf(type, message),
  getUUID: () => randomUUID(),
  addPwdRecord: (record) => ipcRenderer.invoke('add-pwd-record', record),
  modifyPwdRecord: (record) => ipcRenderer.invoke('modify-pwd-record', record),
  deletePwdRecord: (record) => ipcRenderer.invoke('delete-pwd-record', record),
  openListWindow: (dataList) => ipcRenderer.invoke('open-list-window', dataList),
  onInit: (cb) => {
    ipcRenderer.on('init-data', (_event, data) => cb(data));
  },
  openAddPasswordWindow: (data) => ipcRenderer.invoke('open-add-password-window', data),
  exportPasswords: (passwords) => ipcRenderer.invoke('export-passwords', passwords),
  importPasswords: () => ipcRenderer.invoke('import-passwords'),
  onInitAddPwdItem: (cb) => {
    ipcRenderer.on('init-data-add-pwd-item', (_event, data) => cb(data));
  },
  resetStore: () => ipcRenderer.invoke('reset-store'),
  showConfirm: (msg) => ipcRenderer.invoke('confirm-delete', msg),
  isDevEnvironment: () => ipcRenderer.invoke('is-dev-environment'),
  getVaultStatus: () => ipcRenderer.invoke('get-vault-status'),
  setupMasterPassword: (passphrase) => ipcRenderer.invoke('setup-master-password', passphrase),
  unlockVault: (passphrase) => ipcRenderer.invoke('unlock-vault', passphrase),
  lockVault: () => ipcRenderer.invoke('lock-vault'),
  getVaultSettings: () => ipcRenderer.invoke('get-vault-settings'),
  getSupportedVaultAlgorithms: () => ipcRenderer.invoke('get-supported-vault-algorithms'),
  getSupportedVaultKeyDerivations: () => ipcRenderer.invoke('get-supported-vault-key-derivations'),
  saveVaultSettings: (settings) => ipcRenderer.invoke('save-vault-settings', settings),
  chooseAutoBackupDirectory: () => ipcRenderer.invoke('choose-auto-backup-directory'),
  setAutoBackupPassword: (password) => ipcRenderer.invoke('set-auto-backup-password', password),
  listAutoBackups: (directory) => ipcRenderer.invoke('list-auto-backups', directory),
  restoreAutoBackup: (filePath, password) => ipcRenderer.invoke('restore-auto-backup', filePath, password),
  listVaultRecords: (query) => ipcRenderer.invoke('list-vault-records', query),
  listVaultTags: (vaultId) => ipcRenderer.invoke('list-vault-tags', vaultId),
  getVaultRecord: (id) => ipcRenderer.invoke('get-vault-record', id),
  saveVaultRecord: (record, vaultId) => ipcRenderer.invoke('save-vault-record', record, vaultId),
  deleteVaultRecordById: (id) => ipcRenderer.invoke('delete-vault-record-by-id', id),
  setVaultRecordPinned: (id, pinned) => ipcRenderer.invoke('set-vault-record-pinned', id, pinned),
  runAssistantChat: (request) => ipcRenderer.invoke('run-assistant-chat', request),
  exportVault: (options) => ipcRenderer.invoke('export-vault', options),
  importVault: (options) => ipcRenderer.invoke('import-vault', options),
  importBatchPasswords: () => ipcRenderer.invoke('import-batch-passwords'),
  importBatchText: (raw, vaultId) => ipcRenderer.invoke('import-batch-text', raw, vaultId),
  startAssistantChat: (request) => ipcRenderer.invoke('start-assistant-chat', request),
  listAssistantSessions: (vaultId) => ipcRenderer.invoke('list-assistant-sessions', vaultId),
  saveAssistantSession: (session) => ipcRenderer.invoke('save-assistant-session', session),
  deleteAssistantSession: (id) => ipcRenderer.invoke('delete-assistant-session', id),
  listVaults: () => ipcRenderer.invoke('list-vaults'),
  saveVault: (vault) => ipcRenderer.invoke('save-vault', vault),
  deleteVault: (id) => ipcRenderer.invoke('delete-vault', id),
  onAssistantStream: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, data: AssistantStreamEvent) => cb(data);
    ipcRenderer.on('assistant-stream', listener);
    return () => ipcRenderer.removeListener('assistant-stream', listener);
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
