import { delimiterForFilename, parseDelimitedText } from '@easy-genomics/shared-lib/src/app/utils/delimited-text';

export type ColumnUse = 'caseId' | 'labSampleId' | 'keep';

export type ParsedCaseLineList = {
  headers: string[];
  rows: string[][];
};

const EXCEL_MESSAGE = 'Excel workbooks are not supported yet. Save the line list as a CSV file.';

/**
 * Reads a case line list in the browser. The text never leaves this function's return value.
 * The first row is the header. Later steps show only columns given a use.
 */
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
  return headers.filter((header) => uses[header] !== undefined);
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
