/** True when any listed run has a workflow version to show. An all-blank column is omitted. */
export function pipelineRunsIncludeVersion(runs: { WorkflowVersionName?: string | null }[]): boolean {
  return runs.some((run) => !!run.WorkflowVersionName?.trim());
}
