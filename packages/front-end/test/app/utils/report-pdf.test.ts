import {
  buildReportPdf,
  formatLoadedAt,
  pdfColumns,
  ReportPdfInput,
  reportPdfFilename,
} from '../../../src/app/utils/report-pdf';
import { layoutNewick, matrixRows } from '../../../src/app/utils/side-by-side';

const input: ReportPdfInput = {
  runName: 'Listeria (ward)',
  otherRunNames: ['Outbreak B'],
  view: 'tree',
  matchedCount: 1,
  unmatchedCount: 1,
  headers: ['case_id', 'patient_name', 'county', 'dob'],
  rows: [
    { sampleId: 'S1', cells: ['C1', 'José Peña', 'Orléans', '1990-01-02'] },
    { sampleId: 'S9', cells: ['', 'Bob', '', ''] },
  ],
  includedColumns: ['case_id', 'county'],
  tree: layoutNewick('(S1,S9);'),
  matrixRows: [],
  highlightedIds: ['S1'],
  matchReasons: ['Same ID', 'lab_id'],
  lineListLoadedAt: '2026-12-18T18:00:00.000Z',
};

function pdfText(override: Partial<ReportPdfInput> = {}): string {
  return new TextDecoder().decode(buildReportPdf({ ...input, ...override }));
}

/** What a reader sees: each Tj string unescaped and read as WinAnsi. */
function shownStrings(text: string): string[] {
  return [...text.matchAll(/\(((?:\\[0-7]{1,3}|\\.|[^\\()])*)\) Tj/g)].map((match) => {
    const latin1 = (match[1] ?? '').replace(/\\([0-7]{1,3}|.)/g, (_, escape: string) =>
      /^[0-7]+$/.test(escape) ? String.fromCharCode(parseInt(escape, 8)) : escape,
    );
    return new TextDecoder('windows-1252').decode(Uint8Array.from(latin1, (char) => char.charCodeAt(0)));
  });
}

/** Strings drawn in one font and size, with the baseline each sits on. */
function drawnIn(text: string, font: 'F1' | 'F2', size: number): { y: number; value: string }[] {
  const drawn = [...text.matchAll(new RegExp(`BT /${font} ${size} Tf [\\d.]+ ([\\d.]+) Td (\\(.*\\) Tj) ET`, 'g'))];
  return drawn.map((match) => ({ y: Number(match[1]), value: shownStrings(match[2] ?? '')[0] ?? '' }));
}

describe('pdfColumns', () => {
  const lineList = {
    fileName: 'cases.csv',
    headers: ['county', 'case_id', 'patient_name', 'lab_id'],
    rows: [],
    uses: { county: 'keep', case_id: 'caseId', patient_name: 'keep', lab_id: 'labSampleId' } as const,
  };

  it('always includes the Case ID column and only the ticked others, in line list order', () => {
    expect(pdfColumns(lineList, [])).toEqual(['case_id']);
    expect(pdfColumns(lineList, ['lab_id', 'county'])).toEqual(['county', 'case_id', 'lab_id']);
    expect(pdfColumns(lineList, ['not_a_column'])).toEqual(['case_id']);
    expect(pdfColumns(null, ['county'])).toEqual([]);
  });
});

