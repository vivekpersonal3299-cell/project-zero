import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const alertVariants = cva('rounded-xl border px-4 py-3 text-sm', {
  variants: {
    tone: {
      info: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-200',
      ok: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
      warn: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
      bad: 'border-red-500/30 bg-red-500/10 text-red-200',
    },
  },
  defaultVariants: { tone: 'info' },
});
export interface AlertProps extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof alertVariants> {}
export const Alert = ({ className, tone, ...p }: AlertProps) => <div role="status" className={cn(alertVariants({ tone }), className)} {...p} />;
