import { z } from 'zod';

export const OrganizationUserSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    UserId: z.string().uuid(),
    Status: z.enum(['Active', 'Inactive', 'Invited']),
    OrganizationAdmin: z.boolean(),
    Epidemiologist: z.boolean().optional(),
    EpidemiologistLaboratoryIds: z.array(z.string()).optional(),
    CreatedAt: z.string().optional(),
    CreatedBy: z.string().optional(),
    ModifiedAt: z.string().optional(),
    ModifiedBy: z.string().optional(),
  })
  .strict();

export const AddOrganizationUserSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    UserId: z.string().uuid(),
    Status: z.enum(['Active', 'Inactive', 'Invited']),
    OrganizationAdmin: z.boolean(),
  })
  .strict();

export const EditOrganizationUserSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    UserId: z.string().uuid(),
    Status: z.enum(['Active', 'Inactive', 'Invited']),
    OrganizationAdmin: z.boolean(),
  })
  .strict();

export const RequestOrganizationUserSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    UserId: z.string().uuid(),
  })
  .strict();

export const RemoveOrganizationUserSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    UserId: z.string().uuid(),
  })
  .strict();

/** Sets the epidemiologist flag only. Cannot change organization admin or lab roles. */
export const EditOrganizationEpidemiologistSchema = z
  .object({
    OrganizationId: z.string().uuid(),
    UserId: z.string().uuid().optional(),
    Email: z.string().email().optional(),
    Epidemiologist: z.boolean(),
    /** Grants or clears access to one lab's shares. Absent means every lab. */
    LaboratoryId: z.string().uuid().optional(),
  })
  .strict();
export type EditOrganizationEpidemiologist = z.infer<typeof EditOrganizationEpidemiologistSchema>;
