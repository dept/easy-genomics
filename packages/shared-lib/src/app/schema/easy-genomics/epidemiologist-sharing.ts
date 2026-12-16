import { z } from 'zod';

/** Caps keep the laboratory item well under the DynamoDB item limit. */
export const EPIDEMIOLOGIST_SHARED_WORKFLOW_LIMIT = 100;
export const EPIDEMIOLOGIST_SHARED_RUN_LIMIT = 200;

export const EpidemiologistSharingSchema = z
  .object({
    ShareCompletedRuns: z.boolean(),
    WorkflowIds: z.array(z.string().trim().min(1).max(200)).max(EPIDEMIOLOGIST_SHARED_WORKFLOW_LIMIT),
    RunIds: z.array(z.string().uuid()).max(EPIDEMIOLOGIST_SHARED_RUN_LIMIT),
  })
  .strict();
export type EpidemiologistSharing = z.infer<typeof EpidemiologistSharingSchema>;

/** Lab manager replaces the whole grant set. Each grant is revoked by leaving it out. */
export const EditLaboratoryEpidemiologistSharingSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
    ShareCompletedRuns: z.boolean(),
    WorkflowIds: z.array(z.string().trim().min(1).max(200)).max(EPIDEMIOLOGIST_SHARED_WORKFLOW_LIMIT),
    RunIds: z.array(z.string().uuid()).max(EPIDEMIOLOGIST_SHARED_RUN_LIMIT),
  })
  .strict();
export type EditLaboratoryEpidemiologistSharing = z.infer<typeof EditLaboratoryEpidemiologistSharingSchema>;

/**
 * Epidemiologist read of one run. KeyOutputId is present when the request is for
 * one result file; any other key output is rejected.
 */
export const RequestSharedLaboratoryRunSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
    RunId: z.string().uuid(),
    KeyOutputId: z.string().uuid().optional(),
  })
  .strict();
export type RequestSharedLaboratoryRun = z.infer<typeof RequestSharedLaboratoryRunSchema>;
