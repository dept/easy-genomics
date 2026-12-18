import {
  buildReportPdf,
  columnsWithoutIdentifiers,
  formatLoadedAt,
  identifyingColumn,
  reportPdfFilename,
} from '../../../src/app/utils/report-pdf';
import { layoutNewick } from '../../../src/app/utils/side-by-side';

describe('identifyingColumn', () => {
  it.each(['name', 'patient_name', 'patient name', 'Date of Birth', 'date_of_birth', 'dob', 'D.O.B.', 'phone', 'phone_number', 'address', 'home_address'])(
    'drops %s',
    (header) => {
      expect(identifyingColumn(header)).toBe(true);
    },
  );

  it('keeps a case id, a lab sample id, and a county', () => {
    expect(identifyingColumn('case_id')).toBe(false);
    expect(identifyingColumn('lab_id')).toBe(false);
    expect(identifyingColumn('county')).toBe(false);
  });
});

describe('buildReportPdf', () => {
  const bytes = buildReportPdf({
    runName: 'Listeria (ward)',
    otherRunNames: ['Outbreak B'],
    view: 'tree',
    matchedCount: 1,
    unmatchedCount: 1,
    headers: ['case_id', 'patient_name', 'county', 'dob'],
    rows: [
      { sampleId: 'S1', cells: ['C1', 'Alice Smith', 'Dane', '1990-01-02'] },
      { sampleId: 'S9', cells: ['', 'Bob', '', ''] },
    ],
    tree: layoutNewick('(S1,S9);'),
    matrixLines: [],
    highlightedIds: ['S1'],
    matchReasons: ['Same ID', 'lab_id'],
    lineListFileName: 'cases.csv',
    lineListLoadedAt: '2026-12-18T18:00:00.000Z',
  });
  const text = new TextDecoder().decode(bytes);

  it('downloads a PDF of the rows on screen and leaves the identifying cells out', () => {
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('Listeria \\(ward\\)');
    expect(text).toContain('Dane');
    expect(text).toContain('1 matched. 1 unmatched.');
    expect(text).not.toContain('Alice Smith');
    expect(text).not.toContain('1990-01-02');
    expect(text).toContain('Name, date of birth, phone, and address are omitted.');
    expect(text).toContain('Columns left out: patient_name, dob.');
    expect(text).toContain('Sample IDs were matched by Same ID.');
    expect(text).toContain('Sample IDs were matched by the lab_id column.');
    expect(text).toContain('Case data was not stored in Easy Genomics.');
    expect(text).toContain('was not uploaded.');
    expect(text).toContain('Line list cases.csv was loaded at 2026-12-18 18:00 UTC.');
    expect(text).toContain('Other selected runs are not in this file: Outbreak B.');
    expect(reportPdfFilename('Listeria (ward)')).toBe('Listeria-ward-report.pdf');
  });

  it('counts only the rows handed to it', () => {
    const stripped = columnsWithoutIdentifiers(
      ['patient_name', 'county'],
      [{ sampleId: 'S1', cells: ['Alice Smith', 'Dane'] }],
    );
    expect(stripped.headers).toEqual(['county']);
    expect(stripped.rows[0]?.cells).toEqual(['Dane']);
    expect(formatLoadedAt('not-a-date')).toBe('not-a-date');
  });
});
