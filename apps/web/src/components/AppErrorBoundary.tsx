import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Last line of defence: if a page crashes while drawing, say so and offer a reload,
 * instead of leaving a blank screen. The browser console keeps the technical detail.
 */
function PageCrashed() {
  const { t } = useTranslation();
  return (
    <div role="alert" className="mx-auto max-w-md p-4">
      <h1 className="text-lg font-semibold text-slate-900">{t('crash.title')}</h1>
      <p className="mt-2 text-sm text-slate-700">{t('crash.body')}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-4 min-h-11 rounded-md border border-emerald-800 bg-emerald-800 px-4 text-sm font-medium text-white hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
      >
        {t('crash.reload')}
      </button>
    </div>
  );
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <PageCrashed /> : this.props.children;
  }
}
