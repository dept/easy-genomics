import { buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import { LaboratoryRunNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyResult, Handler } from 'aws-lambda';
import { SQSEvent } from 'aws-lambda/trigger/sqs';
import { LaboratoryRunService } from '@BE/services/easy-genomics/laboratory-run-service';
import {
  KeyOutputDeliveryMessage,
  MicroreactExportService,
} from '@BE/services/easy-genomics/microreact-export-service';
import { RunKeyOutputDeliveryService } from '@BE/services/easy-genomics/run-key-output-delivery-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import { parseSqsJsonBody } from '@BE/utils/sqs-json-body';
import { shouldEnqueueKeyOutputDelivery } from '@BE/utils/workflow-key-output-utils';

const laboratoryRunService = new LaboratoryRunService();
const workflowKeyOutputsService = new WorkflowKeyOutputsService();
const microreactExportService = new MicroreactExportService();
const runKeyOutputDeliveryService = new RunKeyOutputDeliveryService();

/**
 * Delivers a completed HealthOmics run's selected results: an S3 copy (the
 * automatic one to the lab results bucket, or one someone sent) or a new
 * Microreact project someone sent. Microreact is never sent automatically.
 * Copy failures are retried by the queue.
 */
export const handler: Handler = async (event: SQSEvent): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    for (const record of event.Records) {
      const message = parseSqsJsonBody<KeyOutputDeliveryMessage>(record.body);
      await deliverKeyOutputs(message);
    }
    return buildResponse(200, JSON.stringify({ Status: 'Success' }));
  } catch (err: any) {
    // Throw so SQS retries the copy. Returning an error response would delete the message.
    console.error(err);
    throw err;
  }
};

async function deliverKeyOutputs(message: KeyOutputDeliveryMessage): Promise<void> {
  let run;
  try {
    run = await laboratoryRunService.get(message.LaboratoryId, message.RunId);
  } catch (err) {
    if (err instanceof LaboratoryRunNotFoundError) {
      console.info(`Skip key output delivery for RunId=${message.RunId}: run was not found`);
      return;
    }
    throw err;
  }
  if (!shouldEnqueueKeyOutputDelivery(run)) {
    console.info(`Skip key output delivery for RunId=${message.RunId}: run is not a completed HealthOmics run`);
    return;
  }

  const definition = await workflowKeyOutputsService.get(run.LaboratoryId, run.WorkflowExternalId!);
  if (message.Target === 'Microreact') {
    if (!message.Microreact) {
      // Pre-EGV-404 auto-export messages had no roles; dropping them is intentional.
      console.info(
        `Skip key output delivery for RunId=${message.RunId}: Microreact message has no roles (legacy queue shape)`,
      );
      return;
    }
    await microreactExportService.exportRun(run, definition, message.Microreact);
    return;
  }
  if (message.Target === 'S3') {
    if (!message.DestinationUri) {
      console.info(
        `Skip key output delivery for RunId=${message.RunId}: S3 message has no DestinationUri (legacy queue shape)`,
      );
      return;
    }
    await runKeyOutputDeliveryService.deliverToS3(run, definition, message);
    return;
  }
  console.info(
    `Skip key output delivery for RunId=${message.RunId}: unsupported target ${String(message.Target ?? 'missing')}`,
  );
}
