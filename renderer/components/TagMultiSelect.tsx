import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/** 标签多选控件参数。 */
export interface TagMultiSelectProps {
  selectedTags: string[];
  options: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
}

/** 标签多选下拉框：支持搜索、复用已有标签和创建新标签。 */
export function TagMultiSelect(props: TagMultiSelectProps): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  const normalizedOptions = useMemo(
    () => Array.from(new Set([...props.options, ...props.selectedTags].map((tag) => tag.trim()).filter(Boolean))),
    [props.options, props.selectedTags],
  );
  const filteredOptions = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return normalizedOptions.filter((tag) => !normalizedQuery || tag.toLowerCase().includes(normalizedQuery));
  }, [normalizedOptions, query]);
  const canCreate = Boolean(query.trim()) && !normalizedOptions.some((tag) => tag.toLowerCase() === query.trim().toLowerCase());

  useEffect(() => {
    /** 点击控件外部时收起标签选项面板。 */
    function handleDocumentClick(event: MouseEvent): void {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    document.addEventListener('mousedown', handleDocumentClick);
    return () => document.removeEventListener('mousedown', handleDocumentClick);
  }, []);

  /** 切换一个已有标签的选中状态。 */
  function toggleTag(tag: string): void {
    const nextTags = props.selectedTags.includes(tag)
      ? props.selectedTags.filter((item) => item !== tag)
      : [...props.selectedTags, tag];
    props.onChange(nextTags);
  }

  /** 创建并选中新标签。 */
  function createTag(): void {
    const tag = query.trim();
    if (!tag) {
      return;
    }

    const existingTag = normalizedOptions.find((item) => item.toLowerCase() === tag.toLowerCase());
    if (existingTag) {
      if (!props.selectedTags.includes(existingTag)) {
        props.onChange([...props.selectedTags, existingTag]);
      }
    } else {
      props.onChange([...props.selectedTags, tag]);
    }
    setQuery('');
    setIsOpen(true);
  }

  /** 处理输入框快捷键，支持回车创建和退格删除最后一个标签。 */
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (canCreate) {
        createTag();
      }
      return;
    }

    if (event.key === 'Backspace' && !query && props.selectedTags.length > 0) {
      props.onChange(props.selectedTags.slice(0, -1));
    }
  }

  return (
    <div ref={containerRef} className="tag-multiselect">
      <div className="tag-multiselect-control" onClick={() => setIsOpen(true)}>
        <div className="tag-multiselect-values">
          {props.selectedTags.map((tag) => (
            <button
              type="button"
              key={tag}
              className="tag-multiselect-chip"
              onClick={(event) => {
                event.stopPropagation();
                toggleTag(tag);
              }}
              aria-label={`移除标签${tag}`}
              title={`移除标签${tag}`}
            >
              {tag} <span aria-hidden="true">×</span>
            </button>
          ))}
          <input
            value={query}
            onFocus={() => setIsOpen(true)}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
            placeholder={props.selectedTags.length > 0 ? '搜索或新增标签' : props.placeholder ?? '选择或新增标签'}
            aria-label="搜索或新增标签"
          />
        </div>
        <span className="tag-multiselect-arrow" aria-hidden="true">⌄</span>
      </div>

      {isOpen && (
        <div className="tag-multiselect-menu" role="listbox" aria-multiselectable="true">
          {canCreate && (
            <button type="button" className="tag-multiselect-create" onClick={createTag}>
              新建标签“{query.trim()}”
            </button>
          )}
          {filteredOptions.map((tag) => (
            <button
              type="button"
              key={tag}
              className={props.selectedTags.includes(tag) ? 'tag-multiselect-option selected' : 'tag-multiselect-option'}
              onClick={() => toggleTag(tag)}
              role="option"
              aria-selected={props.selectedTags.includes(tag)}
            >
              <span className="tag-multiselect-check" aria-hidden="true">{props.selectedTags.includes(tag) ? '✓' : ''}</span>
              <span>{tag}</span>
            </button>
          ))}
          {filteredOptions.length === 0 && !canCreate && <span className="tag-multiselect-empty">暂无可复用标签</span>}
        </div>
      )}
    </div>
  );
}
