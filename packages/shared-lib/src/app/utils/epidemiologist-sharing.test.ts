import {
  SHARED_RESULT_FILE_BYTE_LIMIT,
  chooseSharedResultFiles,
  epidemiologistShareThrough,
  isTreeKeyOutput,
  sharedResultFiles,
} from './epidemiologist-sharing';

const sharing = {
  ShareCompletedRuns: false,
  WorkflowIds: ['wf-1'],
  RunIds: ['00000000-0000-0000-0000-000000000010'],
};

describe('epidemiologist sharing', () => {
  it('shares a completed run through the first matching grant', () => {
    expect(
      epidemiologistShareThrough(
        { ...sharing, ShareCompletedRuns: true },
        { RunId: sharing.RunIds[0], Status: 'COMPLETED', WorkflowExternalId: 'wf-1' },
      ),
    ).toBe('everything');
    expect(
      epidemiologistShareThrough(sharing, { RunId: 'other', Status: 'SUCCEEDED', WorkflowExternalId: 'wf-1' }),
    ).toBe('workflow');
    expect(
      epidemiologistShareThrough(sharing, { RunId: sharing.RunIds[0], Status: 'COMPLETED', WorkflowExternalId: 'other' }),
    ).toBe('run');
  });

  it('does not share a run that failed or that no grant covers', () => {
    expect(
      epidemiologistShareThrough(sharing, { RunId: sharing.RunIds[0], Status: 'FAILED', WorkflowExternalId: 'wf-1' }),
    ).toBeNull();
    expect(
      epidemiologistShareThrough(sharing, { RunId: 'other', Status: 'COMPLETED', WorkflowExternalId: 'wf-2' }),
    ).toBeNull();
    expect(epidemiologistShareThrough(undefined, { RunId: 'other', Status: 'COMPLETED' })).toBeNull();
  });

  it('treats a Newick key output as the tree and a marked output as the distance matrix', () => {
    const outputs = [
      { KeyOutputId: 'tree', Label: 'Tree', Pattern: 'results/*.nwk', ExamplePath: 'results/core.nwk' },
      { KeyOutputId: 'matrix', Label: 'Distances', Pattern: 'results/distances.tsv', DistanceMatrix: true },
      { KeyOutputId: 'reads', Label: 'Reads', Pattern: 'reads/*.fastq.gz' },
    ];

    expect(isTreeKeyOutput(outputs[0])).toBe(true);
    expect(sharedResultFiles(outputs)).toEqual({
      Trees: [{ KeyOutputId: 'tree', Label: 'Tree', RelativePath: 'results/core.nwk' }],
      DistanceMatrices: [{ KeyOutputId: 'matrix', Label: 'Distances', RelativePath: 'results/distances.tsv' }],
    });
    expect(sharedResultFiles([outputs[2]])).toEqual({ Trees: [], DistanceMatrices: [] });
  });

  it('loads the example tree from the run folder and skips every other file', () => {
    const outputs = [
      { KeyOutputId: 'tree', Label: 'Tree', Pattern: 'results/*.nwk', ExamplePath: 'results/core.nwk' },
      { KeyOutputId: 'matrix', Label: 'Distances', Pattern: 'results/distances.tsv', DistanceMatrix: true },
      { KeyOutputId: 'reads', Label: 'Reads', Pattern: 'reads/*.fastq.gz' },
    ];
    const files = [
      { RelativePath: 'results/other.nwk', Size: 20 },
      { RelativePath: 'results/core.nwk', Size: 11 },
      { RelativePath: 'reads/sample.fastq.gz', Size: 99 },
      { RelativePath: 'results/distances.tsv', Size: SHARED_RESULT_FILE_BYTE_LIMIT + 1 },
    ];

    expect(chooseSharedResultFiles(outputs, files)).toEqual({
      Trees: [{ KeyOutputId: 'tree', Label: 'Tree', RelativePath: 'results/core.nwk' }],
      DistanceMatrices: [],
    });
  });
});
