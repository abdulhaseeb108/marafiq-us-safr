/** The original row and its page, as the server draws them from the stored file. */
import { useTranslation } from 'react-i18next';

/** GET /admin/hotel-rates/:id/source-inspection. */
export interface InspectionView {
  inspection: {
    documentId: string;
    documentSha256: string;
    page: number;
    cropSha256: string;
  };
  cropPng: string;
  pagePng: string;
  fileUrl: string;
}

export function OriginalRowPicture({ view, name }: { view: InspectionView; name: string }) {
  const { t } = useTranslation();
  return (
    <figure className="space-y-2">
      <img
        alt={t('admin.pack.source.check.rowPicture', { name })}
        src={`data:image/png;base64,${view.cropPng}`}
        className="w-full max-w-3xl border border-slate-400"
      />
      <img
        alt={t('admin.pack.source.check.pagePicture', { page: view.inspection.page })}
        src={`data:image/png;base64,${view.pagePng}`}
        className="w-full max-w-md border border-slate-300"
      />
      <figcaption className="text-xs text-slate-700">
        <a href={view.fileUrl} target="_blank" rel="noreferrer" className="underline">
          {t('admin.pack.source.check.openFile')}
        </a>
        <span className="block break-all" dir="ltr">
          {t('admin.pack.source.check.hashes', {
            crop: view.inspection.cropSha256.slice(0, 16),
            file: view.inspection.documentSha256.slice(0, 16),
          })}
        </span>
      </figcaption>
    </figure>
  );
}
