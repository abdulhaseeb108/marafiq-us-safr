/** Tables the staff download. */

/** One CSV cell. A leading =, +, - or @ is quoted off so a spreadsheet does not run it. */
const cell = (value: string | number | null): string => {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

export const toCsv = (rows: (string | number | null)[][]): string =>
  rows.map((row) => row.map(cell).join(',')).join('\r\n');

export function downloadCsv(name: string, csv: string): void {
  // The byte-order mark makes Excel read Urdu and Arabic names correctly.
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
