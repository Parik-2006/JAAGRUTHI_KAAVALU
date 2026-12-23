/** CSV writer (RFC 4180) with spreadsheet formula-injection protection.
 *  A text cell is prefixed with an apostrophe, so spreadsheet apps show it as text instead of
 *  evaluating it, when it starts with a formula trigger: = + - @, tab, carriage return or line
 *  feed, the full-width forms ＝ ＋ － ＠ (evaluated by some East-Asian spreadsheet locales), or
 *  any of these after leading spaces or other whitespace (some apps trim before evaluating).
 *  Numbers, booleans and dates are written as values, so negative numbers stay numbers. */
const FORMULA_START = /^[\s 　]*[=+\-@\t\r\n＝＋－＠]/;

export type Cell = string | number | boolean | Date | null | undefined;

export function csvCell(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v instanceof Date) return v.toISOString();
  let s = String(v);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** UTF-8 BOM so spreadsheet apps read Kannada and Hindi text correctly; CRLF line endings. */
export function toCsv(header: string[], rows: Cell[][]): string {
  return "﻿" + [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n") + "\r\n";
}
