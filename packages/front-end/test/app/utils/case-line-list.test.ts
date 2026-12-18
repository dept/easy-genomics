import {
  assignColumnUse,
  columnsKeptForLater,
  decodeCaseLineListBytes,
  parseCaseLineList,
  rowsKeptForLater,
} from '../../../src/app/utils/case-line-list';

describe('parseCaseLineList', () => {
  it('reads the header and rows, including a quoted comma', () => {
    expect(parseCaseLineList('cases.csv', 'case_id,lab_id,county\nC1,"L,1",Dane\n')).toEqual({
      headers: ['case_id', 'lab_id', 'county'],
      rows: [['C1', 'L,1', 'Dane']],
    });
  });

  it('rejects a file with no header row', () => {
    expect(parseCaseLineList('cases.csv', '\n\n')).toEqual({ error: 'This file has no header row.' });
    expect(parseCaseLineList('cases.csv', '')).toEqual({ error: 'This file has no header row.' });
  });

  it('rejects a file without two usable columns', () => {
    expect(parseCaseLineList('cases.csv', 'case_id\nC1\n')).toEqual({
      error: 'This file needs at least two columns.',
    });
    expect(parseCaseLineList('cases.csv', 'case_id,,county\nC1,L1,Dane\n')).toEqual({
      error: 'Each column needs a name.',
    });
  });

  it('rejects an Excel workbook without reading it as a line list', () => {
    expect(parseCaseLineList('cases.xlsx', 'case_id,lab_id\nC1,L1\n').error).toMatch(/CSV/);
  });

  it('keeps only columns the epidemiologist marked', () => {
    expect(columnsKeptForLater(['case_id', 'lab_id', 'name', 'county'], { case_id: 'caseId', county: 'keep' })).toEqual([
      'case_id',
      'county',
    ]);
  });

  it('does not treat a column named constructor as kept', () => {
    expect(columnsKeptForLater(['constructor', 'case_id'], {})).toEqual([]);
  });

  it('drops unmapped columns from the rows a later step reads', () => {
    const parsed = parseCaseLineList('cases.csv', 'case_id,name,county\nC1,Ada,Dane\nC2,Bea,Iowa\n');
    if ('error' in parsed) throw new Error(parsed.error);

    expect(rowsKeptForLater(parsed.headers, parsed.rows, { case_id: 'caseId', county: 'keep' })).toEqual({
      headers: ['case_id', 'county'],
      rows: [
        ['C1', 'Dane'],
        ['C2', 'Iowa'],
      ],
    });
  });

  it('allows one Case ID and one Lab sample ID', () => {
    const marked = assignColumnUse({ case_id: 'caseId', name: 'keep' }, 'county', 'keep');
    expect(assignColumnUse(marked, 'other_id', 'caseId')).toEqual({ name: 'keep', county: 'keep', other_id: 'caseId' });
    expect(assignColumnUse({ lab_id: 'labSampleId', case_id: 'caseId' }, 'other_lab', 'labSampleId')).toEqual({
      case_id: 'caseId',
      other_lab: 'labSampleId',
    });
    expect(assignColumnUse({ case_id: 'caseId' }, 'case_id', 'ignore')).toEqual({});
  });

  it('reads Excel windows-1252 when the bytes are not UTF-8', () => {
    expect(decodeCaseLineListBytes(new Uint8Array([0x50, 0x65, 0xf1, 0x61]))).toBe('Peña');
    expect(decodeCaseLineListBytes(new TextEncoder().encode('José'))).toBe('José');
  });
});
