/**
 * The following LaboratoryRun model represents the data stored in the
 * laboratory-run-table to support tracking Seqera NextFlow / AWS HealthOmics
 * runs for each Laboratory.
 *
 * The LaboratoryId serves as the DynamoDB HashKey, and the RunId
 * serves as the DynamoDB SortKey - and cannot be modified after creation.
 *
 * {
 *   LaboratoryId: <string>,
 *   RunId: <string>,
 *   UserId: <string>,
 *   OrganizationId: <string>,
 *   RunName: <string>,
 *   Description?: <string>,
 *   Platform: <string>,
 *   PlatformApiBaseUrl?: <string>,
 *   Status: <string>,
 *   Owner: <string>, // User Email for display purposes
 *   WorkflowName?: <string>, // Seqera Pipeline Name or AWS HealthOmics Workflow Name
 *   WorkflowVersionName?: <string>, // AWS HealthOmics workflow version name when applicable
 *   ExternalRunId?: <string>,
 *   InputS3Url?: <string>,
 *   OutputS3Url?: <string>,
 *   SampleSheetS3Url?: <string>,
 *   Settings?: <string>, // JSON string
 *   CreatedAt?: <string>,
 *   CreatedBy?: <string>,
 *   ModifiedAt?: <string>,
 *   ModifiedBy?: <string>,
 * }
 */
import { BaseAttributes, RunType } from "../base-entity";
import { AnalysisHistoryEntry, RunDelivery } from "../../schema/easy-genomics/laboratory-run";

export interface LaboratoryRun extends BaseAttributes {
  LaboratoryId: string; // DynamoDB Partition Key (String)
  RunId: string; // DynamoDB Sort Key (String) & Global Secondary Index (String)
  UserId: string; // Global Secondary Index (String)
  OrganizationId: string; // Global Secondary Index (String)
  RunName: string;
  /** Optional user-authored note for this run; set at creation time. */
  Description?: string;
  Platform: RunType,
  PlatformApiBaseUrl?: string, // Used if Laboratory uses alternative Seqera Platform API Base URL
  Status: string;
  Owner: string; // User Email for display purposes
  WorkflowName?: string; // Seqera Pipeline Name or AWS HealthOmics Workflow Name
  WorkflowVersionName?: string;
  /**
   * Platform-side workflow identifier (HealthOmics workflowId or Seqera pipelineId).
   * Used by the data tagging system to associate input files with a stable workflow identity.
   */
  WorkflowExternalId?: string;
  /**
   * S3 object keys (within the laboratory bucket) that were used as inputs for this run.
   * Used by the data tagging system to record file -> workflow associations and (in a future
   * ticket) to render per-file run history.
   */
  InputFileKeys?: string[];
  ExternalRunId?: string;
  InputS3Url?: string;
  OutputS3Url?: string;
  SampleSheetS3Url?: string;
  Settings?: string; // JSON string

  /**
   * ISO timestamp indicating when the run first reached a terminal state.
   * Used as the anchor for retention/TTL recomputation.
   */
  TerminalAt?: string;

  /**
   * DynamoDB TTL epoch timestamp (in seconds).
   * When present, DynamoDB will remove the item after this timestamp.
   */
  ExpiresAt?: number;

  /**
   * Actual execution duration reported by the underlying platform, in seconds.
   *
   * - Seqera Cloud: derived from `workflow.duration` (milliseconds from the Tower API).
   * - AWS HealthOmics: derived from `stopTime - startTime` from the Omics GetRun response.
   *
   * Populated by the status-check processor once the platform has terminal timing data.
   * Used by the dashboard to compute accurate averages without relying on `ModifiedAt`,
   * which is bumped by unrelated background updates (retention, tags, etc.).
   */
  RunDurationSeconds?: number;

  /**
   * Top-level machine-code failure reason reported by the platform when the run reached
   * FAILED state. Sourced from HealthOmics `failureReason` or Seqera `workflow.errorMessage`.
   * The human-readable detail lives in `FailureStatusMessage` / `FailureErrorReport`.
   * Absent on runs that failed before this field was introduced.
   */
  FailureReason?: string;

  /**
   * HealthOmics human-readable `statusMessage` (often carries the failing task name and a
   * CloudWatch log link). Kept separate from the machine-code `FailureReason` so the
   * classifier receives both signals.
   */
  FailureStatusMessage?: string;

  /**
   * Seqera `workflow.errorReport` — the richer Nextflow stack-trace / error detail,
   * distinct from the one-line `workflow.errorMessage` stored in `FailureReason`.
   */
  FailureErrorReport?: string;

  /**
   * Party responsible for resolving the failure. Populated asynchronously by the
   * failure-classification pipeline after a FAILED transition.
   * - `Lab` — user-provided inputs or data (sample sheet, S3 paths, file size)
   * - `Bioinformatician` — workflow definition, container image, or resource config
   * - `AWS` — transient AWS-side issue; retry recommended
   * - `Ambiguous` — could not be confidently attributed; needs CloudWatch investigation
   */
  FailureOwner?: 'Bioinformatician' | 'Lab' | 'AWS' | 'Ambiguous';

