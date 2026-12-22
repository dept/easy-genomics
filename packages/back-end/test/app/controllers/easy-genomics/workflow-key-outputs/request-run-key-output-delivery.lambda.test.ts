import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';
import { handler } from '../../../../../src/app/controllers/easy-genomics/workflow-key-outputs/request-run-key-output-delivery.lambda';

jest.mock('../../../../../src/app/services/easy-genomics/laboratory-service');
jest.mock('../../../../../src/app/services/easy-genomics/run-key-output-delivery-service');
jest.mock('../../../../../src/app/utils/auth-utils');

import { LaboratoryService } from '../../../../../src/app/services/easy-genomics/laboratory-service';
import { RunKeyOutputDeliveryService } from '../../../../../src/app/services/easy-genomics/run-key-output-delivery-service';
import {
  validateLaboratoryManagerAccess,
  validateLaboratoryTechnicianAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '../../../../../src/app/utils/auth-utils';

const ORG_ID = '44444444-4444-4444-8444-444444444444';
const LAB_ID = 'b1e0f6a4-1f2b-4a6d-9f1c-1a2b3c4d5e6f';
const LINEAGE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const REQUEST = {
  LaboratoryId: LAB_ID,
  RunId: 'run-1',
  KeyOutputIds: [LINEAGE_ID],
  S3DestinationUri: 's3://lims-dropbox/eg/',
  Microreact: { MetadataKeyOutputId: LINEAGE_ID },
};

describe('request-run-key-output-delivery Lambda', () => {
  const laboratory = { OrganizationId: ORG_ID, LaboratoryId: LAB_ID };
  let mockRequestDelivery: jest.Mock;

  const createMockEvent = (body: unknown): APIGatewayProxyWithCognitoAuthorizerEvent =>
    ({
      body: JSON.stringify(body),
      isBase64Encoded: false,
      httpMethod: 'POST',
      path: '/workflow-key-outputs/request-run-key-output-delivery',
      headers: {},
      requestContext: {
        requestId: 'request-id',
        authorizer: { claims: { 'cognito:username': 'user-1', 'email': 'test@example.com' } },
      } as any,
      resource: '',
      queryStringParameters: null,
      multiValueQueryStringParameters: null,
      pathParameters: null,
      stageVariables: null,
      multiValueHeaders: {},
    }) as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = { getRemainingTimeInMillis: () => 30000 } as unknown as Context;

  beforeEach(() => {
    jest.clearAllMocks();
    (validateSystemAdminAccess as jest.Mock).mockReturnValue(false);
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(false);
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(false);
    (validateLaboratoryTechnicianAccess as jest.Mock).mockReturnValue(true);
    (LaboratoryService as jest.MockedClass<typeof LaboratoryService>).prototype.queryByLaboratoryId = jest
      .fn()
      .mockResolvedValue(laboratory);
    mockRequestDelivery = jest
      .fn()
      .mockResolvedValue({ RunId: 'run-1', DeliveryId: 'send-1', MicroreactStatus: 'Queued' });
    (RunKeyOutputDeliveryService as jest.MockedClass<typeof RunKeyOutputDeliveryService>).prototype.requestDelivery =
      mockRequestDelivery;
  });

  it('lets a lab technician queue a send', async () => {
    const result = await handler(createMockEvent(REQUEST), context, () => {});

    expect(result.statusCode).toEqual(200);
    expect(JSON.parse(result.body)).toEqual({ RunId: 'run-1', DeliveryId: 'send-1', MicroreactStatus: 'Queued' });
    expect(validateLaboratoryTechnicianAccess).toHaveBeenCalledWith(expect.anything(), ORG_ID, LAB_ID);
    expect(mockRequestDelivery).toHaveBeenCalledWith(REQUEST, laboratory, 'user-1');
  });

  it('rejects a user without access to the laboratory', async () => {
    (validateLaboratoryTechnicianAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(createMockEvent(REQUEST), context, () => {});

    expect(result.statusCode).toEqual(403);
    expect(mockRequestDelivery).not.toHaveBeenCalled();
  });

  it.each([
    ['no destination', { LaboratoryId: LAB_ID, RunId: 'run-1', KeyOutputIds: [LINEAGE_ID] }],
    ['no selected results', { ...REQUEST, KeyOutputIds: [] }],
    ['a metadata table that is not selected', { ...REQUEST, Microreact: { MetadataKeyOutputId: 'other' } }],
  ])('rejects a request with %s', async (_name, body) => {
    const result = await handler(createMockEvent(body), context, () => {});

    expect(result.statusCode).toEqual(400);
    expect(mockRequestDelivery).not.toHaveBeenCalled();
  });

  it('returns the reason a send cannot be queued', async () => {
    mockRequestDelivery.mockRejectedValue(new InvalidRequestError('Microreact is turned off for this lab'));

    const result = await handler(createMockEvent(REQUEST), context, () => {});

    expect(result.statusCode).toEqual(400);
    expect(result.body).toContain('Microreact is turned off for this lab');
  });
});
