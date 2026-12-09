import { pipelineRunsIncludeVersion } from '../../../src/app/utils/pipeline-runs-table';

describe('pipelineRunsIncludeVersion', () => {
  it('is false when no run has a version', () => {
    expect(pipelineRunsIncludeVersion([])).toBe(false);
    expect(
      pipelineRunsIncludeVersion([{ WorkflowVersionName: null }, { WorkflowVersionName: '  ' }, {}]),
    ).toBe(false);
  });

  it('is true when any run has a version', () => {
    expect(
      pipelineRunsIncludeVersion([{ WorkflowVersionName: null }, { WorkflowVersionName: '1.2.0' }]),
    ).toBe(true);
  });
});
