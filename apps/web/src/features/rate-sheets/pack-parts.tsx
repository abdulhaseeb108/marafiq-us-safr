/** Small displays used across the pack review screen. */
import { type KeptFrom, type ValidationIssue } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';

/** The one next step for a flag code, when the guide has one. */
function IssueAction({ code }: { code: string }) {
  const { t, i18n } = useTranslation();
  const key = `admin.pack.issueAction.${code}`;
  if (!i18n.exists(key)) return null;
  return <span className="block font-medium">{t(key)}</span>;
}

export function IssueList({
  issues,
  tone,
  hints = true,
}: {
  issues: ValidationIssue[];
  tone: 'red' | 'amber';
  /** Off where the pack can no longer be changed: there is no next step to take. */
  hints?: boolean;
}) {
  if (issues.length === 0) return null;
  const look = tone === 'red' ? 'text-red-900' : 'text-amber-900';
  return (
    <ul className={`list-disc space-y-1 ps-5 text-sm ${look}`}>
      {issues.map((issue, index) => (
        // The server writes these in English: kept in their own direction on an Urdu page.
        <li key={`${issue.code}-${index}`}>
          <bdi>{issue.message}</bdi>
          {hints && <IssueAction code={issue.code} />}
        </li>
      ))}
    </ul>
  );
}

/**
 * The problems or warnings of a pack. The title shows only the rows concerned; each
 * line about one row opens just that row.
 */
export function IssueBox({
  tone,
  title,
  issues,
  rowName,
  listRows,
  onShowAll,
  onShowRow,
  hints = true,
}: {
  hints?: boolean;
  tone: 'red' | 'amber';
  title: string;
  issues: ValidationIssue[];
  /** Null for an issue about the whole pack, or about a row that is gone. */
  rowName: (issue: ValidationIssue) => { id: string; name: string } | null;
  /** Warnings can run long, so their row lines are left to the filtered list. */
  listRows: boolean;
  onShowAll: () => void;
  onShowRow: (rateId: string) => void;
}) {
  const { t } = useTranslation();
  const red = tone === 'red';
  const onRows = issues.flatMap((issue) => {
    const row = rowName(issue);
    return row ? [{ issue, row }] : [];
  });
  return (
    <div
      role={red ? 'alert' : undefined}
      className={`rounded-md border p-3 ${red ? 'border-red-300 bg-red-50 text-red-900' : 'border-amber-400 bg-amber-50 text-amber-900'}`}
    >
      {onRows.length > 0 ? (
        <button type="button" onClick={onShowAll} className="min-h-11 w-full text-start">
          <span className="block font-medium">{title}</span>
          <span className="block text-sm underline">{t('admin.pack.showRows')}</span>
        </button>
      ) : (
        <p className="font-medium">{title}</p>
      )}
      <IssueList issues={issues.filter((issue) => !rowName(issue))} tone={tone} hints={hints} />
      {listRows && (
        <ul className="mt-1 space-y-1">
          {onRows.map(({ issue, row }, index) => (
            <li key={`${issue.code}-${index}`}>
              <button
                type="button"
                onClick={() => onShowRow(row.id)}
                className="min-h-11 w-full rounded border border-current/30 p-2 text-start text-sm"
              >
                <bdi className="font-medium underline">{row.name}</bdi>
                <bdi className="block">{issue.message}</bdi>
                {hints && <IssueAction code={issue.code} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Marks a price that came from an earlier sheet, with that sheet to check it against. */
export function KeptNote({ kept }: { kept: KeptFrom }) {
  const { t } = useTranslation();
  return (
    <p className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
      {kept.issueDate
        ? t('admin.pack.kept.dated', { date: kept.issueDate })
        : t('admin.pack.kept.undated')}{' '}
      <a
        href={`/api/v1/admin/source-documents/${kept.sourceDocumentId}/file`}
        target="_blank"
        rel="noreferrer"
        className="underline"
      >
        {t('admin.pack.kept.open')}
      </a>
    </p>
  );
}