  /** One-line human-readable summary of the failure suitable for inline display. */
  FailureSummary?: string;

  /** Imperative-voice suggested next step (e.g. "Increase memory allocation"). */
  FailureAction?: string;

  /**
   * Provenance of the classification: `lookup` = deterministic table hit (high confidence),
   * `llm` = produced by the configured LLM provider (display "AI-assisted" disclaimer).
   */
  FailureClassifiedBy?: 'lookup' | 'llm';

  /**
   * Execution state of the AI failure analysis for this run. Absent means it
   * has never been requested. Written by the classification consumer; polled
   * by the run detail page after a manual trigger.
   */
  AnalysisStatus?: 'Queued' | 'Running' | 'Succeeded' | 'Failed';

  /** One of ClassificationErrorCode. Typed as a string so this type does not couple to the provider taxonomy. */
  AnalysisErrorCode?: string;

  /** The provider's own detail. Shown as secondary text under the mapped UI copy, never in place of it. */
  AnalysisErrorMessage?: string;

  /** ISO timestamp. Load-bearing: lets the UI abandon a Running status stranded by a dead consumer. */
  AnalysisRequestedAt?: string;

  /**
   * What evidence the LLM classifier actually had. Written only on the LLM
   * path. Lets the UI distinguish a verdict about the run from a gap in the
   * platform's own inputs.
   */
  AnalysisEvidence?: 'log-excerpt' | 'enrichment-disabled' | 'log-unavailable' | 'log-no-error';

  /** Cognito username that requested the current analysis. */
  AnalysisRequestedBy?: string;
  /** Completed analyses including failed ones. Always >= AnalysisHistory.length. */
  AnalysisRunCount?: number;
  /** Completed analyses, newest first, up to 50. Entry 0 mirrors the flat Failure* fields. */
  AnalysisHistory?: AnalysisHistoryEntry[];

  /** State of the latest Microreact export. Absent means it was never sent. */
  MicroreactStatus?: 'Queued' | 'Succeeded' | 'Failed';
  /** Project created by the latest successful export. Each export creates a new project. */
  MicroreactProjectUrl?: string;
  MicroreactErrorMessage?: string;
  MicroreactRequestedAt?: string;

  /** S3 copies of this run's selected results, newest first. */
  Deliveries?: RunDelivery[];

  /**
   * Sparse marker present only while the run is non-terminal. Backs the `PollStatus_Index`
   * GSI so the notification poller can query "every active run" in O(1) regardless of total
   * run history, instead of scanning or iterating every lab. Removed (not set false) on the
   * non-terminal -> terminal transition.
   */
  PollStatus?: 'ACTIVE';

  /**
   * ISO timestamp set exactly once, guarded by a conditional write
   * (`attribute_not_exists(NotifiedAt)`), the first time a terminal-state notification is
   * published for this run. Prevents a duplicate status-check message from double-emailing.
   */
  NotifiedAt?: string;

  /**
   * ISO timestamp set exactly once, in the same transaction that adds the run's captured cost
   * to the daily usage totals, so a retried capture or a rerun back-fill can't count it twice.
   */
  RunCostCountedAt?: string;

  /** Pre-run input features for historical cost similarity matching. */
  RunInputProfile?: {
    SampleCount: number;
    InputFileCount: number;
    InputBytesTotal: number;
    ParameterHash: string;
    InputBytesByExtension?: Record<string, number>;
  };

  /** Snapshot of the pre-run estimate band shown at Review & Launch. */
  PreRunCostEstimate?: {
    LowUsd: number;
    HighUsd: number;
    MedianUsd: number;
    Confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
    ComparableRunCount: number;
    EstimatedAt: string;
    Exclusions: string[];
  };

  /** Platform compute/storage estimate captured at terminal state. */
  RunCostOutcome?: {
    ActualComputeCostUsd?: number;
    ActualStorageCostUsd?: number;
    CostSource: 'HEALTHOMICS_TASKS' | 'SEQERA_PROGRESS';
    CostCapturedAt: string;
  };

  /** AWS Cost Explorer billed cost synced ~24–48h after completion. */
  BilledCost?: {
    TotalUsd: number;
    AsOfDate: string;
    SyncedAt: string;
    ByService?: Record<string, number>;
  };

  /**
   * ISO timestamp set when cost capture gave up on its last attempt. The status check stops
   * re-sending a run that carries it; a later successful capture removes it.
   */
  RunCostCaptureFailedAt?: string;

  /** Why the last cost capture attempt failed, at most 500 characters. */
  RunCostCaptureError?: string;

  /**
   * Approximate task completion percentage derived from HealthOmics ListRunTasks
   * (completed / total known tasks). Denominator grows as the workflow DAG expands.
   */
  ProgressPercent?: number;

  /** Total known tasks at last status check. */
  TasksTotal?: number;

  /** Tasks in COMPLETED status at last status check. */
  TasksCompleted?: number;

  /** Tasks in RUNNING/STARTING status at last status check. */
  TasksRunning?: number;

  /** Tasks in FAILED status at last status check. */
  TasksFailed?: number;
}
