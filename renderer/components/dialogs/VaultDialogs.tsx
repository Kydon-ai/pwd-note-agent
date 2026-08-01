import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { BUILT_IN_VAULT_ICONS } from '../../constants';
import { ClearableInput, ClearableTextarea, Field } from '../form-controls';

/** 重命名弹窗的参数。 */
export interface RenameDialogProps {
  kind: 'record' | 'session';
  initialValue: string;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}

/** 重命名弹窗：在局部状态中编辑名称，提交后由父组件执行实际保存。 */
export function RenameDialog(props: RenameDialogProps): ReactNode {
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

/** 密码库编辑弹窗的参数。 */
export interface VaultEditorDialogProps {
  initialVault: PasswordVault;
  onClose: () => void;
  onSave: (vault: PasswordVault) => Promise<boolean>;
}

/** 将用户选择的图标裁剪为安全的 1:1 PNG，失败时交由弹窗显示错误。 */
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

/** 密码库编辑弹窗：局部管理表单状态，避免描述输入触发主界面重渲染。 */
export function VaultEditorDialog(props: VaultEditorDialogProps): ReactNode {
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

  /** 处理密码库名称输入。 */
  function handleNameChange(event: ChangeEvent<HTMLInputElement>): void {
    setName(event.currentTarget.value);
  }

  /** 处理密码库备注输入。 */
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
