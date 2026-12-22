import { z } from 'zod';
import {
  BilledCostSchema,
  PreRunCostEstimateSchema,
  RunCostOutcomeSchema,
  RunInputProfileSchema,
} from './laboratory-run-cost';

/**
 * What the LLM classifier was given to reason about.
 *
 * `log-excerpt` means it saw a redacted slice of the engine log. The other
 * values each name a distinct reason it did not, and are what let the UI tell a
 * verdict about the run apart from a gap in the platform's own inputs.
 */
export const AnalysisEvidenceSchema = z.enum(['log-excerpt', 'enrichment-disabled', 'log-unavailable', 'log-no-error']);

export type AnalysisEvidence = z.infer<typeof AnalysisEvidenceSchema>;

/**
 * Newest-first ceiling on {@link AnalysisHistoryEntrySchema} entries per run.
 *
 * Every answer is kept; this only bounds the array so it cannot breach
 * DynamoDB's 400KB item limit, which fails the write outright rather than
 * degrading. At ~800 bytes an entry this is ~40KB. `AnalysisRunCount` keeps
 * counting past it, so a truncated history is visible rather than silent.
 */
export const ANALYSIS_HISTORY_LIMIT = 50;

/**
 * One completed AI failure analysis, retained so a re-run adds an opinion
 * rather than destroying the previous one.
 *
 * Classification is not reproducible — every provider is asked for
 * `temperature: 0`, but greedy decoding is not a determinism guarantee under
 * batched inference. Two runs over the same input can word the same verdict
 * differently, so the earlier answer is evidence, not noise.
 */
export const AnalysisHistoryEntrySchema = z.object({
  AnalysedAt: z.string(),
  Owner: z.enum(['Bioinformatician', 'Lab', 'AWS', 'Ambiguous']),
  Summary: z.string(),
  Action: z.string(),
  ClassifiedBy: z.enum(['lookup', 'llm']),
  Evidence: AnalysisEvidenceSchema.optional(),
  Provider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
  ModelId: z.string().optional(),
  RequestedBy: z.string().optional(),
});

export type AnalysisHistoryEntry = z.infer<typeof AnalysisHistoryEntrySchema>;

export const RUN_COST_CAPTURE_ERROR_MAX_LENGTH = 500;

const laboratoryRunCostFields = {
  /** Pre-run input features for historical cost similarity matching. */
  RunInputProfile: RunInputProfileSchema.optional(),
  /** Snapshot of the pre-run estimate band shown at Review & Launch. */
  PreRunCostEstimate: PreRunCostEstimateSchema.optional(),
  /** Platform compute/storage estimate captured at terminal state. */
  RunCostOutcome: RunCostOutcomeSchema.optional(),
  /** AWS Cost Explorer billed cost synced ~24–48h after completion. */
  BilledCost: BilledCostSchema.optional(),
  /**
   * ISO timestamp set when cost capture gave up on its last attempt. The status check stops
   * re-sending a run that carries it; a later successful capture removes it.
   */
  RunCostCaptureFailedAt: z.string().optional(),
  /** Why the last cost capture attempt failed. */
  RunCostCaptureError: z.string().max(RUN_COST_CAPTURE_ERROR_MAX_LENGTH).optional(),
};

const microreactExportFields = {
  /** State of the latest Microreact export for this run. Absent means it was never sent. */
  MicroreactStatus: z.enum(['Queued', 'Succeeded', 'Failed']).optional(),
  /** Project created by the latest successful export. Each export creates a new project. */
  MicroreactProjectUrl: z.string().url().optional(),
  /** Why the latest export failed, specific enough for a lab manager to fix the settings. */
  MicroreactErrorMessage: z.string().optional(),
  MicroreactRequestedAt: z.string().optional(),
};

export const RUN_DELIVERIES_LIMIT = 50;

/** One copy of a run's selected results to S3: automatic to the lab results bucket, or sent by someone. */
export const RunDeliverySchema = z
  .object({
    DeliveryId: z.string().min(1),
    /** True for the run-completion copy to the lab results bucket. */
    Automatic: z.boolean().optional(),
    /** Lab destination name for a manual send. */
    DestinationName: z.string().optional(),
    /** Folder the files were copied into, `s3://bucket/prefix/run-folder/`. */
    DestinationUri: z.string(),
    Status: z.enum(['Queued', 'Succeeded', 'Failed']),
    RequestedAt: z.string(),
    RequestedBy: z.string().optional(),
    CompletedAt: z.string().optional(),
    FileCount: z.number().int().nonnegative().optional(),
    ErrorMessage: z.string().optional(),
  })
  .strict();