describe('buildReportPdf', () => {
  const text = pdfText();
  const shown = shownStrings(text).join('\n');

  it('writes the Case ID and the ticked columns only', () => {
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(shown).toContain('C1');
    expect(shown).toContain('Orléans');
    expect(shown).not.toContain('José Peña');
    expect(shown).not.toContain('Bob');
    expect(shown).not.toContain('1990-01-02');
    expect(shown).toContain('Case columns included: case_id, county.');
    expect(shown).toContain('Kept on screen but left out of this file: patient_name, dob.');
    expect(shown).not.toContain('Name, date of birth');
  });

  it('names the run and how IDs were matched, but not the line list file', () => {
    expect(shown).toContain('Listeria (ward)');
    expect(text).toContain('Listeria \\(ward\\)');
    expect(shown).toContain('1 matched. 1 unmatched.');
    expect(shown).toContain('Sample IDs were matched by Same ID.');
    expect(shown).toContain('Sample IDs were matched by the lab_id column.');
    expect(shown).toContain('Case data was not stored in Easy Genomics.');
    expect(shown).toContain('was not uploaded.');
    expect(shown).toContain('The case line list was loaded at 2026-12-18 18:00 UTC.');
    expect(shown).toContain('Other selected runs are not in this file: Outbreak B.');
    expect(shown).not.toContain('.csv');
    expect(reportPdfFilename('Listeria (ward)')).toBe('Listeria-ward-report.pdf');
    expect(formatLoadedAt('not-a-date')).toBe('not-a-date');
  });

  it('says when no line list was loaded', () => {
    const none = shownStrings(pdfText({ headers: [], rows: [], includedColumns: [], lineListLoadedAt: null }));
    expect(none).toContain('No case line list was loaded.');
    expect(none.join('\n')).not.toContain('Case columns included');
  });

  it('draws each highlight inside q and Q, so the text after it stays black', () => {
    const matrix = pdfText({
      view: 'matrix',
      tree: null,
      matrixRows: matrixRows('distances.tsv', '\tS1\tS9\nS1\t0\t12\nS9\t12\t0\n'),
    });
    for (const pdf of [text, matrix]) {
      const fills = pdf.split('\n').filter((line) => line.includes(' re f'));
      expect(fills.length).toBeGreaterThan(0);
      for (const fill of fills) expect(fill).toMatch(/^q [\d.]+ [\d.]+ [\d.]+ rg [\d.]+ [\d.]+ [\d.]+ [\d.]+ re f Q$/);
      expect(pdf.split('\n').filter((line) => line.includes(' rg ') && !line.startsWith('q '))).toEqual([]);
    }
  });

  it('writes accents and typographic marks in WinAnsi', () => {
    const marked = pdfText({ runName: 'Café “A” – B’s €5 Ω' });
    expect(marked).toContain('/Encoding /WinAnsiEncoding');
    expect(text).toContain('Orl\\351ans');
    expect(marked).toContain('Caf\\351 \\223A\\224 \\226 B\\222s \\2005 ?');
    expect(shownStrings(marked)).toContain('Café “A” – B’s €5 ?');
    const extras = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
    expect(shownStrings(pdfText({ runName: extras }))).toContain(extras);
  });

  it('stays plain ASCII, so the xref byte offsets point at their objects', () => {
    const bytes = buildReportPdf({ ...input, runName: 'Café “A” Ω' });
    expect(bytes.every((byte) => byte < 128)).toBe(true);
    const pdf = new TextDecoder().decode(bytes);
    const xrefAt = Number(pdf.match(/startxref\n(\d+)/)?.[1]);
    expect(pdf.slice(xrefAt).startsWith('xref')).toBe(true);
    const offsets = [...pdf.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
    expect(offsets.length).toBeGreaterThan(0);
    offsets.forEach((offset, index) => expect(pdf.slice(offset).startsWith(`${index + 1} 0 obj`)).toBe(true));
  });

  it('draws the matrix in Courier and pads its columns to line up', () => {
    const matrix = pdfText({
      view: 'matrix',
      tree: null,
      matrixRows: matrixRows('distances.tsv', '\tS1\tS9\nS1\t0\t12\nS9\t12\t0\n'),
    });
    expect(matrix).toContain('/F2');
    expect(matrix).toContain('/BaseFont /Courier');
    expect(drawnIn(matrix, 'F2', 8).map((line) => line.value)).toEqual(['    S1  S9', 'S1  0   12', 'S9  12  0']);
  });

  it.each([
    ['distances.tsv', '\tWard 3\tS9\nWard 3\t0\t12\nS9\t12\t0\n', 'Ward 3'],
    ['distances.csv', '"","Doe, 1","S9"\n"Doe, 1",0,12\n"S9",12,0\n', 'Doe, 1'],
  ])('highlights the selected row in %s when its sample ID has a space or comma', (path, contents, sampleId) => {
    const matrix = pdfText({
      view: 'matrix',
      tree: null,
      matrixRows: matrixRows(path, contents),
      highlightedIds: [sampleId],
    });
    const boxes = [...matrix.matchAll(/rg [\d.]+ ([\d.]+) [\d.]+ ([\d.]+) re f Q/g)];
    const row = drawnIn(matrix, 'F2', 8).find((line) => line.value.startsWith(sampleId));
    expect(boxes).toHaveLength(1);
    const bottom = Number(boxes[0]?.[1]);
    expect(row?.y).toBeGreaterThan(bottom);
    expect(row?.y).toBeLessThan(bottom + Number(boxes[0]?.[2]));
  });

  it('cuts a matrix line wider than the page instead of wrapping it', () => {
    const matrix = pdfText({
      view: 'matrix',
      tree: null,
      matrixRows: matrixRows('distances.tsv', `S1${'\t0.0001'.repeat(40)}`),
    });
    const lines = drawnIn(matrix, 'F2', 8);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.value.length).toBeLessThanOrEqual(Math.floor((612 - 96) / (8 * 0.6)));
  });

  it('shrinks a wide tree sideways only, so the leaf labels do not overlap', () => {
    const names = Array.from({ length: 40 }, (_, index) => `L${index}`);
    // (L0,(L1,(...(L38,L39)...))): one level deeper per leaf, so the tree is far wider than the page.
    const newick = `${names
      .slice(0, -1)
      .map((name) => `(${name},`)
      .join('')}L39${')'.repeat(39)};`;
    const tree = layoutNewick(newick);
    expect(tree?.width).toBeGreaterThan(1000);
    const labels = drawnIn(pdfText({ tree, headers: [], rows: [], includedColumns: [] }), 'F1', 9);
    expect(labels).toHaveLength(40);
    const ys = labels.map((label) => label.y);
    ys.slice(1).forEach((y, index) => {
      const previous = ys[index] ?? 0;
      if (y < previous) expect(previous - y).toBeGreaterThanOrEqual(9);
    });
  });
});
