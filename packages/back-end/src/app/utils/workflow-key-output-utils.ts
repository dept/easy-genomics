import { UnauthorizedAccessError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
import { isCompletedHealthOmicsWorkflowRun } from '@easy-genomics/shared-lib/src/app/utils/workflow-key-output-delivery';
import { APIGatewayProxyWithCognitoAuthorizerEvent } from 'aws-lambda';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import {
  validateLaboratoryManagerAccess,
  validateLaboratoryTechnicianAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '@BE/utils/auth-utils';
import {
  laboratoryPrefix,
  normalizeS3Prefix,
  parseS3Uri,
  runFolderPrefix,
  type ParsedS3Uri,
} from '@BE/utils/s3-uri-utils';

/** shortcut: listing stops here. Upgrade when a match can be queried instead of listed. */
export const MAX_LISTED_RUN_FILES = 25000;

/**
 * File Manager root used when declaring key outputs. Matches the run detail
 * explorer: OutputS3Url (else InputS3Url). HealthOmics only adds the
 * ExternalRunId folder when OutputS3Url is the chosen root. The prefix must
 * stay inside this run's laboratory folder, same as run export.
 */
export function runKeyOutputsRoot(run: LaboratoryRun): ParsedS3Uri | null {
  const sourceUri = run.OutputS3Url || run.InputS3Url;
  const parsed = parseS3Uri(sourceUri);
  if (!parsed?.bucket) return null;

  let prefix = parsed.prefix ? normalizeS3Prefix(parsed.prefix) : '';
  if (run.OutputS3Url && run.Platform === 'AWS HealthOmics' && run.ExternalRunId) {
    const externalFolder = `${run.ExternalRunId}/`;
    if (!prefix.endsWith(externalFolder)) {
      prefix = `${prefix}${externalFolder}`;
    }
  }
  if (!prefix || !prefix.startsWith(laboratoryPrefix(run))) return null;
  return { bucket: parsed.bucket, prefix };
}

/**
 * Folder an epidemiologist may read. Same root used to declare key outputs, but
 * OutputS3Url only. The prefix has to start at this run's own folder, so a run
 * id equal to the laboratory id cannot list the lab root.
 */
export function sharedRunOutputRoot(run: LaboratoryRun): ParsedS3Uri | null {
  if (!run.OutputS3Url) return null;
  const rooted = runKeyOutputsRoot({ ...run, InputS3Url: undefined });
  if (!rooted) return null;
  const folder = runFolderPrefix(rooted.prefix, run, run.RunId);
  if (!folder || !rooted.prefix.startsWith(folder)) return null;
  return rooted;
}

export function toRunRelativePath(s3Key: string, rootPrefix: string): string | null {
  const trimmedKey = s3Key.trim().replace(/^\/+/, '');
  if (!trimmedKey || trimmedKey.startsWith('s3://') || trimmedKey.endsWith('/')) return null;

  const normalizedRoot = normalizeS3Prefix(rootPrefix);
  if (trimmedKey.startsWith(normalizedRoot)) {
    return trimmedKey.slice(normalizedRoot.length) || null;
  }

  // Already a run-relative path from the JSON editor or an earlier preview.
  return trimmedKey;
}

/** HealthOmics runs that finished successfully are the only ones that deliver key outputs. */
export function shouldEnqueueKeyOutputDelivery(
  run: Pick<LaboratoryRun, 'Platform' | 'Status' | 'WorkflowExternalId'>,
): boolean {
  return isCompletedHealthOmicsWorkflowRun(run);
}

export async function authorizeLaboratoryKeyOutputsAccess(
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
  laboratoryService: LaboratoryService,
  laboratoryId: string,
): Promise<Laboratory> {
  const laboratory: Laboratory = await laboratoryService.queryByLaboratoryId(laboratoryId);

  if (!(
    validateSystemAdminAccess(event) ||
    validateOrganizationAdminAccess(event, laboratory.OrganizationId) ||
    validateLaboratoryManagerAccess(event, laboratory.OrganizationId, laboratory.LaboratoryId) ||
    validateLaboratoryTechnicianAccess(event, laboratory.OrganizationId, laboratory.LaboratoryId)
  )) {
    throw new UnauthorizedAccessError();
  }

  return laboratory;
}
