import { app, BrowserWindow, dialog, ipcMain, Menu, screen } from 'electron';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Store from 'electron-store';
import { AssistantService } from './services/assistant-service';
import { VaultService } from './services/vault-service';
import type {
  AppSettings,
  AssistantChatRequest,
  AssistantSession,
  ConfirmMessage,
  PasswordRecord,
  StoredAppState,
  StoredPasswordRecord,
  AutoBackupFile,
  VaultExportOptions,
  VaultImportOptions,
  VaultQuery,
  PasswordVault,
} from './types/models';

const store = new Store<StoredAppState>();
const vaultService = new VaultService(store);
const assistantService = new AssistantService(vaultService);

let mainWindow: BrowserWindow | null = null;
let currentDataList: PasswordRecord[] = [];
const APP_ICON_PATH = path.join(__dirname, 'assets', 'icon', 'pwd_note.ico');
const AUTOMATIC_BACKUP_PREFIX = 'pwd_note_auto_backup_';
let automaticBackupTimer: NodeJS.Timeout | null = null;
let automaticBackupRunning = false;

/** 鎸夊綋鍓嶉厤缃惎鍋滃畾鏃惰嚜鍔ㄥ浠借鏃跺櫒銆?*/
function restartAutomaticBackupTimer(): void {
  if (automaticBackupTimer) {
    clearInterval(automaticBackupTimer);
    automaticBackupTimer = null;
  }

  const { enabled, directory, intervalMinutes } = vaultService.getSettings().autoBackup;
  if (!enabled || !directory || !path.isAbsolute(directory)) {
    return;
  }

  automaticBackupTimer = setInterval(() => {
    void runAutomaticBackup();
  }, intervalMinutes * 60 * 1000);
}

/** 灏嗗綋鍓嶅瘑鐮佸簱鍐欏叆閰嶇疆鐨勬渶鏂拌嚜鍔ㄥ浠芥枃浠躲€?*/
async function runAutomaticBackup(): Promise<boolean> {
  if (automaticBackupRunning) {
    return false;
  }

  const { enabled, directory, retentionCount } = vaultService.getSettings().autoBackup;
  if (!enabled || !directory || !path.isAbsolute(directory)) {
    return false;
  }

  automaticBackupRunning = true;
  try {
    await fs.mkdir(directory, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = path.join(directory, `${AUTOMATIC_BACKUP_PREFIX}${timestamp}.pwdbackup`);
    const temporaryPath = `${filePath}.tmp`;
    await fs.writeFile(temporaryPath, await vaultService.createAutomaticBackup(), 'utf8');
    await fs.rename(temporaryPath, filePath);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const backups = entries
      .filter((entry) => entry.isFile() && entry.name.startsWith(AUTOMATIC_BACKUP_PREFIX) && entry.name.endsWith('.pwdbackup'))
      .map((entry) => entry.name)
      .sort()
      .reverse();
    await Promise.all(backups.slice(retentionCount).map((name) => fs.rm(path.join(directory, name), { force: true })));
    logEvent(`automatic backup completed: ${filePath}`);
    return true;
  } catch (error) {
    logEvent('automatic backup failed', error);
    return false;
  } finally {
    automaticBackupRunning = false;
  }
}

/** 列出自动备份目录中的可恢复快照，按创建时间倒序排列。 */
async function listAutomaticBackups(directory: string): Promise<AutoBackupFile[]> {
  if (!directory || !path.isAbsolute(directory)) {
    return [];
  }

  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const files = await Promise.all(entries
      .filter((entry) => entry.isFile() && entry.name.startsWith(AUTOMATIC_BACKUP_PREFIX) && entry.name.endsWith('.pwdbackup'))
      .map(async (entry) => {
        const filePath = path.join(directory, entry.name);
        const stats = await fs.stat(filePath);
        return {
          name: entry.name,
          path: filePath,
          createdAt: stats.birthtime.toISOString(),
          size: stats.size,
        } satisfies AutoBackupFile;
      }));
    return files.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  } catch (error) {
    logEvent('list automatic backups failed', error);
    return [];
  }
}

/** 创建主工作区窗口并初始化密码库。 */
function createWindow(): void {
  vaultService.ensureReady();
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  mainWindow = new BrowserWindow({
    title: 'Pwd-Note Agent',
    icon: APP_ICON_PATH,
    width: Math.min(1440, width),
    height: Math.min(920, height),
    minWidth: 1024,
    minHeight: 720,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: true,
    },
  });

  /** 绑定开发者工具快捷键，保留 F12 和 Ctrl+Shift+I 方便调试。 */
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const isToggleDevTools = input.type === 'keyDown'
      && (input.key === 'F12' || (input.control && input.shift && input.key.toUpperCase() === 'I'));
    if (!isToggleDevTools) {
      return;
    }

    event.preventDefault();
    mainWindow?.webContents.toggleDevTools();
  });

  mainWindow.loadFile('index.html');
  registerIPC();
  restartAutomaticBackupTimer();
  void runAutomaticBackup();
}

