import { ChevronDown } from 'lucide-react';
import { MANUAL_EXPENSE_CATEGORIES, type ManualExpenseCategory } from '../../utils/manualExpenseCategory';

interface ExpenseCategoryChipProps {
  value: ManualExpenseCategory;
  onChange: (value: ManualExpenseCategory) => void;
  disabled?: boolean;
  className?: string;
}

export default function ExpenseCategoryChip({
  value, onChange, disabled, className = '',
}: ExpenseCategoryChipProps) {
  const selection = MANUAL_EXPENSE_CATEGORIES.find(category => category.value === value) ?? MANUAL_EXPENSE_CATEGORIES[0];
  return (
    <span className={`relative inline-flex min-h-8 max-w-full shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold leading-tight focus-within:ring-2 focus-within:ring-emerald-600 focus-within:ring-offset-1 ${value === 'carburante' ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200' : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'} ${disabled ? 'opacity-50' : ''} ${className}`}>
      <span aria-hidden="true" className="truncate">{selection.label}</span>
      <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <select
        aria-label="Categoria spesa"
        value={selection.value}
        disabled={disabled}
        onChange={event => {
          const next = MANUAL_EXPENSE_CATEGORIES.find(option => option.value === event.target.value);
          if (next) onChange(next.value);
        }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      >
        {MANUAL_EXPENSE_CATEGORIES.map(category => (
          <option key={category.value} value={category.value}>{category.label}</option>
        ))}
      </select>
    </span>
  );
}
