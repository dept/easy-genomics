import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { RUN_DELIVERIES_LIMIT, RunDelivery } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-run';
import { RequestRunKeyOutputDelivery } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/workflow-key-outputs';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
import {
  MICROREACT_TREE_FILE_EXTENSIONS,
  RequestRunKeyOutputDeliveryResponse,
  WorkflowKeyOutputs,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import {
  isCompletedHealthOmicsWorkflowRun,
  isProtectedLabDataDestination,
  parseKeyOutputDeliveryUri,
} from '@easy-genomics/shared-lib/src/app/utils/workflow-key-output-delivery';
import { LaboratoryRunService } from '@BE/services/easy-genomics/laboratory-run-service';
import {
  KeyOutputDeliveryMessage,
  MicroreactExportService,
} from '@BE/services/easy-genomics/microreact-export-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import { S3Service } from '@BE/services/s3-service';
import { SqsService } from '@BE/services/sqs-service';
import { uniqueRunExportFolder } from '@BE/utils/run-export-utils';
import {
  deliveryDestinationOverlapsSource,
  filesMatchingKeyOutputs,
  isPlatformKeyOutputDeliveryBucket,
  keyOutputDeliveryObjectKey,
} from '@BE/utils/workflow-key-output-delivery';
import { runKeyOutputsRoot } from '@BE/utils/workflow-key-output-utils';

/** `s3://bucket/prefix/<run folder>/`, or null when the destination is not an S3 URI. */
export function runDeliveryUri(destinationUri: string, run: Pick<LaboratoryRun, 'RunId' | 'RunName'>): string | null {
  const destination = parseKeyOutputDeliveryUri(destinationUri);
  if (!destination) return null;
  return `s3://${destination.bucket}/${destination.prefix}${uniqueRunExportFolder(run)}/`;
}

function isTreePattern(pattern: string): boolean {
  const lower = pattern.toLowerCase();
  return MICROREACT_TREE_FILE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/**
 * Copies a run's selected results to S3 (the lab results bucket automatically, or a lab destination on
 * request) and records each copy on the run. Microreact sends go through MicroreactExportService.
 */
export class RunKeyOutputDeliveryService {
  private readonly laboratoryRunService = new LaboratoryRunService();
  private readonly workflowKeyOutputsService = new WorkflowKeyOutputsService();
  private readonly microreactExportService = new MicroreactExportService();
  private readonly s3Service = new S3Service();
  private readonly sqsService = new SqsService();

  /** Queues the sends someone picked for a run's selected results. */
  public requestDelivery = async (
    request: RequestRunKeyOutputDelivery,
    laboratory: Laboratory,
    requestedBy: string,
  ): Promise<RequestRunKeyOutputDeliveryResponse> => {
    const run = await this.laboratoryRunService.get(request.LaboratoryId, request.RunId);
    if (!isCompletedHealthOmicsWorkflowRun(run)) {
      throw new InvalidRequestError('Only completed HealthOmics runs can send results');
    }
    const definition = await this.workflowKeyOutputsService.get(run.LaboratoryId, run.WorkflowExternalId!);
    const declared = new Map((definition?.KeyOutputs ?? []).map((output) => [output.KeyOutputId, output]));
    if (request.KeyOutputIds.some((id) => !declared.has(id))) {
      throw new InvalidRequestError('Selected results must be declared for this workflow');
    }

    const destination = request.S3DestinationUri
      ? laboratory.ResultsDestinations?.find((item) => item.Uri === request.S3DestinationUri)
      : undefined;
    if (request.S3DestinationUri) {
      if (!laboratory.S3DeliveryEnabled) throw new InvalidRequestError('Copy to S3 is turned off for this lab');
      if (!destination) throw new InvalidRequestError("Choose one of the lab's S3 destinations");
    }
    if (request.Microreact && !laboratory.MicroreactEnabled) {
      throw new InvalidRequestError('Microreact is turned off for this lab');
    }

    const response: RequestRunKeyOutputDeliveryResponse = { RunId: run.RunId };
    if (destination) {
      response.DeliveryId = await this.queueS3Copy(run, {
        DestinationUri: destination.Uri,
        DestinationName: destination.Name,
        KeyOutputIds: request.KeyOutputIds,
        RequestedBy: requestedBy,
      });
    }
    if (request.Microreact) {
      const metadataId = request.Microreact.MetadataKeyOutputId;
      const queued = await this.microreactExportService.requestExport(
        { LaboratoryId: run.LaboratoryId, RunId: run.RunId },
        {
          MetadataKeyOutputId: metadataId,
          TreeKeyOutputIds: request.KeyOutputIds.filter(
            (id) => id !== metadataId && isTreePattern(declared.get(id)!.Pattern),
          ),
        },
      );
      response.MicroreactStatus = queued.MicroreactStatus;
    }
    return response;
  };

  /** Records the copy as Queued before enqueueing so a fast consumer's result is never overwritten. */
  private queueS3Copy = async (
    run: LaboratoryRun,
    fields: Pick<KeyOutputDeliveryMessage, 'DestinationUri' | 'DestinationName' | 'KeyOutputIds' | 'RequestedBy'>,
  ): Promise<string> => {
    const queueUrl = process.env.SQS_KEY_OUTPUT_DELIVERY_QUEUE_URL;
    if (!queueUrl) throw new InvalidRequestError('Sending results is not configured for this deployment');

    const deliveryId = crypto.randomUUID();
    const requestedAt = new Date().toISOString();
    const entry: RunDelivery = {
      DeliveryId: deliveryId,
      ...(fields.DestinationName !== undefined ? { DestinationName: fields.DestinationName } : {}),
      DestinationUri: runDeliveryUri(fields.DestinationUri!, run) ?? fields.DestinationUri!,
      Status: 'Queued',
      RequestedAt: requestedAt,
      ...(fields.RequestedBy !== undefined ? { RequestedBy: fields.RequestedBy } : {}),
    };
    await this.recordDelivery(run, entry);

    const message: KeyOutputDeliveryMessage = {
      LaboratoryId: run.LaboratoryId,
      RunId: run.RunId,
      Target: 'S3',
      DeliveryId: deliveryId,
      RequestedAt: requestedAt,
      ...fields,
    };
    try {
      await this.sqsService.sendMessage({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(message),
        MessageGroupId: `deliver-key-outputs-${run.LaboratoryId}`,
        MessageDeduplicationId: `s3-${deliveryId}`,
      });
    } catch (err) {
      await this.recordDelivery(run, { ...entry, Status: 'Failed', ErrorMessage: 'Could not queue the copy' });
      throw err;
    }
    return deliveryId;
  };

  /**
   * Copies the message's selected results (all declared ones when none are listed) into the run's own
   * folder under the destination. A setting problem is recorded as Failed and not retried; a copy error is
   * recorded and rethrown so the queue retries it.
   */
  public deliverToS3 = async (
    run: LaboratoryRun,
    definition: WorkflowKeyOutputs | undefined,
    message: KeyOutputDeliveryMessage,
  ): Promise<void> => {
    // Omit optional fields when absent: DynamoDB marshall() rejects undefined nested values.
    const entry: RunDelivery = {
      DeliveryId: message.DeliveryId ?? `auto-${run.RunId}`,
      ...(message.Automatic !== undefined ? { Automatic: message.Automatic } : {}),
      ...(message.DestinationName !== undefined ? { DestinationName: message.DestinationName } : {}),
      DestinationUri: runDeliveryUri(message.DestinationUri ?? '', run) ?? message.DestinationUri ?? '',
      Status: 'Queued',
      RequestedAt: message.RequestedAt ?? new Date().toISOString(),
      ...(message.RequestedBy !== undefined ? { RequestedBy: message.RequestedBy } : {}),
    };
    try {
      const fileCount = await this.copyToS3(run, definition, message);
      await this.recordDelivery(run, {
        ...entry,
        Status: 'Succeeded',
        CompletedAt: new Date().toISOString(),
        FileCount: fileCount,
      });
      console.info(`Delivered ${fileCount} key output file(s) for RunId=${run.RunId} to ${entry.DestinationUri}`);
    } catch (err) {
      const permanent = err instanceof InvalidRequestError;
      console.error(`Key output delivery failed for RunId=${run.RunId}:`, err);
      await this.recordDelivery(run, {
        ...entry,
        Status: 'Failed',
        CompletedAt: new Date().toISOString(),
        ErrorMessage: permanent ? (err as Error).message.replace(/^Invalid request: /, '') : 'The copy failed',
      });
      if (!permanent) throw err;
    }
  };

  private copyToS3 = async (
    run: LaboratoryRun,
    definition: WorkflowKeyOutputs | undefined,
    message: KeyOutputDeliveryMessage,
  ): Promise<number> => {
    const outputs = (definition?.KeyOutputs ?? []).filter(
      (output) => !message.KeyOutputIds || message.KeyOutputIds.includes(output.KeyOutputId),
    );
    if (outputs.length === 0) throw new InvalidRequestError('No selected results are declared for this workflow');

    const destination = parseKeyOutputDeliveryUri(message.DestinationUri);
    const root = runKeyOutputsRoot(run);
    if (!destination) throw new InvalidRequestError('The destination is not an s3://bucket/prefix URI');
    if (!root) throw new InvalidRequestError('The run has no output location inside its laboratory folder');
    if (isProtectedLabDataDestination(destination.prefix) || isPlatformKeyOutputDeliveryBucket(destination.bucket)) {
      throw new InvalidRequestError('The destination is not an external bucket');
    }
    if (destination.bucket === root.bucket) {
      throw new InvalidRequestError('The destination is the run output bucket');
    }
    const prefix = `${destination.prefix}${uniqueRunExportFolder(run)}/`;
    if (
      deliveryDestinationOverlapsSource({
        sourceBucket: root.bucket,
        sourcePrefix: root.prefix,
        destinationBucket: destination.bucket,
        destinationPrefix: prefix,
      })
    ) {
      throw new InvalidRequestError('The destination overlaps the run output');
    }

    const listed = await this.s3Service.listAllObjectsUnderPrefix(root.bucket, root.prefix);
    const files = filesMatchingKeyOutputs(
      listed,
      root.prefix,
      outputs.map((item) => item.Pattern),
    );
    for (const file of files) {
      await this.s3Service.copyObjectBySize({
        sourceBucket: root.bucket,
        sourceKey: file.key,
        destBucket: destination.bucket,
        destKey: keyOutputDeliveryObjectKey(file.relativePath, prefix),
        sizeBytes: file.size,
      });
    }
    return files.length;
  };

  /**
   * Adds or replaces the entry with the same DeliveryId, newest first.
   * shortcut: read-modify-write like the Microreact status, so a run update landing in between can drop an
   * entry; move to a conditional UpdateExpression if that shows up.
   */
  private recordDelivery = async (run: Pick<LaboratoryRun, 'LaboratoryId' | 'RunId'>, entry: RunDelivery) => {
    const cleaned = Object.fromEntries(
      Object.entries(entry).filter(([, value]) => value !== undefined),
    ) as RunDelivery;
    const latest = await this.laboratoryRunService.get(run.LaboratoryId, run.RunId);
    const existing = latest.Deliveries ?? [];
    const others = existing.filter((item) => item.DeliveryId !== cleaned.DeliveryId);
    const deliveries = (
      existing.length === others.length
        ? [cleaned, ...others]
        : existing.map((item) => (item.DeliveryId === cleaned.DeliveryId ? cleaned : item))
    ).slice(0, RUN_DELIVERIES_LIMIT);
    await this.laboratoryRunService.updateWithAttributeRemoval({ ...latest, Deliveries: deliveries }, []);
  };
}