/** 创建兼容旧版目录窗口。 */
function createListWindow(_data: PasswordRecord[] | null): void {
  const listWin = new BrowserWindow({
    title: '密钥目录',
    icon: APP_ICON_PATH,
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

/** 创建兼容旧版记录编辑窗口。 */
function createAddPasswordWindow(data: PasswordRecord | null): void {
  const addPwdWin = new BrowserWindow({
    title: '编辑密钥',
    icon: APP_ICON_PATH,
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

/** 注册渲染进程所需的 IPC 读写、导入导出和助手通道。 */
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
      logEvent('store reset failed', error);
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
      logEvent(`legacy export completed: ${filePath}`);
      return true;
    } catch (error) {
      logEvent('legacy export failed', error);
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
      const plainRecords = imported
        .filter((record): record is StoredPasswordRecord & { content: string } => typeof record.content === 'string')
        .map((record) => {
          const { secret: _secret, ...plainRecord } = record;
          return plainRecord as PasswordRecord;
        });
      const encryptedRecords = imported.filter((record) => typeof record.content !== 'string' && Boolean(record.secret));

      vaultService.mergeDecryptedRecords(plainRecords);
      mergeStoredRecords(encryptedRecords);
      logEvent(`legacy import completed: ${imported.length} records`);
      return true;
    } catch (error) {
      logEvent('legacy import failed', error);
      return false;
    }
  });

  ipcMain.handle('get-vault-status', () => vaultService.getStatus());
  ipcMain.handle('setup-master-password', (_event, passphrase: string) => vaultService.setupMasterPassword(passphrase));
  ipcMain.handle('unlock-vault', (_event, passphrase: string) => vaultService.unlock(passphrase));
  ipcMain.handle('lock-vault', () => vaultService.lock());
  ipcMain.handle('get-vault-settings', () => vaultService.getSettings());
  ipcMain.handle('get-supported-vault-algorithms', () => vaultService.getSupportedVaultAlgorithms());
  ipcMain.handle('get-supported-vault-key-derivations', () => vaultService.getSupportedVaultKeyDerivations());
  ipcMain.handle('save-vault-settings', (_event, settings: AppSettings) => {
    const saved = vaultService.saveSettings(settings);
    restartAutomaticBackupTimer();
    if (saved.autoBackup.enabled) {
      void runAutomaticBackup();
    }
    return saved;
  });
  ipcMain.handle('choose-auto-backup-directory', async () => {
    const { filePaths, canceled } = await dialog.showOpenDialog({
      title: '选择自动导出文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });

    return canceled || filePaths.length === 0 ? null : filePaths[0];
  });
  ipcMain.handle('set-auto-backup-password', (_event, password: string) => vaultService.setAutoBackupPassword(password));
  ipcMain.handle('list-auto-backups', (_event, directory?: string) => listAutomaticBackups(directory ?? vaultService.getSettings().autoBackup.directory));
  ipcMain.handle('restore-auto-backup', async (_event, filePath: string, password: string) => {
    const result = await vaultService.restoreAutomaticBackup(await fs.readFile(filePath, 'utf8'), password);
    logEvent(`automatic backup restored: ${filePath}`);
    return result;
  });
  ipcMain.handle('list-vault-records', (_event, query?: VaultQuery) => vaultService.listRecordSummaries(query));
  ipcMain.handle('list-vault-tags', (_event, vaultId?: string) => vaultService.listVaultTags(vaultId));
  ipcMain.handle('get-vault-record', (_event, id: string) => vaultService.getRecordById(id));
  ipcMain.handle('save-vault-record', (_event, record: PasswordRecord, vaultId?: string) => {
    const targetVaultId = typeof vaultId === 'string' && vaultId.trim() ? vaultId : record.vaultId;
    // console.info('[Pwd-Note] write into pwd record', { recordId: record.id, vaultId: targetVaultId ?? 'default' });
    return vaultService.saveRecord({ ...record, vaultId: targetVaultId });
  });
  ipcMain.handle('delete-vault-record-by-id', (_event, id: string) => vaultService.deleteRecordById(id));
  ipcMain.handle('set-vault-record-pinned', (_event, id: string, pinned: boolean) => vaultService.setVaultRecordPinned(id, pinned));
  ipcMain.handle('run-assistant-chat', (_event, request: AssistantChatRequest) => assistantService.runChat(request));
  ipcMain.handle('list-assistant-sessions', (_event, vaultId?: string) => vaultService.getAssistantSessions(vaultId));
  ipcMain.handle('save-assistant-session', (_event, session: AssistantSession) => vaultService.saveAssistantSession(session));
  ipcMain.handle('delete-assistant-session', (_event, id: string) => vaultService.deleteAssistantSession(id));
  ipcMain.handle('list-vaults', () => vaultService.listVaults());
  ipcMain.handle('save-vault', (_event, vault: PasswordVault) => vaultService.saveVault(vault));
  ipcMain.handle('delete-vault', (_event, id: string) => vaultService.deleteVault(id));

  ipcMain.handle('export-vault', async (_event, options: VaultExportOptions) => {
    try {
      const { filePath, canceled } = await dialog.showSaveDialog({
        title: '导出加密密码库',
        defaultPath: `pwd_note_vault_${new Date().toISOString().slice(0, 10)}.pwdvault`,
        filters: [{ name: 'Pwd Note 加密库', extensions: ['pwdvault'] }],
      });
      if (canceled || !filePath) {
        return false;
      }

      await fs.writeFile(
        filePath,
        await vaultService.createEncryptedExport(options.password, options.algorithm, options.keyDerivation, options.vaultIds),
        'utf8',
      );
      logEvent(`encrypted export completed: ${filePath}`);
      return true;
    } catch (error) {
      logEvent('encrypted export failed', error);
      return false;
    }
  });

  ipcMain.handle('import-vault', async (_event, options: VaultImportOptions) => {
    try {
      const { filePaths, canceled } = await dialog.showOpenDialog({
        title: '导入加密密码库',
        filters: [{ name: 'Pwd Note 加密库', extensions: ['pwdvault', 'json'] }],
        properties: ['openFile'],
      });
      if (canceled || filePaths.length === 0) {
        return null;
      }

      const imported = await vaultService.decryptEncryptedExport(await fs.readFile(filePaths[0], 'utf8'), options.password);
      const result = vaultService.importEncryptedSnapshot(imported, options.conflictStrategy);
      logEvent(`encrypted import completed: ${result.recordsImported} imported, ${result.recordsOverwritten} overwritten, ${result.recordsSkipped} skipped`);
      return result;
    } catch (error) {
      logEvent('encrypted import failed', error);
      throw error;
    }
  });

  ipcMain.handle('import-batch-passwords', async () => {
    try {
      const { filePaths, canceled } = await dialog.showOpenDialog({
        title: '批量导入密钥文本',
        filters: [{ name: 'Pwd Note 批量文本', extensions: ['txt', 'pwdtxt'] }],
        properties: ['openFile'],
      });
      if (canceled || filePaths.length === 0) {
        return { imported: 0, skipped: 0 };
      }

      const result = vaultService.importBatchText(await fs.readFile(filePaths[0], 'utf8'));
      logEvent(`batch text import completed: ${result.imported} imported, ${result.skipped} skipped`);
      return result;
    } catch (error) {
      logEvent('batch text import failed', error);
      throw error;
    }
  });

  ipcMain.handle('import-batch-text', (_event, raw: string, vaultId?: string) => {
    try {
      const result = vaultService.importBatchText(raw, vaultId);
      logEvent(`batch text dialog import completed: ${result.imported} imported, ${result.skipped} skipped`);
      return result;
    } catch (error) {
      logEvent('batch text dialog import failed', error);
      throw error;
    }
  });

  ipcMain.handle('start-assistant-chat', (event, request: AssistantChatRequest) => {
    const requestId = randomUUID();
    void assistantService.runChatStream(request, (streamEvent) => {
      if (streamEvent.type === 'done' && streamEvent.response) {
        logEvent(`assistant stream completed: provider=${streamEvent.response.provider}, model=${streamEvent.response.model}`);
      }
      event.sender.send('assistant-stream', { ...streamEvent, requestId });
    }).catch((error) => {
      event.sender.send('assistant-stream', {
        requestId,
        type: 'error',
        error: error instanceof Error ? error.message : '助手调用失败',
      });
    });
    return { requestId };
  });
}

/**
 * 按更新时间将一批导入记录合并到当前密码库。
 * imported: 已通过加密文件校验的记录数组。
 * 返回值: 无；合并结果直接写回 VaultService。
 */
function mergeStoredRecords(imported: StoredPasswordRecord[]): void {
  const current = new Map<string, StoredPasswordRecord>();
  vaultService.getStoredRecords().forEach((record) => current.set(record.id, record));
  imported.forEach((record) => {
    const previous = current.get(record.id);
    if (!previous || Date.parse(record.updateTime ?? record.createTime) >= Date.parse(previous.updateTime ?? previous.createTime)) {
      current.set(record.id, record);
    }
  });
  vaultService.replaceRecords(Array.from(current.values()));
}

/**
 * 将关键主进程事件写入用户数据目录，便于定位导入、导出和助手问题。
 * message: 不包含密钥或 API Key 的事件摘要。
 * error: 可选异常，仅记录错误消息和堆栈。
 * 返回值: 无；日志写入失败时回退到 stderr。
 */
function logEvent(message: string, error?: unknown): void {
  const detail = error instanceof Error ? `\n${error.stack ?? error.message}` : '';
  const line = `[${new Date().toISOString()}] ${message}${detail}\n`;
  void fs.appendFile(path.join(app.getPath('userData'), 'pwd-note.log'), line, 'utf8').catch(() => {
    console.error(line);
  });
}

/** 解析旧版 JSON 导入文件并筛选可识别记录。 */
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

/** 将旧版导入对象规范化为存储模型。 */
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

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow();
});
