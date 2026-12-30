import { delimiterForFilename, parseDelimitedText } from '@easy-genomics/shared-lib/src/app/utils/delimited-text';

export type ColumnUse = 'caseId' | 'labSampleId' | 'keep';

/** Mapped columns only. This is what a later step on the page reads. */
export type KeptCaseColumns = {
  fileName: string;
  headers: string[];
  rows: string[][];
  uses: Partial<Record<string, ColumnUse>>;
  /** When the epidemiologist chose the file. The PDF methods page reads this. */
  loadedAt?: string;
};

export type ParsedCaseLineList = {
  headers: string[];
  rows: string[][];
};

const EXCEL_MESSAGE = 'Excel workbooks are not supported yet. Save the line list as a CSV file.';

/** UTF-8 first. Excel's plain "CSV" save on Windows is windows-1252, which is not valid UTF-8. */
export function decodeCaseLineListBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Reads a CSV case line list. The first row is the header. */
export function parseCaseLineList(filename: string, text: string): ParsedCaseLineList | { error: string } {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    return { error: EXCEL_MESSAGE };
  }
  if (!lower.endsWith('.csv')) {
    return { error: 'Choose a CSV file.' };
  }

  const table = parseDelimitedText(text.replace(/^\uFEFF/, ''), delimiterForFilename(filename));
  const headers = trimTrailingEmpty(trimRow(table[0] ?? []));
  if (headers.length === 0) {
    return { error: 'This file has no header row.' };
  }
  if (headers.includes('')) {
    return { error: 'Each column needs a name.' };
  }
  if (headers.length < 2) {
    return { error: 'This file needs at least two columns.' };
  }
  if (new Set(headers).size !== headers.length) {
    return { error: 'Column names must be unique.' };
  }

  const rows = table
    .slice(1)
    .map((row) => {
      const cells = trimRow(row);
      const sized = headers.map((_, index) => cells[index] ?? '');
      return sized;
    })
    .filter((row) => row.some((cell) => cell !== ''));

  return { headers, rows };
}

/** Columns the epidemiologist chose to keep. Unmapped columns are omitted. */
export function columnsKeptForLater(headers: string[], uses: Partial<Record<string, ColumnUse>>): string[] {
  return headers.filter((header) => Object.hasOwn(uses, header));
}

/** Rows a later step reads. Only mapped columns are copied. */
export function rowsKeptForLater(
  headers: string[],
  rows: string[][],
  uses: Partial<Record<string, ColumnUse>>,
): { headers: string[]; rows: string[][] } {
  const keptHeaders = columnsKeptForLater(headers, uses);
  const indexes = keptHeaders.map((header) => headers.indexOf(header));
  return {
    headers: keptHeaders,
    rows: rows.map((row) => indexes.map((index) => row[index] ?? '')),
  };
}

/** One Case ID and one Lab sample ID. Any other column may be kept. */
export function assignColumnUse(
  uses: Partial<Record<string, ColumnUse>>,
  header: string,
  role: string,
): Partial<Record<string, ColumnUse>> {
  const next: Partial<Record<string, ColumnUse>> = {};
  const exclusive = role === 'caseId' || role === 'labSampleId';
  for (const key of Object.keys(uses)) {
    if (key === header) continue;
    if (exclusive && uses[key] === role) continue;
    const current = uses[key];
    if (current !== undefined) next[key] = current;
  }
  if (role === 'caseId' || role === 'labSampleId' || role === 'keep') next[header] = role;
  return next;
}

function trimRow(row: string[]): string[] {
  return row.map((cell) => cell.trim());
}

function trimTrailingEmpty(cells: string[]): string[] {
  const copy = [...cells];
  while (copy.length > 0 && copy[copy.length - 1] === '') {
    copy.pop();
  }
  return copy;
}
