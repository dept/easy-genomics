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
  tree: TreeLayout | null;
  matrixLines: string[];
  highlightedIds: string[];
  matchReasons: string[];
  lineListFileName: string;
  lineListLoadedAt: string | null;
};

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 48;
const CONTENT_W = PAGE_W - MARGIN * 2;

/** Name, date of birth, phone, or address, including patient_name, dob, and the spaced or underscored forms. */
export function identifyingColumn(header: string): boolean {
  const spaced = header
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const compact = spaced.replace(/ /g, '');
  const tokens = spaced.split(' ').filter((token) => token !== '');
  if (tokens.includes('name')) return true;
  if (tokens.some((token) => token === 'phone' || token.startsWith('phone') || token.endsWith('phone'))) return true;
  if (tokens.some((token) => token === 'address' || token.startsWith('address') || token.endsWith('address'))) return true;
  if (tokens.includes('dob') || compact.includes('dateofbirth') || compact.includes('birthdate')) return true;
  return false;
}

export function columnsWithoutIdentifiers(
  headers: string[],
  rows: ReportPdfRow[],
): { headers: string[]; rows: ReportPdfRow[]; omitted: string[] } {
  const kept: number[] = [];
  const omitted: string[] = [];
  headers.forEach((header, index) => {
    if (identifyingColumn(header)) omitted.push(header);
    else kept.push(index);
  });
  return {
    headers: kept.map((index) => headers[index] ?? ''),
    rows: rows.map((row) => ({ sampleId: row.sampleId, cells: kept.map((index) => row.cells[index] ?? '') })),
    omitted,
  };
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
  const columns = columnsWithoutIdentifiers(input.headers, input.rows);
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
  pages.table(['Lab sample ID', ...columns.headers], columns.rows.map((row) => [row.sampleId, ...row.cells]));
  pages.break();
  for (const line of methodsLines(input, columns.omitted)) pages.text(line, 11);

  return buildPdfDocument(pages.finish());
}

function methodsLines(input: ReportPdfInput, omitted: string[]): string[] {
  const lines = [
    'Methods',
    'This PDF was created in this browser and was not uploaded.',
    'Case data was not stored in Easy Genomics.',
    'Name, date of birth, phone, and address are omitted.',
  ];
  if (omitted.length > 0) lines.push(`Columns left out: ${omitted.join(', ')}.`);
  lines.push(`Run in this file: ${input.runName}.`);
  if (input.otherRunNames.length > 0) {
    lines.push(`Other selected runs are not in this file: ${input.otherRunNames.join(', ')}.`);
  }
  if (input.matchReasons.length === 0) lines.push('No sample ID in this file is linked to a case.');
  for (const reason of input.matchReasons) {
    lines.push(reason === 'Same ID' ? 'Sample IDs were matched by Same ID.' : `Sample IDs were matched by the ${reason} column.`);
  }
  if (input.lineListFileName && input.lineListLoadedAt) {
    lines.push(`Line list ${input.lineListFileName} was loaded at ${formatLoadedAt(input.lineListLoadedAt)}.`);
  } else if (input.lineListFileName) {
    lines.push(`Line list ${input.lineListFileName} was loaded in this browser.`);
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
    for (const line of wrapText(value, size, CONTENT_W)) {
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
    const scale = Math.min(1, CONTENT_W / Math.max(layout.width, 1));
    const sliceHeight = PAGE_H - MARGIN * 2;
    let offset = 0;
    while (offset < layout.height) {
      const slice = Math.min(sliceHeight, layout.height - offset);
      this.ensure(slice);
      const top = this.y;
      const pdfY = (layoutY: number) => top - (layoutY - offset) * scale;
      for (const leaf of layout.leaves) {
        if (!highlighted.has(leaf.name) || leaf.y < offset || leaf.y > offset + slice) continue;
        const width = Math.max(leaf.name.length * 7 + 8, 16) * scale;
        this.commands.push(`0.99 0.95 0.8 rg ${pdfX(leaf.x + 4, scale)} ${(pdfY(leaf.y) - 9).toFixed(2)} ${width.toFixed(2)} 18 re f`);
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
          `BT /F1 9 Tf ${pdfX(leaf.x + 8, scale)} ${(pdfY(leaf.y) - 3).toFixed(2)} Td (${escapePdfText(leaf.name)}) Tj ET`,
        );
      }
      this.y -= slice * scale;
      offset += slice;
      if (offset < layout.height) this.break();
    }
  }

  matrix(lines: string[], highlighted: Set<string>) {
    for (const line of lines) {
      const label = line.trim().split(/[\s,]/)[0] ?? '';
      const wrapped = wrapText(line, 8, CONTENT_W);
      const height = wrapped.length * 12;
      this.ensure(height);
      if (highlighted.has(label)) {
        this.commands.push(`0.99 0.95 0.8 rg ${MARGIN} ${(this.y - height).toFixed(2)} ${CONTENT_W} ${height} re f`);
      }
      for (const part of wrapped) {
        this.commands.push(`BT /F1 8 Tf ${MARGIN} ${(this.y - 8).toFixed(2)} Td (${escapePdfText(part)}) Tj ET`);
        this.y -= 12;
      }
    }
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
    const wrapped = cells.map((cell) => wrapText(cell, size, width - 4));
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

function wrapText(value: string, size: number, width: number): string[] {
  const maxChars = Math.max(1, Math.floor(width / (size * 0.52)));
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

/** shortcut: Helvetica is WinAnsi. A character outside Latin-1 becomes ?. Upgrade when a tree label needs Unicode. */
function escapePdfText(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\\' || char === '(' || char === ')') out += `\\${char}`;
    else if (code < 32) out += ' ';
    else if (code > 255) out += '?';
    else if (code > 126) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += char;
  }
  return out;
}

function buildPdfDocument(contents: string[]): Uint8Array {
  const pages = contents.length > 0 ? contents : ['BT /F1 11 Tf 48 740 Td ( ) Tj ET'];
  const fontId = 3 + pages.length * 2;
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
  add(`2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`);
  pages.forEach((content, index) => {
    const pageId = pageIds[index] ?? 0;
    const contentId = pageId + 1;
    const stream = `${content}\n`;
    add(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>\nendobj\n`,
    );
    add(`${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`);
  });
  add(`${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);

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
