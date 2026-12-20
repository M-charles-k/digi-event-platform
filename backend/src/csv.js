/**
 * CSV for spreadsheets. Text that starts with = + - @ (or a tab/return) would be run as a formula by
 * Excel and Sheets, so such cells get a leading apostrophe. Numbers are written as they are.
 */
function cell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** columns: [{ header, value: (row) => any }]. A byte-order mark makes Excel read the accents correctly. */
export function toCsv(columns, rows) {
  const lines = [columns.map((c) => cell(c.header)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => cell(c.value(row))).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** A safe file-name stem from a title: lower-case ASCII letters, digits and dashes. */
export function fileStem(text, fallback = 'event') {
  const slug = String(text ?? '')
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  return slug || fallback;
}
