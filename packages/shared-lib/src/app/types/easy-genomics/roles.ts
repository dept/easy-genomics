import { z } from 'zod';

export const OrganizationRolesSchema = z.object({
  OrganizationAdmin: z.boolean(),
  /** Reports access for this organization. Independent of OrganizationAdmin. */
  Epidemiologist: z.boolean().optional(),
  /** Labs whose shared runs this epidemiologist can see. Absent means every lab in the organization. */
  EpidemiologistLaboratoryIds: z.array(z.string()).optional(),
});
export type OrganizationRoles = z.infer<typeof OrganizationRolesSchema>;

export const LaboratoryRolesSchema = z.object({
  LabManager: z.boolean(),
  LabTechnician: z.boolean(),
});
export type LaboratoryRoles = z.infer<typeof LaboratoryRolesSchema>;

export const LaboratoryRolesEnumSchema = z.nativeEnum({
  LabManager: 'Lab Manager',
  LabTechnician: 'Lab Technician',
} as const);
export type LaboratoryRolesEnum = z.infer<typeof LaboratoryRolesEnumSchema>;
