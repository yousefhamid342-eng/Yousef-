'use client';

import { useMemo, useState } from 'react';
import { FILE_COLUMNS, COLUMN_GROUPS, DEFAULT_LAYOUT } from '@/lib/shared/columns';
import type { GridLayout } from './types';
import { Button, Icon, Input, Modal } from '@/components/ui';

/** Column manager: visibility, ordering (drag or buttons), widths, presets. */
export function ColumnsPanel({
  open,
  onClose,
  layout,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  layout: GridLayout;
  onChange: (next: GridLayout) => void;
}) {
  const [query, setQuery] = useState('');
  const [dragKey, setDragKey] = useState<string | null>(null);

  const visible = useMemo(() => layout.order.filter((k) => !layout.hidden.includes(k)), [layout]);
  const hidden = useMemo(
    () => FILE_COLUMNS.filter((c) => !visible.includes(c.key)).map((c) => c.key),
    [visible],
  );

  const ordered = useMemo(
    () => [
      ...visible,
      ...FILE_COLUMNS.filter((c) => !visible.includes(c.key)).map((c) => c.key),
    ],
    [visible],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter((k) => {
      const c = FILE_COLUMNS.find((x) => x.key === k)!;
      return c.label.includes(q) || c.labelEn.toLowerCase().includes(q) || k.includes(q);
    });
  }, [ordered, query]);

  function toggle(key: string) {
    const isHidden = layout.hidden.includes(key);
    const nextHidden = isHidden ? layout.hidden.filter((k) => k !== key) : [...layout.hidden, key];
    const nextOrder = layout.order.includes(key) ? layout.order : [...layout.order, key];
    onChange({ ...layout, hidden: nextHidden, order: nextOrder });
  }

  function move(key: string, dir: -1 | 1) {
    const list = [...visible];
    const i = list.indexOf(key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    const rest = layout.order.filter((k) => !list.includes(k));
    onChange({ ...layout, order: [...list, ...rest] });
  }

  function drop(targetKey: string) {
    if (!dragKey || dragKey === targetKey) return;
    const list = [...visible];
    const from = list.indexOf(dragKey);
    const to = list.indexOf(targetKey);
    if (from < 0 || to < 0) return;
    list.splice(to, 0, ...list.splice(from, 1));
    const rest = layout.order.filter((k) => !list.includes(k));
    onChange({ ...layout, order: [...list, ...rest] });
    setDragKey(null);
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="تخصيص الأعمدة"
      subtitle="اختر الأعمدة الظاهرة، وأعد ترتيبها. يُحفظ التخطيط تلقائيًا."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={() => onChange({ ...DEFAULT_LAYOUT, widths: layout.widths })}>
            <Icon.undo /> استعادة الأساسيات
          </Button>
          <Button variant="primary" onClick={onClose}>تم</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث عن عمود…" className="input-sm" />

        {COLUMN_GROUPS.map((group) => {
          const items = filtered.filter((k) => FILE_COLUMNS.find((c) => c.key === k)?.group === group.key);
          if (items.length === 0) return null;
          return (
            <section key={group.key}>
              <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-400">{group.label}</h3>
              <ul className="divide-y divide-ink-100 overflow-hidden rounded-lg border border-ink-200 dark:divide-ink-700 dark:border-ink-600">
                {items.map((key) => {
                  const col = FILE_COLUMNS.find((c) => c.key === key)!;
                  const isVisible = visible.includes(key);
                  const vIndex = visible.indexOf(key);
                  return (
                    <li
                      key={key}
                      draggable={isVisible}
                      onDragStart={() => setDragKey(key)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => drop(key)}
                      className={`flex items-center gap-2 px-2 py-1.5 text-[12px] ${isVisible ? 'bg-white dark:bg-ink-800' : 'bg-ink-50 text-ink-400 dark:bg-ink-900'}`}
                    >
                      <input
                        type="checkbox"
                        checked={isVisible}
                        onChange={() => toggle(key)}
                        className="size-3.5 accent-brand-600"
                        id={`col-${key}`}
                      />
                      <label htmlFor={`col-${key}`} className="flex-1 cursor-pointer select-none">
                        <span className="font-medium text-ink-700 dark:text-ink-100">{col.label}</span>
                        <span className="ms-1 text-[10px] text-ink-400">{col.labelEn}</span>
                        {col.essential && <span className="ms-1 text-[9px] text-brand-600">أساسي</span>}
                      </label>
                      {isVisible && (
                        <span className="flex items-center gap-0.5">
                          <button onClick={() => move(key, -1)} disabled={vIndex <= 0}
                            className="rounded p-1 text-ink-400 hover:bg-ink-100 disabled:opacity-30 dark:hover:bg-ink-700" aria-label="لأعلى">
                            <Icon.chevronUp className="size-3.5" />
                          </button>
                          <button onClick={() => move(key, 1)} disabled={vIndex === visible.length - 1}
                            className="rounded p-1 text-ink-400 hover:bg-ink-100 disabled:opacity-30 dark:hover:bg-ink-700" aria-label="لأسفل">
                            <Icon.chevronDown className="size-3.5" />
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        <p className="text-[11px] text-ink-400">
          الأعمدة المالية المحسوبة للقراءة فقط. الأعمدة القابلة للتعديل (الاسم، العميل، تاريخ الوصول، الجنسية، الدولة، سعر البيع، عدد الأفراد، الحالة)
          تُحدَّث على الخادم فورًا وتُحفظ تلقائيًا.
        </p>
      </div>
    </Modal>
  );
}
