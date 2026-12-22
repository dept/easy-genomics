import { SharedLaboratoryRunResults } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { KeptCaseColumns } from '../../../src/app/utils/case-line-list';
import { isolateKey, matchSampleIds } from '../../../src/app/utils/case-match';
import { idsForResultView, layoutNewick, matrixRows, sideBySideRows } from '../../../src/app/utils/side-by-side';

const lineList: KeptCaseColumns = {
  fileName: 'cases.csv',
  headers: ['case_id', 'county'],
  rows: [
    ['S1', 'Dane'],
    ['C2', 'Iowa'],
  ],
  uses: { case_id: 'caseId', county: 'keep' },
};

describe('idsForResultView', () => {
  const results = {
    Trees: [{ KeyOutputId: 't', Label: 'Tree', RelativePath: 'tree.nwk', Contents: '(A,B);' }],
    DistanceMatrices: [
      { KeyOutputId: 'm', Label: 'Distances', RelativePath: 'distances.tsv', Contents: '\tC\tD\nC\t0\t1\nD\t1\t0\n' },
    ],
    TreeMissing: false,
    DistanceMatrixMissing: false,
  } as SharedLaboratoryRunResults;

  it('uses one file for the run in view and does not merge the other', () => {
    expect(idsForResultView('tree', results)).toEqual(['A', 'B']);
    expect(idsForResultView('matrix', results)).toEqual(['C', 'D']);
  });
});

describe('matrixRows', () => {
  it('reads a quoted row label the way the sample ids are read', () => {
    const contents = '"","S1","S2"\n"S1",0,1\n"S2",1,0\n';

    expect(matrixRows('distances.csv', contents)).toEqual([
      { cells: ['', 'S1', 'S2'], sampleId: '' },
      { cells: ['S1', '0', '1'], sampleId: 'S1' },
      { cells: ['S2', '1', '0'], sampleId: 'S2' },
    ]);
  });

  it('splits a snp-dists table into cells so the columns line up', () => {
    const contents = 'snp-dists 0.8.2\tS1\tS2\nS1\t0\t14\nS2\t14\t0\n';

    expect(matrixRows('distances.tsv', contents).map((row) => row.cells)).toEqual([
      ['snp-dists 0.8.2', 'S1', 'S2'],
      ['S1', '0', '14'],
      ['S2', '14', '0'],
    ]);
  });

  it('splits a PHYLIP matrix on runs of spaces', () => {
    expect(matrixRows('distances.phylip', '2\nS1   0  14\nS2  14   0\n')).toEqual([
      { cells: ['2'], sampleId: '2' },
      { cells: ['S1', '0', '14'], sampleId: 'S1' },
      { cells: ['S2', '14', '0'], sampleId: 'S2' },
    ]);
  });
});

describe('layoutNewick', () => {
  it('places each tip on its own row', () => {
    const layout = layoutNewick('(A,B);');
    expect(layout?.leaves.map((leaf) => leaf.name)).toEqual(['A', 'B']);
    expect(layout && layout.leaves[0]!.y).not.toBe(layout?.leaves[1]?.y);
  });
});

describe('sideBySideRows', () => {
  const reviewed = matchSampleIds(
    [
      { runId: 'run-1', runName: 'Listeria', sampleId: 'S1' },
      { runId: 'run-1', runName: 'Listeria', sampleId: 'S9' },
      { runId: 'run-2', runName: 'Other', sampleId: 'S1' },
    ],
    lineList,
    [isolateKey('run-1', 'S1')],
  );

  it('leaves undone and unmatched isolates with blank case cells', () => {
    const rows = sideBySideRows('run-1', ['S1', 'S9'], reviewed, lineList);

    expect(rows[0]).toMatchObject({ sampleId: 'S1', matched: false, cells: ['', ''] });
    expect(rows[1]).toMatchObject({ sampleId: 'S9', matched: false, cells: ['', ''] });
  });

  it('keeps another run’s own link when the same sample id was undone', () => {
    const rows = sideBySideRows('run-2', ['S1'], reviewed, lineList);
    expect(rows[0]).toMatchObject({ matched: true, cells: ['S1', 'Dane'] });
  });

  it('gives a repeated tip one row', () => {
    const rows = sideBySideRows('run-2', ['S1', 'C2', ' S1 '], reviewed, lineList);
    expect(rows.map((row) => row.sampleId)).toEqual(['S1', 'C2']);
  });

  it('finds a lab sample id link through that column, whatever the column is called', () => {
    const labList: KeptCaseColumns = {
      fileName: 'cases.csv',
      headers: ['case_id', 'Same ID'],
      rows: [['C9', 'L1']],
      uses: { 'case_id': 'caseId', 'Same ID': 'labSampleId' },
    };
    const labReviewed = matchSampleIds([{ runId: 'run-1', runName: 'Listeria', sampleId: 'L1' }], labList, []);

    expect(sideBySideRows('run-1', ['L1'], labReviewed, labList)[0]).toMatchObject({
      matched: true,
      cells: ['C9', 'L1'],
    });
  });

  it('takes the cells from the linked case, not an earlier row with a blank Case ID', () => {
    const labList: KeptCaseColumns = {
      fileName: 'cases.csv',
      headers: ['case_id', 'lab_id', 'county'],
      rows: [
        ['', 'L1', 'Iowa'],
        ['C9', 'L1', 'Dane'],
      ],
      uses: { case_id: 'caseId', lab_id: 'labSampleId', county: 'keep' },
    };
    const labReviewed = matchSampleIds([{ runId: 'run-1', runName: 'Listeria', sampleId: 'L1' }], labList, []);

    expect(sideBySideRows('run-1', ['L1'], labReviewed, labList)[0]?.cells).toEqual(['C9', 'L1', 'Dane']);
  });
});