export type RunDelivery = z.infer<typeof RunDeliverySchema>;

const deliveryFields = {
  /** Newest first, up to RUN_DELIVERIES_LIMIT. */
  Deliveries: z.array(RunDeliverySchema).max(RUN_DELIVERIES_LIMIT).optional(),
};

export const LaboratoryRunSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    RunId: z.string().uuid(),
    UserId: z.string().uuid(),
    OrganizationId: z.string().uuid(),
    RunName: z.string(),
    /** Optional user-authored note for this run; set at creation time. */
    Description: z.string().max(500).optional(),
    Platform: z.enum(['AWS HealthOmics', 'Seqera Cloud']),
    PlatformApiBaseUrl: z.string().optional(),
    Status: z.string(),
    Owner: z.string(),
    WorkflowName: z.string().optional(),
    WorkflowVersionName: z.string().optional(),
    /**
     * Platform-side workflow identifier (HealthOmics workflowId or Seqera pipelineId).
     * Persisted at run-creation time so the data tagging system can associate inputs
     * with a stable workflow identity.
     */
    WorkflowExternalId: z.string().optional(),
    /**
     * S3 object keys (within the laboratory bucket) that were used as inputs
     * for this run. Populated at run-creation time and consumed by the data
     * tagging system to record file -> workflow associations. Optional because
     * legacy runs and runs whose input keys could not be determined will not
     * have this field.
     */
    InputFileKeys: z.array(z.string()).optional(),
    ExternalRunId: z.string().optional(),
    InputS3Url: z.string().optional(),
    OutputS3Url: z.string().optional(),
    SampleSheetS3Url: z.string().optional(),
    Settings: z.union([z.string(), z.record(z.string(), z.any())]).optional(), // JSON string
    CreatedAt: z.string().optional(),
    CreatedBy: z.string().optional(),
    ModifiedAt: z.string().optional(),
    ModifiedBy: z.string().optional(),
    /**
     * ISO timestamp indicating when the run first reached a terminal state.
     * Used as the anchor for retention/TTL recomputation.
     */
    TerminalAt: z.string().optional(),
    /**
     * DynamoDB TTL epoch timestamp (in seconds).
     * When enabled, DynamoDB will remove items after this timestamp.
     */
    ExpiresAt: z.number().optional(),
    /**
     * Actual execution duration reported by the underlying platform, in seconds.
     * Populated by the status-check processor from Seqera `workflow.duration`
     * or AWS HealthOmics `stopTime - startTime`.
     */
    RunDurationSeconds: z.number().nonnegative().optional(),
    /**
     * Top-level failure reason reported by the platform when a run reaches FAILED state.
     * Sourced from HealthOmics `failureReason` or Seqera `workflow.errorMessage`.
     * Absent on runs that failed before this field was introduced.
     */
    FailureReason: z.string().optional(),
    /**
     * HealthOmics human-readable `statusMessage` (often carries the failing task name
     * and a CloudWatch log link). Kept separate from the machine-code `FailureReason`
     * so the classifier receives both signals.
     */
    FailureStatusMessage: z.string().optional(),
    /**
     * Seqera `workflow.errorReport` — the richer Nextflow stack-trace / error detail,
     * distinct from the one-line `workflow.errorMessage` stored in `FailureReason`.
     */
    FailureErrorReport: z.string().optional(),
    /**
     * Party responsible for resolving a failure: Lab user (input/data), Bioinformatician
     * (workflow definition), AWS (transient, retry), or Ambiguous (needs investigation).
     * Populated asynchronously by the classification pipeline after a FAILED transition.
     */
    FailureOwner: z.enum(['Bioinformatician', 'Lab', 'AWS', 'Ambiguous']).optional(),
    /** One-line human summary of the failure suitable for inline display. */
    FailureSummary: z.string().optional(),
    /** Suggested next step, imperative voice (e.g. "Increase memory allocation"). */
    FailureAction: z.string().optional(),
    /**
     * Provenance of the classification: `lookup` = deterministic table hit,
     * `llm` = produced by the configured LLM provider. Used to render an
     * AI-assisted disclaimer in the UI and for ops debugging.
     */
    FailureClassifiedBy: z.enum(['lookup', 'llm']).optional(),
    /**
     * Execution state of the AI failure analysis for this run. Absent means it
     * has never been requested. Written by the classification consumer; polled
     * by the run detail page after a manual trigger.
     */
    AnalysisStatus: z.enum(['Queued', 'Running', 'Succeeded', 'Failed']).optional(),
    /** One of ClassificationErrorCode. Typed as a string so this schema does not couple to the provider taxonomy. */
    AnalysisErrorCode: z.string().optional(),
    /** The provider's own detail. Shown as secondary text under the mapped UI copy, never in place of it. */
    AnalysisErrorMessage: z.string().optional(),
    /** ISO timestamp. Load-bearing: lets the UI abandon a Running status stranded by a dead consumer. */
    AnalysisRequestedAt: z.string().optional(),
    /**
     * What evidence the LLM actually had when it produced this classification.
     * Written only on the LLM path; the deterministic lookup never sets it.
     * Load-bearing for the UI: an `Ambiguous` verdict reached without a log
     * excerpt is platform state the user can fix, not a verdict about the run.
     */
    AnalysisEvidence: AnalysisEvidenceSchema.optional(),
    /** Cognito username that requested the current analysis. Set by the request handler. */
    AnalysisRequestedBy: z.string().optional(),
    /**
     * How many times analysis has completed for this run, including attempts
     * that failed before producing a verdict. Always >= AnalysisHistory.length.
     */
    AnalysisRunCount: z.number().nonnegative().optional(),
    /**
     * Completed analyses, newest first, up to {@link ANALYSIS_HISTORY_LIMIT}.
     * Entry 0 mirrors the flat `Failure*` fields above — deliberate duplication,
     * so runs predating this field keep rendering with no migration.
     */
    AnalysisHistory: z.array(AnalysisHistoryEntrySchema).optional(),
    ...microreactExportFields,
    ...deliveryFields,
    /**
     * Sparse marker present only while the run is non-terminal. Backs the `PollStatus_Index`
     * GSI so the notification poller can query "every active run" in O(1) regardless of total
     * run history, instead of scanning or iterating every lab. Removed (not set false) on the
     * non-terminal -> terminal transition.
     */
    PollStatus: z.literal('ACTIVE').optional(),
    /**
     * ISO timestamp set exactly once, guarded by a conditional write
     * (`attribute_not_exists(NotifiedAt)`), the first time a terminal-state notification is
     * published for this run. Prevents a duplicate status-check message from double-emailing.
     */
    NotifiedAt: z.string().optional(),
    /**
     * ISO timestamp set exactly once, in the same transaction that adds the run's captured cost
     * to the daily usage totals (`attribute_not_exists(RunCostCountedAt)`), so a retried capture
     * or a rerun back-fill can't count the run twice.
     */
    RunCostCountedAt: z.string().optional(),
    ...laboratoryRunCostFields,
    /**
     * Approximate task completion percentage derived from HealthOmics ListRunTasks
     * (or Seqera progress when populated). Denominator grows as the workflow DAG
     * expands, so prefer showing TasksCompleted/TasksTotal alongside this value.
     */
    ProgressPercent: z.number().min(0).max(100).optional(),
    /** Total known tasks at last status check (denominator for ProgressPercent). */
    TasksTotal: z.number().nonnegative().optional(),
    /** Tasks in COMPLETED status at last status check. */
    TasksCompleted: z.number().nonnegative().optional(),
    /** Tasks in RUNNING/STARTING status at last status check. */
    TasksRunning: z.number().nonnegative().optional(),
    /** Tasks in FAILED status at last status check. */
    TasksFailed: z.number().nonnegative().optional(),
  })
  .strict();
