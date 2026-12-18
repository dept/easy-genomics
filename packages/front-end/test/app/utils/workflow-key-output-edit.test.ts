import { technicianJsonOverridesSharedOutput } from '../../../src/app/utils/workflow-key-output-edit';

const marked = { Pattern: 'results/*.tsv', ExamplePath: 'results/distances.tsv', DistanceMatrix: true };

describe('technicianJsonOverridesSharedOutput', () => {
  it('lets a lab manager change the mark and the example file', () => {
    expect(
      technicianJsonOverridesSharedOutput(true, [marked], [
        { Pattern: 'results/*.tsv', ExamplePath: 'results/other.tsv', DistanceMatrix: false },
      ]),
    ).toBe(false);
  });

  it('lets a technician save a list that leaves the mark alone', () => {
    expect(
      technicianJsonOverridesSharedOutput(false, [marked], [
        { Pattern: 'results/*.tsv', DistanceMatrix: true },
      ]),
    ).toBe(false);
  });

  it('blocks a technician from changing the mark in JSON', () => {
    expect(technicianJsonOverridesSharedOutput(false, [marked], [{ Pattern: 'results/*.tsv' }])).toBe(true);
    expect(
      technicianJsonOverridesSharedOutput(false, [{ Pattern: 'reports/*.html' }], [
        { Pattern: 'reports/*.html', DistanceMatrix: true },
      ]),
    ).toBe(true);
  });

  it('blocks a technician from adding a mark on a new output', () => {
    expect(
      technicianJsonOverridesSharedOutput(false, [], [{ Pattern: 'results/*.tsv', DistanceMatrix: true }]),
    ).toBe(true);
  });

  it('blocks a technician from changing the example file of a marked output', () => {
    expect(
      technicianJsonOverridesSharedOutput(false, [marked], [
        { Pattern: 'results/*.tsv', ExamplePath: 'results/other.tsv', DistanceMatrix: true },
      ]),
    ).toBe(true);
  });

  it('lets a technician change the example file of an unmarked output', () => {
    expect(
      technicianJsonOverridesSharedOutput(
        false,
        [{ Pattern: 'reports/*.html', ExamplePath: 'reports/summary.html' }],
        [{ Pattern: 'reports/*.html', ExamplePath: 'reports/other.html' }],
      ),
    ).toBe(false);
  });
});
