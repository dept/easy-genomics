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

/** Epidemiologist read of one shared run. Names the tree and distance matrix. It does not return file contents. */
export const RequestSharedLaboratoryRunSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
    RunId: z.string().uuid(),
  })
  .strict();
export type RequestSharedLaboratoryRun = z.infer<typeof RequestSharedLaboratoryRunSchema>;

/** Epidemiologist list of shared runs in one organization. */
export const ListSharedLaboratoryRunsSchema = z
  .object({
    organizationId: z.string().uuid(),
  })
  .strict();
export type ListSharedLaboratoryRuns = z.infer<typeof ListSharedLaboratoryRunsSchema>;

/** Load one shared run's tree and distance matrix. Other files are not requested. */
export const RequestSharedLaboratoryRunResultsSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    LaboratoryId: z.string().uuid(),
    RunId: z.string().uuid(),
  })
  .strict();
export type RequestSharedLaboratoryRunResults = z.infer<typeof RequestSharedLaboratoryRunResultsSchema>;
