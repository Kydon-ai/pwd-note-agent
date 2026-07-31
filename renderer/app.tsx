import { startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent, type ChangeEventHandler, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

type UrlProtocol = 'https://' | 'http://';
type GeneratedRule = 'uppercaseChars' | 'lowercaseChars' | 'numberChars' | 'symbolChars';
const DEFAULT_BATCH_GENERATE_COUNT = 10;

interface RecordDraft {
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

interface GeneratorOptions {
  minLength: number;
  maxLength: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
}

interface UiChatMessage extends AssistantChatMessage {
  id: string;
  actions?: AssistantAction[];
  toolTrace?: AssistantToolTrace[];
  provider?: AssistantProviderKind;
  model?: string;
}

interface ConfirmDialogState extends ConfirmMessage {
  resolve: (confirmed: boolean) => void;
}

interface RenameDialogState {
  kind: 'record' | 'session';
  id: string;
  value: string;
}

interface VaultEditorDraft extends PasswordVault { }

const BUILT_IN_VAULT_ICONS = ['🔐', '🗝️', '💼', '🏠', '🛡️', '☁️', '💳', '🧪'];

const ASSISTANT_GREETING = '可以直接问我密码库里的记录，我会先理解目录和标签，再给出可执行的建议。';
const BATCH_IMPORT_TEMPLATE = `PWD-NOTE-BATCH/1
---
account: GitLab
content: your-password
description: 生产环境 GitLab
url: https://gitlab.example.com
tags: 工作, GitLab
username: admin
---
account: Gmail
content: another-secret
tags: 邮箱`;

/** 创建一条新的助手欢迎消息，避免不同会话共享同一个消息对象。 */
function createAssistantGreeting(): UiChatMessage {
  return {
    id: window.electronAPI.getUUID(),
    role: 'assistant',
    content: ASSISTANT_GREETING,
  };
}

/** 将持久化消息转换为当前界面需要的消息对象。 */
function sessionMessagesToUi(messages: AssistantSessionMessage[]): UiChatMessage[] {
  return messages.map((message) => ({
    ...message,
    id: window.electronAPI.getUUID(),
  }));
}

/** 将文本写入系统剪贴板，并为 Electron 环境保留兼容性降级方案。 */
async function copyTextToClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) {
    throw new Error('浏览器拒绝了剪贴板写入');
  }
}

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Missing root element');
}

createRoot(rootElement).render(<App />);

