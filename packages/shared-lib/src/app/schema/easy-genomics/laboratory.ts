import { z } from 'zod';
import { EpidemiologistSharingSchema } from './epidemiologist-sharing';
import { LaboratoryRunLimitsSchema, WorkflowRunLimitsSchema } from './laboratory-run-limits';
import { isProtectedLabDataDestination, parseKeyOutputDeliveryUri } from '../../utils/workflow-key-output-delivery';

export const LABORATORY_RESULTS_DESTINATIONS_LIMIT = 20;

export const LaboratoryResultsS3UriSchema = z
  .string()
  .trim()
  .max(1024)
  .refine((uri) => {
    const destination = parseKeyOutputDeliveryUri(uri);
    return destination !== null && !isProtectedLabDataDestination(destination.prefix);
  }, 'Enter an s3://bucket or s3://bucket/prefix outside Easy Genomics laboratory data');

export const LaboratoryResultsDestinationSchema = z
  .object({
    Name: z.string().trim().min(1).max(100),
    Uri: LaboratoryResultsS3UriSchema,
  })
  .strict();

const ResultsDestinationsSchema = z.array(LaboratoryResultsDestinationSchema).max(LABORATORY_RESULTS_DESTINATIONS_LIMIT);

// Optional in the OpenAPI spec so adding ResultsDestinations to existing requests is not a breaking change; still required at runtime.
const RequestResultsDestinationSchema = LaboratoryResultsDestinationSchema.partial().superRefine((value, ctx) => {
  for (const key of ['Name', 'Uri'] as const) {
    if (value[key] === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required` });
    }
  }
}) as unknown as typeof LaboratoryResultsDestinationSchema;
const RequestResultsDestinationsSchema = z
  .array(RequestResultsDestinationSchema)
  .max(LABORATORY_RESULTS_DESTINATIONS_LIMIT);

export const LaboratorySchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
    Name: z.string(),
    Description: z.string().optional(),
    S3Bucket: z.string().optional(),
    Status: z.enum(['Active', 'Inactive']),
    AwsHealthOmicsEnabled: z.boolean().optional(),
    NextFlowTowerEnabled: z.boolean().optional(),
    NextFlowTowerApiBaseUrl: z.string().optional(),
    NextFlowTowerWorkspaceId: z.string().optional(),
    // omitted ⇒ RESTRICTED (i.e. today's exact behaviour — no migration needed for existing labs)
    AwsHealthOmicsNetworkingMode: z.enum(['RESTRICTED', 'VPC']).optional(),
    // name of an existing HealthOmics Configuration resource; AWS caps the name at 50 chars
    AwsHealthOmicsVpcConfigurationName: z.string().max(50).optional(),
    /**
     * Laboratory-wide run retention policy, in months, applied after a run reaches a terminal state.
     * - 0 means "never delete run records" (no TTL expiration).
     */
    RunRetentionMonths: z.number().int().min(0).optional(),
    /** When true, retention deletes outputs and sample sheets only; input files stay until deleted by hand. */
    RetentionKeepInputData: z.boolean().optional(),
    /**
     * Whether retention also clears data left behind by runs that expired before the cascade existed
     * (the orphan reconciliation pass). `undefined` means enabled, which is the behaviour labs had before
     * this field existed.
     */
    RetentionIncludePrePolicyData: z.boolean().optional(),
    RunListStatusPollIntervalSeconds: z.number().int().min(30).max(1800).optional(),
    RunDetailProgressPollIntervalSeconds: z.number().int().min(10).max(300).optional(),
    EnableNewWorkflowsByDefault: z.boolean().optional(),
    EnableNewBucketsByDefault: z.boolean().optional(),
    /**
     * Lab-manager kill switch for run-completion email notifications. Defaults to `true`
     * (enabled) at the application layer when absent. Does not itself subscribe anyone —
     * individual opt-in still gates whether any email is actually sent.
     */
    NotificationsEnabled: z.boolean().optional(),
    /**
     * BYOK provider selection per integration. Setting a provider IS the enable
     * signal — when set, ambiguous HealthOmics failures (WORKFLOW_RUN_FAILED,
     * generic RUN_TASK_FAILED) and free-text Seqera errors are sent to the
     * configured LLM for owner attribution. The deterministic HealthOmics
     * lookup table runs regardless. Bedrock uses the platform Lambda IAM;
     * OpenAI / Anthropic need a key stored separately in SSM SecureString.
     */
    HealthOmicsLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    HealthOmicsLlmModelId: z.string().optional(),
    SeqeraLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    SeqeraLlmModelId: z.string().optional(),
    /**
     * When true, the failure classifier fetches the failed HealthOmics run's
     * CloudWatch engine log, redacts PII + secrets, and sends a bounded excerpt
     * to the configured LLM for deeper diagnosis. Requires a HealthOmics LLM
     * provider. Off/omitted preserves the lighter behaviour (deterministic
     * lookup + LLM on failureReason only).
     */
    HealthOmicsLogEnrichmentEnabled: z.boolean().optional(),
    /**
     * Master switch for AI failure analysis at this lab. `undefined` means
     * enabled — labs that predate this field keep today's behaviour with no
     * data migration. When `false`, the manual trigger is unavailable to
     * everyone — there is no automatic path; analysis is always
     * technician-initiated per run.
     */
    FailureAnalysisEnabled: z.boolean().optional(),
    MicroreactEnabled: z.boolean().optional(),
    S3DeliveryEnabled: z.boolean().optional(),
    ResultsBucketUri: LaboratoryResultsS3UriSchema.optional(),
    ResultsDestinations: ResultsDestinationsSchema.optional(),
    /**
     * AWS HealthOmics run cache id (call caching / "resume"). Lazily provisioned on the first
     * HealthOmics run and reused for all subsequent runs so failed runs can resume from their
     * last completed task. Managed internally; not set via the create/update Laboratory APIs.
     */
    HealthOmicsRunCacheId: z.string().optional(),
    /** Saved only through update-laboratory-run-limits, never through Create / Update. */
    RunLimits: LaboratoryRunLimitsSchema.optional(),
    /** Saved only through update-laboratory-workflow-run-limits, never through Create / Update. */
    WorkflowRunLimits: WorkflowRunLimitsSchema.optional(),
    /** Saved only through edit-laboratory-epidemiologist-sharing. Absent means nothing is shared. */
    EpidemiologistSharing: EpidemiologistSharingSchema.optional(),
    CreatedAt: z.string().optional(),
    CreatedBy: z.string().optional(),
    ModifiedAt: z.string().optional(),
    ModifiedBy: z.string().optional(),
  })
  .strict();

export const CreateLaboratorySchema = z
  .object({
    OrganizationId: z.string().uuid(),
    Name: z.string(),
    Description: z.string().optional(),
    S3Bucket: z.string().optional(),
    Status: z.enum(['Active', 'Inactive']),
    AwsHealthOmicsEnabled: z.boolean().optional(),
    NextFlowTowerEnabled: z.boolean().optional(),
    NextFlowTowerApiBaseUrl: z.string().optional(),
    NextFlowTowerAccessToken: z.string().optional(),
    GitHubAccessToken: z.string().optional(),
    NextFlowTowerWorkspaceId: z.string().optional(),
    // omitted ⇒ RESTRICTED (i.e. today's exact behaviour — no migration needed for existing labs)
    AwsHealthOmicsNetworkingMode: z.enum(['RESTRICTED', 'VPC']).optional(),
    // name of an existing HealthOmics Configuration resource; AWS caps the name at 50 chars
    AwsHealthOmicsVpcConfigurationName: z.string().max(50).optional(),
    RunRetentionMonths: z.number().int().min(0).optional(),
    RunListStatusPollIntervalSeconds: z.number().int().min(30).max(1800).optional(),
    RunDetailProgressPollIntervalSeconds: z.number().int().min(10).max(300).optional(),
    EnableNewWorkflowsByDefault: z.boolean().optional(),
    NotificationsEnabled: z.boolean().optional(),
    EnableNewBucketsByDefault: z.boolean().optional(),
    HealthOmicsLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    HealthOmicsLlmModelId: z.string().optional(),
    SeqeraLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    SeqeraLlmModelId: z.string().optional(),
    HealthOmicsLogEnrichmentEnabled: z.boolean().optional(),
    FailureAnalysisEnabled: z.boolean().optional(),
    /** Write-only on Create / Update. Persisted to SSM SecureString, never echoed back. */
    HealthOmicsLlmApiKey: z.string().optional(),
    SeqeraLlmApiKey: z.string().optional(),
    MicroreactAccessToken: z.string().optional(),
    MicroreactEnabled: z.boolean().optional(),
    S3DeliveryEnabled: z.boolean().optional(),
    ResultsBucketUri: LaboratoryResultsS3UriSchema.optional(),
    ResultsDestinations: RequestResultsDestinationsSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.AwsHealthOmicsNetworkingMode === 'VPC' && !data.AwsHealthOmicsVpcConfigurationName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AwsHealthOmicsVpcConfigurationName is required when AwsHealthOmicsNetworkingMode is VPC',
        path: ['AwsHealthOmicsVpcConfigurationName'],
      });
    }
  });
export type CreateLaboratory = z.infer<typeof CreateLaboratorySchema>;

export const ReadLaboratorySchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
    Name: z.string(),
    Description: z.string().optional(),
    S3Bucket: z.string().optional(),
    Status: z.enum(['Active', 'Inactive']),
    AwsHealthOmicsEnabled: z.boolean().optional(),
    NextFlowTowerEnabled: z.boolean().optional(),
    NextFlowTowerApiBaseUrl: z.string().optional(),
    NextFlowTowerWorkspaceId: z.string().optional(),
    // omitted ⇒ RESTRICTED (i.e. today's exact behaviour — no migration needed for existing labs)
    AwsHealthOmicsNetworkingMode: z.enum(['RESTRICTED', 'VPC']).optional(),
    // name of an existing HealthOmics Configuration resource; AWS caps the name at 50 chars
    AwsHealthOmicsVpcConfigurationName: z.string().max(50).optional(),
    HasNextFlowTowerAccessToken: z.boolean().optional(), // Return boolean indicator instead of actual NextFlowTowerAccessToken
    HasGitHubAccessToken: z.boolean().optional(), // Return boolean indicator instead of actual GitHubAccessToken
    RunRetentionMonths: z.number().int().min(0).optional(),
    RetentionKeepInputData: z.boolean().optional(),
    RetentionIncludePrePolicyData: z.boolean().optional(),
    RunListStatusPollIntervalSeconds: z.number().int().min(30).max(1800).optional(),
    RunDetailProgressPollIntervalSeconds: z.number().int().min(10).max(300).optional(),
    EnableNewWorkflowsByDefault: z.boolean().optional(),
    NotificationsEnabled: z.boolean().optional(),
    EnableNewBucketsByDefault: z.boolean().optional(),
    HealthOmicsLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    HealthOmicsLlmModelId: z.string().optional(),
    SeqeraLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    SeqeraLlmModelId: z.string().optional(),
    HealthOmicsLogEnrichmentEnabled: z.boolean().optional(),
    FailureAnalysisEnabled: z.boolean().optional(),
    /** Boolean indicators. The actual keys live in SSM and are never returned. */
    HasHealthOmicsLlmApiKey: z.boolean().optional(),
    HasSeqeraLlmApiKey: z.boolean().optional(),
    HasMicroreactAccessToken: z.boolean().optional(),
    MicroreactEnabled: z.boolean().optional(),
    S3DeliveryEnabled: z.boolean().optional(),
    ResultsBucketUri: LaboratoryResultsS3UriSchema.optional(),
    ResultsDestinations: ResultsDestinationsSchema.optional(),
    HealthOmicsRunCacheId: z.string().optional(),
    /** Saved only through update-laboratory-run-limits, never through Create / Update. */
    RunLimits: LaboratoryRunLimitsSchema.optional(),
    /** Saved only through update-laboratory-workflow-run-limits, never through Create / Update. */
    WorkflowRunLimits: WorkflowRunLimitsSchema.optional(),
    /** Saved only through edit-laboratory-epidemiologist-sharing. Absent means nothing is shared. */
    EpidemiologistSharing: EpidemiologistSharingSchema.optional(),
    CreatedAt: z.string().optional(),
    CreatedBy: z.string().optional(),
    ModifiedAt: z.string().optional(),
    ModifiedBy: z.string().optional(),
  })
  .strict();
export type ReadLaboratory = z.infer<typeof ReadLaboratorySchema>;

export const RequestLaboratorySchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
  })
  .strict();

export const UpdateLaboratorySchema = z
  .object({
    Name: z.string(),
    Description: z.string().optional(),
    S3Bucket: z.string().optional(),
    Status: z.enum(['Active', 'Inactive']),
    AwsHealthOmicsEnabled: z.boolean().optional(),
    NextFlowTowerEnabled: z.boolean().optional(),
    NextFlowTowerApiBaseUrl: z.string().optional(),
    NextFlowTowerAccessToken: z.string().optional(),
    GitHubAccessToken: z.string().optional(),
    NextFlowTowerWorkspaceId: z.string().optional(),
    // omitted ⇒ RESTRICTED (i.e. today's exact behaviour — no migration needed for existing labs)
    AwsHealthOmicsNetworkingMode: z.enum(['RESTRICTED', 'VPC']).optional(),
    // name of an existing HealthOmics Configuration resource; AWS caps the name at 50 chars
    AwsHealthOmicsVpcConfigurationName: z.string().max(50).optional(),
    RunRetentionMonths: z.number().int().min(0).optional(),
    RetentionKeepInputData: z.boolean().optional(),
    RetentionIncludePrePolicyData: z.boolean().optional(),
    RunListStatusPollIntervalSeconds: z.number().int().min(30).max(1800).optional(),
    RunDetailProgressPollIntervalSeconds: z.number().int().min(10).max(300).optional(),
    EnableNewWorkflowsByDefault: z.boolean().optional(),
    NotificationsEnabled: z.boolean().optional(),
    EnableNewBucketsByDefault: z.boolean().optional(),
    HealthOmicsLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    HealthOmicsLlmModelId: z.string().optional(),
    SeqeraLlmProvider: z.enum(['bedrock', 'openai', 'anthropic']).optional(),
    SeqeraLlmModelId: z.string().optional(),
    HealthOmicsLogEnrichmentEnabled: z.boolean().optional(),
    FailureAnalysisEnabled: z.boolean().optional(),
    /** Write-only on Update. Persisted to SSM SecureString. */
    HealthOmicsLlmApiKey: z.string().optional(),
    SeqeraLlmApiKey: z.string().optional(),
    MicroreactAccessToken: z.string().optional(),
    MicroreactEnabled: z.boolean().optional(),
    S3DeliveryEnabled: z.boolean().optional(),
    /** Empty string clears the bucket. Undefined leaves it unchanged. */
    ResultsBucketUri: LaboratoryResultsS3UriSchema.or(z.literal('')).optional(),
    ResultsDestinations: RequestResultsDestinationsSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.AwsHealthOmicsNetworkingMode === 'VPC' && !data.AwsHealthOmicsVpcConfigurationName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'AwsHealthOmicsVpcConfigurationName is required when AwsHealthOmicsNetworkingMode is VPC',
        path: ['AwsHealthOmicsVpcConfigurationName'],
      });
    }
  });
export type UpdateLaboratory = z.infer<typeof UpdateLaboratorySchema>;

/** Retention fields only — avoids a full update-laboratory round-trip from the Storage page. */
export const UpdateLaboratoryRetentionSchema = z
  .object({
    RunRetentionMonths: z.number().int().min(0),
    RetentionKeepInputData: z.boolean(),
    RetentionIncludePrePolicyData: z.boolean(),
  })
  .strict();
export type UpdateLaboratoryRetention = z.infer<typeof UpdateLaboratoryRetentionSchema>;
