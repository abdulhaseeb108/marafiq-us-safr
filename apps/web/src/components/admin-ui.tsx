import type { TFunction } from 'i18next';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { fieldErrors } from '../lib/fieldMessages';
import { CityCombobox } from './CityCombobox';
import { DatePicker } from './DatePicker';
import { ApiRequestError } from '../lib/api';

export { fieldErrors };

/** What was being done, so that an unexplained failure can still say what did not happen. */
export type FailedAction = 'load' | 'save';

/** Translate an API error by its code, falling back to a general message. */
export function errorText(error: unknown, t: TFunction, action?: FailedAction): string {
  const code = error instanceof ApiRequestError ? error.code : 'unknown';
  const general = t(action ? `admin.errors.${action}_failed` : 'admin.errors.unknown');
  if (code === 'unknown' || code === 'internal_error') return general;
  return t(`admin.errors.${code}`, { defaultValue: general });
}

/**
 * For screens that cannot mark every field: the general message, followed by what is
 * wrong with each refused field.
 */
export function errorDetail(error: unknown, t: TFunction, context?: string): string {
  const details = [...new Set(Object.values(fieldErrors(error, t, context)))];
  const main = details.length > 0 ? t('admin.errors.check_details') : errorText(error, t, 'save');
  return [main, ...details].join(' ');
}

export function Field({
  label,
  error,
  ...input
}: { label: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const errorId = error && input.id ? `${input.id}-error` : undefined;
  return (
    <div>
      <label htmlFor={input.id} className="block text-sm font-medium">
        {label}
      </label>
      <input
        {...input}
        aria-invalid={error ? true : undefined}
        aria-describedby={errorId}
        className="mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
      />
      {error && (
        <p id={errorId} className="mt-1 text-sm text-red-800">
          {error}
        </p>
      )}
    </div>
  );
}

const boxClass =
  'block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 disabled:bg-slate-100';

function FieldError({ id, error }: { id?: string; error?: string }) {
  return error ? (
    <p id={id} className="mt-1 text-sm text-red-800">
      {error}
    </p>
  ) : null;
}

/** A labelled date (type DD/MM/YYYY or pick from the calendar); value is ISO. */
export function DateField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (iso: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  const errorId = props.error ? `${props.id}-error` : undefined;
  return (
    <div>
      <label htmlFor={props.id} className="block text-sm font-medium">
        {props.label}
      </label>
      <DatePicker
        id={props.id}
        value={props.value}
        onChange={props.onChange}
        disabled={props.disabled}
        invalid={Boolean(props.error)}
        describedBy={errorId}
        inputClassName={boxClass}
        className="mt-1"
      />
      <FieldError id={errorId} error={props.error} />
    </div>
  );
}

/** A labelled departure city: the listed cities with codes, or a typed new one. */
export function CityField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (city: string) => void;
  error?: string;
}) {
  const errorId = props.error ? `${props.id}-error` : undefined;
  return (
    <div>
      <label htmlFor={props.id} className="block text-sm font-medium">
        {props.label}
      </label>
      <CityCombobox
        id={props.id}
        value={props.value}
        onChange={props.onChange}
        allowTyped
        invalid={Boolean(props.error)}
        describedBy={errorId}
        inputClassName={boxClass}
        className="mt-1"
      />
      <FieldError id={errorId} error={props.error} />
    </div>
  );
}

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: { variant?: 'primary' | 'secondary' } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const look =
    variant === 'primary'
      ? 'border-emerald-800 bg-emerald-800 text-white hover:bg-emerald-900'
      : 'border-slate-400 bg-white text-slate-900 hover:bg-slate-100';
  return (
    <button
      type="button"
      {...props}
      className={`min-h-11 rounded-full border px-5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 disabled:opacity-60 ${look} ${className}`}
    />
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
    >
      {children}
    </p>
  );
}

/** Shown only once the server has confirmed that the change was made. */
export function Success({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm"
    >
      {children}
    </p>
  );
}

export function Select({
  label,
  error,
  children,
  ...select
}: {
  label: string;
  error?: string;
  children: ReactNode;
} & SelectHTMLAttributes<HTMLSelectElement>) {
  const errorId = error && select.id ? `${select.id}-error` : undefined;
  return (
    <div>
      <label htmlFor={select.id} className="block text-sm font-medium">
        {label}
      </label>
      <select
        {...select}
        aria-invalid={error ? true : undefined}
        aria-describedby={errorId}
        className="mt-1 block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
      >
        {children}
      </select>
      {error && (
        <p id={errorId} className="mt-1 text-sm text-red-800">
          {error}
        </p>
      )}
    </div>
  );
}

export function Textarea({
  label,
  error,
  ...area
}: { label: string; error?: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const errorId = error && area.id ? `${area.id}-error` : undefined;
  return (
    <div>
      <label htmlFor={area.id} className="block text-sm font-medium">
        {label}
      </label>
      <textarea
        {...area}
        rows={area.rows ?? 2}
        aria-invalid={error ? true : undefined}
        aria-describedby={errorId}
        className="mt-1 block w-full rounded-md border border-slate-400 bg-white px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
      />
      {error && (
        <p id={errorId} className="mt-1 text-sm text-red-800">
          {error}
        </p>
      )}
    </div>
  );
}

/** Scrolls sideways on a narrow screen instead of squashing the columns. */
export function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="mt-3 w-full min-w-max border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-300 text-start">
            {headers.map((header) => (
              <th key={header} scope="col" className="px-3 py-2 text-start font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = title.replace(/\W+/g, '-').toLowerCase();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="mt-2 text-sm text-slate-700">{children}</p>;
}