/** 主工作区组件：协调密码目录、记录编辑器、设置弹窗与 AI 助手状态。 */
function App() {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [showBatchImportModal, setShowBatchImportModal] = useState(false);
  const [showVaultManager, setShowVaultManager] = useState(false);
  const [batchImportText, setBatchImportText] = useState('');
  const [openActionMenuKey, setOpenActionMenuKey] = useState<string | null>(null);
  const [openActionMenuPosition, setOpenActionMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const [renameDialog, setRenameDialog] = useState<RenameDialogState | null>(null);
  const [vaults, setVaults] = useState<PasswordVault[]>([]);
  const [activeVaultId, setActiveVaultId] = useState('default');
  const [vaultSearchInput, setVaultSearchInput] = useState('');
  const [vaultEditorDraft, setVaultEditorDraft] = useState<VaultEditorDraft | null>(null);
  const [isSecretVisible, setIsSecretVisible] = useState(false);
  const [isAssistantOpen, setIsAssistantOpen] = useState(false);
  const [recordSummaries, setRecordSummaries] = useState<VaultRecordSummary[]>([]);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecordDraft>(() => createEmptyDraft());
  const [generatorOptions, setGeneratorOptions] = useState<GeneratorOptions>({
    minLength: 8,
    maxLength: 16,
    uppercase: true,
    lowercase: true,
    numbers: true,
    symbols: true,
  });
  const [searchInput, setSearchInput] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const [vaultAlgorithm, setVaultAlgorithm] = useState<VaultEncryptionAlgorithm>('aes-256-gcm');
  const [supportedVaultAlgorithms, setSupportedVaultAlgorithms] = useState<VaultEncryptionAlgorithm[]>(['aes-256-gcm']);
  const [vaultKeyDerivation, setVaultKeyDerivation] = useState<VaultKeyDerivation>('scrypt');
  const [supportedVaultKeyDerivations, setSupportedVaultKeyDerivations] = useState<VaultKeyDerivation[]>(['scrypt']);
  const [exportVaultIds, setExportVaultIds] = useState<string[]>(['default']);
  const [transferPassword, setTransferPassword] = useState('');
  const [isTransferPasswordVisible, setIsTransferPasswordVisible] = useState(false);
  const [vaultImportConflictStrategy, setVaultImportConflictStrategy] = useState<VaultImportConflictStrategy>('duplicate');
  const [autoBackupPassword, setAutoBackupPassword] = useState('');
  const [isAutoBackupPasswordVisible, setIsAutoBackupPasswordVisible] = useState(false);
  const [autoBackupFiles, setAutoBackupFiles] = useState<AutoBackupFile[]>([]);
  const [selectedAutoBackupPath, setSelectedAutoBackupPath] = useState('');
  const [isVaultDirectoryVisible, setIsVaultDirectoryVisible] = useState(true);
  const [assistantSessions, setAssistantSessions] = useState<AssistantSession[]>([]);
  const [currentAssistantSessionId, setCurrentAssistantSessionId] = useState<string | null>(null);
  const [assistantView, setAssistantView] = useState<'chat' | 'history'>('chat');
  const [chatMessages, setChatMessages] = useState<UiChatMessage[]>([
    {
      id: window.electronAPI.getUUID(),
      role: 'assistant',
      content: '可以直接问我“帮我找出所有工作相关的密钥”或者“打开 GitHub 的记录让我编辑”。',
    },
  ]);

  const deferredSearchInput = useDeferredValue(searchInput);
  const listRequestIdRef = useRef(0);
  const recordRequestIdRef = useRef(0);
  const streamRequestIdRef = useRef<string | null>(null);
  const streamingMessageIdRef = useRef<string | null>(null);
  const activeVaultIdRef = useRef('default');
  const sidebarRef = useRef<HTMLElement | null>(null);
  const assistantSessionsRef = useRef<AssistantSession[]>([]);
  const currentAssistantSessionIdRef = useRef<string | null>(null);
  const selectedSummary = useMemo(
    () => recordSummaries.find((record) => record.id === selectedRecordId) ?? null,
    [recordSummaries, selectedRecordId],
  );
  const isUnlocked = status?.unlocked ?? false;
  const hasUnavailableSecret = draft.secretStatus === 'unavailable';
  const activeVault = useMemo(
    () => vaults.find((vault) => vault.id === activeVaultId) ?? vaults[0] ?? null,
    [activeVaultId, vaults],
  );
  const filteredVaults = useMemo(() => {
    const query = vaultSearchInput.trim().toLowerCase();
    if (!query) {
      return vaults;
    }
    return vaults.filter((vault) => `${vault.name} ${vault.description}`.toLowerCase().includes(query));
  }, [vaultSearchInput, vaults]);

  /** 当用户点击菜单外部时关闭记录操作菜单。 */
  useEffect(() => {
    if (!openActionMenuKey) {
      return;
    }

    const closeMenu = () => {
      setOpenActionMenuKey(null);
      setOpenActionMenuPosition(null);
    };
    document.addEventListener('click', closeMenu);
    return () => document.removeEventListener('click', closeMenu);
  }, [openActionMenuKey]);

  /** 以更多按钮为锚点打开操作菜单，优先向右展开并避免遮挡按钮。 */
  function handleToggleActionMenu(event: MouseEvent<HTMLButtonElement>, menuKey: string): void {
    event.stopPropagation();
    if (openActionMenuKey === menuKey) {
      setOpenActionMenuKey(null);
      setOpenActionMenuPosition(null);
      return;
    }

    const buttonRect = event.currentTarget.getBoundingClientRect();
    const menuWidth = 140;
    const menuHeight = 132;
    const viewportGap = 8;
    const hasRoomOnRight = window.innerWidth - buttonRect.right - viewportGap >= menuWidth;
    const left = hasRoomOnRight
      ? buttonRect.right + viewportGap
      : Math.max(viewportGap, buttonRect.left - menuWidth - viewportGap);
    const top = Math.min(
      Math.max(viewportGap, buttonRect.top),
      Math.max(viewportGap, window.innerHeight - menuHeight - viewportGap),
    );

    setOpenActionMenuPosition({ top, left });
    setOpenActionMenuKey(menuKey);
  }

  /** 保存助手会话，使用 ref 读取最新数据以避免流式订阅捕获旧闭包。 */
  const persistAssistantSession = useCallback(async (sessionId: string, messages: UiChatMessage[], titleHint: string): Promise<void> => {
    const previous = assistantSessionsRef.current.find((session) => session.id === sessionId);
    const now = new Date().toISOString();
    const session: AssistantSession = {
      id: sessionId,
      title: previous?.title && previous.title !== '新会话'
        ? previous.title
        : titleHint.trim().slice(0, 32) || '新会话',
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      vaultId: activeVaultId,
      isPinned: previous?.isPinned,
      messages: messages.map(({ role, content, toolCallId, name, actions, toolTrace, provider, model }) => ({
        role,
        content,
        ...(toolCallId ? { toolCallId } : {}),
        ...(name ? { name } : {}),
        ...(actions ? { actions } : {}),
        ...(toolTrace ? { toolTrace } : {}),
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
      })),
    };
    const saved = await window.electronAPI.saveAssistantSession(session);
    assistantSessionsRef.current = [saved, ...assistantSessionsRef.current.filter((item) => item.id !== saved.id)]
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
    setAssistantSessions(assistantSessionsRef.current);
  }, [activeVaultId]);

  /** 从主进程刷新密码库锁定与 Provider 状态。 */
  const refreshStatus = useCallback(async () => {
    const nextStatus = await window.electronAPI.getVaultStatus();
    setStatus(nextStatus);
    return nextStatus;
  }, []);

  /** 从主进程读取配置并同步编辑草稿。 */
  const refreshSettings = useCallback(async () => {
    const nextSettings = await window.electronAPI.getVaultSettings();
    setSettings(nextSettings);
    setSettingsDraft(nextSettings);
    return nextSettings;
  }, []);

  /** 按当前搜索词刷新目录，并维持合理的选中记录。 */
  const refreshRecords = useCallback(async (queryText: string) => {
    if (!isUnlocked) {
      setRecordSummaries((current) => (current.length === 0 ? current : []));
      return [];
    }

    const records = await window.electronAPI.listVaultRecords({
      text: queryText,
      limit: 200,
      vaultId: activeVaultId,
    });
    setRecordSummaries(records);
    startTransition(() => {
      setSelectedRecordId((current) => {
        if (current && records.some((record) => record.id === current)) {
          return current;
        }

        return records[0]?.id ?? null;
      });
    });
    return records;
  }, [activeVaultId, isUnlocked]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [nextStatus, nextSettings, nextVaults] = await Promise.all([
        window.electronAPI.getVaultStatus(),
        window.electronAPI.getVaultSettings(),
        window.electronAPI.listVaults(),
      ]);

      if (cancelled) {
        return;
      }

      setStatus(nextStatus);
      setSettings(nextSettings);
      setSettingsDraft(nextSettings);
      setVaults(nextVaults);
      setActiveVaultId((current) => {
        const nextVaultId = nextVaults.some((vault) => vault.id === current) ? current : nextVaults[0]?.id ?? 'default';
        activeVaultIdRef.current = nextVaultId;
        return nextVaultId;
      });
      setExportVaultIds((current) => current.filter((id) => nextVaults.some((vault) => vault.id === id)).length > 0
        ? current.filter((id) => nextVaults.some((vault) => vault.id === id))
        : nextVaults.map((vault) => vault.id));
    })();

    return () => {
      cancelled = true;
    };
  }, [activeVaultId]);

  useEffect(() => {
    void window.electronAPI.getSupportedVaultAlgorithms()
      .then((algorithms) => {
        setSupportedVaultAlgorithms(algorithms);
        setVaultAlgorithm((current) => algorithms.includes(current) ? current : algorithms[0] ?? 'aes-256-gcm');
      })
      .catch(() => {
        setSupportedVaultAlgorithms(['aes-256-gcm']);
        setVaultAlgorithm('aes-256-gcm');
      });
    void window.electronAPI.getSupportedVaultKeyDerivations()
      .then((derivations) => {
        setSupportedVaultKeyDerivations(derivations);
        setVaultKeyDerivation((current) => derivations.includes(current) ? current : derivations[0] ?? 'scrypt');
      })
      .catch(() => {
        setSupportedVaultKeyDerivations(['scrypt']);
        setVaultKeyDerivation('scrypt');
      });
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const sessions = await window.electronAPI.listAssistantSessions(activeVaultId);
        if (cancelled) {
          return;
        }

        assistantSessionsRef.current = sessions;
        setAssistantSessions(sessions);
        const latest = sessions[0];
        if (latest) {
          currentAssistantSessionIdRef.current = latest.id;
          setCurrentAssistantSessionId(latest.id);
          setChatMessages(sessionMessagesToUi(latest.messages));
        } else {
          currentAssistantSessionIdRef.current = null;
          setCurrentAssistantSessionId(null);
          setChatMessages([createAssistantGreeting()]);
        }
      } catch (error) {
        window.electronAPI.showTip('error', error instanceof Error ? error.message : '读取助手会话失败');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeVaultId]);

  useEffect(() => {
    if (!currentAssistantSessionId || chatMessages.length === 0) {
      return;
    }

    const timer = window.setTimeout(() => {
      const firstUserMessage = chatMessages.find((message) => message.role === 'user');
      void persistAssistantSession(currentAssistantSessionId, chatMessages, firstUserMessage?.content ?? '新会话');
    }, 500);

    return () => window.clearTimeout(timer);
  }, [chatMessages, currentAssistantSessionId, persistAssistantSession]);

  useEffect(() => {
    const unsubscribe = window.electronAPI.onAssistantStream((event) => {
      if (event.requestId !== streamRequestIdRef.current) {
        return;
      }

      const messageId = streamingMessageIdRef.current;
      if (event.type === 'delta' && messageId && event.delta) {
        setChatMessages((current) => current.map((message) => (
          message.id === messageId ? { ...message, content: `${message.content}${event.delta}` } : message
        )));
        return;
      }

      if (event.type === 'done' && messageId && event.response) {
        setChatMessages((current) => current.map((message) => (
          message.id === messageId
            ? {
              ...message,
              content: event.response?.reply || '已完成。',
              actions: event.response?.actions,
              toolTrace: event.response?.toolTrace,
              provider: event.response?.provider,
              model: event.response?.model,
            }
            : message
        )));
        streamRequestIdRef.current = null;
        streamingMessageIdRef.current = null;
        setStreamingMessageId(null);
        setIsBusy(false);
        return;
      }

      if (event.type === 'error' && messageId) {
        setChatMessages((current) => current.map((message) => (
          message.id === messageId ? { ...message, content: `调用失败：${event.error ?? '助手调用失败'}` } : message
        )));
        streamRequestIdRef.current = null;
        streamingMessageIdRef.current = null;
        setStreamingMessageId(null);
        setIsBusy(false);
      }
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    setIsSecretVisible(false);
  }, [selectedRecordId]);

  useEffect(() => {
    if (!isUnlocked) {
      return;
    }

    const requestId = ++listRequestIdRef.current;
    let cancelled = false;

    void (async () => {
      const records = await window.electronAPI.listVaultRecords({
        text: deferredSearchInput,
        limit: 200,
        vaultId: activeVaultId,
      });

      if (cancelled || requestId !== listRequestIdRef.current) {
        return;
      }

      setRecordSummaries(records);
      startTransition(() => {
        setSelectedRecordId((current) => {
          if (current && records.some((record) => record.id === current)) {
            return current;
          }

          return records[0]?.id ?? null;
        });
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [activeVaultId, deferredSearchInput, isUnlocked]);

  useEffect(() => {
    if (!isUnlocked) {
      return;
    }

    if (!selectedRecordId) {
      setDraft(createEmptyDraft(activeVaultId));
      return;
    }

    const requestId = ++recordRequestIdRef.current;
    let cancelled = false;

    void (async () => {
      try {
        const record = await window.electronAPI.getVaultRecord(selectedRecordId);
        if (!record || cancelled || requestId !== recordRequestIdRef.current) {
          return;
        }

        startTransition(() => {
          setDraft(recordToDraft(record));
        });
      } catch (error) {
        if (cancelled || requestId !== recordRequestIdRef.current) {
          return;
        }

        const message = error instanceof Error ? error.message : '读取记录失败';
        window.electronAPI.showTip('error', message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isUnlocked, selectedRecordId]);

  /** 打开应用内确认弹窗，避免使用系统原生对话框。 */
  function requestConfirmation(message: ConfirmMessage): Promise<boolean> {
    return new Promise((resolve) => {
      setConfirmDialog({ ...message, resolve });
    });
  }

  /** 关闭应用内确认弹窗并返回用户的选择。 */
  function resolveConfirmDialog(confirmed: boolean): void {
    const current = confirmDialog;
    setConfirmDialog(null);
    current?.resolve(confirmed);
  }

  /** 保存当前记录并刷新目录。 */
  async function handleSaveRecord(): Promise<void> {
    if (!draft.content.trim()) {
      if (draft.secretStatus === 'unavailable') {
        window.electronAPI.showTip('error', '当前记录的原始密钥无法解密。请先手动录入新的密钥内容，再保存。');
        return;
      }

      window.electronAPI.showTip('error', '密钥内容不能为空');
      return;
    }

    const confirmed = await requestConfirmation({
      title: selectedSummary ? '更新密钥记录' : '保存新密钥',
      message: selectedSummary ? '确定要更新当前密钥记录吗？' : '确定要保存这条新密钥记录吗？',
      detail: selectedSummary
        ? '当前编辑器中的内容将覆盖原记录，随机生成或手动修改的密钥也会一起保存。'
        : '这条记录将写入当前本地密钥库。',
    });

    if (!confirmed) {
      return;
    }

    setIsBusy(true);
    try {
      const targetVaultId = activeVaultIdRef.current;
      const record = draftToRecord({ ...draft, vaultId: targetVaultId });
      console.info('[Pwd-Note] save pwd recorder', { recordId: record.id, vaultId: record.vaultId });
      console.info("[Pwd-Note] targetVaultId:",targetVaultId)
      const saved = await window.electronAPI.saveVaultRecord(record, targetVaultId);
      await refreshRecords(deferredSearchInput);
      startTransition(() => {
        setSelectedRecordId(saved.id);
        setDraft(recordToDraft(saved));
      });
      window.electronAPI.showTip('success', '密钥已保存');
    } finally {
      setIsBusy(false);
    }
  }

  /** 二次确认后删除当前记录。 */
  async function handleDeleteRecord(): Promise<void> {
    if (!selectedRecordId) {
      return;
    }

    const confirmed = await requestConfirmation({
      title: '删除密钥',
      message: '确定要删除当前记录吗？',
      detail: '删除后无法恢复。',
    });

    if (!confirmed) {
      return;
    }

    setIsBusy(true);
    try {
      await window.electronAPI.deleteVaultRecordById(selectedRecordId);
      const remaining = recordSummaries.filter((record) => record.id !== selectedRecordId);
      setRecordSummaries(remaining);
      setSelectedRecordId(remaining[0]?.id ?? null);
      if (remaining.length === 0) {
        setDraft(createEmptyDraft(activeVaultId));
      }
      window.electronAPI.showTip('success', '密钥已删除');
    } finally {
      setIsBusy(false);
    }
  }

  /** 保存用户配置并刷新密码库状态。 */
  async function handleSaveSettings(): Promise<void> {
    if (!settingsDraft) {
      return;
    }

    if (settingsDraft.autoBackup.enabled && !settingsDraft.autoBackup.directory.trim()) {
      window.electronAPI.showTip('warn', '启用自动导出前，请先选择存储文件夹');
      return;
    }

    if (settingsDraft.autoBackup.enabled && !settingsDraft.autoBackup.passwordConfigured && !autoBackupPassword.trim()) {
      window.electronAPI.showTip('warn', '启用自动备份前，请先设置备份密码');
      return;
    }

    setIsBusy(true);
    try {
      if (autoBackupPassword.trim()) {
        await window.electronAPI.setAutoBackupPassword(autoBackupPassword.trim());
      }
      const saved = await window.electronAPI.saveVaultSettings(settingsDraft);
      setSettings(saved);
      setSettingsDraft(saved);
      setAutoBackupPassword('');
      setShowSettings(false);
      await refreshStatus();
      window.electronAPI.showTip('success', '设置已保存');
    } finally {
      setIsBusy(false);
    }
  }

  /** 鍒囨崲鑷姩瀵煎嚭鐨勫崟涓厤缃瓧娈呫€?*/
  function updateAutoBackupSettings(patch: Partial<AutoBackupSettings>): void {
    setSettingsDraft((current) => current
      ? {
        ...current,
        autoBackup: {
          ...current.autoBackup,
          ...patch,
        },
      }
      : current);
  }

  /** 鎵撳紑绯荤粺鏂囦欢澶归€夋嫨鍣ㄨ缃嚜鍔ㄥ浠剁洰褰曘€?*/
  async function handleChooseAutoBackupDirectory(): Promise<void> {
    try {
      const directory = await window.electronAPI.chooseAutoBackupDirectory();
      if (directory) {
        updateAutoBackupSettings({ directory });
        const files = await window.electronAPI.listAutoBackups(directory);
        setAutoBackupFiles(files);
        setSelectedAutoBackupPath(files[0]?.path ?? '');
      }
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '选择自动导出文件夹失败');
    }
  }

  /** 刷新自动备份快照列表，供恢复操作选择。 */
  async function handleRefreshAutoBackups(): Promise<void> {
    if (!settingsDraft?.autoBackup.directory) {
      setAutoBackupFiles([]);
      setSelectedAutoBackupPath('');
      return;
    }

    const files = await window.electronAPI.listAutoBackups(settingsDraft.autoBackup.directory);
    setAutoBackupFiles(files);
    setSelectedAutoBackupPath((current) => files.some((file) => file.path === current) ? current : files[0]?.path ?? '');
  }

  /** 二次确认后用选中的自动备份覆盖当前密码库数据。 */
  async function handleRestoreAutoBackup(): Promise<void> {
    if (!selectedAutoBackupPath) {
      window.electronAPI.showTip('warn', '请先选择要恢复的自动备份');
      return;
    }
    if (!autoBackupPassword.trim()) {
      window.electronAPI.showTip('warn', '请先输入自动备份密码');
      return;
    }

    const confirmed = await requestConfirmation({
      title: '恢复自动备份',
      message: '恢复后会替换当前密码库、密钥记录和会话数据，确定继续吗？',
      detail: '建议先导出当前数据作为额外备份，此操作完成后无法自动撤销。',
    });
    if (!confirmed) {
      return;
    }

    setIsBusy(true);
    try {
      const result = await window.electronAPI.restoreAutoBackup(selectedAutoBackupPath, autoBackupPassword.trim());
      const nextVaults = await window.electronAPI.listVaults();
      setVaults(nextVaults);
      const nextVaultId = nextVaults.some((vault) => vault.id === activeVaultId) ? activeVaultId : nextVaults[0]?.id ?? 'default';
      activeVaultIdRef.current = nextVaultId;
      setActiveVaultId(nextVaultId);
      setSelectedRecordId(null);
      setAutoBackupPassword('');
      window.electronAPI.showTip('success', `恢复完成：${result.recordsRestored} 条密钥、${result.sessionsRestored} 条会话`);
      await handleRefreshAutoBackups();
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '恢复自动备份失败');
    } finally {
      setIsBusy(false);
    }
  }

  /** 创建用户消息并启动助手流式请求。 */
  async function handleAssistantSend(): Promise<void> {
    const trimmed = chatInput.trim();
    if (!trimmed || !settings || isBusy) {
      return;
    }

    const userMessage: UiChatMessage = {
      id: window.electronAPI.getUUID(),
      role: 'user',
      content: trimmed,
    };

    const sessionId = currentAssistantSessionIdRef.current ?? window.electronAPI.getUUID();
    currentAssistantSessionIdRef.current = sessionId;
    setCurrentAssistantSessionId(sessionId);

    const assistantMessageId = window.electronAPI.getUUID();
    const nextMessages = [
      ...chatMessages,
      userMessage,
      {
        id: assistantMessageId,
        role: 'assistant' as const,
        content: '',
      },
    ];
    setChatMessages(nextMessages);
    setChatInput('');
    setIsBusy(true);
    setStreamingMessageId(assistantMessageId);
    streamingMessageIdRef.current = assistantMessageId;

    try {
      const { requestId } = await window.electronAPI.startAssistantChat({
        provider: settings.assistant.preferredProvider,
        vaultId: activeVaultId,
        messages: [...chatMessages, userMessage].map((message) => ({
          role: message.role,
          content: message.content,
        })),
      });
      streamRequestIdRef.current = requestId;
      setIsAssistantOpen(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : '助手调用失败';
      setChatMessages((prev) => [
        ...prev.map((item) => item.id === assistantMessageId ? { ...item, content: `调用失败：${message}` } : item),
      ]);
      streamingMessageIdRef.current = null;
      setStreamingMessageId(null);
      setIsBusy(false);
    } finally {
      // 流式响应会在 done/error 事件中结束忙碌状态。
    }
  }

  /**
   * 根据文本框快捷键发送消息或保留换行。
   * event: 聊天输入框键盘事件。
   * 返回值: 无；普通 Enter 发送，Alt+Enter 插入换行。
   */
  /** 创建并切换到新的助手会话。 */
  function handleNewAssistantSession(): void {
    if (isBusy) {
      return;
    }

    const sessionId = window.electronAPI.getUUID();
    currentAssistantSessionIdRef.current = sessionId;
    setCurrentAssistantSessionId(sessionId);
    setChatMessages([createAssistantGreeting()]);
    setChatInput('');
    setAssistantView('chat');
    setIsAssistantOpen(true);
  }

  /** 切换到历史助手会话，并恢复其消息内容。 */
  function handleSelectAssistantSession(session: AssistantSession): void {
    if (isBusy) {
      return;
    }

    currentAssistantSessionIdRef.current = session.id;
    setCurrentAssistantSessionId(session.id);
    setChatMessages(sessionMessagesToUi(session.messages));
    setChatInput('');
    setAssistantView('chat');
    setIsAssistantOpen(true);
  }

  function handleChatKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.altKey || event.nativeEvent.isComposing) {
      return;
    }

    event.preventDefault();
    void handleAssistantSend();
  }

  /** 将编辑器切换为新建记录状态。 */
  function handleNewRecord(): void {
    startTransition(() => {
      setSelectedRecordId(null);
      setDraft(createEmptyDraft(activeVaultId));
    });
  }

  /** 切换密钥记录的置顶状态并刷新当前目录顺序。 */
  async function handleToggleRecordPinned(record: VaultRecordSummary): Promise<void> {
    try {
      await window.electronAPI.setVaultRecordPinned(record.id, !record.isPinned);
      await refreshRecords(deferredSearchInput);
      setOpenActionMenuKey(null);
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '更新置顶状态失败');
    }
  }

  /** 保存会话的置顶状态，不修改会话消息内容。 */
  async function handleToggleSessionPinned(session: AssistantSession): Promise<void> {
    try {
      const saved = await window.electronAPI.saveAssistantSession({ ...session, isPinned: !session.isPinned });
      const nextSessions = [saved, ...assistantSessionsRef.current.filter((item) => item.id !== saved.id)]
        .sort((left, right) => Number(Boolean(right.isPinned)) - Number(Boolean(left.isPinned)) || Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
      assistantSessionsRef.current = nextSessions;
      setAssistantSessions(nextSessions);
      setOpenActionMenuKey(null);
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '更新会话置顶状态失败');
    }
  }

  /** 删除指定的密码记录，供记录操作菜单复用。 */
  async function handleDeleteRecordById(recordId: string, recordTitle: string): Promise<void> {
    const confirmed = await requestConfirmation({
      title: '删除密钥',
      message: `确定要删除“${recordTitle}”吗？`,
      detail: '删除后无法恢复。',
    });
    if (!confirmed) {
      return;
    }

    setIsBusy(true);
    try {
      await window.electronAPI.deleteVaultRecordById(recordId);
      const remaining = recordSummaries.filter((record) => record.id !== recordId);
      setRecordSummaries(remaining);
      if (selectedRecordId === recordId) {
        setSelectedRecordId(remaining[0]?.id ?? null);
        if (remaining.length === 0) {
          setDraft(createEmptyDraft(activeVaultId));
        }
      }
      setOpenActionMenuKey(null);
      window.electronAPI.showTip('success', '密钥已删除');
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '删除密钥失败');
    } finally {
      setIsBusy(false);
    }
  }

  /** 打开记录或会话的重命名弹窗。 */
  function handleOpenRenameDialog(kind: RenameDialogState['kind'], id: string, value: string): void {
    setOpenActionMenuKey(null);
    setRenameDialog({ kind, id, value });
  }

  /** 保存记录或会话的新名称。 */
  async function handleSubmitRename(nextValue?: string): Promise<void> {
    if (!renameDialog) {
      return;
    }

    const name = (nextValue ?? renameDialog.value).trim();
    if (!name) {
      window.electronAPI.showTip('warn', '名称不能为空');
      return;
    }

    setIsBusy(true);
    try {
      if (renameDialog.kind === 'record') {
        const record = await window.electronAPI.getVaultRecord(renameDialog.id);
        if (!record) {
          throw new Error('找不到要重命名的密钥');
        }
        const saved = await window.electronAPI.saveVaultRecord({
          ...record,
          account: name,
          isModify: true,
          updateTime: new Date().toISOString(),
        }, record.vaultId);
        await refreshRecords(deferredSearchInput);
        setSelectedRecordId(saved.id);
        setDraft(recordToDraft(saved));
        window.electronAPI.showTip('success', '密钥已重命名');
      } else {
        const session = assistantSessionsRef.current.find((item) => item.id === renameDialog.id);
        if (!session) {
          throw new Error('找不到要重命名的会话');
        }
        const saved = await window.electronAPI.saveAssistantSession({
          ...session,
          title: name,
          updatedAt: new Date().toISOString(),
        });
        const nextSessions = [saved, ...assistantSessionsRef.current.filter((item) => item.id !== saved.id)]
          .sort((left, right) => Number(Boolean(right.isPinned)) - Number(Boolean(left.isPinned)) || Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
        assistantSessionsRef.current = nextSessions;
        setAssistantSessions(nextSessions);
        window.electronAPI.showTip('success', '会话已重命名');
      }
      setRenameDialog(null);
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '重命名失败');
    } finally {
      setIsBusy(false);
    }
  }

  /** 删除指定的助手会话并同步当前会话状态。 */
  async function handleDeleteSession(session: AssistantSession): Promise<void> {
    const confirmed = await requestConfirmation({
      title: '删除会话',
      message: `确定要删除“${session.title}”吗？`,
      detail: '删除后无法恢复。',
    });
    if (!confirmed) {
      return;
    }

    setIsBusy(true);
    try {
      await window.electronAPI.deleteAssistantSession(session.id);
      const nextSessions = assistantSessionsRef.current.filter((item) => item.id !== session.id);
      assistantSessionsRef.current = nextSessions;
      setAssistantSessions(nextSessions);
      if (currentAssistantSessionId === session.id) {
        currentAssistantSessionIdRef.current = null;
        setCurrentAssistantSessionId(null);
        setChatMessages([createAssistantGreeting()]);
        setAssistantView('chat');
      }
      setOpenActionMenuKey(null);
      window.electronAPI.showTip('success', '会话已删除');
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '删除会话失败');
    } finally {
      setIsBusy(false);
    }
  }

  /** 打开密码库管理器并同步最新的密码库清单。 */
  async function handleOpenVaultManager(): Promise<void> {
    try {
      const nextVaults = await window.electronAPI.listVaults();
      setVaults(nextVaults);
      setShowVaultManager(true);
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '读取密码库失败');
    }
  }

  /** 切换当前密码库，并让记录目录和会话历史自动刷新。 */
  function handleSelectVault(vault: PasswordVault): void {
    activeVaultIdRef.current = vault.id;
    setActiveVaultId(vault.id);
    setSelectedRecordId(null);
    setDraft(createEmptyDraft(vault.id));
    setCurrentAssistantSessionId(null);
    currentAssistantSessionIdRef.current = null;
    setChatMessages([createAssistantGreeting()]);
    setAssistantView('chat');
    setShowVaultManager(false);
  }

  /** 新建一个密码库编辑草稿。 */
  function handleNewVault(): void {
    setVaultEditorDraft(createEmptyVaultDraft());
  }

  /** 打开现有密码库的编辑状态。 */
  function handleEditVault(vault: PasswordVault): void {
    setVaultEditorDraft({ ...vault });
  }

  /** 读取用户选择的图标并裁剪为 1:1 data URL，保证不同尺寸资源显示一致。 */
  /** 保存密码库编辑草稿并刷新左侧导航。 */
  async function handleSaveVault(vault: PasswordVault): Promise<boolean> {
    if (!vault.name.trim()) {
      window.electronAPI.showTip('warn', '密码库名称不能为空');
      return false;
    }

    try {
      const saved = await window.electronAPI.saveVault({
        ...vault,
        name: vault.name.trim(),
        description: vault.description.trim(),
        updatedAt: new Date().toISOString(),
      });
      setVaults((current) => [...current.filter((vault) => vault.id !== saved.id), saved]);
      setVaultEditorDraft(null);
      window.electronAPI.showTip('success', '密码库已保存');
      return true;
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '保存密码库失败');
      return false;
    }
  }

  /** 删除密码库前进行确认，记录和会话会迁移到默认密码库。 */
  async function handleDeleteVault(vault: PasswordVault): Promise<void> {
    if (vault.isDefault) {
      window.electronAPI.showTip('warn', '默认密码库不能删除');
      return;
    }

    const confirmed = await requestConfirmation({
      title: '删除密码库',
      message: `确定要删除“${vault.name}”吗？`,
      detail: '其中的密钥记录和会话会迁移到默认密码库，不会直接丢失。',
    });
    if (!confirmed) {
      return;
    }

    try {
      await window.electronAPI.deleteVault(vault.id);
      const nextVaults = await window.electronAPI.listVaults();
      setVaults(nextVaults);
      if (activeVaultId === vault.id) {
        handleSelectVault(nextVaults[0] ?? createDefaultVaultDraft());
      }
      window.electronAPI.showTip('success', '密码库已删除，数据已迁移到默认密码库');
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '删除密码库失败');
    }
  }

  /** 切换单个密码库是否包含在加密导出范围内。 */
  function toggleExportVault(vaultId: string): void {
    setExportVaultIds((current) => current.includes(vaultId)
      ? current.filter((id) => id !== vaultId)
      : [...current, vaultId]);
  }

  /** 选择全部密码库用于导出。 */
  function selectAllExportVaults(): void {
    setExportVaultIds(vaults.map((vault) => vault.id));
  }

  /** 清空密码库导出选择。 */
  function clearExportVaults(): void {
    setExportVaultIds([]);
  }

  /** 隐藏或显示左侧密钥目录，并在重新显示时刷新目录。 */
  function handleToggleVaultDirectory(): void {
    if (showVaultManager) {
      setShowVaultManager(false);
      return;
    }

    if (isVaultDirectoryVisible) {
      setIsVaultDirectoryVisible(false);
      return;
    }

    setIsVaultDirectoryVisible(true);
    void handleViewVault();
  }

  /** 执行助手返回的跳转记录或筛选目录动作。 */
  function applyAssistantAction(action: AssistantAction): void {
    if (action.type === 'open-record') {
      startTransition(() => {
        setSelectedRecordId(action.recordId);
      });
      return;
    }

    setSearchInput(action.query.text ?? '');
  }

  /** 更新记录草稿中的单个字段。 */
  function updateDraft<K extends keyof RecordDraft>(key: K, value: RecordDraft[K]): void {
    setDraft((current) => ({
      ...current,
      [key]: value,
    }));
  }

  /** 解析用户输入的网址并同步协议与地址字段。 */
  function syncUrlInput(value: string): void {
    const match = value.trim().match(/^(https?):\/\/(.*)$/i);
    if (!match) {
      updateDraft('urlAddress', value);
      return;
    }

    setDraft((current) => ({
      ...current,
      urlProtocol: `${match[1].toLowerCase()}://` as UrlProtocol,
      urlAddress: match[2],
    }));
  }

  /** 更新随机密钥生成器的单个选项。 */
  function updateGeneratorOption<K extends keyof GeneratorOptions>(key: K, value: GeneratorOptions[K]): void {
    setGeneratorOptions((current) => ({
      ...current,
      [key]: value,
    }));
  }

  /** 生成一条随机密钥并写入当前草稿。 */
  function handleGeneratePassword(): void {
    const generated = buildGeneratedPassword(generatorOptions);

    if (!generated.ok) {
      window.electronAPI.showTip('error', generated.message);
      return;
    }

    setDraft((current) => ({
      ...current,
      content: generated.password,
      minLength: generatorOptions.minLength,
      maxLength: generatorOptions.maxLength,
    }));

    window.electronAPI.showTip('success', '随机密钥已生成并写入内容区');
  }

  /** 批量生成并保存默认数量的随机密钥。 */
  async function handleBatchGenerateAndSave(): Promise<void> {
    const confirmed = await requestConfirmation({
      title: '批量生成密钥',
      message: `将生成并保存 ${DEFAULT_BATCH_GENERATE_COUNT} 条新密钥，是否继续？`,
      detail: '此操作会直接写入当前密码库，生成后可以继续逐条编辑。',
    });
    if (!confirmed) {
      return;
    }

    setIsBusy(true);

    try {
      const savedRecords: PasswordRecord[] = [];

      for (let index = 0; index < DEFAULT_BATCH_GENERATE_COUNT; index += 1) {
        const generated = buildGeneratedPassword(generatorOptions);

        if (!generated.ok) {
          window.electronAPI.showTip('error', generated.message);
          return;
        }

        const record = createGeneratedRecord({
          draft: { ...draft, vaultId: activeVaultIdRef.current },
          password: generated.password,
          index,
          count: DEFAULT_BATCH_GENERATE_COUNT,
          generatorOptions,
        });

        const saved = await window.electronAPI.saveVaultRecord(record, activeVaultIdRef.current);
        savedRecords.push(saved);
      }

      const records = await refreshRecords('');
      setSearchInput('');

      const latestRecord = savedRecords[savedRecords.length - 1];
      if (latestRecord) {
        startTransition(() => {
          setSelectedRecordId(latestRecord.id);
          setDraft(recordToDraft(latestRecord));
        });
      }

      scrollSidebarIntoView(sidebarRef.current);
      window.electronAPI.showTip('success', `已批量生成并保存 ${DEFAULT_BATCH_GENERATE_COUNT} 条密钥`);
    } finally {
      setIsBusy(false);
    }
  }

  /** 通过左侧密钥按钮回到完整密码目录。 */
  async function handleViewVault(): Promise<void> {
    setIsVaultDirectoryVisible(true);
    setSearchInput('');
    const records = await refreshRecords('');

    if (records[0]) {
      startTransition(() => {
        setSelectedRecordId(records[0].id);
      });
    }

    scrollSidebarIntoView(sidebarRef.current);
    window.electronAPI.showTip('success', '已切换到密码本目录');
  }

  /**
   * 打开系统保存对话框并导出带独立密码的加密密码库。
   * 返回值: Promise<void>；取消或失败时通过提示反馈。
   */
  async function handleExportVault(): Promise<void> {
    const password = transferPassword.trim();
    if (!password) {
      window.electronAPI.showTip('warn', '请先填写备份密码');
      return;
    }
    if (exportVaultIds.length === 0) {
      window.electronAPI.showTip('warn', '请至少选择一个需要导出的密码库');
      return;
    }

    try {
      const success = await window.electronAPI.exportVault({
        password,
        algorithm: vaultAlgorithm,
        keyDerivation: vaultKeyDerivation,
        vaultIds: exportVaultIds,
      });
      window.electronAPI.showTip(success ? 'success' : 'warn', success ? '加密密码库已导出' : '导出已取消');
    } finally {
      setTransferPassword('');
    }
  }

  /**
   * 打开系统文件选择器并导入加密密码库。
   * 返回值: Promise<void>；成功后刷新当前目录。
   */
  async function handleImportVault(): Promise<void> {
    const password = transferPassword.trim();
    if (!password) {
      window.electronAPI.showTip('warn', '请先填写备份密码');
      return;
    }

    try {
      const success = await window.electronAPI.importVault({
        password,
        conflictStrategy: vaultImportConflictStrategy,
      });
      if (success) {
        await refreshRecords(deferredSearchInput);
        window.electronAPI.showTip('success', `导入完成：新增 ${success.recordsImported} 条，覆盖 ${success.recordsOverwritten} 条，跳过 ${success.recordsSkipped} 条`);
        return;
      }
      window.electronAPI.showTip(success ? 'success' : 'error', success ? '加密密码库已导入' : '导入失败，请检查密码或文件');
    } finally {
      setTransferPassword('');
    }
  }

  /**
   * 导入用户按 PWD-NOTE-BATCH/1 格式准备的批量密钥文本。
   * 返回值: Promise<void>；展示成功导入与跳过的记录数量。
   */
  /** 打开批量文本输入弹窗。 */
  function handleBatchImport(): void {
    setBatchImportText('');
    setShowBatchImportModal(true);
  }

  /** 提交批量文本并刷新密钥目录。 */
  async function handleSubmitBatchImport(): Promise<void> {
    if (!batchImportText.trim()) {
      window.electronAPI.showTip('warn', '请先粘贴批量密钥内容');
      return;
    }

    try {
      const result = await window.electronAPI.importBatchText(batchImportText, activeVaultIdRef.current);
      if (result.imported > 0) {
        await refreshRecords(deferredSearchInput);
      }
      setShowBatchImportModal(false);
      setBatchImportText('');
      window.electronAPI.showTip('success', `批量导入 ${result.imported} 条，跳过 ${result.skipped} 条`);
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '批量导入失败');
    }
  }

  /** 将批量导入模板复制到系统剪贴板。 */
  async function handleCopyBatchTemplate(): Promise<void> {
    try {
      await copyTextToClipboard(BATCH_IMPORT_TEMPLATE);
      window.electronAPI.showTip('success', '批量导入模板已复制');
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '复制模板失败');
    }
  }

  /** 将当前可用密钥复制到系统剪贴板。 */
  async function handleCopyField(value: string, label: string): Promise<void> {
    if (!value.trim()) {
      window.electronAPI.showTip('warn', `${label}内容为空`);
      return;
    }

    try {
      await copyTextToClipboard(value);
      window.electronAPI.showTip('success', `${label}已复制到剪贴板`);
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : `复制${label}失败`);
    }
  }

  async function handleCopySecret(): Promise<void> {
    if (!draft.content.trim() || hasUnavailableSecret) {
      window.electronAPI.showTip('warn', '当前没有可复制的密钥内容');
      return;
    }

    try {
      await copyTextToClipboard(draft.content);
      window.electronAPI.showTip('success', '密钥已复制到剪贴板');
    } catch (error) {
      window.electronAPI.showTip('error', error instanceof Error ? error.message : '复制密钥失败');
    }
  }

  if (!status) {
    return <div className="workspace-shell loading-shell">正在初始化工作台...</div>;
  }

  if (status.requiresUnlock) {
    return (
      <SecurityCard
        title="旧版手动解锁模式"
        description="当前数据仍是旧的手动主密钥模式。默认推荐切回系统自动解锁模式，我下一步可以直接帮你把旧模式迁移掉。"
      >
        <div className="legacy-note">当前这套数据需要做一次迁移后，才能彻底取消手动输入。</div>
      </SecurityCard>
    );
  }

  return (
    <>
      <div className="app-frame">
        <nav className="app-rail" aria-label="主导航">
          <button
            type="button"
            className="rail-button rail-key-button"
            onClick={handleToggleVaultDirectory}
            aria-pressed={!showVaultManager && isVaultDirectoryVisible}
            aria-label={showVaultManager ? '返回当前工作台' : '显示或隐藏密钥目录'}
            title={showVaultManager ? '返回当前工作台' : '显示或隐藏密钥目录'}
          >
            <span aria-hidden="true">◆</span>
          </button>
          <button
            type="button"
            className={showVaultManager ? 'rail-button active' : 'rail-button'}
            onClick={() => void handleOpenVaultManager()}
            aria-pressed={showVaultManager}
            aria-label="管理密码库"
            title="管理密码库"
          >
            <span aria-hidden="true">▦</span>
          </button>
          <div className="rail-spacer" />
          <button
            type="button"
            className="rail-button"
            onClick={() => {
              setShowSettings(true);
              void handleRefreshAutoBackups();
            }}
            aria-label="打开设置"
            title="设置"
          >
            <span aria-hidden="true">⚙</span>
          </button>
        </nav>

        <div className="app-content">
          {showVaultManager && (
            <div className="vault-manager-page">
              <div className="vault-manager-page-head">
                <div>
                  {/* <p className="eyebrow">Vault Manager</p> */}
                  <h1>密码库管理</h1>
                  <p>每个密码库拥有独立的密钥目录和 AI 会话历史。</p>
                </div>
                <button type="button" className="ghost-button" onClick={() => setShowVaultManager(false)}>返回当前工作台</button>
              </div>
              <div className="vault-manager-toolbar">
                <ClearableInput
                  value={vaultSearchInput}
                  onChange={(event) => setVaultSearchInput(event.currentTarget.value)}
                  onClear={() => setVaultSearchInput('')}
                  placeholder="搜索密码库名称或备注"
                />
                <button type="button" className="primary-button" onClick={handleNewVault}>新增密码库</button>
              </div>
              <div className="vault-manager-body">
                <div className="vault-manager-list">
                  {filteredVaults.map((vault) => (
                    <article key={vault.id} className={vault.id === activeVaultId ? 'vault-card active' : 'vault-card'}>
                      <button type="button" className="vault-card-main" onClick={() => handleSelectVault(vault)}>
                        <span className="vault-card-icon">
                          {vault.icon.startsWith('data:') ? <img src={vault.icon} alt="" /> : vault.icon}
                        </span>
                        <span className="vault-card-copy">
                          <strong>{vault.name}</strong>
                          <small>{vault.description || '暂无备注'}</small>
                        </span>
                      </button>
                      <div className="vault-card-actions">
                        <button type="button" className="ghost-button" onClick={() => handleEditVault(vault)}>编辑</button>
                        <button type="button" className="ghost-button danger" disabled={vault.isDefault} onClick={() => void handleDeleteVault(vault)}>删除</button>
                      </div>
                    </article>
                  ))}
                  {filteredVaults.length === 0 && <div className="empty-block">没有匹配的密码库</div>}
                </div>
              </div>
            </div>
          )}
          <div className={showVaultManager ? 'workspace-shell page-hidden' : isAssistantOpen ? 'workspace-shell assistant-open' : 'workspace-shell assistant-closed'}>
            <div className={`workspace-grid ${isAssistantOpen ? 'assistant-open' : 'assistant-closed'}${isVaultDirectoryVisible ? '' : ' directory-hidden'}`}>
              {isVaultDirectoryVisible && <aside ref={sidebarRef} className="sidebar panel">
                <div className="panel-head">
                  <div className="directory-title-wrap">
                    <h2 className="directory-title" title={activeVault?.name ?? '密钥目录'}>
                      {activeVault?.name ?? '密钥目录'}
                    </h2>
                  </div>
                  <div className="directory-head-actions">
                    <span className="count-badge">{recordSummaries.length}</span>
                    <button type="button" className="primary-button directory-new-button" onClick={handleNewRecord}>
                      新建密钥
                    </button>
                  </div>
                </div>
                <div className="search-box">
                  <ClearableInput
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.currentTarget.value)}
                    onClear={() => setSearchInput('')}
                    placeholder="搜索账号、域名、标签、说明"
                  />
                </div>
                <div className="record-list">
                  {recordSummaries.map((record) => (
                    <div key={record.id} className="record-item-row">
                      <button
                        type="button"
                        className={selectedRecordId === record.id ? 'record-item active' : 'record-item'}
                        onClick={() => {
                          startTransition(() => {
                            setSelectedRecordId(record.id);
                          });
                        }}
                      >
                        <div className="record-item-head">
                          <strong>{record.title}</strong>
                          <span>{formatTime(record.updateTime ?? record.createTime)}</span>
                        </div>
                        <p>{record.preview}</p>
                        <div className="tag-row">
                          {record.tags.map((tag) => (
                            <span key={tag} className="tag-pill">
                              {tag}
                            </span>
                          ))}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="legacy-pin-action"
                        onClick={() => void handleToggleRecordPinned(record)}
                        aria-label={record.isPinned ? '取消置顶密钥' : '置顶密钥'}
                        title={record.isPinned ? '取消置顶' : '置顶'}
                      >
                        {record.isPinned ? '★ 已置顶' : '☆ 置顶'}
                      </button>
                      <div className="item-actions-wrap">
                        <button
                          type="button"
                          className="ghost-button more-button"
                          onClick={(event) => handleToggleActionMenu(event, `record:${record.id}`)}
                          aria-label="打开密钥操作菜单"
                          aria-expanded={openActionMenuKey === `record:${record.id}`}
                          title="更多操作"
                        >
                          …
                        </button>
                        {openActionMenuKey === `record:${record.id}` && (
                          <div
                            className="item-action-menu"
                            role="menu"
                            style={openActionMenuPosition ? { top: openActionMenuPosition.top, left: openActionMenuPosition.left } : undefined}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <button type="button" role="menuitem" onClick={() => void handleToggleRecordPinned(record)}>
                              {record.isPinned ? '取消置顶' : '置顶'}
                            </button>
                            <button type="button" role="menuitem" onClick={() => handleOpenRenameDialog('record', record.id, record.account || record.title)}>
                              重命名
                            </button>
                            <button type="button" role="menuitem" className="danger" onClick={() => void handleDeleteRecordById(record.id, record.title)}>
                              删除
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                  {recordSummaries.length === 0 && (
                    <div className="empty-block">
                      <p>没有匹配记录</p>
                      <span>试试换个关键词，或者直接新建一条。</span>
                    </div>
                  )}
                </div>
              </aside>}

              <main className="editor-panel panel">
                <div className="panel-head">
                  <div>
                    {/* <p className="eyebrow">Record Studio</p> */}
                    <h2>{selectedSummary ? '编辑密钥详情' : '新增密钥'}</h2>
                  </div>
                  <div className="meta-pair">
                    <span>{selectedSummary ? '已选中记录' : '新记录'}</span>
                  </div>
                </div>

                {hasUnavailableSecret && (
                  <div className="warning-block">
                    <strong>当前记录的密钥内容无法解密</strong>
                    <p>{draft.secretError ?? '这条记录的元数据仍可查看，但密钥明文暂时不可用。'}</p>
                    {draft.content.trim() ? (
                      <span>你已经填入了新的密钥内容，保存后会使用当前本地密钥重新加密这条记录。</span>
                    ) : (
                      <span>如果你记得原密钥，可以直接重新录入后保存，或从旧配置/备份恢复。</span>
                    )}
                  </div>
                )}

                <div className="editor-scroll">
                  <div className="editor-layout">
                    <section className="editor-main-stack">
                      <div className="editor-grid">
                        <Field label="账户名">
                          <CopyableInput
                            value={draft.account}
                            onChange={(event) => updateDraft('account', event.currentTarget.value)}
                            onCopy={() => void handleCopyField(draft.account, '账户名')}
                            onClear={() => updateDraft('account', '')}
                            copyLabel="账户名"
                            placeholder="例如：GitHub / 公司邮箱 / 生产数据库"
                          />
                        </Field>

                        <Field label="标签">
                          <ClearableInput
                            value={draft.tagsText}
                            onChange={(event) => updateDraft('tagsText', event.currentTarget.value)}
                            onClear={() => updateDraft('tagsText', '')}
                            placeholder="例如：工作, 支付, 重要"
                          />
                        </Field>

                        <Field label="密钥内容" full>
                          <div className="secret-field">
                            <input
                              className="secret-input"
                              type={isSecretVisible ? 'text' : 'password'}
                              value={draft.content}
                              onChange={(event) => updateDraft('content', event.currentTarget.value)}
                              placeholder="输入密码、Token、API Key 或其他密钥内容"
                              autoComplete="new-password"
                            />
                            <div className="secret-actions">
                              {
                                draft.content && (<button
                                  type="button"
                                  className="ghost-button secret-action-button clear-action-button"
                                  onClick={() => updateDraft('content', '')}
                                  aria-label="清空密钥"
                                  title="清空密钥"
                                >
                                  ×
                                </button>)
                              }
                              <button
                                type="button"
                                className="ghost-button secret-action-button icon-action-button"
                                onClick={() => setIsSecretVisible((visible) => !visible)}
                                aria-label={isSecretVisible ? '隐藏密钥' : '显示密钥'}
                                title={isSecretVisible ? '隐藏密钥' : '显示密钥'}
                              >
                                <img src={isSecretVisible ? 'assets/png/eye-crossed.png' : 'assets/png/eye.png'} alt="" aria-hidden="true" />
                                {isSecretVisible ? '隐藏' : '查看'}
                              </button>
                              <button
                                type="button"
                                className="ghost-button secret-action-button icon-action-button"
                                onClick={() => void handleCopySecret()}
                                aria-label="复制密钥"
                                title="复制密钥"
                              >
                                <img src="assets/png/copy.png" alt="" aria-hidden="true" />
                                复制
                              </button>
                            </div>
                          </div>
                        </Field>

                        <Field label="使用网址" full>
                          <div className="url-row">
                            <select
                              value={draft.urlProtocol}
                              onChange={(event) => updateDraft('urlProtocol', event.currentTarget.value as UrlProtocol)}
                            >
                              <option value="https://">https://</option>
                              <option value="http://">http://</option>
                            </select>
                            <CopyableInput
                              value={draft.urlAddress}
                              onChange={(event) => syncUrlInput(event.currentTarget.value)}
                              onCopy={() => void handleCopyField(buildUrl(draft.urlProtocol, draft.urlAddress), '网址')}
                              onClear={() => updateDraft('urlAddress', '')}
                              copyLabel="网址"
                              placeholder="example.com/login"
                            />
                          </div>
                        </Field>

                        <Field label="说明" full>
                          <ClearableTextarea
                            className="description-textarea"
                            value={draft.description}
                            onChange={(event) => updateDraft('description', event.currentTarget.value)}
                            onClear={() => updateDraft('description', '')}
                            rows={4}
                            placeholder="记录用途、注意事项、对应环境、轮换说明"
                          />
                        </Field>
                      </div>
                    </section>

                    <aside className="editor-side-stack">
                      <section className="generator-panel">
                        <div className="generator-head">
                          <div>
                            {/* <p className="eyebrow">Random Generator</p> */}
                            <h3>随机密钥生成</h3>
                          </div>
                          <div className="generator-actions">
                            <button
                              type="button"
                              className="ghost-button"
                              disabled={isBusy}
                              onClick={() => void handleBatchGenerateAndSave()}
                            >
                              批量
                            </button>
                            <button
                              type="button"
                              className="ghost-button"
                              disabled={isBusy}
                              onClick={() => void handleViewVault()}
                            >
                              查看
                            </button>
                          </div>
                        </div>

                        <div className="generator-grid">
                          <Field label="最小长度">
                            <input
                              type="number"
                              min={4}
                              max={128}
                              value={generatorOptions.minLength}
                              onChange={(event) => updateGeneratorOption('minLength', Number(event.currentTarget.value) || 4)}
                            />
                          </Field>

                          <Field label="最大长度">
                            <input
                              type="number"
                              min={4}
                              max={128}
                              value={generatorOptions.maxLength}
                              onChange={(event) => updateGeneratorOption('maxLength', Number(event.currentTarget.value) || 4)}
                            />
                          </Field>
                        </div>

                        <div className="generator-rule-grid">
                          <label className="generator-rule">
                            <input
                              type="checkbox"
                              checked={generatorOptions.uppercase}
                              onChange={(event) => updateGeneratorOption('uppercase', event.currentTarget.checked)}
                            />
                            <span>必含大写字母</span>
                          </label>
                          <label className="generator-rule">
                            <input
                              type="checkbox"
                              checked={generatorOptions.lowercase}
                              onChange={(event) => updateGeneratorOption('lowercase', event.currentTarget.checked)}
                            />
                            <span>必含小写字母</span>
                          </label>
                          <label className="generator-rule">
                            <input
                              type="checkbox"
                              checked={generatorOptions.numbers}
                              onChange={(event) => updateGeneratorOption('numbers', event.currentTarget.checked)}
                            />
                            <span>必含数字</span>
                          </label>
                          <label className="generator-rule">
                            <input
                              type="checkbox"
                              checked={generatorOptions.symbols}
                              onChange={(event) => updateGeneratorOption('symbols', event.currentTarget.checked)}
                            />
                            <span>必含特殊符号</span>
                          </label>
                        </div>

                        <button type="button" style={{ width: '100%' }} className="primary-button" disabled={isBusy} onClick={handleGeneratePassword}>
                          生成
                        </button>
                      </section>

                    </aside>
                  </div>
                </div>

                <div className="action-row record-actions">
                  <button
                    type="button"
                    className="ghost-button danger"
                    disabled={!selectedRecordId}
                    onClick={() => void handleDeleteRecord()}
                  >
                    删除当前
                  </button>
                  <button type="button" className="ghost-button" onClick={handleNewRecord}>
                    清空新建
                  </button>
                  <button type="button" className="primary-button" disabled={isBusy} onClick={() => void handleSaveRecord()}>
                    保存记录
                  </button>
                </div>
              </main>

              {isAssistantOpen && (
                <section className="assistant-panel panel">
                  <div className="panel-head assistant-head">
                    <div>
                      {/* <p className="eyebrow">Embedded MCP Assistant</p> */}
                      <h2>密码助手</h2>
                    </div>
                    <div className="assistant-head-actions">
                      <div className="meta-pair">
                        <span>
                          {settings?.assistant.preferredProvider === 'auto'
                            ? '自动路由'
                            : settings?.assistant.preferredProvider === 'cloud'
                              ? '云端模型'
                              : 'Ollama'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="assistant-collapse-button"
                        onClick={() => setIsAssistantOpen(false)}
                        aria-label="收起 AI 助手"
                        title="收起 AI 助手"
                      >
                        收起
                      </button>
                    </div>
                  </div>

                  <div className="assistant-tabs" role="tablist" aria-label="助手视图">
                    <button
                      type="button"
                      role="tab"
                      className={assistantView === 'chat' ? 'assistant-tab active' : 'assistant-tab'}
                      aria-selected={assistantView === 'chat'}
                      onClick={() => setAssistantView('chat')}
                    >
                      当前聊天
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className={assistantView === 'history' ? 'assistant-tab active' : 'assistant-tab'}
                      aria-selected={assistantView === 'history'}
                      onClick={() => setAssistantView('history')}
                    >
                      会话历史
                      <span className="tab-count">{assistantSessions.length}</span>
                    </button>
                  </div>

                  {assistantView === 'history' && <section className="assistant-session-card">
                    <div className="assistant-session-head">
                      <div>
                        <p className="eyebrow">Conversation History</p>
                        <h3>会话记录</h3>
                      </div>
                      <button type="button" className="ghost-button" onClick={handleNewAssistantSession} disabled={isBusy}>
                        新会话
                      </button>
                    </div>
                    <div className="session-list">
                      {assistantSessions.map((session) => (
                        <div key={session.id} className={session.id === currentAssistantSessionId ? 'session-item active' : 'session-item'}>
                          <button type="button" className="session-select-button" onClick={() => handleSelectAssistantSession(session)} disabled={isBusy}>
                            <strong>{session.title}</strong>
                            <span>{formatTime(session.updatedAt)}</span>
                          </button>
                          <button
                            type="button"
                            className="legacy-pin-action"
                            onClick={() => void handleToggleSessionPinned(session)}
                            aria-label={session.isPinned ? '取消置顶会话' : '置顶会话'}
                            title={session.isPinned ? '取消置顶' : '置顶'}
                          >
                            {session.isPinned ? '★ 已置顶' : '☆ 置顶'}
                          </button>
                          <div className="item-actions-wrap">
                            <button
                              type="button"
                              className="ghost-button more-button"
                              onClick={(event) => handleToggleActionMenu(event, `session:${session.id}`)}
                              aria-label="打开会话操作菜单"
                              aria-expanded={openActionMenuKey === `session:${session.id}`}
                              title="更多操作"
                            >
                              …
                            </button>
                            {openActionMenuKey === `session:${session.id}` && (
                              <div
                                className="item-action-menu"
                                role="menu"
                                style={openActionMenuPosition ? { top: openActionMenuPosition.top, left: openActionMenuPosition.left } : undefined}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <button type="button" role="menuitem" onClick={() => void handleToggleSessionPinned(session)}>
                                  {session.isPinned ? '取消置顶' : '置顶'}
                                </button>
                                <button type="button" role="menuitem" onClick={() => handleOpenRenameDialog('session', session.id, session.title)}>
                                  重命名
                                </button>
                                <button type="button" role="menuitem" className="danger" onClick={() => void handleDeleteSession(session)}>
                                  删除
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                      {assistantSessions.length === 0 && <span className="session-empty">发送第一条消息后，会话会自动记录在这里。</span>}
                    </div>
                  </section>}

                  {assistantView === 'chat' && (
                    <div className="assistant-chat-view">
                      <div className="chat-scroll">
                        {chatMessages.map((message) => (
                          <article
                            key={message.id}
                            className={`${message.role === 'user' ? 'chat-bubble user-bubble' : 'chat-bubble assistant-bubble'}${message.id === streamingMessageId ? ' streaming-bubble' : ''}`}
                          >
                            <div className="bubble-head">
                              <strong>{message.role === 'user' ? '你' : '助手'}</strong>
                              {message.model && <span>{message.model}</span>}
                            </div>
                            <MarkdownContent content={message.content || '正在思考…'} />
                            {message.actions && message.actions.length > 0 && (
                              <div className="action-chip-row">
                                {message.actions.map((action, index) => (
                                  <button
                                    type="button"
                                    key={`${message.id}-${index}`}
                                    className="action-chip"
                                    onClick={() => applyAssistantAction(action)}
                                  >
                                    {action.label}
                                  </button>
                                ))}
                              </div>
                            )}
                            {message.toolTrace && message.toolTrace.length > 0 && (
                              <div className="trace-list">
                                {message.toolTrace.map((trace, index) => (
                                  <div key={`${trace.tool}-${index}`} className="trace-item">
                                    <strong>{trace.tool}</strong>
                                    <span>{trace.summary}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </article>
                        ))}
                      </div>

                      <div className="chat-compose">
                        <ClearableTextarea
                          rows={2}
                          value={chatInput}
                          onChange={(event) => setChatInput(event.currentTarget.value)}
                          onClear={() => setChatInput('')}
                          onKeyDown={handleChatKeyDown}
                          placeholder="例如：帮我找出支付相关的密钥，并打开最可能要改的那一条"
                        />
                        <button type="button" className="primary-button" disabled={isBusy} onClick={() => void handleAssistantSend()}>
                          发送给助手
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
      </div>

      {!showVaultManager && !isAssistantOpen && (
        <button
          type="button"
          className="assistant-reveal-button"
          onClick={() => setIsAssistantOpen(true)}
          aria-label="打开 AI 助手"
          title="打开 AI 助手"
        >
          AI 助手
        </button>
      )}

      {showSettings && settingsDraft && (
        <div className="modal-backdrop" role="presentation" onClick={() => setShowSettings(false)}>
          <div className="settings-dialog panel" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <div>
                {/* <p className="eyebrow">Workspace Settings</p> */}
                <h2>用户配置</h2>
              </div>
              <button type="button" className="icon-button" onClick={() => setShowSettings(false)} aria-label="关闭设置">
                ×
              </button>
            </div>

            <section className="settings-column settings-wide">
              <div className="settings-section-head">
                <div>
                  <h3>密码库迁移与备份</h3>
                  <p>导出文件使用独立密码加密；批量文本导入会立即写入当前密码库。</p>
                </div>
                <span className="status-mark">本地优先</span>
              </div>
              <div className="settings-action-grid">
                <Field label="备份密码">
                  <div className="secret-field settings-secret-field">
                    <input
                      type={isTransferPasswordVisible ? 'text' : 'password'}
                      value={transferPassword}
                      onChange={(event) => setTransferPassword(event.currentTarget.value)}
                      placeholder="导出和导入使用同一密码"
                      autoComplete="off"
                    />
                    <div className="secret-actions">
                      {
                        transferPassword && (<button
                          type="button"
                          className="ghost-button secret-action-button clear-action-button"
                          onClick={() => setTransferPassword('')}
                          aria-label="清空备份密码"
                          title="清空备份密码"
                        >
                          ×
                        </button>)
                      }
                      <button
                        type="button"
                        className="ghost-button secret-action-button icon-action-button"
                        onClick={() => setIsTransferPasswordVisible((visible) => !visible)}
                        aria-label={isTransferPasswordVisible ? '隐藏备份密码' : '显示备份密码'}
                        title={isTransferPasswordVisible ? '隐藏备份密码' : '显示备份密码'}
                      >
                        <img src={isTransferPasswordVisible ? 'assets/png/eye-crossed.png' : 'assets/png/eye.png'} alt="" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </Field>
                <Field label="导出加密算法">
                  <select
                    value={vaultAlgorithm}
                    onChange={(event) => setVaultAlgorithm(event.currentTarget.value as VaultEncryptionAlgorithm)}
                  >
                    <option value="aes-256-gcm">AES-256-GCM</option>
                    <option value="chacha20-poly1305" disabled={!supportedVaultAlgorithms.includes('chacha20-poly1305')}>
                      {supportedVaultAlgorithms.includes('chacha20-poly1305')
                        ? 'ChaCha20-Poly1305'
                        : 'ChaCha20-Poly1305（当前运行环境不支持）'}
                    </option>
                    <option value="aes-256-ctr-hmac-sha256" disabled={!supportedVaultAlgorithms.includes('aes-256-ctr-hmac-sha256')}>AES-256-CTR + HMAC-SHA256</option>
                    <option value="aes-256-cbc-hmac-sha256" disabled={!supportedVaultAlgorithms.includes('aes-256-cbc-hmac-sha256')}>AES-256-CBC + HMAC-SHA256</option>
                  </select>
                </Field>
                <Field label="密钥派生方式">
                  <select value={vaultKeyDerivation} onChange={(event) => setVaultKeyDerivation(event.currentTarget.value as VaultKeyDerivation)}>
                    <option value="scrypt" disabled={!supportedVaultKeyDerivations.includes('scrypt')}>scrypt（推荐）</option>
                    <option value="pbkdf2-sha512" disabled={!supportedVaultKeyDerivations.includes('pbkdf2-sha512')}>PBKDF2-SHA512</option>
                    <option value="pbkdf2-sha512-high" disabled={!supportedVaultKeyDerivations.includes('pbkdf2-sha512-high')}>PBKDF2-SHA512（高强度）</option>
                  </select>
                </Field>
                <Field label="导入冲突处理">
                  <select value={vaultImportConflictStrategy} onChange={(event) => setVaultImportConflictStrategy(event.currentTarget.value as VaultImportConflictStrategy)}>
                    <option value="duplicate">保留两份（新建副本）</option>
                    <option value="skip">跳过冲突项</option>
                    <option value="overwrite">覆盖本地项</option>
                  </select>
                </Field>
                <div className="settings-button-row export-actions">
                  <button type="button" className="ghost-button" onClick={() => void handleBatchImport()}>
                    批量导入密钥
                  </button>
                  <button type="button" className="ghost-button" onClick={() => void handleImportVault().catch((error) => window.electronAPI.showTip('error', error instanceof Error ? error.message : '导入密码库失败'))}>
                    导入加密库
                  </button>

                  <details className="vault-export-selector">
                    <summary className="vault-export-summary">
                      <span>导出密码库</span>
                      <span className="vault-export-count">已选 {vaults.filter((vault) => exportVaultIds.includes(vault.id)).length}/{vaults.length}</span>
                    </summary>
                    <span>导出密码库</span>
                    <div className="vault-export-menu">
                      <div className="vault-export-menu-actions">
                        <button type="button" className="ghost-button" onClick={selectAllExportVaults}>全选</button>
                        <button type="button" className="ghost-button" onClick={clearExportVaults}>清空</button>
                      </div>
                      <div className="vault-export-options">
                        {vaults.map((vault) => (
                          <label key={vault.id} className="toggle-line vault-export-option">
                            <input
                              type="checkbox"
                              checked={exportVaultIds.includes(vault.id)}
                              onChange={() => toggleExportVault(vault.id)}
                            />
                            <span>{vault.icon.startsWith('data:') ? '🖼️' : vault.icon} {vault.name}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  </details>
                  <button type="button" className="primary-button" onClick={() => void handleExportVault()}>
                    导出加密库
                  </button>
                </div>
              </div>
            </section>

            <section className="settings-column settings-wide auto-backup-section">
              <div className="settings-section-head">
                <div>
                  <h3>定时自动导出</h3>
                  <p>使用本地加密存储快照覆盖保存最新备份，不会生成明文密钥文件。</p>
                </div>
                <span className="status-mark">后台执行</span>
              </div>
              <div className="auto-backup-steps">
                <div className="auto-backup-step">
                  <div className="auto-backup-step-head">
                    <span className="auto-backup-step-number">1</span>
                    <div>
                      <strong>开启自动备份</strong>
                      <p>先启用功能，再设置自动执行的时间间隔。</p>
                    </div>
                  </div>
                  <div className="auto-backup-step-body">
                    <label className="toggle-line">
                  <input
                    type="checkbox"
                    checked={settingsDraft.autoBackup.enabled}
                    onChange={(event) => updateAutoBackupSettings({ enabled: event.currentTarget.checked })}
                  />
                  <span>启用定时自动导出</span>
                    </label>
                    <Field label="自动保存间隔（分钟）">
                  <input
                    type="number"
                    min={1}
                    max={10080}
                    value={settingsDraft.autoBackup.intervalMinutes}
                    onChange={(event) => updateAutoBackupSettings({ intervalMinutes: Number(event.currentTarget.value) || 1 })}
                    style={{"width":'150px'}}
                  />
                    </Field>
                  </div>
                </div>
                <div className="auto-backup-step">
                  <div className="auto-backup-step-head">
                    <span className="auto-backup-step-number">2</span>
                    <div>
                      <strong>配置备份文件</strong>
                      <p>设置加密密码、保存目录和需要保留的备份份数。</p>
                    </div>
                  </div>
                  <div className="auto-backup-step-body auto-backup-file-settings">
                    <Field label="自动备份密码">
                  <div className="secret-field settings-secret-field">
                    <input
                      type={isAutoBackupPasswordVisible ? 'text' : 'password'}
                      value={autoBackupPassword}
                      onChange={(event) => setAutoBackupPassword(event.currentTarget.value)}
                      placeholder={settingsDraft.autoBackup.passwordConfigured ? '已配置，输入新密码可更新' : '启用自动备份时必须设置'}
                      autoComplete="new-password"
                    />
                    <div className="secret-actions">
                      <button
                        type="button"
                        className="ghost-button secret-action-button icon-action-button"
                        onClick={() => setIsAutoBackupPasswordVisible((visible) => !visible)}
                        aria-label={isAutoBackupPasswordVisible ? '隐藏自动备份密码' : '显示自动备份密码'}
                        title={isAutoBackupPasswordVisible ? '隐藏自动备份密码' : '显示自动备份密码'}
                      >
                        <img src={isAutoBackupPasswordVisible ? 'assets/png/eye-crossed.png' : 'assets/png/eye.png'} alt="" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                    </Field>
                    <Field label="保留备份份数">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settingsDraft.autoBackup.retentionCount}
                    onChange={(event) => updateAutoBackupSettings({ retentionCount: Number(event.currentTarget.value) || 1 })}
                  />
                    </Field>
                    <div className="field auto-backup-directory-field">
                  <span>存储位置</span>
                  <div className="directory-picker-row">
                    <ClearableInput
                      value={settingsDraft.autoBackup.directory}
                      onChange={() => undefined}
                      onClear={() => updateAutoBackupSettings({ directory: '' })}
                      placeholder="请先选择备份文件夹"
                      readOnly
                    />
                    <button type="button" className="ghost-button" onClick={() => void handleChooseAutoBackupDirectory()}>
                      选择文件夹
                    </button>
                  </div>
                    </div>
                  </div>
                </div>
              </div>
              <p className="settings-help auto-backup-flow-note">操作顺序：1 开启功能 → 2 完成配置 → 点击底部“保存设置” → 3 需要时选择快照恢复。备份文件使用独立密码加密，并按保留份数自动清理旧文件。</p>
              <div className="auto-backup-step">
                <div className="auto-backup-step-head">
                  <span className="auto-backup-step-number">3</span>
                  <div>
                    <strong>恢复历史快照</strong>
                    <p>选择要恢复的备份后，当前密码库、密钥记录和会话将被替换。</p>
                  </div>
                </div>
                <div className="auto-backup-step-body">
                  <div className="field auto-backup-restore-field">
                    <span>恢复自动备份</span>
                    <div className="auto-backup-restore-row">
                      <select value={selectedAutoBackupPath} onChange={(event) => setSelectedAutoBackupPath(event.currentTarget.value)}>
                        <option value="">请选择备份快照</option>
                        {autoBackupFiles.map((file) => (
                          <option key={file.path} value={file.path}>{file.name}（{formatTime(file.createdAt)}）</option>
                        ))}
                      </select>
                      <button type="button" className="ghost-button" onClick={() => void handleRefreshAutoBackups()}>刷新列表</button>
                      <button type="button" className="primary-button" disabled={isBusy || !selectedAutoBackupPath} onClick={() => void handleRestoreAutoBackup()}>恢复选中备份</button>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <div className="settings-grid">
              <Field label="默认 Provider" full>
                <select
                  value={settingsDraft.assistant.preferredProvider}
                  onChange={(event) => {
                    const preferredProvider = event.currentTarget.value as AssistantProviderKind;

                    setSettingsDraft((current) =>
                      current
                        ? {
                          ...current,
                          assistant: {
                            ...current.assistant,
                            preferredProvider,
                          },
                        }
                        : current,
                    );
                  }}
                >
                  <option value="auto">auto</option>
                  <option value="cloud">cloud</option>
                  <option value="ollama">ollama</option>
                </select>
              </Field>

              <Field label="系统提示词" full>
                <ClearableTextarea
                  rows={4}
                  value={settingsDraft.assistant.systemPrompt}
                  onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, systemPrompt: '' } } : current)}
                  onChange={(event) => {
                    const systemPrompt = event.currentTarget.value;

                    setSettingsDraft((current) =>
                      current
                        ? {
                          ...current,
                          assistant: {
                            ...current.assistant,
                            systemPrompt,
                          },
                        }
                        : current,
                    );
                  }}
                />
              </Field>

              <Field label="最大工具轮次" full>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={settingsDraft.assistant.maxToolRounds}
                  onChange={(event) => {
                    const maxToolRounds = Number(event.currentTarget.value) || 4;

                    setSettingsDraft((current) =>
                      current
                        ? {
                          ...current,
                          assistant: {
                            ...current.assistant,
                            maxToolRounds,
                          },
                        }
                        : current,
                    );
                  }}
                />
              </Field>

              {/* <div className="settings-column settings-wide security-note">
                <h3>助手隐私边界</h3>
                <p>无论使用云端模型还是本地 Ollama，工具只会提供元数据与基于数据库盐计算的不可逆指纹，密钥明文始终留在本地。</p>
              </div> */}

              <div className="settings-column">
                <h3>云端 LLM</h3>
                <Field label="Base URL">
                  <ClearableInput
                    value={settingsDraft.assistant.cloud.baseUrl}
                    onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, cloud: { ...current.assistant.cloud, baseUrl: '' } } } : current)}
                    onChange={(event) => {
                      const baseUrl = event.currentTarget.value;

                      setSettingsDraft((current) =>
                        current
                          ? {
                            ...current,
                            assistant: {
                              ...current.assistant,
                              cloud: {
                                ...current.assistant.cloud,
                                baseUrl,
                              },
                            },
                          }
                          : current,
                      );
                    }}
                  />
                </Field>
                <Field label="Model">
                  <ClearableInput
                    value={settingsDraft.assistant.cloud.model}
                    onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, cloud: { ...current.assistant.cloud, model: '' } } } : current)}
                    onChange={(event) => {
                      const model = event.currentTarget.value;

                      setSettingsDraft((current) =>
                        current
                          ? {
                            ...current,
                            assistant: {
                              ...current.assistant,
                              cloud: {
                                ...current.assistant.cloud,
                                model,
                              },
                            },
                          }
                          : current,
                      );
                    }}
                  />
                </Field>
                <Field label="API Key">
                  <ClearableInput
                    type="password"
                    value={settingsDraft.assistant.cloud.apiKey}
                    onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, cloud: { ...current.assistant.cloud, apiKey: '' } } } : current)}
                    onChange={(event) => {
                      const apiKey = event.currentTarget.value;

                      setSettingsDraft((current) =>
                        current
                          ? {
                            ...current,
                            assistant: {
                              ...current.assistant,
                              cloud: {
                                ...current.assistant.cloud,
                                apiKey,
                              },
                            },
                          }
                          : current,
                      );
                    }}
                  />
                </Field>
              </div>

              <div className="settings-column">
                <h3>本地 Ollama</h3>
                <Field label="Base URL">
                  <ClearableInput
                    value={settingsDraft.assistant.ollama.baseUrl}
                    onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, ollama: { ...current.assistant.ollama, baseUrl: '' } } } : current)}
                    onChange={(event) => {
                      const baseUrl = event.currentTarget.value;

                      setSettingsDraft((current) =>
                        current
                          ? {
                            ...current,
                            assistant: {
                              ...current.assistant,
                              ollama: {
                                ...current.assistant.ollama,
                                baseUrl,
                              },
                            },
                          }
                          : current,
                      );
                    }}
                  />
                </Field>
                <Field label="Model">
                  <ClearableInput
                    value={settingsDraft.assistant.ollama.model}
                    onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, ollama: { ...current.assistant.ollama, model: '' } } } : current)}
                    onChange={(event) => {
                      const model = event.currentTarget.value;

                      setSettingsDraft((current) =>
                        current
                          ? {
                            ...current,
                            assistant: {
                              ...current.assistant,
                              ollama: {
                                ...current.assistant.ollama,
                                model,
                              },
                            },
                          }
                          : current,
                      );
                    }}
                  />
                </Field>
                <Field label="Keep Alive">
                  <ClearableInput
                    value={settingsDraft.assistant.ollama.keepAlive}
                    onClear={() => setSettingsDraft((current) => current ? { ...current, assistant: { ...current.assistant, ollama: { ...current.assistant.ollama, keepAlive: '' } } } : current)}
                    onChange={(event) => {
                      const keepAlive = event.currentTarget.value;

                      setSettingsDraft((current) =>
                        current
                          ? {
                            ...current,
                            assistant: {
                              ...current.assistant,
                              ollama: {
                                ...current.assistant.ollama,
                                keepAlive,
                              },
                            },
                          }
                          : current,
                      );
                    }}
                  />
                </Field>
              </div>
            </div>

            <div className="action-row">
              <button type="button" className="primary-button" onClick={() => void handleSaveSettings()}>
                保存设置
              </button>
              <button type="button" className="ghost-button" onClick={() => setShowSettings(false)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {vaultEditorDraft && (
        <VaultEditorDialogRewrite
          initialVault={vaultEditorDraft}
          onClose={() => setVaultEditorDraft(null)}
          onSave={handleSaveVault}
        />
      )}

      {renameDialog && (
        <RenameDialog
          kind={renameDialog.kind}
          initialValue={renameDialog.value}
          onClose={() => setRenameDialog(null)}
          onSubmit={(value) => handleSubmitRename(value)}
        />
      )}

      {confirmDialog && (
        <div className="modal-backdrop confirm-backdrop" role="presentation" onClick={() => resolveConfirmDialog(false)}>
          <div
            className="confirm-dialog panel"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
            tabIndex={-1}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                resolveConfirmDialog(false);
              }
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="confirm-dialog-mark" aria-hidden="true">!</div>
            <div className="confirm-dialog-content">
              <div className="confirm-dialog-head">
                <div>
                  <p className="eyebrow">Confirm Action</p>
                  <h2 id="confirm-dialog-title">{confirmDialog.title ?? '确认操作'}</h2>
                </div>
                <button type="button" className="icon-button" onClick={() => resolveConfirmDialog(false)} aria-label="关闭确认弹窗">
                  ×
                </button>
              </div>
              <p className="confirm-dialog-message">{confirmDialog.message ?? '确定要继续吗？'}</p>
              {confirmDialog.detail && <p className="confirm-dialog-detail">{confirmDialog.detail}</p>}
              <div className="confirm-dialog-actions">
                <button type="button" className="ghost-button" onClick={() => resolveConfirmDialog(false)}>
                  取消
                </button>
                <button type="button" className="primary-button confirm-danger-button" onClick={() => resolveConfirmDialog(true)}>
                  确认
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showBatchImportModal && (
        <div
          className="modal-backdrop batch-import-backdrop"
          role="presentation"
          onClick={() => {
            setShowBatchImportModal(false);
            setBatchImportText('');
          }}
        >
          <div
            className="batch-import-dialog panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="batch-import-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="panel-head">
              <div>
                {/* <p className="eyebrow">Batch Import</p> */}
                <h2 id="batch-import-title">批量新增密钥</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => {
                  setShowBatchImportModal(false);
                  setBatchImportText('');
                }}
                aria-label="关闭批量新增弹窗"
              >
                ×
              </button>
            </div>
            <div className="batch-import-intro">
              <p className="batch-import-copy">每条记录用单独的 <code>---</code> 分隔，<code>content</code> 是必填项；导入后会在本地重新加密保存。</p>
              <button type="button" className="ghost-button" onClick={() => void handleCopyBatchTemplate()}>
                复制模板
              </button>
            </div>
            <ClearableTextarea
              className="batch-import-textarea"
              value={batchImportText}
              onChange={(event) => setBatchImportText(event.currentTarget.value)}
              onClear={() => setBatchImportText('')}
              placeholder={BATCH_IMPORT_TEMPLATE}
              spellCheck={false}
            />
            <div className="action-row batch-import-actions">
              <button
                type="button"
                className="ghost-button"
                onClick={() => {
                  setShowBatchImportModal(false);
                  setBatchImportText('');
                }}
              >
                取消
              </button>
              <button type="button" className="primary-button" onClick={() => void handleSubmitBatchImport()}>
                开始导入
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * 将助手返回的常用 Markdown 块级语法渲染为 React 节点。
 * content: 模型返回的 Markdown 文本。
 * 返回值: 不使用 innerHTML 的安全 React 内容树。
 */
interface RenameDialogProps {
  kind: RenameDialogState['kind'];
  initialValue: string;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}

/** 重命名弹窗：在局部状态中编辑名称，提交后由父组件执行实际保存。 */
function RenameDialog(props: RenameDialogProps): ReactNode {
  const [value, setValue] = useState(props.initialValue);
  const [isSaving, setIsSaving] = useState(false);

  /** 校验名称并提交重命名请求。 */
  async function handleSubmit(): Promise<void> {
    if (!value.trim()) {
      window.electronAPI.showTip('warn', '名称不能为空');
      return;
    }

    setIsSaving(true);
    try {
      await props.onSubmit(value);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="modal-backdrop rename-backdrop" role="presentation" onClick={props.onClose}>
      <div className="rename-dialog panel" role="dialog" aria-modal="true" aria-labelledby="rename-dialog-title" onClick={(event) => event.stopPropagation()}>
        <div className="settings-section-head">
          <div>
            <p className="eyebrow">Rename</p>
            <h2 id="rename-dialog-title">{props.kind === 'record' ? '重命名密钥' : '重命名会话'}</h2>
          </div>
          <button type="button" className="icon-button" onClick={props.onClose} aria-label="关闭重命名弹窗">×</button>
        </div>
        <ClearableInput
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
          onClear={() => setValue('')}
          placeholder="请输入名称"
        />
        <div className="action-row rename-actions">
          <button type="button" className="ghost-button" onClick={props.onClose} disabled={isSaving}>取消</button>
          <button type="button" className="primary-button" onClick={() => void handleSubmit()} disabled={isSaving}>保存</button>
        </div>
      </div>
    </div>
  );
}

interface VaultEditorDialogRewriteProps {
  initialVault: PasswordVault;
  onClose: () => void;
  onSave: (vault: PasswordVault) => Promise<boolean>;
}

/** 将用户选择的图标裁剪为安全的 1:1 PNG，失败时由弹窗显示错误而不是让页面崩溃。 */
function loadVaultIcon(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图标文件失败'));
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('图标文件内容无效'));
        return;
      }

      const image = new Image();
      image.onerror = () => reject(new Error('图标图片无法解析'));
      image.onload = () => {
        try {
          const size = Math.min(image.naturalWidth, image.naturalHeight);
          if (!size) {
            reject(new Error('图标图片尺寸无效'));
            return;
          }

          const canvas = document.createElement('canvas');
          canvas.width = 256;
          canvas.height = 256;
          const context = canvas.getContext('2d');
          if (!context) {
            reject(new Error('当前环境不支持图标处理'));
            return;
          }

          context.drawImage(
            image,
            (image.naturalWidth - size) / 2,
            (image.naturalHeight - size) / 2,
            size,
            size,
            0,
            0,
            256,
            256,
          );
          resolve(canvas.toDataURL('image/png'));
        } catch (error) {
          reject(error instanceof Error ? error : new Error('图标处理失败'));
        }
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/** 密码库编辑弹窗的新实现：表单状态完全局部化，并用原生 form 提交链路避免白屏。 */
function VaultEditorDialogRewrite(props: VaultEditorDialogRewriteProps): ReactNode {
  const [draft, setDraft] = useState<PasswordVault>(() => ({ ...props.initialVault }));
  const [name, setName] = useState(() => props.initialVault.name);
  const [description, setDescription] = useState(() => props.initialVault.description);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingIcon, setIsLoadingIcon] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  /** 支持 Escape 关闭弹窗，避免用户被异常状态锁在遮罩层中。 */
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving && !isLoadingIcon) {
        props.onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isLoadingIcon, isSaving, props.onClose]);

  /** 处理密码库名称输入，避免更新复合草稿对象。 */
  function handleNameChange(event: ChangeEvent<HTMLInputElement>): void {
    setName(event.currentTarget.value);
  }

  /** 处理密码库备注输入，备注使用独立字段状态。 */
  function handleDescriptionChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    setDescription(event.currentTarget.value);
  }

  /** 读取自定义图标并更新局部草稿。 */
  async function handleIconChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) {
      return;
    }
    if (!file.type.startsWith('image/')) {
      setErrorMessage('请选择图片文件作为密码库图标');
      return;
    }

    setErrorMessage('');
    setIsLoadingIcon(true);
    try {
      const icon = await loadVaultIcon(file);
      setDraft((current) => ({ ...current, icon }));
      console.info('[vault-editor] custom icon loaded');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '图标处理失败');
    } finally {
      setIsLoadingIcon(false);
    }
  }

  /** 校验并保存密码库，保存失败时保持弹窗可继续编辑。 */
  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMessage('密码库名称不能为空');
      return;
    }

    setErrorMessage('');
    setIsSaving(true);
    try {
      const saved = await props.onSave({
        ...draft,
        name: trimmedName,
        description: description.trim(),
      });
      if (saved) {
        props.onClose();
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '保存密码库失败');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="modal-backdrop vault-editor-backdrop" role="presentation" onClick={props.onClose}>
      <form className="vault-editor-dialog panel" role="dialog" aria-modal="true" aria-labelledby="vault-editor-rewrite-title" onSubmit={(event) => void handleSubmit(event)} onClick={(event) => event.stopPropagation()}>
        <div className="settings-section-head">
          <div>
            <p className="eyebrow">Vault Editor</p>
            <h2 id="vault-editor-rewrite-title">{draft.isDefault ? '编辑默认密码库' : '新增密码库'}</h2>
            <p>名称和备注只在点击保存后写入本地密码库。</p>
          </div>
          <button type="button" className="icon-button" onClick={props.onClose} disabled={isSaving || isLoadingIcon} aria-label="关闭密码库弹窗">×</button>
        </div>

        <label className="field">
          <span>名称</span>
          <input autoFocus required value={name} onChange={handleNameChange} placeholder="例如：个人、工作、实验室" />
        </label>
        <label className="field">
          <span>备注</span>
          <textarea rows={3} value={description} onChange={handleDescriptionChange} placeholder="说明这个密码库的用途" />
        </label>
        <div className="field">
          <span>图标</span>
          <div className="vault-icon-picker">
            {BUILT_IN_VAULT_ICONS.map((icon) => (
              <button type="button" key={icon} className={draft.icon === icon ? 'vault-icon-option active' : 'vault-icon-option'} onClick={() => setDraft((current) => ({ ...current, icon }))} disabled={isSaving || isLoadingIcon}>{icon}</button>
            ))}
            <label className="vault-icon-upload">
              {isLoadingIcon ? '处理中…' : '上传 1:1 图片'}
              <input type="file" accept="image/*" onChange={(event) => void handleIconChange(event)} disabled={isSaving || isLoadingIcon} />
            </label>
          </div>
          {draft.icon.startsWith('data:') && <img className="vault-custom-icon-preview" src={draft.icon} alt="自定义密码库图标预览" />}
        </div>
        {errorMessage && <p className="form-error" role="alert">{errorMessage}</p>}
        <div className="action-row vault-editor-actions">
          <button type="button" className="ghost-button" onClick={props.onClose} disabled={isSaving || isLoadingIcon}>取消</button>
          <button type="submit" className="primary-button" disabled={isSaving || isLoadingIcon}>{isSaving ? '保存中…' : '保存密码库'}</button>
        </div>
      </form>
    </div>
  );
}

