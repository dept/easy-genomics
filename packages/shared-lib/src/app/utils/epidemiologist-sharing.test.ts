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
      epidemiologistShareThrough(sharing, {
        RunId: sharing.RunIds[0],
        Status: 'COMPLETED',
        WorkflowExternalId: 'other',
      }),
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
      {
        KeyOutputId: 'matrix',
        Label: 'Distances',
        Pattern: 'results/*.tsv',
        ExamplePath: 'results/distances.tsv',
        DistanceMatrix: true,
      },
      { KeyOutputId: 'reads', Label: 'Reads', Pattern: 'reads/*.fastq.gz' },
    ];

    expect(isTreeKeyOutput(outputs[0])).toBe(true);
    expect(sharedResultFiles(outputs)).toEqual({
      Trees: [{ KeyOutputId: 'tree', Label: 'Tree', RelativePath: 'results/core.nwk' }],
      DistanceMatrices: [{ KeyOutputId: 'matrix', Label: 'Distances', RelativePath: 'results/distances.tsv' }],
    });
    expect(sharedResultFiles([outputs[2]])).toEqual({ Trees: [], DistanceMatrices: [] });
  });

  it('does not name a distance matrix that has no example path, since it is never served', () => {
    const unmarked = [{ KeyOutputId: 'matrix', Label: 'Distances', Pattern: 'results/*.tsv', DistanceMatrix: true }];

    expect(sharedResultFiles(unmarked).DistanceMatrices).toEqual([]);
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

  it('never chooses a csv as the tree, and does not replace an oversized example', () => {
    const broad = [{ KeyOutputId: 'tree', Label: 'Tree', Pattern: 'results/*', ExamplePath: 'results/core.nwk' }];
    expect(chooseSharedResultFiles(broad, [{ RelativePath: 'results/patients.csv', Size: 10 }]).Trees).toEqual([]);

    const oversized = [
      { KeyOutputId: 'tree', Label: 'Tree', Pattern: 'results/*.nwk', ExamplePath: 'results/core.nwk' },
    ];
    expect(
      chooseSharedResultFiles(oversized, [
        { RelativePath: 'results/core.nwk', Size: SHARED_RESULT_FILE_BYTE_LIMIT + 1 },
        { RelativePath: 'results/other.nwk', Size: 20 },
      ]).Trees,
    ).toEqual([]);
  });

  it('serves a distance matrix only from its example path', () => {
    const marked = [
      {
        KeyOutputId: 'matrix',
        Label: 'Distances',
        Pattern: 'results/*.csv',
        ExamplePath: 'results/snp_dists.csv',
        DistanceMatrix: true,
      },
    ];
    expect(
      chooseSharedResultFiles(marked, [
        { RelativePath: 'results/metadata.csv', Size: 10 },
        { RelativePath: 'results/snp_dists.csv', Size: 12 },
      ]).DistanceMatrices,
    ).toEqual([{ KeyOutputId: 'matrix', Label: 'Distances', RelativePath: 'results/snp_dists.csv' }]);

    const unmarked = [{ KeyOutputId: 'matrix', Label: 'Distances', Pattern: 'results/*', DistanceMatrix: true }];
    expect(
      chooseSharedResultFiles(unmarked, [{ RelativePath: 'results/distances.tsv', Size: 12 }]).DistanceMatrices,
    ).toEqual([]);

    const wrongExtension = [
      {
        KeyOutputId: 'matrix',
        Label: 'Distances',
        Pattern: 'results/*',
        ExamplePath: 'results/patients.fastq.gz',
        DistanceMatrix: true,
      },
    ];
    expect(
      chooseSharedResultFiles(wrongExtension, [
        { RelativePath: 'results/patients.fastq.gz', Size: 10 },
        { RelativePath: 'results/distances.tsv', Size: 12 },
      ]).DistanceMatrices,
    ).toEqual([]);
  });

  it('leaves later files out once the combined size would pass the response limit', () => {
    const outputs = [
      { KeyOutputId: 'a', Label: 'A', Pattern: 'a.nwk' },
      { KeyOutputId: 'b', Label: 'B', Pattern: 'b.nwk' },
      { KeyOutputId: 'c', Label: 'C', Pattern: 'c.nwk' },
    ];
    const files = [
      { RelativePath: 'a.nwk', Size: SHARED_RESULT_FILE_BYTE_LIMIT },
      { RelativePath: 'b.nwk', Size: SHARED_RESULT_FILE_BYTE_LIMIT },
      { RelativePath: 'c.nwk', Size: SHARED_RESULT_FILE_BYTE_LIMIT },
    ];

    expect(chooseSharedResultFiles(outputs, files).Trees.map((file) => file.KeyOutputId)).toEqual(['a', 'b']);
  });
});
