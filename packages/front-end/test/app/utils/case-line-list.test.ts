import { columnsKeptForLater, parseCaseLineList } from '../../../src/app/utils/case-line-list';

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
});