export type LaboratoryRun = z.infer<typeof LaboratoryRunSchema>;

export const ReadLaboratoryRunSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    RunId: z.string().uuid(),
    UserId: z.string().uuid(),
    OrganizationId: z.string().uuid(),
    RunName: z.string(),
    /** Optional user-authored note for this run; set at creation time. */
    Description: z.string().max(500).optional(),
    Platform: z.enum(['AWS HealthOmics', 'Seqera Cloud']),
    PlatformApiBaseUrl: z.string().optional(), // Used if Laboratory uses alternative Seqera Platform API Base URL
    Status: z.string(),
    Owner: z.string(), // User Email for display purposes
    WorkflowName: z.string().optional(), // Seqera Pipeline Name or AWS HealthOmics Workflow Name
    WorkflowVersionName: z.string().optional(),
    WorkflowExternalId: z.string().optional(),
    InputFileKeys: z.array(z.string()).optional(),
    ExternalRunId: z.string().optional(),
    InputS3Url: z.string().optional(),
    OutputS3Url: z.string().optional(),
    SampleSheetS3Url: z.string().optional(),
    Settings: z.union([z.string(), z.record(z.string(), z.any())]).optional(), // JSON string
    CreatedAt: z.string().optional(),
    CreatedBy: z.string().optional(),
    ModifiedAt: z.string().optional(),
    ModifiedBy: z.string().optional(),
    TerminalAt: z.string().optional(),
    ExpiresAt: z.number().optional(),
    RunDurationSeconds: z.number().nonnegative().optional(),
    FailureReason: z.string().optional(),
    FailureStatusMessage: z.string().optional(),
    FailureErrorReport: z.string().optional(),
    FailureOwner: z.enum(['Bioinformatician', 'Lab', 'AWS', 'Ambiguous']).optional(),
    FailureSummary: z.string().optional(),
    FailureAction: z.string().optional(),
    FailureClassifiedBy: z.enum(['lookup', 'llm']).optional(),
    AnalysisStatus: z.enum(['Queued', 'Running', 'Succeeded', 'Failed']).optional(),
    AnalysisErrorCode: z.string().optional(),
    AnalysisErrorMessage: z.string().optional(),
    AnalysisRequestedAt: z.string().optional(),
    AnalysisEvidence: AnalysisEvidenceSchema.optional(),
    AnalysisRequestedBy: z.string().optional(),
    AnalysisRunCount: z.number().nonnegative().optional(),
    AnalysisHistory: z.array(AnalysisHistoryEntrySchema).optional(),
    ...microreactExportFields,
    ...deliveryFields,
    ...laboratoryRunCostFields,
    ProgressPercent: z.number().min(0).max(100).optional(),
    TasksTotal: z.number().nonnegative().optional(),
    TasksCompleted: z.number().nonnegative().optional(),
    TasksRunning: z.number().nonnegative().optional(),
    TasksFailed: z.number().nonnegative().optional(),
  })
  .strict();
