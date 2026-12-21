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

export function isDistanceMatrixKeyOutput(output: {
  Pattern: string;
  ExamplePath?: string;
  DistanceMatrix?: boolean;
}): boolean {
  return output.DistanceMatrix === true && !isTreeKeyOutput(output);
}

/** A distance matrix is only served from its example path, so one without it counts as missing. */
export function isServableDistanceMatrixKeyOutput(output: {
  Pattern: string;
  ExamplePath?: string;
  DistanceMatrix?: boolean;
}): boolean {
  return isDistanceMatrixKeyOutput(output) && !!output.ExamplePath;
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
    DistanceMatrices: outputs.filter((output) => isServableDistanceMatrixKeyOutput(output)).map(toSharedFile),
  };
}

/** shortcut: a larger result file is left unloaded. Upgrade when the report can stream it. */
export const SHARED_RESULT_FILE_BYTE_LIMIT = 2_000_000;

/**
 * Counts the payload Lambda sends, where file text is JSON-encoded twice: once in the
 * response body, then again when the proxy result is serialized. Kept under Lambda's 6MB limit.
 */
export const SHARED_RESULT_RESPONSE_BYTE_LIMIT = 5_000_000;

/** Text formats a distance matrix is saved as. A tree extension is never one of these. */
export const DISTANCE_MATRIX_FILE_EXTENSIONS = ['.tsv', '.csv', '.txt', '.tab', '.phylip', '.phy'] as const;

/**
 * One file per declared tree or distance-matrix output, taken from the run folder.
 * The served file's own extension has to be allow-listed. When an example path is set,
 * that file is the only candidate: a missing or oversized example is left missing.
 * A distance matrix with no example path is left missing, so a wider pattern cannot
 * serve whichever CSV sorts first.
 */
export function chooseSharedResultFiles(
  outputs: WorkflowKeyOutput[],
  files: { RelativePath: string; Size: number }[],
): { Trees: SharedResultFileChoice[]; DistanceMatrices: SharedResultFileChoice[] } {
  const budget = { remaining: SHARED_RESULT_RESPONSE_BYTE_LIMIT };
  return {
    Trees: chooseKind(
      outputs.filter((output) => isTreeKeyOutput(output)),
      files,
      MICROREACT_TREE_FILE_EXTENSIONS,
      budget,
    ),
    DistanceMatrices: chooseKind(
      outputs.filter((output) => isServableDistanceMatrixKeyOutput(output)),
      files,
      DISTANCE_MATRIX_FILE_EXTENSIONS,
      budget,
    ),
  };
}

function hasAllowedExtension(path: string, extensions: readonly string[]): boolean {
  const lower = path.toLowerCase();
  return extensions.some((extension) => lower.endsWith(extension));
}

function chooseKind(
  outputs: WorkflowKeyOutput[],
  files: { RelativePath: string; Size: number }[],
  extensions: readonly string[],
  budget: { remaining: number },
): SharedResultFileChoice[] {
  const listed = files.map((file) => ({ Key: file.RelativePath, RelativePath: file.RelativePath, Size: file.Size }));
  const used = new Set<string>();
  const choices: SharedResultFileChoice[] = [];
  for (const output of outputs) {
    const matches = listKeyOutputMatches(output.Pattern, listed).filter(
      (match) => hasAllowedExtension(match.RelativePath, extensions) && !used.has(match.RelativePath),
    );
    const candidate = output.ExamplePath
      ? matches.find((match) => match.RelativePath === output.ExamplePath)
      : matches.find((match) => match.Size <= SHARED_RESULT_FILE_BYTE_LIMIT && match.Size <= budget.remaining);
    if (!candidate || candidate.Size > SHARED_RESULT_FILE_BYTE_LIMIT || candidate.Size > budget.remaining) continue;
    budget.remaining -= candidate.Size;
    used.add(candidate.RelativePath);
    choices.push({ KeyOutputId: output.KeyOutputId, Label: output.Label, RelativePath: candidate.RelativePath });
  }
  return choices;
}
