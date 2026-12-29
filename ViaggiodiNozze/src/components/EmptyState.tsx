import React from 'react';
import CategoryMark, { type CategoryMarkName } from './common/CategoryMark';

interface EmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  icon: React.ReactNode;
  categoryMark?: CategoryMarkName;
  onAction?: () => void;
  accentVariant?: 'amber' | 'purple' | 'sky' | 'rose' | 'emerald' | 'blue';
}

export default function EmptyState({
  title,
  description,
  actionLabel = 'Aggiungi',
  icon,
  categoryMark,
  onAction,
  accentVariant = 'amber'
}: EmptyStateProps) {
  const accentClasses = {
    amber: {
      icon: 'text-amber-600 border-amber-200 bg-amber-50',
      btn: 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-amber-500/20'
    },
    purple: {
      icon: 'text-purple-600 border-purple-200 bg-purple-50',
      btn: 'bg-purple-600 hover:bg-purple-500 text-white shadow-purple-600/20'
    },
    sky: {
      icon: 'text-sky-600 border-sky-200 bg-sky-50',
      btn: 'bg-sky-500 hover:bg-sky-400 text-slate-950 shadow-sky-500/20'
    },
    blue: {
      icon: 'text-blue-600 border-blue-200 bg-blue-50',
      btn: 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-600/20'
    },
    emerald: {
      icon: 'text-emerald-600 border-emerald-200 bg-emerald-50',
      btn: 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/20'
    },
    rose: {
      icon: 'text-rose-600 border-rose-200 bg-rose-50',
      btn: 'bg-rose-500 hover:bg-rose-400 text-white shadow-rose-500/20'
    }
  }[accentVariant];

  return (
    <div className="hounigo-empty-state flex flex-col items-center justify-center p-8 text-center rounded-3xl bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 shadow-sm my-auto min-h-[280px]">
      {categoryMark ? <div className="mb-4"><CategoryMark category={categoryMark} large /></div> : <div className={"w-16 h-16 rounded-2xl flex items-center justify-center mb-5 border " + accentClasses.icon}>
        {icon}
      </div>}
      <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100 mb-2 tracking-tight">
        {title}
      </h3>
      <p className="text-sm text-slate-500 dark:text-slate-400 max-w-xs mb-8 leading-relaxed font-normal">
        {description}
      </p>
      {onAction && (
        <button 
          type="button"
          onClick={onAction}
          className={(categoryMark ? "hounigo-elevated-cta " : "") + "inline-flex items-center justify-center gap-2 h-11 px-6 font-semibold text-sm rounded-xl transition-all shadow-lg active:scale-95 cursor-pointer " + accentClasses.btn}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v16m8-8H4" />
          </svg>
          <span>{actionLabel.replace(/^\+\s*/, '')}</span>
        </button>
      )}
    </div>
  );
}
