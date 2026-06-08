import { startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Missing root element');
}

createRoot(rootElement).render(<App />);

function App() {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<AppSettings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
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
  const sidebarRef = useRef<HTMLElement | null>(null);
  const selectedSummary = useMemo(
    () => recordSummaries.find((record) => record.id === selectedRecordId) ?? null,
    [recordSummaries, selectedRecordId],
  );
  const isUnlocked = status?.unlocked ?? false;
  const hasUnavailableSecret = draft.secretStatus === 'unavailable';

  const refreshStatus = useCallback(async () => {
    const nextStatus = await window.electronAPI.getVaultStatus();
    setStatus(nextStatus);
    return nextStatus;
  }, []);

  const refreshSettings = useCallback(async () => {
    const nextSettings = await window.electronAPI.getVaultSettings();
    setSettings(nextSettings);
    setSettingsDraft(nextSettings);
    return nextSettings;
  }, []);

  const refreshRecords = useCallback(async (queryText: string) => {
    if (!isUnlocked) {
      setRecordSummaries((current) => (current.length === 0 ? current : []));
      return [];
    }

    const records = await window.electronAPI.listVaultRecords({
      text: queryText,
      limit: 200,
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
  }, [isUnlocked]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [nextStatus, nextSettings] = await Promise.all([
        window.electronAPI.getVaultStatus(),
        window.electronAPI.getVaultSettings(),
      ]);

      if (cancelled) {
        return;
      }

      setStatus(nextStatus);
      setSettings(nextSettings);
      setSettingsDraft(nextSettings);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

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
  }, [deferredSearchInput, isUnlocked]);

  useEffect(() => {
    if (!isUnlocked) {
      return;
    }

    if (!selectedRecordId) {
      setDraft(createEmptyDraft());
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

  async function handleSaveRecord(): Promise<void> {
    if (!draft.content.trim()) {
      if (draft.secretStatus === 'unavailable') {
        window.electronAPI.showTip('error', '当前记录的原始密钥无法解密。请先手动录入新的密钥内容，再保存。');
        return;
      }

      window.electronAPI.showTip('error', '密钥内容不能为空');
      return;
    }

    setIsBusy(true);
    try {
      const saved = await window.electronAPI.saveVaultRecord(draftToRecord(draft));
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

  async function handleDeleteRecord(): Promise<void> {
    if (!selectedRecordId) {
      return;
    }

    const confirmed = await window.electronAPI.showConfirm({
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
        setDraft(createEmptyDraft());
      }
      window.electronAPI.showTip('success', '密钥已删除');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleSaveSettings(): Promise<void> {
    if (!settingsDraft) {
      return;
    }

    setIsBusy(true);
    try {
      const saved = await window.electronAPI.saveVaultSettings(settingsDraft);
      setSettings(saved);
      setSettingsDraft(saved);
      setShowSettings(false);
      await refreshStatus();
      window.electronAPI.showTip('success', '设置已保存');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleAssistantSend(): Promise<void> {
    const trimmed = chatInput.trim();
    if (!trimmed || !settings) {
      return;
    }

    const userMessage: UiChatMessage = {
      id: window.electronAPI.getUUID(),
      role: 'user',
      content: trimmed,
    };

    const nextMessages = [...chatMessages, userMessage];
    setChatMessages(nextMessages);
    setChatInput('');
    setIsBusy(true);

    try {
      const response = await window.electronAPI.runAssistantChat({
        provider: settings.assistant.preferredProvider,
        messages: nextMessages.map((message) => ({
          role: message.role,
          content: message.content,
        })),
      });

      setChatMessages((prev) => [
        ...prev,
        {
          id: window.electronAPI.getUUID(),
          role: 'assistant',
          content: response.reply || '已完成。',
          actions: response.actions,
          toolTrace: response.toolTrace,
          provider: response.provider,
          model: response.model,
        },
      ]);
      setIsAssistantOpen(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : '助手调用失败';
      setChatMessages((prev) => [
        ...prev,
        {
          id: window.electronAPI.getUUID(),
          role: 'assistant',
          content: `调用失败：${message}`,
        },
      ]);
    } finally {
      setIsBusy(false);
    }
  }

  function handleNewRecord(): void {
    startTransition(() => {
      setSelectedRecordId(null);
      setDraft(createEmptyDraft());
    });
  }

  function applyAssistantAction(action: AssistantAction): void {
    if (action.type === 'open-record') {
      startTransition(() => {
        setSelectedRecordId(action.recordId);
      });
      return;
    }

    setSearchInput(action.query.text ?? '');
  }

  function updateDraft<K extends keyof RecordDraft>(key: K, value: RecordDraft[K]): void {
    setDraft((current) => ({
      ...current,
      [key]: value,
    }));
  }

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

  function updateGeneratorOption<K extends keyof GeneratorOptions>(key: K, value: GeneratorOptions[K]): void {
    setGeneratorOptions((current) => ({
      ...current,
      [key]: value,
    }));
  }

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

  async function handleBatchGenerateAndSave(): Promise<void> {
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
          draft,
          password: generated.password,
          index,
          count: DEFAULT_BATCH_GENERATE_COUNT,
          generatorOptions,
        });

        const saved = await window.electronAPI.saveVaultRecord(record);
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

  async function handleViewVault(): Promise<void> {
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
      <div className={isAssistantOpen ? 'workspace-shell assistant-open' : 'workspace-shell assistant-closed'}>
        <header className="topbar">
          <div className="brand-block">
            {/* <p className="eyebrow">Vault + AI Workspace</p> */}
            <h1>Pwd Note</h1>
          </div>
          <div className="toolbar">
            <button type="button" className="ghost-button" onClick={handleNewRecord}>
              新建密钥
            </button>
            <button type="button" className="ghost-button" onClick={() => setShowSettings(true)}>
              用户配置
            </button>
          </div>
        </header>

        <div className={isAssistantOpen ? 'workspace-grid assistant-open' : 'workspace-grid assistant-closed'}>
          <aside ref={sidebarRef} className="sidebar panel">
            <div className="panel-head">
              <div>
                {/* <p className="eyebrow">Vault Index</p> */}
                <h2>密钥目录</h2>
              </div>
              <span className="count-badge">{recordSummaries.length}</span>
            </div>
            <div className="search-box">
              <input
                type="text"
                value={searchInput}
                onChange={(event) => setSearchInput(event.currentTarget.value)}
                placeholder="搜索账号、域名、标签、说明"
              />
            </div>
            <div className="record-list">
              {recordSummaries.map((record) => (
                <button
                  key={record.id}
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
                    {record.tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="tag-pill">
                        {tag}
                      </span>
                    ))}
                  </div>
                </button>
              ))}
              {recordSummaries.length === 0 && (
                <div className="empty-block">
                  <p>没有匹配记录</p>
                  <span>试试换个关键词，或者直接新建一条。</span>
                </div>
              )}
            </div>
          </aside>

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
                    <Field label="账户 / 标题">
                      <input
                        type="text"
                        value={draft.account}
                        onChange={(event) => updateDraft('account', event.currentTarget.value)}
                        placeholder="例如：GitHub / 公司邮箱 / 生产数据库"
                      />
                    </Field>

                    <Field label="标签">
                      <input
                        type="text"
                        value={draft.tagsText}
                        onChange={(event) => updateDraft('tagsText', event.currentTarget.value)}
                        placeholder="例如：工作, 支付, 重要"
                      />
                    </Field>

                    <Field label="密钥内容" full>
                      <textarea
                        className="content-textarea"
                        value={draft.content}
                        onChange={(event) => updateDraft('content', event.currentTarget.value)}
                        rows={3}
                        placeholder="输入密码、Token、API Key 或其他密钥内容"
                      />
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
                        <input
                          type="text"
                          value={draft.urlAddress}
                          onChange={(event) => syncUrlInput(event.currentTarget.value)}
                          placeholder="example.com/login"
                        />
                      </div>
                    </Field>

                    <Field label="说明" full>
                      <textarea
                        className="description-textarea"
                        value={draft.description}
                        onChange={(event) => updateDraft('description', event.currentTarget.value)}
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

                    <button type="button" style={{width: '100%'}} className="primary-button" disabled={isBusy} onClick={handleGeneratePassword}>
                      生成
                    </button>
                  </section>

                  <section className="detail-side-panel">
                    <div className="detail-side-head">
                      {/* <p className="eyebrow">Record Meta</p> */}
                      <h3>附加信息</h3>
                    </div>

                    <div className="detail-side-grid">
                      <Field label="用户名 / 环境" full>
                        <input
                          type="text"
                          value={draft.userName}
                          onChange={(event) => updateDraft('userName', event.currentTarget.value)}
                          placeholder="例如：admin / prod / default"
                        />
                      </Field>

                      <Field label="最短长度">
                        <input
                          type="number"
                          min={1}
                          value={draft.minLength}
                          onChange={(event) => updateDraft('minLength', Number(event.currentTarget.value) || 1)}
                        />
                      </Field>

                      <Field label="最长长度">
                        <input
                          type="number"
                          min={-1}
                          value={draft.maxLength}
                          onChange={(event) => updateDraft('maxLength', Number(event.currentTarget.value) || -1)}
                        />
                      </Field>
                    </div>
                  </section>
                </aside>
              </div>
            </div>

            <div className="action-row">
              <button type="button" className="primary-button" disabled={isBusy} onClick={() => void handleSaveRecord()}>
                保存记录
              </button>
              <button type="button" className="ghost-button" onClick={handleNewRecord}>
                清空新建
              </button>
              <button
                type="button"
                className="ghost-button danger"
                disabled={!selectedRecordId}
                onClick={() => void handleDeleteRecord()}
              >
                删除当前
              </button>
            </div>
          </main>

          {isAssistantOpen && (
            <section className="assistant-panel panel">
              <div className="panel-head assistant-head">
                <div>
                  <p className="eyebrow">Embedded MCP Assistant</p>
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

              <div className="chat-scroll">
                {chatMessages.map((message) => (
                  <article
                    key={message.id}
                    className={message.role === 'user' ? 'chat-bubble user-bubble' : 'chat-bubble assistant-bubble'}
                  >
                    <div className="bubble-head">
                      <strong>{message.role === 'user' ? '你' : '助手'}</strong>
                      {message.model && <span>{message.model}</span>}
                    </div>
                    <p>{message.content}</p>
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
                <textarea
                  rows={4}
                  value={chatInput}
                  onChange={(event) => setChatInput(event.currentTarget.value)}
                  placeholder="例如：帮我找出支付相关的密钥，并打开最可能要改的那一条"
                />
                <button type="button" className="primary-button" disabled={isBusy} onClick={() => void handleAssistantSend()}>
                  发送给助手
                </button>
              </div>
            </section>
          )}
        </div>
      </div>

      {!isAssistantOpen && (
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
                <p className="eyebrow">Provider & Privacy</p>
                <h2>用户配置</h2>
              </div>
            </div>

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
                <textarea
                  rows={4}
                  value={settingsDraft.assistant.systemPrompt}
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

              <Field label="最大工具轮次">
                <input
                  type="number"
                  min={1}
                  max={8}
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

              <Field label="云端可读明文">
                <label className="toggle-line">
                  <input
                    type="checkbox"
                    checked={settingsDraft.assistant.allowSecretMaterialToCloud}
                    onChange={(event) => {
                      const allowSecretMaterialToCloud = event.currentTarget.checked;

                      setSettingsDraft((current) =>
                        current
                          ? {
                              ...current,
                              assistant: {
                                ...current.assistant,
                                allowSecretMaterialToCloud,
                              },
                            }
                          : current,
                      );
                    }}
                  />
                  <span>允许云端模型读取明文密钥</span>
                </label>
              </Field>

              <Field label="本地可读明文">
                <label className="toggle-line">
                  <input
                    type="checkbox"
                    checked={settingsDraft.assistant.allowSecretMaterialToLocal}
                    onChange={(event) => {
                      const allowSecretMaterialToLocal = event.currentTarget.checked;

                      setSettingsDraft((current) =>
                        current
                          ? {
                              ...current,
                              assistant: {
                                ...current.assistant,
                                allowSecretMaterialToLocal,
                              },
                            }
                          : current,
                      );
                    }}
                  />
                  <span>允许本地 Ollama 读取明文密钥</span>
                </label>
              </Field>

              <div className="settings-column">
                <h3>云端 LLM</h3>
                <Field label="Base URL">
                  <input
                    type="text"
                    value={settingsDraft.assistant.cloud.baseUrl}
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
                  <input
                    type="text"
                    value={settingsDraft.assistant.cloud.model}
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
                  <input
                    type="password"
                    value={settingsDraft.assistant.cloud.apiKey}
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
                  <input
                    type="text"
                    value={settingsDraft.assistant.ollama.baseUrl}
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
                  <input
                    type="text"
                    value={settingsDraft.assistant.ollama.model}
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
                  <input
                    type="text"
                    value={settingsDraft.assistant.ollama.keepAlive}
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
    </>
  );
}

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
  };
}

function scrollSidebarIntoView(sidebar: HTMLElement | null): void {
  sidebar?.scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  });
}

function createEmptyDraft(): RecordDraft {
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
    minLength: 1,
    maxLength: -1,
    secretStatus: 'ready',
    secretKeyVersion: null,
  };
}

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
    minLength: Number.isFinite(minLength) && minLength > 0 ? minLength : contentLength,
    maxLength: Number.isFinite(maxLength) && maxLength > 0 ? maxLength : -1,
    secretStatus: record.secretStatus ?? 'ready',
    secretKeyVersion: typeof record.secretKeyVersion === 'number' ? record.secretKeyVersion : null,
    secretError: record.secretError,
  };
}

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
  };
}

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
