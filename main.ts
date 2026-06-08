import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import Store from 'electron-store';
import { AssistantService } from './services/assistant-service';
import { VaultService } from './services/vault-service';
import type {
  AppSettings,
  AssistantChatRequest,
  ConfirmMessage,
  PasswordRecord,
  StoredAppState,
  StoredPasswordRecord,
  VaultQuery,
} from './types/models';

const store = new Store<StoredAppState>();
const vaultService = new VaultService(store);
const assistantService = new AssistantService(vaultService);

let mainWindow: BrowserWindow | null = null;
let currentDataList: PasswordRecord[] = [];

function createWindow(): void {
  vaultService.ensureReady();
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  mainWindow = new BrowserWindow({
    width: Math.min(1440, width),
    height: Math.min(920, height),
    minWidth: 1024,
    minHeight: 720,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
    },
  });

  mainWindow.loadFile('index.html');
  registerIPC();
}

function createListWindow(_data: PasswordRecord[] | null): void {
  const listWin = new BrowserWindow({
    width: 760,
    height: 860,
    parent: BrowserWindow.getFocusedWindow() ?? undefined,
    modal: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
      sandbox: false,
    },
  });

  listWin.loadFile('pwd-list.html');

  listWin.once('ready-to-show', () => {
    listWin.show();
  });
}

function createAddPasswordWindow(data: PasswordRecord | null): void {
  const addPwdWin = new BrowserWindow({
    width: 620,
    height: 820,
    parent: BrowserWindow.getFocusedWindow() ?? undefined,
    modal: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
      sandbox: false,
    },
  });

  addPwdWin.loadFile('add-pwd-item.html');

  addPwdWin.once('ready-to-show', () => {
    addPwdWin.show();
    addPwdWin.webContents.send('init-data-add-pwd-item', data);
  });
}

