/**
 * Which completed runs a lab shares with epidemiologists in its organization.
 * A run is shared when any one grant covers it. Stored on the laboratory.
 * Absent means nothing is shared.
 */
export interface EpidemiologistSharing {
  /** Every completed run in the lab, including runs that finish later. */
  ShareCompletedRuns: boolean;
  /** Every completed run of these workflows, including runs that finish later. */
  WorkflowIds: string[];
  /** These runs only. */
  RunIds: string[];
}

export type EpidemiologistShareThrough = 'everything' | 'workflow' | 'run';

/** A tree or distance-matrix key output an epidemiologist is allowed to see. */
export interface SharedLaboratoryRunFile {
  KeyOutputId: string;
  Label: string;
  /** Example path or pattern. This is not a live listing of the run folder. */
  RelativePath: string;
}

/**
 * What an epidemiologist receives for one shared run.
 * Trees are Newick key outputs. Distance matrices are key outputs the lab marked.
 */
export interface SharedLaboratoryRun {
  OrganizationId: string;
  LaboratoryId: string;
  LaboratoryName: string;
  RunId: string;
  RunName: string;
  WorkflowName?: string;
  WorkflowId?: string;
  CompletedAt?: string;
  SharedThrough: EpidemiologistShareThrough;
  Trees: SharedLaboratoryRunFile[];
  DistanceMatrices: SharedLaboratoryRunFile[];
  TreeMissing: boolean;
  DistanceMatrixMissing: boolean;
}

/** Shared runs an epidemiologist can start a report from. Read only. */
export interface ListSharedLaboratoryRunsResponse {
  Runs: SharedLaboratoryRun[];
}