interface VaultEditorDialogProps {
  initialVault: PasswordVault;
  onClose: () => void;
  onSave: (vault: PasswordVault) => Promise<void>;
}

/** 密码库编辑弹窗：使用局部草稿，避免描述输入触发主界面整体重渲染。 */
function VaultEditorDialog(props: VaultEditorDialogProps): ReactNode {
  const [draft, setDraft] = useState<PasswordVault>(() => ({ ...props.initialVault }));
  const [isSaving, setIsSaving] = useState(false);

  /** 读取并裁剪用户选择的图标，统一保存为 1:1 PNG。 */
  function handleIconUpload(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.currentTarget.files?.[0];
    if (!file || !file.type.startsWith('image/')) {
      window.electronAPI.showTip('warn', '请选择图片文件作为密码库图标');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        return;
      }

      const image = new Image();
      image.onload = () => {
        const size = Math.min(image.naturalWidth, image.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 256;
        const context = canvas.getContext('2d');
        if (!context) {
          window.electronAPI.showTip('error', '无法处理密码库图标');
          return;
        }

        context.drawImage(
          image,
          (image.naturalWidth - size) / 2,
          (image.naturalHeight - size) / 2,
          size,
          size,
          0,
          0,
          256,
          256,
        );
        setDraft((current) => ({ ...current, icon: canvas.toDataURL('image/png') }));
        console.info('[vault-editor] custom icon loaded');
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
    event.currentTarget.value = '';
  }

  /** 校验并提交密码库编辑结果。 */
  async function handleSubmit(): Promise<void> {
    if (!draft.name.trim()) {
      window.electronAPI.showTip('warn', '密码库名称不能为空');
      return;
    }

    setIsSaving(true);
    try {
      await props.onSave({
        ...draft,
        name: draft.name.trim(),
        description: draft.description.trim(),
      });
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="modal-backdrop vault-editor-backdrop" role="presentation" onClick={props.onClose}>
      <div
        className="vault-editor-dialog panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-editor-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="settings-section-head">
          <div>
            <p className="eyebrow">Vault Editor</p>
            <h2 id="vault-editor-title">{draft.isDefault ? '编辑默认密码库' : '编辑密码库'}</h2>
            <p>密码库名称、备注和图标可以随时修改。</p>
          </div>
          <button type="button" className="icon-button" onClick={props.onClose} aria-label="取消编辑密码库">×</button>
        </div>

        <Field label="名称">
          <ClearableInput
            value={draft.name}
            onChange={(event) => setDraft((current) => ({ ...current, name: event.currentTarget.value }))}
            onClear={() => setDraft((current) => ({ ...current, name: '' }))}
            placeholder="例如：个人、工作、实验室"
          />
        </Field>
        <Field label="备注">
          <ClearableTextarea
            value={draft.description}
            onChange={(event) => setDraft((current) => ({ ...current, description: event.currentTarget.value }))}
            onClear={() => setDraft((current) => ({ ...current, description: '' }))}
            rows={3}
            placeholder="说明这个密码库的用途"
          />
        </Field>
        <div className="field">
          <span>图标</span>
          <div className="vault-icon-picker">
            {BUILT_IN_VAULT_ICONS.map((icon) => (
              <button
                type="button"
                key={icon}
                className={draft.icon === icon ? 'vault-icon-option active' : 'vault-icon-option'}
                onClick={() => setDraft((current) => ({ ...current, icon }))}
              >
                {icon}
              </button>
            ))}
            <label className="vault-icon-upload">
              上传 1:1 图片
              <input type="file" accept="image/*" onChange={handleIconUpload} />
            </label>
          </div>
          {draft.icon.startsWith('data:') && <img className="vault-custom-icon-preview" src={draft.icon} alt="自定义密码库图标预览" />}
        </div>
        <div className="action-row vault-editor-actions">
          <button type="button" className="ghost-button" onClick={props.onClose} disabled={isSaving}>取消</button>
          <button type="button" className="primary-button" onClick={() => void handleSubmit()} disabled={isSaving}>
            {isSaving ? '保存中…' : '保存密码库'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 将助手返回的 Markdown 块级语法渲染为 React 节点。 */
function MarkdownContent({ content }: { content: string }): ReactNode {
  const lines = normalizeMarkdownSource(content).split('\n');
  const nodes: ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }
      index += 1;
      nodes.push(
        <pre key={`code-${index}`} className="markdown-code">
          <code data-language={language || undefined}>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const table = readMarkdownTable(lines, index);
    if (table) {
      nodes.push(
        <div key={`table-${index}`} className="markdown-table-wrap">
          <table className="markdown-table">
            <thead>
              <tr>
                {table.headers.map((cell, cellIndex) => (
                  <th key={`table-head-${cellIndex}`}>{renderInlineMarkdown(cell, `table-head-${index}-${cellIndex}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={`table-row-${rowIndex}`}>
                  {table.headers.map((_, cellIndex) => (
                    <td key={`table-cell-${rowIndex}-${cellIndex}`}>
                      {renderInlineMarkdown(row[cellIndex] ?? '', `table-cell-${index}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      index = table.nextIndex;
      continue;
    }

    if (isMarkdownHorizontalRule(line)) {
      nodes.push(<hr key={`rule-${index}`} className="markdown-rule" />);
      index += 1;
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const Heading = `h${heading[1].length}` as 'h1' | 'h2' | 'h3';
      nodes.push(<Heading key={`heading-${index}`}>{renderInlineMarkdown(heading[2], `heading-${index}`)}</Heading>);
      index += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^[-*]\s+/, ''));
        index += 1;
      }
      nodes.push(
        <ul key={`ul-${index}`}>
          {items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item, `ul-${index}-${itemIndex}`)}</li>)}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\d+\.\s+/, ''));
        index += 1;
      }
      nodes.push(
        <ol key={`ol-${index}`}>
          {items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineMarkdown(item, `ol-${index}-${itemIndex}`)}</li>)}
        </ol>,
      );
      continue;
    }

    if (line.startsWith('> ')) {
      nodes.push(<blockquote key={`quote-${index}`}>{renderInlineMarkdown(line.slice(2), `quote-${index}`)}</blockquote>);
      index += 1;
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !/^(#{1,3})\s+|^[-*]\s+|^\d+\.\s+|^>\s|^```/.test(lines[index])) {
      paragraph.push(lines[index]);
      index += 1;
    }

    // 未满足完整表格语法的竖线文本按普通段落处理，确保解析游标始终前进。
    if (paragraph.length === 0) {
      paragraph.push(line);
      index += 1;
    }
    nodes.push(<p key={`paragraph-${index}`}>{renderInlineMarkdown(paragraph.join('\n'), `paragraph-${index}`)}</p>);
  }

  return <div className="markdown-content">{nodes}</div>;
}

/**
 * 读取 GFM 表格并返回表头、数据行和消费后的行号。
 * lines: 已按换行拆分的 Markdown 源文本。
 * startIndex: 当前解析位置。
 * 返回值: 合法表格结构，或 null 表示当前位置不是表格。
 */
function readMarkdownTable(lines: string[], startIndex: number): {
  headers: string[];
  rows: string[][];
  nextIndex: number;
} | null {
  const headers = parseMarkdownTableRow(lines[startIndex]);
  const separator = parseMarkdownTableRow(lines[startIndex + 1]);
  if (!headers || !separator || !separator.every(isMarkdownTableSeparatorCell)) {
    return null;
  }

  const rows: string[][] = [];
  let nextIndex = startIndex + 2;
  while (nextIndex < lines.length) {
    const row = parseMarkdownTableRow(lines[nextIndex]);
    if (!row) {
      break;
    }
    rows.push(row);
    nextIndex += 1;
  }

  return { headers, rows, nextIndex };
}

/**
 * 解析单行 Markdown 表格单元格，支持首尾可选竖线。
 * line: 表格原始行。
 * 返回值: 去除首尾空白后的单元格数组，或 null。
 */
function parseMarkdownTableRow(line: string | undefined): string[] | null {
  if (!line || !line.includes('|')) {
    return null;
  }

  const trimmed = line.trim();
  const body = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed;
  const normalizedBody = body.endsWith('|') ? body.slice(0, -1) : body;
  const cells = normalizedBody.split('|').map((cell) => cell.trim());
  return cells.length > 0 && cells.some(Boolean) ? cells : null;
}

/**
 * 判断单元格是否为 Markdown 表格分隔符。
 * cell: 表格分隔行中的单元格。
 * 返回值: 是否符合可选对齐符号加至少三个短横线的格式。
 */
function isMarkdownTableSeparatorCell(cell: string): boolean {
  return /^:?-{3,}:?$/.test(cell.trim());
}

/**
 * 判断当前行是否为 Markdown 水平分隔线。
 * line: Markdown 原始行。
 * 返回值: 是否由三个以上相同分隔字符组成。
 */
function isMarkdownHorizontalRule(line: string): boolean {
  return /^\s{0,3}(?:\*\s*){3,}$/.test(line) || /^\s{0,3}(?:-\s*){3,}$/.test(line) || /^\s{0,3}(?:_\s*){3,}$/.test(line);
}

/**
 * 修复模型偶尔压缩表格边界的输出，同时保留规范 Markdown 的原始换行。
 * content: 模型返回的完整 Markdown 文本。
 * 返回值: 可供块级解析器消费的规范化文本。
 */
function normalizeMarkdownSource(content: string): string {
  return content
    .replace(/\r\n/g, '\n')
    .replace(/\|\s+\|(?=\s*:?-{3,}:?\s*\|)/g, '|\n|')
    .replace(/(\|(?:\s*:?-{3,}:?\s*\|)+)\s+(?=\|)/g, '$1\n');
}

/**
 * 渲染 Markdown 行内的粗体、斜体、行内代码和安全链接。
 * value: 单个 Markdown 文本片段。
 * keyPrefix: React 节点 key 前缀。
 * 返回值: 行内 React 节点数组。
 */
function renderInlineMarkdown(value: string, keyPrefix: string): ReactNode[] {
  const tokenPattern = /(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenPattern.exec(value)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(value.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(<strong key={`${keyPrefix}-strong-${match.index}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      nodes.push(<em key={`${keyPrefix}-em-${match.index}`}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('`')) {
      nodes.push(<code key={`${keyPrefix}-code-${match.index}`}>{token.slice(1, -1)}</code>);
    } else {
      const link = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
      nodes.push(link ? <a key={`${keyPrefix}-link-${match.index}`} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a> : token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < value.length) {
    nodes.push(value.slice(lastIndex));
  }
  return nodes;
}

/** 展示旧版安全状态或锁定提示的通用卡片。 */
function SecurityCard(props: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="security-shell">
      <div className="security-card panel">
        <p className="eyebrow">Local Vault Security</p>
        <h1>{props.title}</h1>
        <p className="security-copy">{props.description}</p>
        <div className="security-form">{props.children}</div>
      </div>
    </div>
  );
}

/** 为表单控件提供统一标签和布局。 */
function Field(props: {
  label: string;
  children: ReactNode;
  full?: boolean;
}) {
  return (
    <label className={props.full ? 'field full' : 'field'}>
      <span>{props.label}</span>
      {props.children}
    </label>
  );
}

/** 按字符规则生成指定范围内的随机密钥。 */
function CopyableInput(props: {
  value: string;
  onChange: ChangeEventHandler<HTMLInputElement>;
  onCopy: () => void;
  copyLabel: string;
  type?: string;
  placeholder?: string;
  className?: string;
  onClear?: () => void;
}) {
  return (
    <div className={props.onClear ? 'input-action-wrap has-two-actions' : 'input-action-wrap'}>
      <input
        type={props.type ?? 'text'}
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder}
        className={props.className}
      />
      <div className="input-action-group">
        {props.onClear && props.value && (
          <button type="button" className="input-action-button clear-action-button" onClick={props.onClear} aria-label={`清空${props.copyLabel}`} title={`清空${props.copyLabel}`} >
            ×
          </button>
        )}
        <button type="button" className="input-action-button" onClick={props.onCopy} aria-label={`复制${props.copyLabel}`} title={`复制${props.copyLabel}`}>
          <img src="assets/png/copy.png" alt="" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/** 为普通文本输入框提供不改变原始布局的一键清空按钮。 */
function ClearableInput(props: {
  value: string;
  onChange: ChangeEventHandler<HTMLInputElement>;
  onClear: () => void;
  placeholder?: string;
  type?: string;
  className?: string;
  readOnly?: boolean;
}) {
  return (
    <div className="input-action-wrap">
      <input
        type={props.type ?? 'text'}
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder}
        className={props.className}
        readOnly={props.readOnly}
      />
      {!(!props.value || props.readOnly) && (<button type="button" className="input-action-button clear-action-button" onClick={props.onClear} aria-label="清空内容" title="清空内容" >
        ×
      </button>)}
    </div>
  );
}

/** 为多行文本框提供清空按钮，保持原有 textarea 形态和换行能力。 */
function ClearableTextarea(props: {
  value: string;
  onChange: ChangeEventHandler<HTMLTextAreaElement>;
  onClear: () => void;
  placeholder?: string;
  rows?: number;
  className?: string;
  spellCheck?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  return (
    <div className="textarea-action-wrap">
      <textarea
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder}
        rows={props.rows}
        className={props.className}
        spellCheck={props.spellCheck}
        onKeyDown={props.onKeyDown}
      />
      <button type="button" className="textarea-clear-button" onClick={props.onClear} aria-label="清空内容" title="清空内容" disabled={!props.value}>
        ×
      </button>
    </div>
  );
}

function buildGeneratedPassword(options: GeneratorOptions):
  | { ok: true; password: string; rules: PasswordRule[] }
  | { ok: false; message: string } {
  if (options.minLength > options.maxLength) {
    return {
      ok: false,
      message: '最小长度不能大于最大长度',
    };
  }

  if (options.minLength < 4 || options.maxLength > 128) {
    return {
      ok: false,
      message: '密码长度范围应在 4-128 之间',
    };
  }

  const pools: Array<{ enabled: boolean; chars: string; rule: GeneratedRule }> = [
    { enabled: options.uppercase, chars: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', rule: 'uppercaseChars' },
    { enabled: options.lowercase, chars: 'abcdefghijklmnopqrstuvwxyz', rule: 'lowercaseChars' },
    { enabled: options.numbers, chars: '0123456789', rule: 'numberChars' },
    { enabled: options.symbols, chars: '!@#$%^&*()_+-=[]{}|;:,.<>?~', rule: 'symbolChars' },
  ];

  const enabledPools = pools.filter((pool) => pool.enabled);

  if (enabledPools.length === 0) {
    return {
      ok: false,
      message: '请至少选择一种字符类型',
    };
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

  const shuffled = password
    .split('')
    .sort(() => Math.random() - 0.5)
    .join('');

  return {
    ok: true,
    password: shuffled,
    rules,
  };
}

/** 将生成结果和当前草稿元数据组合成密码记录。 */
function createGeneratedRecord(input: {
  draft: RecordDraft;
  password: string;
  index: number;
  count: number;
  generatorOptions: GeneratorOptions;
}): PasswordRecord {
  const now = new Date().toISOString();
  const baseAccount = input.draft.account.trim() || '随机密钥';
  const account = input.count > 1 ? `${baseAccount} #${input.index + 1}` : baseAccount;
  const draftTags = input.draft.tagsText
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  const tags = Array.from(new Set([...draftTags, '自动生成']));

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
function scrollSidebarIntoView(sidebar: HTMLElement | null): void {
  sidebar?.scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  });
}

/** 创建编辑器使用的空记录草稿。 */
function createEmptyDraft(vaultId = 'default'): RecordDraft {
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
function createEmptyVaultDraft(): VaultEditorDraft {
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

/** 创建默认密码库的前端兜底对象，仅用于删除当前库后的界面切换。 */
function createDefaultVaultDraft(): PasswordVault {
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
function recordToDraft(record: PasswordRecord): RecordDraft {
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
function draftToRecord(draft: RecordDraft): PasswordRecord {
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
    tags: draft.tagsText
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    userName: draft.userName,
    vaultId: draft.vaultId,
  };
}

/** 拆分带协议或不带协议的网址。 */
function splitUrl(url: string): { protocol: UrlProtocol; address: string } {
  const match = url.trim().match(/^(https?):\/\/(.*)$/i);
  if (!match) {
    return {
      protocol: 'https://',
      address: url.trim(),
    };
  }

  return {
    protocol: `${match[1].toLowerCase()}://` as UrlProtocol,
    address: match[2],
  };
}

/** 组合协议和地址，并保留用户显式输入的其他协议。 */
function buildUrl(protocol: UrlProtocol, address: string): string {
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
function formatTime(time: string): string {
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
