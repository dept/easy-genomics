import { SharedLaboratoryRunResults } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { KeptCaseColumns } from '../../../src/app/utils/case-line-list';
import {
  matchSampleIds,
  matrixSampleIds,
  newickLeafNames,
  sampleIdsFromSharedResults,
} from '../../../src/app/utils/case-match';

const lineList = (rows: string[][], uses: KeptCaseColumns['uses']): KeptCaseColumns => ({
  fileName: 'cases.csv',
  headers: ['case_id', 'lab_id', 'county'],
  rows,
  uses,
});

describe('sample ids from a shared result', () => {
  it('reads tree tips and skips an internal label', () => {
    expect(newickLeafNames("(A:0.1,B:0.2,(C:0.3,'Peña':0.4)inner:0.5);")).toEqual(['A', 'B', 'C', 'Peña']);
  });

  it('uses the distance matrix when the tree has no tips', () => {
    const results = {
      Trees: [{ KeyOutputId: 't', Label: 'Tree', RelativePath: 'tree.nwk', Contents: '' }],
      DistanceMatrices: [
        { KeyOutputId: 'm', Label: 'Distances', RelativePath: 'distances.tsv', Contents: '\tA\tB\nA\t0\t1\nB\t1\t0\n' },
      ],
    } as SharedLaboratoryRunResults;

    expect(sampleIdsFromSharedResults(results)).toEqual(['A', 'B']);
  });

  it('skips the snp-dists version cell when the first row repeats the sample labels', () => {
    expect(matrixSampleIds('snp.tsv', 'snp-dists 0.8.2\tA\tB\nA\t0\t1\nB\t1\t0\n')).toEqual(['A', 'B']);
  });

  it('reads a phylip name column and ignores a tree when the tree already has tips', () => {
    expect(matrixSampleIds('distances.phy', '2\nAlpha     0 1\nBeta      1 0\n')).toEqual(['Alpha', 'Beta']);
    const results = {
      Trees: [{ KeyOutputId: 't', Label: 'Tree', RelativePath: 'tree.nwk', Contents: '(A,B);' }],
      DistanceMatrices: [
        { KeyOutputId: 'm', Label: 'Distances', RelativePath: 'distances.phy', Contents: '1\nOnly 0\n' },
      ],
    } as SharedLaboratoryRunResults;
    expect(sampleIdsFromSharedResults(results)).toEqual(['A', 'B']);
  });
});

describe('matchSampleIds', () => {
  const isolates = [{ runId: 'run-1', runName: 'Listeria', sampleId: 'S1' }];

  it('links a sample id that equals one case id and says they were the same id', () => {
    const reviewed = matchSampleIds(
      isolates,
      lineList(
        [
          ['C1', 'S1', 'Dane'],
          ['  S1 ', 'other', 'Iowa'],
        ],
        { case_id: 'caseId', lab_id: 'labSampleId', county: 'keep' },
      ),
      [],
    );

    expect(reviewed[0]?.link).toEqual({ caseId: 'S1', reason: 'Same ID', via: 'caseId' });
    expect(reviewed[0]?.ambiguous).toBe(false);
  });

  it('links the whole lab sample id cell and names that column', () => {
    const reviewed = matchSampleIds(
      [{ runId: 'run-1', runName: 'Listeria', sampleId: ' L1 ' }],
      lineList([['C9', 'L1', 'Dane']], { case_id: 'caseId', lab_id: 'labSampleId' }),
      [],
    );

    expect(reviewed[0]?.link).toEqual({ caseId: 'C9', reason: 'lab_id', via: 'labSampleId' });
  });

  it('does not match a different case or part of a cell', () => {
    const reviewed = matchSampleIds(
      [
        { runId: 'run-1', runName: 'Listeria', sampleId: 's1' },
        { runId: 'run-1', runName: 'Listeria', sampleId: 'S' },
      ],
      lineList([['S1', 'S1-extra', 'Dane']], { case_id: 'caseId', lab_id: 'labSampleId' }),
      [],
    );

    expect(reviewed.map((item) => item.link)).toEqual([undefined, undefined]);
  });

  it('treats repeated rows for one case id as that case', () => {
    const reviewed = matchSampleIds(
      [
        { runId: 'run-1', runName: 'Listeria', sampleId: 'S1' },
        { runId: 'run-1', runName: 'Listeria', sampleId: 'L1' },
      ],
      lineList(
        [
          ['S1', 'a', 'Dane'],
          ['S1', 'b', 'Iowa'],
          ['C9', 'L1', 'Dane'],
          ['C9', 'L1', 'Iowa'],
        ],
        { case_id: 'caseId', lab_id: 'labSampleId', county: 'keep' },
      ),
      [],
    );

    expect(reviewed[0]?.link).toEqual({ caseId: 'S1', reason: 'Same ID', via: 'caseId' });
    expect(reviewed[0]?.ambiguous).toBe(false);
    expect(reviewed[1]?.link).toEqual({ caseId: 'C9', reason: 'lab_id', via: 'labSampleId' });
    expect(reviewed[1]?.ambiguous).toBe(false);
  });

  it('leaves an isolate unmatched when the lab sample id belongs to two case ids', () => {
    const reviewed = matchSampleIds(
      [{ runId: 'run-1', runName: 'Listeria', sampleId: 'L2' }],
      lineList(
        [
          ['C3', 'L2', 'Dane'],
          ['C4', 'L2', 'Iowa'],
        ],
        { case_id: 'caseId', lab_id: 'labSampleId', county: 'keep' },
      ),
      [],
    );

    expect(reviewed[0]?.link).toBeUndefined();
    expect(reviewed[0]?.ambiguous).toBe(true);
  });

  it('does not link a kept column other than the lab sample id, or a blank case id', () => {
    const reviewed = matchSampleIds(
      [
        { runId: 'run-1', runName: 'Listeria', sampleId: '12' },
        { runId: 'run-1', runName: 'Listeria', sampleId: 'S1' },
      ],
      lineList(
        [
          ['C1', 'L1', '12'],
          ['', 'S1', 'Dane'],
        ],
        { case_id: 'caseId', lab_id: 'labSampleId', county: 'keep' },
      ),
      [],
    );

    expect(reviewed.map((item) => item.link)).toEqual([undefined, undefined]);
    expect(reviewed.every((item) => !item.ambiguous)).toBe(true);
  });

  it('does not match until a case id column is chosen', () => {
    const reviewed = matchSampleIds(isolates, lineList([['C1', 'S1', 'Dane']], { lab_id: 'labSampleId' }), []);

    expect(reviewed[0]?.link).toBeUndefined();
    expect(reviewed[0]?.ambiguous).toBe(false);
  });

  it('undo removes one link and does not offer another', () => {
    const cases = lineList([['S1', 'L1', 'Dane']], { case_id: 'caseId', lab_id: 'labSampleId' });
    const linked = matchSampleIds(isolates, cases, []);
    const undone = matchSampleIds(isolates, cases, [linked[0]!.isolate.key]);

    expect(linked[0]?.link?.reason).toBe('Same ID');
    expect(undone[0]?.link).toBeUndefined();
    expect(undone[0]?.ambiguous).toBe(false);
  });
});