export type ReadLaboratoryRun = z.infer<typeof ReadLaboratoryRunSchema>;

export const AddLaboratoryRunSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    RunId: z.string().uuid(),
    RunName: z.string(),
    /** Optional user-authored note for this run; set at creation time. */
    Description: z.string().max(500).optional(),
    Platform: z.enum(['AWS HealthOmics', 'Seqera Cloud']),
    PlatformApiBaseUrl: z.string().optional(),
    Status: z.string(),
    WorkflowName: z.string().optional(), // Seqera Pipeline Name or AWS HealthOmics Workflow Name
    WorkflowVersionName: z.string().optional(),
    /** HealthOmics workflowId or Seqera pipelineId; used to associate inputs with the workflow tag. */
    WorkflowExternalId: z.string().optional(),
    /** S3 object keys (within the laboratory bucket) used as inputs for this run. */
    InputFileKeys: z.array(z.string()).optional(),
    ExternalRunId: z.string().optional(),
    InputS3Url: z.string().optional(),
    OutputS3Url: z.string().optional(),
    SampleSheetS3Url: z.string().optional(),
    Settings: z.union([z.string(), z.record(z.string(), z.any())]).optional(), // JSON string
  })
  .strict();
export type AddLaboratoryRun = z.infer<typeof AddLaboratoryRunSchema>;

export const EditLaboratoryRunSchema = z
  .object({
    Status: z.string(),
    InputS3Url: z.string().optional(),
    OutputS3Url: z.string().optional(),
    SampleSheetS3Url: z.string().optional(),
    Settings: z.union([z.string(), z.record(z.string(), z.any())]).optional(), // JSON string
  })
  .strict();
export type EditLaboratoryRun = z.infer<typeof EditLaboratoryRunSchema>;
