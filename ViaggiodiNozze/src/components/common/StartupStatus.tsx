export default function StartupStatus({ label }: { label: string }) {
  return (
    <div role="status" className="mx-auto mt-3 flex h-64 w-full max-w-md items-center justify-center rounded-3xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
      <span className="text-sm font-bold text-slate-600 dark:text-slate-300">{label}</span>
    </div>
  );
}
