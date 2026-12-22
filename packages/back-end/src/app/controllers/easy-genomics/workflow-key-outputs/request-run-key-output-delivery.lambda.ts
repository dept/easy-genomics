import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import {
  RequestRunKeyOutputDelivery,
  RequestRunKeyOutputDeliverySchema,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/workflow-key-outputs';
import { RequestRunKeyOutputDeliveryResponse } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { RunKeyOutputDeliveryService } from '@BE/services/easy-genomics/run-key-output-delivery-service';
import { authorizeLaboratoryKeyOutputsAccess } from '@BE/utils/workflow-key-output-utils';

const laboratoryService = new LaboratoryService();
const runKeyOutputDeliveryService = new RunKeyOutputDeliveryService();

/**
 * POST /easy-genomics/workflow-key-outputs/request-run-key-output-delivery
 *
 * Queues the selected results of a completed run to one of the lab's S3 destinations, a new Microreact
 * project, or both. Any lab member can send.
 */
export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const request: RequestRunKeyOutputDelivery = event.isBase64Encoded
      ? JSON.parse(atob(event.body!))
      : JSON.parse(event.body!);
    const parsed = RequestRunKeyOutputDeliverySchema.safeParse(request);
    if (!parsed.success) throw new InvalidRequestError();

    const laboratory = await authorizeLaboratoryKeyOutputsAccess(event, laboratoryService, parsed.data.LaboratoryId);

    const response: RequestRunKeyOutputDeliveryResponse = await runKeyOutputDeliveryService.requestDelivery(
      parsed.data,
      laboratory,
      event.requestContext.authorizer.claims['cognito:username'],
    );
    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};
