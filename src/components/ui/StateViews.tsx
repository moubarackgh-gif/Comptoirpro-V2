import React from 'react';
import { AlertTriangle, CheckCircle2, Clock, Inbox, Loader2, ShieldAlert } from 'lucide-react';
import { Button } from './Button';

export const LoadingState: React.FC<{ label?: string }> = ({
  label = 'Chargement de votre espace...',
}) => (
  <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
    <Loader2 className="w-8 h-8 text-teal-700 animate-spin" aria-hidden="true" />
    <p className="mt-3 text-sm font-medium text-slate-600">{label}</p>
  </div>
);

export const EmptyState: React.FC<{
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ title, description, actionLabel, onAction }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
      <Inbox className="w-6 h-6" aria-hidden="true" />
    </div>
    <h3 className="mt-4 font-display text-base font-semibold text-slate-900">{title}</h3>
    <p className="mt-1.5 text-sm text-slate-600 max-w-md mx-auto leading-relaxed">{description}</p>
    {actionLabel && onAction && (
      <div className="mt-5">
        <Button onClick={onAction}>{actionLabel}</Button>
      </div>
    )}
  </div>
);

export const FeedbackBanner: React.FC<{
  tone: 'error' | 'warning' | 'success' | 'info';
  title: string;
  message: string;
  action?: React.ReactNode;
}> = ({ tone, title, message, action }) => {
  const styles = {
    error: 'border-red-200 bg-red-50 text-red-900',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    info: 'border-slate-200 bg-slate-50 text-slate-900',
  }[tone];

  const Icon = {
    error: ShieldAlert,
    warning: AlertTriangle,
    success: CheckCircle2,
    info: Clock,
  }[tone];

  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-xl border p-4 ${styles}`}>
      <div className="flex items-start gap-3">
        <Icon className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{title}</p>
          <p className="mt-1 text-sm opacity-90 leading-relaxed">{message}</p>
          {action && <div className="mt-3">{action}</div>}
        </div>
      </div>
    </div>
  );
};

export const SemanticStatusText: React.FC<{
  tone: 'success' | 'warning' | 'danger' | 'neutral';
  label: string;
}> = ({ tone, label }) => {
  const colorClass = {
    success: 'text-emerald-700',
    warning: 'text-amber-700',
    danger: 'text-red-700',
    neutral: 'text-slate-600',
  }[tone];

  return <span className={`text-xs font-semibold ${colorClass}`}>{label}</span>;
};
