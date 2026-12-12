import { type SourceDocumentView } from '@marafiq/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNarrowScreen } from '../../hooks/useNarrowScreen';
import { Note } from '../../components/admin-ui';

/** The original, exactly as the supplier sent it. */
export function OriginalSheet({
  doc,
  fileUrl,
}: {
  doc: SourceDocumentView | null;
  fileUrl: string;
}) {
  const { t } = useTranslation();
  const [zoomed, setZoomed] = useState(false);
  const narrow = useNarrowScreen();
  return (
    <div className="xl:sticky xl:top-4 xl:self-start">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t('admin.pack.original')}</h2>
        <a
          href={fileUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center text-sm text-emerald-900 underline"
        >
          {t('admin.pack.openOriginal')}
        </a>
      </div>
      {doc?.mimeType === 'application/pdf' && narrow ? (
        <Note>{t('admin.pack.phoneOriginal')}</Note>
      ) : doc?.mimeType === 'application/pdf' ? (
        <iframe
          src={fileUrl}
          title={t('admin.pack.original')}
          className="mt-2 h-[80vh] w-full rounded-md border border-slate-300 bg-white"
        />
      ) : doc ? (
        <div className="mt-2 max-h-[80vh] overflow-auto rounded-md border border-slate-300 bg-white">
          <button
            type="button"
            onClick={() => setZoomed(!zoomed)}
            aria-label={t(zoomed ? 'admin.pack.zoomOut' : 'admin.pack.zoomIn')}
            className="block"
          >
            <img
              src={fileUrl}
              alt={t('admin.pack.original')}
              className={zoomed ? 'max-w-none' : 'w-full'}
            />
          </button>
        </div>
      ) : null}
    </div>
  );
}
