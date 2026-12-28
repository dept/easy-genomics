import { KeptCaseColumns } from '@FE/utils/case-line-list';
import { TreeLayout } from '@FE/utils/side-by-side';

export type ReportPdfRow = {
  sampleId: string;
  cells: string[];
};

export type ReportPdfInput = {
  runName: string;
  otherRunNames: string[];
  view: 'tree' | 'matrix';
  matchedCount: number;
  unmatchedCount: number;
  headers: string[];
  rows: ReportPdfRow[];
  /** From pdfColumns. Every other header stays out of the file. */
  includedColumns: string[];
  tree: TreeLayout | null;
  matrixLines: string[];
  highlightedIds: string[];
  matchReasons: string[];
  lineListLoadedAt: string | null;
};

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 48;
const CONTENT_W = PAGE_W - MARGIN * 2;

const TREE_LABEL_SIZE = 9;
const MATRIX_SIZE = 8;
/** Average Helvetica character width in em, for wrapping prose. */
const TEXT_EM = 0.52;
/** Wider than TEXT_EM: a cell or label box that comes out too narrow overlaps its neighbour. */
const BOX_EM = 0.62;
/** Every Courier glyph is 0.6em wide. */
const COURIER_EM = 0.6;

/** The Case ID column is always in the file. Every other kept column is in only when ticked. */
export function pdfColumns(lineList: KeptCaseColumns | null, ticked: readonly string[]): string[] {
  if (!lineList) return [];
  return lineList.headers.filter((header) => lineList.uses[header] === 'caseId' || ticked.includes(header));
}

/** UTC, so a test does not depend on the machine's zone. */
export function formatLoadedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

