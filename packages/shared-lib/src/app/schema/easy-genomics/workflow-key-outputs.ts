import { z } from 'zod';
import {
  WORKFLOW_KEY_OUTPUTS_LIMIT,
  WORKFLOW_KEY_OUTPUT_DESCRIPTION_MAX_LENGTH,
  WORKFLOW_KEY_OUTPUT_LABEL_MAX_LENGTH,
  WORKFLOW_KEY_OUTPUT_PATTERN_MAX_LENGTH,
} from '../../types/easy-genomics/workflow-key-outputs';

const relativePathPattern = /^(?!\/)(?!.*\/\/).+$/;
const MAX_STARS_PER_SEGMENT = 4;

function refineKeyOutputPattern(pattern: string, ctx: z.RefinementCtx): void {
  if (pattern.includes('**')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '* matches inside one path segment. ** is not supported.',
    });
  }
  const crowded = pattern.split('/').some((segment) => segment.split('*').length - 1 > MAX_STARS_PER_SEGMENT);
  if (crowded) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Use at most ${MAX_STARS_PER_SEGMENT} * wildcards in a path segment.`,
    });
  }
}

export const WorkflowKeyOutputSchema = z
  .object({
    KeyOutputId: z.string().uuid(),
    Label: z.string().trim().min(1).max(WORKFLOW_KEY_OUTPUT_LABEL_MAX_LENGTH),
    Description: z.string().trim().max(WORKFLOW_KEY_OUTPUT_DESCRIPTION_MAX_LENGTH).optional(),
    Pattern: z
      .string()
      .trim()
      .min(1)
      .max(WORKFLOW_KEY_OUTPUT_PATTERN_MAX_LENGTH)
      .regex(relativePathPattern, 'Pattern must be a relative path without a leading slash'),
    ExamplePath: z.string().min(1).max(WORKFLOW_KEY_OUTPUT_PATTERN_MAX_LENGTH).optional(),
    /** The distance matrix shared with epidemiologists. A Newick file is the tree without this flag. */
    DistanceMatrix: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => refineKeyOutputPattern(value.Pattern, ctx));

export const WorkflowKeyOutputsSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    WorkflowId: z.string().min(1),
    WorkflowName: z.string().min(1).optional(),
    Platform: z.string().min(1).optional(),
    SourceRunId: z.string().min(1).optional(),
    KeyOutputs: z.array(WorkflowKeyOutputSchema).max(WORKFLOW_KEY_OUTPUTS_LIMIT),
    CreatedAt: z.string().optional(),
    CreatedBy: z.string().optional(),
    ModifiedAt: z.string().optional(),
    ModifiedBy: z.string().optional(),
  })
  .strict();

const EditableKeyOutputSchema = z
  .object({
    KeyOutputId: z.string().uuid().optional(),
    Label: z.string().trim().min(1).max(WORKFLOW_KEY_OUTPUT_LABEL_MAX_LENGTH),
    Description: z.string().trim().max(WORKFLOW_KEY_OUTPUT_DESCRIPTION_MAX_LENGTH).optional(),
    Pattern: z
      .string()
      .trim()
      .min(1)
      .max(WORKFLOW_KEY_OUTPUT_PATTERN_MAX_LENGTH)
      .regex(relativePathPattern, 'Pattern must be a relative path without a leading slash'),
    ExamplePath: z.string().min(1).max(WORKFLOW_KEY_OUTPUT_PATTERN_MAX_LENGTH).optional(),
    DistanceMatrix: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => refineKeyOutputPattern(value.Pattern, ctx));

export const EditWorkflowKeyOutputsSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    WorkflowId: z.string().min(1),
    WorkflowName: z.string().min(1).optional(),
    Platform: z.string().min(1).optional(),
    SourceRunId: z.string().min(1).optional(),
    KeyOutputs: z.array(EditableKeyOutputSchema).max(WORKFLOW_KEY_OUTPUTS_LIMIT),
  })
  .strict();
export type EditWorkflowKeyOutputs = z.infer<typeof EditWorkflowKeyOutputsSchema>;

/** Sends the selected results of one run to an S3 destination of the lab, a new Microreact project, or both. */
export const RequestRunKeyOutputDeliverySchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    RunId: z.string().min(1),
    KeyOutputIds: z.array(z.string().min(1)).min(1).max(WORKFLOW_KEY_OUTPUTS_LIMIT),
    /** One of the lab's ResultsDestinations URIs. */
    S3DestinationUri: z.string().trim().min(1).max(1024).optional(),
    Microreact: z.object({ MetadataKeyOutputId: z.string().min(1) }).strict().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.S3DestinationUri && !value.Microreact) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Choose at least one place to send the results' });
    }
    if (value.Microreact && !value.KeyOutputIds.includes(value.Microreact.MetadataKeyOutputId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['Microreact', 'MetadataKeyOutputId'],
        message: 'The metadata table must be one of the selected results',
      });
    }
  });
export type RequestRunKeyOutputDelivery = z.infer<typeof RequestRunKeyOutputDeliverySchema>;

export const RequestPreviewWorkflowKeyOutputsSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    RunId: z.string().min(1),
    ObjectKeys: z.array(z.string().min(1).max(1024)).max(WORKFLOW_KEY_OUTPUTS_LIMIT).optional(),
    KeyOutputs: z.array(EditableKeyOutputSchema).max(WORKFLOW_KEY_OUTPUTS_LIMIT).optional(),
  })
  .strict()
  .refine((value) => (value.ObjectKeys?.length ?? 0) > 0 || (value.KeyOutputs?.length ?? 0) > 0, {
    message: 'Provide ObjectKeys to infer patterns or KeyOutputs to score existing ones',
  });
export type RequestPreviewWorkflowKeyOutputs = z.infer<typeof RequestPreviewWorkflowKeyOutputsSchema>;

export const RequestRunWorkflowKeyOutputsSchema = z
  .object({
    LaboratoryId: z.string().uuid(),
    RunId: z.string().min(1),
  })
  .strict();
export type RequestRunWorkflowKeyOutputs = z.infer<typeof RequestRunWorkflowKeyOutputsSchema>;
