import { SharedLaboratoryRunResults } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { KeptCaseColumns } from '../../../src/app/utils/case-line-list';
import { isolateKey, matchSampleIds } from '../../../src/app/utils/case-match';
import { idsForResultView, layoutNewick, sideBySideRows } from '../../../src/app/utils/side-by-side';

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
});
