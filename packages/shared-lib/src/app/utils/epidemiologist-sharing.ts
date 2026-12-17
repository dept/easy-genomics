import { listKeyOutputMatches } from './workflow-key-output-patterns';
import type {
  EpidemiologistShareThrough,
  EpidemiologistSharing,
  SharedLaboratoryRunFile,
  SharedResultFileChoice,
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

/** shortcut: a larger result file is left unloaded. Upgrade when the report can stream it. */
export const SHARED_RESULT_FILE_BYTE_LIMIT = 2_000_000;

/**
 * One file per declared tree or distance-matrix output, taken from the run folder.
 * The example path wins when that file is present. Other files are ignored.
 */
export function chooseSharedResultFiles(
  outputs: WorkflowKeyOutput[],
  files: { RelativePath: string; Size: number }[],
): { Trees: SharedResultFileChoice[]; DistanceMatrices: SharedResultFileChoice[] } {
  return {
    Trees: chooseKind(outputs.filter((output) => isTreeKeyOutput(output)), files),
    DistanceMatrices: chooseKind(outputs.filter((output) => isDistanceMatrixKeyOutput(output)), files),
  };
}

function chooseKind(
  outputs: WorkflowKeyOutput[],
  files: { RelativePath: string; Size: number }[],
): SharedResultFileChoice[] {
  const listed = files.map((file) => ({ Key: file.RelativePath, RelativePath: file.RelativePath, Size: file.Size }));
  const used = new Set<string>();
  const choices: SharedResultFileChoice[] = [];
  for (const output of outputs) {
    const matches = listKeyOutputMatches(output.Pattern, listed).filter(
      (match) => match.Size <= SHARED_RESULT_FILE_BYTE_LIMIT && !used.has(match.RelativePath),
    );
    const preferred =
      matches.find((match) => output.ExamplePath && match.RelativePath === output.ExamplePath) ?? matches[0];
    if (!preferred) continue;
    used.add(preferred.RelativePath);
    choices.push({ KeyOutputId: output.KeyOutputId, Label: output.Label, RelativePath: preferred.RelativePath });
  }
  return choices;
}
