/**
 * The following Laboratory model represents the data stored in the
 * laboratory-table to store the Laboratory specific settings.
 *
 * The OrganizationId serves as the DynamoDB HashKey, and the LaboratoryId
 * serves as the DynamoDB SortKey - and cannot be modified after creation.
 *
 * The Laboratory Name is modifiable but it is enforced to be unique within the
 * Organization via a transaction that checks the 'unique-reference-table' for
 * uniqueness.
 *
 * {
 *   OrganizationId: <string>,
 *   LaboratoryId: <string>,
 *   Name: <string>,
 *   Description?: <string>,
 *   Status: <string>,
 *   S3Bucket?: <string>,
 *   AwsHealthOmicsEnabled?: <boolean>,
 *   NextFlowTowerEnabled?: <boolean>,
 *   NextFlowTowerApiBaseUrl?: <string>,
 *   NextFlowTowerWorkspaceId?: <string>,
 *   HasNextFlowTowerAccessToken?: <boolean>,
 *   HasGitHubAccessToken?: <boolean>,
 *   EnableNewWorkflowsByDefault?: <boolean>,
 *   EnableNewBucketsByDefault?: <boolean>,
 *   RunLimits?: <LaboratoryRunLimits>,
 *   WorkflowRunLimits?: <Record<string, WorkflowCostLimits>>,
 *   CreatedAt?: <string>,
 *   CreatedBy?: <string>,
 *   ModifiedAt?: <string>,
 *   ModifiedBy?: <string>,
 * }
 */
import { BaseAttributes, Status } from '../base-entity';
import { EpidemiologistSharing } from './epidemiologist-sharing';
import { LaboratoryWorkflowAccessPlatform } from './laboratory-workflow-access';

/**
 * Per-run limits set by an organization admin. A missing amount means that check is off.
 */
export interface LaboratoryRunLimits {
  CostWarnAboveUsd?: number;
  CostBlockAboveUsd?: number;
  SamplesWarnAbove?: number;
  SamplesBlockAbove?: number;
}

/** A named `s3://bucket[/prefix]` people can pick when they send results from a run. */
export interface LaboratoryResultsDestination {
  Name: string;
  Uri: string;
}

/**
 * One workflow's own cost amounts within a lab. A missing amount uses the lab's amount for that field.
 */
export interface WorkflowCostLimits {
  WorkflowName: string;
  CostWarnAboveUsd?: number;
  CostBlockAboveUsd?: number;
}

/**
 * One workflow on the Usage limits page: its own cost amounts, if any, and its typical run cost in this lab.
 */
export interface LaboratoryWorkflowCostRow {
  Platform: LaboratoryWorkflowAccessPlatform;
  WorkflowId: string;
  WorkflowName: string;
  LatestVersionName?: string;
  /** The workflow's own amounts only, never the lab's. */
  CostWarnAboveUsd?: number;
  CostBlockAboveUsd?: number;
  /** Absent, never 0, when fewer than MIN_COMPARABLE_RUNS_FOR_COST_ESTIMATE runs were counted. */
  TypicalRunCostUsd?: number;
  CountedRunCount: number;
}

export interface Laboratory extends BaseAttributes {
  OrganizationId: string; // DynamoDB Partition Key (String)
  LaboratoryId: string; // DynamoDB Sort Key (String) & Global Secondary Index (String)
  Name: string;
  Description?: string;
  Status: Status;
  S3Bucket?: string; // S3 Bucket Full Name
  AwsHealthOmicsEnabled?: boolean;
  NextFlowTowerEnabled?: boolean;
  NextFlowTowerApiBaseUrl?: string;
  NextFlowTowerWorkspaceId?: string;
  /**
   * VPC networking mode for this lab's HealthOmics runs. Omitted ⇒ RESTRICTED
   * (S3 + ECR, same Region only). VPC routes runs through the referenced,
   * ops-created HealthOmics Configuration named by AwsHealthOmicsVpcConfigurationName.
   * Independent of AwsHealthOmicsEnabled — a lab may hold a dormant VPC config
   * while HealthOmics is disabled.
   */
  AwsHealthOmicsNetworkingMode?: 'RESTRICTED' | 'VPC';
  /** Name of an existing, ACTIVE HealthOmics Configuration resource, created out-of-band by ops. */
  AwsHealthOmicsVpcConfigurationName?: string;
  HasNextFlowTowerAccessToken?: boolean;
  HasGitHubAccessToken?: boolean;

  /**
   * When true, workflows/pipelines without a DENY row are allowed (new AWS-console workflows included).
   * When false/omitted, only explicit ALLOW rows grant access.
   */
  EnableNewWorkflowsByDefault?: boolean;

