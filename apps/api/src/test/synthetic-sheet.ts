/**
 * A rate-sheet page drawn in code, in the layout of the WMT sheets: a dark header strip, ruled
 * rows, column rules at fixed fractions of the page width, and a merged cell on ON BOOKING rows.
 * No supplier file is used. Shared by the layout, enforcement and inspection tests.
 */
import sharp from 'sharp';

export type RowKind = 'priced' | 'merged' | 'partial';

export function drawPage(kinds: RowKind[], scale = 1) {
  const width = Math.round(1309 * scale);
  const height = Math.round(1000 * scale);
  const data = new Uint8Array(width * height).fill(240);
  const s = (v: number) => Math.round(v * scale);
  const fill = (x0: number, y0: number, x1: number, y1: number, v: number) => {
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) data[y * width + x] = v;
  };
  // Dark header strip, then rows 38 tall separated by 2px rules across the name column.
  fill(s(150), s(100), s(1100), s(140), 40);
  let top = s(142);
  const rowHeight = s(38);
  const columns = [848, 920, 987, 1057].map(s);
  kinds.forEach((kind, index) => {
    fill(s(150), top, s(1100), top + 2, 20); // the rule above the row
    const rowTop = top + 2;
    const rowBottom = top + rowHeight;
    // A distinct mark in the name column, so every row's picture is different.
    fill(s(200), rowTop + 6, s(260), rowBottom - 6, 90 + index * 9);
    // The table's left edge (the QUINT/QUAD line) is on every row.
    fill(columns[0] as number, rowTop, (columns[0] as number) + 2, rowBottom, 30);
    if (kind === 'priced') {
      for (const x of columns.slice(1)) fill(x, rowTop, x + 2, rowBottom, 30);
    } else if (kind === 'partial') {
      // Rules over about half of the row: neither a clean price row nor a merged cell.
      for (const x of columns.slice(1)) {
        fill(x, rowTop, x + 2, rowTop + Math.round(rowHeight * 0.45), 30);
      }
    }
    top += rowHeight;
  });
  fill(s(150), top, s(1100), top + 2, 20); // the rule under the last row
  // A footer strip with no column rules.
  fill(s(150), top + s(6), s(1100), top + s(44), 200);
  return { width, height, data };
}

/** The page as a PNG file, for upload. */
export async function drawPagePng(kinds: RowKind[], scale = 1): Promise<Buffer> {
  const { width, height, data } = drawPage(kinds, scale);
  return sharp(Buffer.from(data), { raw: { width, height, channels: 1 } })
    .png()
    .toBuffer();
}
