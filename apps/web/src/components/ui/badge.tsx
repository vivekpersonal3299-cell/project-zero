import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

const badgeVariants = cva('inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium', {
  variants: {
    tone: {
      neutral: 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-muted)]',
      ok: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
      warn: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
      bad: 'border-red-500/30 bg-red-500/15 text-red-300',
      info: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-300',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}
export const Badge = ({ className, tone, ...p }: BadgeProps) => <span className={cn(badgeVariants({ tone }), className)} {...p} />;