  /**
   * Lab-manager kill switch for run-completion email notifications. Defaults to `true`
   * (enabled) at the application layer when absent. Does not itself subscribe anyone —
   * individual opt-in still gates whether any email is actually sent.
   */
  NotificationsEnabled?: boolean;

  /**
   * When true, data buckets without a DENY row are allowed for this lab.
   * When false/omitted, only explicit ALLOW rows grant bucket access.
   */
  EnableNewBucketsByDefault?: boolean;

  /**
   * Laboratory-wide run retention policy, in months, applied after a run reaches a terminal state.
   * - 0 means "never delete run records" (no TTL expiration).
   */
  RunRetentionMonths?: number;
  /** When true, retention deletes outputs and sample sheets only; input files stay until deleted by hand. */
  RetentionKeepInputData?: boolean;
  /** Whether retention clears data left by runs that expired before the cascade existed. `undefined` means enabled. */
  RetentionIncludePrePolicyData?: boolean;
  /** Polling interval, in seconds, for the lab runs list status refresh. */
  RunListStatusPollIntervalSeconds?: number;
  /** Polling interval, in seconds, for the run detail page progress refresh. */
  RunDetailProgressPollIntervalSeconds?: number;

  /**
   * BYOK LLM provider selection per integration. Each lab can pick a different
   * provider/model/key for HealthOmics vs Seqera. Setting a provider IS the
   * enable signal — when set, ambiguous HealthOmics failures and free-text
   * Seqera errors are routed to the configured LLM. The deterministic
   * HealthOmics lookup table runs regardless. Bedrock uses the platform Lambda
   * IAM; OpenAI / Anthropic read the lab's own API key from SSM at classify
   * time.
   *
   * SSM paths for the API keys:
   *   `/easy-genomics/organization/{OrganizationId}/laboratory/{LaboratoryId}/llm-api-key-healthomics`
   *   `/easy-genomics/organization/{OrganizationId}/laboratory/{LaboratoryId}/llm-api-key-seqera`
   */
  HealthOmicsLlmProvider?: 'bedrock' | 'openai' | 'anthropic';
  HealthOmicsLlmModelId?: string;
  SeqeraLlmProvider?: 'bedrock' | 'openai' | 'anthropic';
  SeqeraLlmModelId?: string;

  /**
   * When true, the failure classifier fetches the failed HealthOmics run's
   * CloudWatch engine log, redacts PII + secrets, and sends a bounded excerpt to
   * the configured LLM for deeper diagnosis. Requires a HealthOmics LLM provider.
   */
  HealthOmicsLogEnrichmentEnabled?: boolean;

  /**
   * Master switch for AI failure analysis at this lab. `undefined` means
   * enabled — labs that predate this field keep today's behaviour with no
   * data migration. When `false`, the manual trigger is unavailable to
   * everyone (technicians and admins alike) — there is no automatic path;
   * analysis is always technician-initiated per run.
   */
  FailureAnalysisEnabled?: boolean;

  /** Boolean indicators returned by read-laboratory; the actual keys never leave SSM. */
  HasHealthOmicsLlmApiKey?: boolean;
  HasSeqeraLlmApiKey?: boolean;

  /**
   * Microreact API access token used to create projects from key outputs. Projects
   * land in the token owner's Microreact account. Stored in SSM at
   * `/easy-genomics/organization/{OrganizationId}/laboratory/{LaboratoryId}/microreact-access-token`.
   */
  HasMicroreactAccessToken?: boolean;
  /** Whether people can send run results to Microreact. Missing means off. */
  MicroreactEnabled?: boolean;

  /** Whether people can copy run results to S3. Missing means off. */
  S3DeliveryEnabled?: boolean;
  /** `s3://bucket[/prefix]` that selected results from every completed run are copied to, one folder per run. */
  ResultsBucketUri?: string;
  /** Other S3 destinations people pick from when they send results from a run. */
  ResultsDestinations?: LaboratoryResultsDestination[];

  /**
   * AWS HealthOmics run cache id used for call caching ("resume"). Lazily provisioned on the
   * first HealthOmics run and reused for all subsequent runs, so a failed run can be retried and
   * resume from its last completed task instead of recomputing everything. Managed internally.
   */
  HealthOmicsRunCacheId?: string;

  /** Saved only through update-laboratory-run-limits. Missing means the lab has no limits. */
  RunLimits?: LaboratoryRunLimits;

  /**
   * Saved only through update-laboratory-workflow-run-limits, never through Create / Update.
   * Keyed `${Platform}#${WorkflowId}`. Missing or empty means no workflow has its own limits.
   */
  WorkflowRunLimits?: Record<string, WorkflowCostLimits>;

  /** Which completed runs epidemiologists can see. Missing means nothing is shared. */
  EpidemiologistSharing?: EpidemiologistSharing;
}
