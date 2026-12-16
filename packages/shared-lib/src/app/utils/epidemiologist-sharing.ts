import type {
  EpidemiologistShareThrough,
  EpidemiologistSharing,
  SharedLaboratoryRunFile,
} from '../types/easy-genomics/epidemiologist-sharing';
import { MICROREACT_TREE_FILE_EXTENSIONS } from '../types/easy-genomics/workflow-key-outputs';
import type { WorkflowKeyOutput } from '../types/easy-genomics/workflow-key-outputs';

/** HealthOmics uses COMPLETED or SUCCEEDED. Seqera uses COMPLETED. */
export function isCompletedRunStatus(status: string | undefined): boolean {
  return status === 'COMPLETED' || status === 'SUCCEEDED';
}

/**
 * Which grant covers this run. A broader grant wins so the caller can say why
 * the run is shared. Null when the run is not completed or no grant covers it.
 */
export function epidemiologistShareThrough(
  sharing: EpidemiologistSharing | undefined,
  run: { RunId: string; Status?: string; WorkflowExternalId?: string },
): EpidemiologistShareThrough | null {
  if (!sharing || !isCompletedRunStatus(run.Status)) return null;
  if (sharing.ShareCompletedRuns) return 'everything';
  if (run.WorkflowExternalId && sharing.WorkflowIds.includes(run.WorkflowExternalId)) return 'workflow';
  if (sharing.RunIds.includes(run.RunId)) return 'run';
  return null;
}

/** Newick key outputs are the tree. The extension may sit on the example path or the pattern. */
export function isTreeKeyOutput(output: { Pattern: string; ExamplePath?: string }): boolean {
  const candidate = (output.ExamplePath || output.Pattern).toLowerCase();
  return MICROREACT_TREE_FILE_EXTENSIONS.some((extension) => candidate.endsWith(extension));
}

export function isDistanceMatrixKeyOutput(output: { Pattern: string; ExamplePath?: string; DistanceMatrix?: boolean }): boolean {
  return output.DistanceMatrix === true && !isTreeKeyOutput(output);
}

function toSharedFile(output: WorkflowKeyOutput): SharedLaboratoryRunFile {
  return {
    KeyOutputId: output.KeyOutputId,
    Label: output.Label,
    RelativePath: output.ExamplePath || output.Pattern,
  };
}

/** shortcut: names declared key outputs, not a live listing of the run folder. Upgrade when the file itself is pulled. */
export function sharedResultFiles(outputs: WorkflowKeyOutput[]): {
  Trees: SharedLaboratoryRunFile[];
  DistanceMatrices: SharedLaboratoryRunFile[];
} {
  return {
    Trees: outputs.filter((output) => isTreeKeyOutput(output)).map(toSharedFile),
    DistanceMatrices: outputs.filter((output) => isDistanceMatrixKeyOutput(output)).map(toSharedFile),
  };
}

export function isSharedResultKeyOutput(output: WorkflowKeyOutput): boolean {
  return isTreeKeyOutput(output) || isDistanceMatrixKeyOutput(output);
}
