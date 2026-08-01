import type { ChangeEventHandler, KeyboardEvent, ReactNode } from 'react';

/** 展示本地密码安全状态或锁定提示的通用卡片。 */
export function SecurityCard(props: {
  title: string;
  description: string;
  children: ReactNode;
}): ReactNode {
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
export function Field(props: {
  label: string;
  children: ReactNode;
  full?: boolean;
}): ReactNode {
  return (
    <label className={props.full ? 'field full' : 'field'}>
      <span>{props.label}</span>
      {props.children}
    </label>
  );
}

/** 为输入框提供复制按钮，可选支持清空按钮。 */
export function CopyableInput(props: {
  value: string;
  onChange: ChangeEventHandler<HTMLInputElement>;
  onCopy: () => void;
  copyLabel: string;
  type?: string;
  placeholder?: string;
  className?: string;
  onClear?: () => void;
}): ReactNode {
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
          <button type="button" className="input-action-button clear-action-button" onClick={props.onClear} aria-label={`清空${props.copyLabel}`} title={`清空${props.copyLabel}`}>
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

/** 为单行输入框提供不改变原始布局的一键清空按钮。 */
export function ClearableInput(props: {
  value: string;
  onChange: ChangeEventHandler<HTMLInputElement>;
  onClear: () => void;
  placeholder?: string;
  type?: string;
  className?: string;
  readOnly?: boolean;
}): ReactNode {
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
      {!(!props.value || props.readOnly) && (
        <button type="button" className="input-action-button clear-action-button" onClick={props.onClear} aria-label="清空内容" title="清空内容">
          ×
        </button>
      )}
    </div>
  );
}

/** 为多行文本框提供清空按钮，保持原有 textarea 形态和换行能力。 */
export function ClearableTextarea(props: {
  value: string;
  onChange: ChangeEventHandler<HTMLTextAreaElement>;
  onClear: () => void;
  placeholder?: string;
  rows?: number;
  className?: string;
  spellCheck?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}): ReactNode {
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