function registerIPC(): void {
  const isDev = !app.isPackaged;

  ipcMain.handle('is-dev-environment', () => isDev);

  ipcMain.handle('store-get', (_event, key: string) => store.get(key));

  ipcMain.on('store-set', (_event, key: string, value: unknown) => {
    store.set(key, value);
  });

  ipcMain.handle('show-store', () => {
    try {
      return vaultService.getVisibleStore();
    } catch {
      return {
        pwdRecords: [],
        appSettings: vaultService.getSettings(),
      };
    }
  });

  ipcMain.handle('add-pwd-record', (_event, record: PasswordRecord) => vaultService.addRecord(record));

  ipcMain.handle('modify-pwd-record', (_event, record: PasswordRecord) => vaultService.modifyRecord(record));

  ipcMain.handle('delete-pwd-record', (_event, record: PasswordRecord) => vaultService.deleteRecord(record));

  ipcMain.handle('open-list-window', (_event, data: PasswordRecord[] | null) => {
    currentDataList = Array.isArray(data) ? data : [];
    createListWindow(data ?? null);
  });

  ipcMain.handle('open-add-password-window', (_event, data: PasswordRecord | null) => {
    createAddPasswordWindow(data ?? null);
  });

  ipcMain.handle('get-current-dataList', () => currentDataList);

  ipcMain.handle('reset-store', () => {
    try {
      store.clear();
      vaultService.lock();
      return true;
    } catch (error) {
      console.error('Error clearing store:', error);
      return false;
    }
  });

  ipcMain.handle('confirm-delete', async (_event, msg: ConfirmMessage) => {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      buttons: ['取消', '确定'],
      defaultId: 1,
      cancelId: 0,
      title: msg.title ?? '确认操作',
      message: msg.message ?? '你确定要继续执行此操作吗？',
      detail: msg.detail ?? '此操作不可撤销。',
    });

    return response === 1;
  });

  ipcMain.handle('export-passwords', async () => {
    try {
      const { filePath, canceled } = await dialog.showSaveDialog({
        title: '导出密码',
        defaultPath: `pwd_export_${new Date().toISOString().slice(0, 10)}.json`,
        filters: [
          { name: 'JSON Files', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });

      if (canceled || !filePath) {
        return false;
      }

      const payload = {
        version: 2,
        exportedAt: new Date().toISOString(),
        records: store.get('pwdRecords', [] as StoredPasswordRecord[]),
      };

      await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8');
      return true;
    } catch (error) {
      console.error('导出密码失败:', error);
      return false;
    }
  });

  ipcMain.handle('import-passwords', async () => {
    try {
      const { filePaths, canceled } = await dialog.showOpenDialog({
        title: '导入密码',
        filters: [
          { name: 'JSON Files', extensions: ['json'] },
          { name: 'All Files', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });

      if (canceled || filePaths.length === 0) {
        return false;
      }

      const raw = await fs.readFile(filePaths[0], 'utf8');
      const imported = parseImportedRecords(raw);
      const current = new Map<string, StoredPasswordRecord>();

      vaultService.getStoredRecords().forEach((record) => {
        current.set(record.id, record);
      });

      imported.forEach((record) => {
        const exists = current.get(record.id);

        if (!exists) {
          current.set(record.id, record);
          return;
        }

        const nextTime = Date.parse(record.updateTime ?? record.createTime);
        const prevTime = Date.parse(exists.updateTime ?? exists.createTime);
        if (nextTime >= prevTime) {
          current.set(record.id, record);
        }
      });

      vaultService.replaceRecords(Array.from(current.values()));
      return true;
    } catch (error) {
      console.error('导入密码失败:', error);
      return false;
    }
  });

  ipcMain.handle('get-vault-status', () => vaultService.getStatus());
  ipcMain.handle('setup-master-password', (_event, passphrase: string) => vaultService.setupMasterPassword(passphrase));
  ipcMain.handle('unlock-vault', (_event, passphrase: string) => vaultService.unlock(passphrase));
  ipcMain.handle('lock-vault', () => vaultService.lock());
  ipcMain.handle('get-vault-settings', () => vaultService.getSettings());
  ipcMain.handle('save-vault-settings', (_event, settings: AppSettings) => vaultService.saveSettings(settings));
  ipcMain.handle('list-vault-records', (_event, query?: VaultQuery) => vaultService.listRecordSummaries(query));
  ipcMain.handle('get-vault-record', (_event, id: string) => vaultService.getRecordById(id));
  ipcMain.handle('save-vault-record', (_event, record: PasswordRecord) => vaultService.saveRecord(record));
  ipcMain.handle('delete-vault-record-by-id', (_event, id: string) => vaultService.deleteRecordById(id));
  ipcMain.handle('run-assistant-chat', (_event, request: AssistantChatRequest) => assistantService.runChat(request));
}

function parseImportedRecords(raw: string): StoredPasswordRecord[] {
  const parsed = JSON.parse(raw) as unknown;
  if (Array.isArray(parsed)) {
    return parsed.map(normalizeImportedRecord).filter((record): record is StoredPasswordRecord => record !== null);
  }

  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    Array.isArray((parsed as { records?: unknown[] }).records)
  ) {
    return (parsed as { records: unknown[] }).records
      .map(normalizeImportedRecord)
      .filter((record): record is StoredPasswordRecord => record !== null);
  }

  throw new Error('导入文件格式不正确');
}

function normalizeImportedRecord(raw: unknown): StoredPasswordRecord | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }

  const record = raw as Record<string, any>;
  if (typeof record.id !== 'string' || typeof record.createTime !== 'string') {
    return null;
  }

  return {
    id: record.id,
    createTime: record.createTime,
    isModify: Boolean(record.isModify),
    updateTime: typeof record.updateTime === 'string' ? record.updateTime : null,
    account: typeof record.account === 'string' ? record.account : '',
    description: typeof record.description === 'string' ? record.description : '',
    url: typeof record.url === 'string' ? record.url : '',
    rules: Array.isArray(record.rules) ? record.rules : ['custom'],
    length: {
      minLength: record.length?.minLength ?? 0,
      maxLength: record.length?.maxLength ?? 0,
    },
    tags: Array.isArray(record.tags) ? record.tags.map((tag) => String(tag)) : [],
    userName: typeof record.userName === 'string' ? record.userName : 'default',
    content: typeof record.content === 'string' ? record.content : undefined,
    secret:
      typeof record.secret === 'object' && record.secret !== null
        ? {
            algorithm: 'aes-256-gcm',
            iv: String(record.secret.iv ?? ''),
            authTag: String(record.secret.authTag ?? ''),
            ciphertext: String(record.secret.ciphertext ?? ''),
            keyVersion: Number(record.secret.keyVersion ?? 0),
          }
        : undefined,
  };
}

app.whenReady().then(createWindow);
