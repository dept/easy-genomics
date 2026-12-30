import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { ListSharedLaboratoryRunsSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/epidemiologist-sharing';
import {
  EpidemiologistSharing,
  ListSharedLaboratoryRunsResponse,
  SharedLaboratoryRun,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
import { WorkflowKeyOutput } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import {
  epidemiologistShareThrough,
  sharedResultFiles,
} from '@easy-genomics/shared-lib/src/app/utils/epidemiologist-sharing';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryRunService } from '@BE/services/easy-genomics/laboratory-run-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import { assertActiveEpidemiologist, epidemiologistCanSeeLaboratory } from '@BE/utils/epidemiologist-access';

const laboratoryService = new LaboratoryService();
const laboratoryRunService = new LaboratoryRunService();
const organizationService = new OrganizationService();
const organizationUserService = new OrganizationUserService();
const workflowKeyOutputsService = new WorkflowKeyOutputsService();

const RUN_FIELDS: readonly (keyof LaboratoryRun)[] = [
  'OrganizationId',
  'RunName',
  'WorkflowName',
  'WorkflowExternalId',
  'Status',
  'TerminalAt',
];

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const parsed = ListSharedLaboratoryRunsSchema.safeParse(event.queryStringParameters ?? {});
    if (!parsed.success) throw new InvalidRequestError();
    const organizationId = parsed.data.organizationId;

    const membership = await assertActiveEpidemiologist(
      event,
      organizationId,
      organizationService,
      organizationUserService,
    );

    const runs = await sharedRuns(organizationId);
    const response: ListSharedLaboratoryRunsResponse = {
      Runs: runs.filter((run) => epidemiologistCanSeeLaboratory(membership, run.LaboratoryId)),
    };
    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};

function sharesAnything(sharing: EpidemiologistSharing | undefined): boolean {
  if (!sharing) return false;
  return sharing.ShareCompletedRuns || sharing.WorkflowIds.length > 0 || sharing.RunIds.length > 0;
}

/**
 * shortcut: first laboratory page, then every run of each lab that shares anything.
 * Upgrade when an organization needs a page token.
 */
async function sharedRuns(organizationId: string): Promise<SharedLaboratoryRun[]> {
  const laboratories = await laboratoryService.queryByOrganizationId(organizationId);
  const outputsByWorkflow = new Map<string, WorkflowKeyOutput[]>();
  const runs: SharedLaboratoryRun[] = [];

  for (const laboratory of laboratories) {
    if (!sharesAnything(laboratory.EpidemiologistSharing)) continue;
    const laboratoryRuns = await laboratoryRunService.listAllRunsForLaboratory(laboratory.LaboratoryId, RUN_FIELDS);
    for (const run of laboratoryRuns) {
      if (run.OrganizationId !== organizationId) continue;
      const shared = await toSharedRun(laboratory, run, outputsByWorkflow);
      if (shared) runs.push(shared);
    }
  }

  runs.sort((left, right) => (right.CompletedAt ?? '').localeCompare(left.CompletedAt ?? ''));
  return runs;
}

async function toSharedRun(
  laboratory: Laboratory,
  run: LaboratoryRun,
  outputsByWorkflow: Map<string, WorkflowKeyOutput[]>,
): Promise<SharedLaboratoryRun | undefined> {
  const sharedThrough = epidemiologistShareThrough(laboratory.EpidemiologistSharing, run);
  if (!sharedThrough) return undefined;

  const outputs = await keyOutputs(laboratory.LaboratoryId, run.WorkflowExternalId, outputsByWorkflow);
  const files = sharedResultFiles(outputs);
  return {
    OrganizationId: laboratory.OrganizationId,
    LaboratoryId: laboratory.LaboratoryId,
    LaboratoryName: laboratory.Name,
    RunId: run.RunId,
    RunName: run.RunName,
    WorkflowName: run.WorkflowName,
    WorkflowId: run.WorkflowExternalId,
    CompletedAt: run.TerminalAt,
    SharedThrough: sharedThrough,
    Trees: files.Trees,
    DistanceMatrices: files.DistanceMatrices,
    TreeMissing: files.Trees.length === 0,
    DistanceMatrixMissing: files.DistanceMatrices.length === 0,
  };
}

async function keyOutputs(
  laboratoryId: string,
  workflowId: string | undefined,
  outputsByWorkflow: Map<string, WorkflowKeyOutput[]>,
): Promise<WorkflowKeyOutput[]> {
  if (!workflowId) return [];
  const cacheKey = `${laboratoryId}:${workflowId}`;
  const cached = outputsByWorkflow.get(cacheKey);
  if (cached) return cached;
  const definition = await workflowKeyOutputsService.get(laboratoryId, workflowId);
  const outputs = definition?.KeyOutputs ?? [];
  outputsByWorkflow.set(cacheKey, outputs);
  return outputs;
}
