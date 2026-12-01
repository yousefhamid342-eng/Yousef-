'use client';

import { useApp } from '@/components/app-shell';
import { FilesGrid } from '@/components/files-grid/files-grid';

export function FilesPageClient({ initialNew }: { initialNew?: boolean }) {
  const { boot } = useApp();
  return (
    <div className="space-y-2">
      <div className="flex items-end justify-between">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">الملفات</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            جدول شبيه بإكسل — تعديل مباشر، إجماليات تلقائية، ولصق صفوف من إكسل.
          </p>
        </div>
      </div>
      <FilesGrid customers={boot?.customers ?? []} initialNew={initialNew} />
    </div>
  );
}
