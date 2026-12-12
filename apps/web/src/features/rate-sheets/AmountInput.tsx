import { parseMajorToMinor } from '@marafiq/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Halalas -> "200" or "66.67", for an input. */
function toSar(minor: number | null): string {
  if (minor === null) return '';
  const whole = Math.trunc(minor / 100);
  const part = minor % 100;
  return part === 0 ? String(whole) : `${whole}.${String(part).padStart(2, '0')}`;
}

/** "" -> null (cleared); a bad number -> undefined (ignore the edit). */
function fromSar(text: string): number | null | undefined {
  const cleaned = text.replace(/,/g, '').trim();
  if (cleaned === '') return null;
  try {
    return parseMajorToMinor(cleaned);
  } catch {
    return undefined;
  }
}

/** A SAR amount that saves when the cursor leaves the box. */
export function AmountInput({
  value,
  label,
  disabled,
  flagged,
  refusals,
  printed,
  suffix,
  onCommit,
}: {
  /** A unit shown inside the box, such as SAR. */
  suffix?: string;
  /** The sheet's cell for this box, to show its words ("ROOM BASIS") when it has no figure. */
  printed?: string | null;
  value: number | null;
  label: string;
  disabled: boolean;
  flagged?: boolean;
  /** Rises when a save is refused, so the box goes back to the saved figure. */
  refusals: number;
  onCommit: (minor: number | null) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(toSar(value));
  /** Set when what was typed is not an amount, so the old figure coming back is explained. */
  const [invalid, setInvalid] = useState(false);
  // Resync the box when the saved figure changes. Done during render, not in an
  // effect: an effect also runs once after mount, and if that run is still pending
  // when someone starts typing it puts the old figure back over their edit.
  const [synced, setSynced] = useState({ value, refusals });
  if (value !== synced.value || refusals !== synced.refusals) {
    setSynced({ value, refusals });
    setText(toSar(value));
  }

  function commit() {
    const parsed = fromSar(text);
    setInvalid(parsed === undefined);
    if (parsed === undefined) setText(toSar(value));
    else if (parsed !== value) onCommit(parsed);
  }

  const box = (
    <>
      <input
        aria-label={label}
        dir="ltr"
        inputMode="decimal"
        disabled={disabled}
        value={text}
        aria-invalid={invalid ? true : undefined}
        onChange={(e) => {
          setInvalid(false);
          setText(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className={`min-h-11 w-full rounded-md border px-2 text-base sm:text-sm ${suffix ? 'pe-12 sm:w-full' : 'sm:w-20'} disabled:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 ${
          flagged ? 'border-amber-500 bg-amber-50' : 'border-slate-400 bg-white'
        }`}
      />
      {value === null && printed && !/\d/.test(printed) && (
        <span className="block text-xs text-slate-700" dir="auto">
          {printed}
        </span>
      )}
      {invalid && (
        <span role="alert" className="mt-1 block text-sm text-red-800">
          {t('admin.errors.invalid_amount')}
        </span>
      )}
    </>
  );
  if (!suffix) return box;
  return (
    <div className="relative">
      {box}
      <span className="pointer-events-none absolute end-3 top-0 flex h-11 items-center text-xs text-slate-600">
        {suffix}
      </span>
    </div>
  );
}