export function reportPdfFilename(runName: string): string {
  const safe = runName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${safe || 'report'}-report.pdf`;
}

export function buildReportPdf(input: ReportPdfInput): Uint8Array {
  const included = input.headers.filter((header) => input.includedColumns.includes(header));
  const cellIndexes = included.map((header) => input.headers.indexOf(header));
  const pages = new PdfPages();
  const viewLabel = input.view === 'tree' ? 'Tree' : 'Distance matrix';
  pages.text(input.runName, 16);
  pages.text(viewLabel, 12);
  pages.text(`${input.matchedCount} matched. ${input.unmatchedCount} unmatched.`, 11);
  pages.gap(8);

  if (input.view === 'tree') {
    if (input.tree) pages.tree(input.tree, new Set(input.highlightedIds));
    else pages.text('This tree could not be drawn.', 11);
  } else if (input.matrixLines.length > 0) {
    pages.matrix(input.matrixLines, new Set(input.highlightedIds));
  } else {
    pages.text('This distance matrix could not be shown.', 11);
  }

  pages.gap(12);
  pages.table(
    ['Lab sample ID', ...included],
    input.rows.map((row) => [row.sampleId, ...cellIndexes.map((index) => row.cells[index] ?? '')]),
  );
  pages.break();
  for (const line of methodsLines(input, included)) pages.text(line, 11);

  return buildPdfDocument(pages.finish());
}

function methodsLines(input: ReportPdfInput, included: string[]): string[] {
  const leftOut = input.headers.filter((header) => !included.includes(header));
  const lines = [
    'Methods',
    'This PDF was created in this browser and was not uploaded.',
    'Case data was not stored in Easy Genomics.',
  ];
  if (input.headers.length > 0) {
    lines.push(`Case columns included: ${included.length > 0 ? included.join(', ') : 'none'}.`);
    if (leftOut.length > 0) lines.push(`Kept on screen but left out of this file: ${leftOut.join(', ')}.`);
  }
  lines.push(`Run in this file: ${input.runName}.`);
  if (input.otherRunNames.length > 0) {
    lines.push(`Other selected runs are not in this file: ${input.otherRunNames.join(', ')}.`);
  }
  if (input.matchReasons.length === 0) lines.push('No sample ID in this file is linked to a case.');
  for (const reason of input.matchReasons) {
    lines.push(
      reason === 'Same ID' ? 'Sample IDs were matched by Same ID.' : `Sample IDs were matched by the ${reason} column.`,
    );
  }
  if (input.lineListLoadedAt) {
    lines.push(`The case line list was loaded at ${formatLoadedAt(input.lineListLoadedAt)}.`);
  } else if (input.headers.length > 0) {
    lines.push('The case line list was loaded in this browser.');
  } else {
    lines.push('No case line list was loaded.');
  }
  lines.push(`The table has ${input.rows.length} ${input.rows.length === 1 ? 'row' : 'rows'} from the view on screen.`);
  return lines;
}

class PdfPages {
  private pages: string[] = [];
  private commands: string[] = [];
  private y = PAGE_H - MARGIN;

  text(value: string, size: number) {
    for (const line of wrapText(value, size, CONTENT_W, TEXT_EM)) {
      this.ensure(size + 4);
      this.commands.push(`BT /F1 ${size} Tf ${MARGIN} ${(this.y - size).toFixed(2)} Td (${escapePdfText(line)}) Tj ET`);
      this.y -= size + 4;
    }
  }

  gap(height: number) {
    this.ensure(height);
    this.y -= height;
  }

  tree(layout: TreeLayout, highlighted: Set<string>) {
    // Only x shrinks to fit the page. y keeps layout units, so leaves stay a row apart and the labels do not overlap.
    const scale = Math.min(1, CONTENT_W / Math.max(layout.width, 1));
    const sliceHeight = PAGE_H - MARGIN * 2;
    let offset = 0;
    while (offset < layout.height) {
      const slice = Math.min(sliceHeight, layout.height - offset);
      this.ensure(slice);
      const top = this.y;
      const pdfY = (layoutY: number) => top - (layoutY - offset);
      for (const leaf of layout.leaves) {
        if (!highlighted.has(leaf.name) || leaf.y < offset || leaf.y > offset + slice) continue;
        const width = Math.max(leaf.name.length * TREE_LABEL_SIZE * BOX_EM + 8, 16);
        this.commands.push(highlight(MARGIN + (leaf.x + 4) * scale, pdfY(leaf.y) - 9, width, 18));
      }
      this.commands.push('0 0 0 RG 1 w');
      for (const segment of layout.segments) {
        const clipped = clipSegment(segment, offset, slice);
        if (!clipped) continue;
        this.commands.push(
          `${pdfX(clipped.x1, scale)} ${pdfY(clipped.y1).toFixed(2)} m ${pdfX(clipped.x2, scale)} ${pdfY(clipped.y2).toFixed(2)} l S`,
        );
      }
      for (const leaf of layout.leaves) {
        if (leaf.y < offset || leaf.y > offset + slice) continue;
        this.commands.push(
          `BT /F1 ${TREE_LABEL_SIZE} Tf ${pdfX(leaf.x + 8, scale)} ${(pdfY(leaf.y) - 3).toFixed(2)} Td (${escapePdfText(leaf.name)}) Tj ET`,
        );
      }
      this.y -= slice;
      offset += slice;
      if (offset < layout.height) this.break();
    }
  }

  /** Courier, one line per row. A row wider than the page is cut at the margin. */
  matrix(lines: string[], highlighted: Set<string>) {
    const maxChars = Math.floor(CONTENT_W / (MATRIX_SIZE * COURIER_EM));
    const height = MATRIX_SIZE + 4;
    padColumns(lines).forEach((padded, index) => {
      const label = (lines[index] ?? '').trim().split(/[\s,]/)[0] ?? '';
      this.ensure(height);
      if (highlighted.has(label)) this.commands.push(highlight(MARGIN, this.y - height, CONTENT_W, height));
      const clipped = [...padded].slice(0, maxChars).join('');
      this.commands.push(
        `BT /F2 ${MATRIX_SIZE} Tf ${MARGIN} ${(this.y - MATRIX_SIZE).toFixed(2)} Td (${escapePdfText(clipped)}) Tj ET`,
      );
      this.y -= height;
    });
  }

  table(headers: string[], rows: string[][]) {
    const columns = Math.max(headers.length, 1);
    const width = CONTENT_W / columns;
    this.tableRow(headers, width, 10);
    if (rows.length === 0) {
      this.text('No sample IDs in this view.', 11);
      return;
    }
    for (const row of rows) this.tableRow(row, width, 9);
  }

  break() {
    this.pages.push(this.commands.join('\n'));
    this.commands = [];
    this.y = PAGE_H - MARGIN;
  }

  finish(): string[] {
    this.pages.push(this.commands.join('\n'));
    return this.pages.filter((page) => page.trim() !== '');
  }

  private tableRow(cells: string[], width: number, size: number) {
    const wrapped = cells.map((cell) => wrapText(cell, size, width - 4, BOX_EM));
    const lines = wrapped.reduce((max, cell) => Math.max(max, cell.length), 1);
    const height = lines * (size + 3);
    this.ensure(height);
    const top = this.y;
    wrapped.forEach((cell, index) => {
      cell.forEach((line, lineIndex) => {
        const x = MARGIN + index * width;
        const y = top - size - lineIndex * (size + 3);
        this.commands.push(`BT /F1 ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdfText(line)}) Tj ET`);
      });
    });
    this.y -= height;
  }

  private ensure(height: number) {
    if (this.y - height < MARGIN) this.break();
  }
}

/** q and Q keep the fill colour to this box. Text is drawn in the fill colour, so a leaked fill hides it. */
function highlight(x: number, y: number, width: number, height: number): string {
  return `q 0.99 0.95 0.8 rg ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f Q`;
}

function pdfX(x: number, scale: number): string {
  return (MARGIN + x * scale).toFixed(2);
}

function clipSegment(
  segment: { x1: number; y1: number; x2: number; y2: number },
  offset: number,
  slice: number,
): { x1: number; y1: number; x2: number; y2: number } | null {
  const lo = offset;
  const hi = offset + slice;
  const top = Math.min(segment.y1, segment.y2);
  const bottom = Math.max(segment.y1, segment.y2);
  if (bottom < lo || top > hi) return null;
  return {
    x1: segment.x1,
    y1: Math.max(top, lo),
    x2: segment.x2,
    y2: Math.min(bottom, hi),
  };
}

/** Courier has no tab stops, so tab-separated cells are padded to their column's widest cell. */
function padColumns(lines: string[]): string[] {
  const rows = lines.map((line) => line.split('\t'));
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return rows.map((row) =>
    row.map((cell, index) => (index < row.length - 1 ? cell.padEnd(widths[index] ?? 0) : cell)).join('  '),
  );
}

function wrapText(value: string, size: number, width: number, em: number): string[] {
  const maxChars = Math.max(1, Math.floor(width / (size * em)));
  const source = value.replace(/\s+/g, ' ').trim();
  if (!source) return [''];
  const lines: string[] = [];
  let rest = source;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut <= 0) cut = maxChars;
    lines.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  lines.push(rest);
  return lines;
}

/** WinAnsi codes 0x80 to 0x9F in order, where Latin-1 has control codes. A space marks an unused code. */
const WIN_ANSI_0X80 = '€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ';

/** shortcut: both fonts are WinAnsi, so a character outside it becomes ?. Embed a font when a label needs Unicode. */
function escapePdfText(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const extra = code > 0xff ? WIN_ANSI_0X80.indexOf(char) : -1;
    if (char === '\\' || char === '(' || char === ')') out += `\\${char}`;
    else if (code < 32) out += ' ';
    else if (code < 127) out += char;
    else if (code >= 0xa0 && code <= 0xff) out += `\\${code.toString(8)}`;
    else if (extra >= 0) out += `\\${(0x80 + extra).toString(8)}`;
    else out += '?';
  }
  return out;
}

function buildPdfDocument(contents: string[]): Uint8Array {
  const pages = contents.length > 0 ? contents : ['BT /F1 11 Tf 48 740 Td ( ) Tj ET'];
  const helveticaId = 3 + pages.length * 2;
  const courierId = helveticaId + 1;
  const chunks: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let length = chunks[0]!.length;

  const add = (object: string) => {
    offsets.push(length);
    chunks.push(object);
    length += object.length;
  };

  const pageIds = pages.map((_, index) => 3 + index * 2);
  add('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  add(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`,
  );
  pages.forEach((content, index) => {
    const pageId = pageIds[index] ?? 0;
    const contentId = pageId + 1;
    const stream = `${content}\n`;
    add(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${helveticaId} 0 R /F2 ${courierId} 0 R >> >> >>\nendobj\n`,
    );
    add(`${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`);
  });
  add(
    `${helveticaId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`,
  );
  add(`${courierId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>\nendobj\n`);

  const xrefAt = length;
  const size = offsets.length;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  chunks.push(xref);
  return new TextEncoder().encode(chunks.join(''));
}
