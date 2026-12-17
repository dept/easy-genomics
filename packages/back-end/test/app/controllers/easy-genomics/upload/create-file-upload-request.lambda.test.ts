process.env.NAME_PREFIX = 'unit-test';

jest.mock('../../../../../src/app/services/s3-service');
jest.mock('../../../../../src/app/services/easy-genomics/laboratory-service');
jest.mock('../../../../../src/app/services/easy-genomics/laboratory-s3-access-service', () => ({
  LaboratoryS3AccessService: jest.fn(),
}));
jest.mock('../../../../../src/app/utils/laboratory-s3-access-utils', () => ({
  assertLaboratoryHasS3BucketAccess: jest.fn(),
}));
jest.mock('../../../../../src/app/utils/auth-utils', () => ({
  validateSystemAdminAccess: jest.fn(),
  validateOrganizationAdminAccess: jest.fn(),
  validateLaboratoryManagerAccess: jest.fn(),
  validateLaboratoryTechnicianAccess: jest.fn(),
}));

import { handler } from '../../../../../src/app/controllers/easy-genomics/upload/create-file-upload-request.lambda';
import { LaboratoryService } from '../../../../../src/app/services/easy-genomics/laboratory-service';
import { S3Service } from '../../../../../src/app/services/s3-service';
import {
  validateLaboratoryManagerAccess,
  validateLaboratoryTechnicianAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '../../../../../src/app/utils/auth-utils';
import { assertLaboratoryHasS3BucketAccess } from '../../../../../src/app/utils/laboratory-s3-access-utils';

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const LAB_ID = '00000000-0000-0000-0000-000000000002';
const TRANSACTION_ID = '00000000-0000-0000-0000-000000000003';

const ACCESS_CHECKS: Record<string, jest.Mock> = {
  'system admin': validateSystemAdminAccess as jest.Mock,
  'org admin': validateOrganizationAdminAccess as jest.Mock,
  'lab manager': validateLaboratoryManagerAccess as jest.Mock,
  'lab technician': validateLaboratoryTechnicianAccess as jest.Mock,
};

function buildEvent() {
  return {
    body: JSON.stringify({
      LaboratoryId: LAB_ID,
      TransactionId: TRANSACTION_ID,
      Platform: 'AWS HealthOmics',
      Files: [{ Name: 'sample1_R1_001.fastq.gz', Size: 12 }],
    }),
    isBase64Encoded: false,
    queryStringParameters: null,
    requestContext: { authorizer: { claims: {} } },
  } as any;
}

describe('create-file-upload-request.lambda', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.values(ACCESS_CHECKS).forEach((check) => check.mockReturnValue(false));
    (LaboratoryService as jest.MockedClass<typeof LaboratoryService>).prototype.queryByLaboratoryId = jest
      .fn()
      .mockResolvedValue({ OrganizationId: ORG_ID, LaboratoryId: LAB_ID, S3Bucket: 'lab-bucket' });
    (S3Service as jest.MockedClass<typeof S3Service>).prototype.getBucketLocation = jest
      .fn()
      .mockResolvedValue({ $metadata: { httpStatusCode: 200 }, LocationConstraint: 'us-west-2' });
    (S3Service as jest.MockedClass<typeof S3Service>).prototype.getPreSignedUploadUrl = jest
      .fn()
      .mockResolvedValue('https://signed-url.example');
  });

  it('returns 403 and makes no S3 call when the caller is not in the lab', async () => {
    const result = await handler(buildEvent(), {} as any, () => {});

    expect(result.statusCode).toBe(403);
    expect(assertLaboratoryHasS3BucketAccess).not.toHaveBeenCalled();
    expect(S3Service.prototype.getPreSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("checks the caller against the stored lab's organization and laboratory", async () => {
    await handler(buildEvent(), {} as any, () => {});

    expect(validateOrganizationAdminAccess).toHaveBeenCalledWith(expect.anything(), ORG_ID);
    expect(validateLaboratoryManagerAccess).toHaveBeenCalledWith(expect.anything(), ORG_ID, LAB_ID);
    expect(validateLaboratoryTechnicianAccess).toHaveBeenCalledWith(expect.anything(), ORG_ID, LAB_ID);
  });

  it.each(Object.keys(ACCESS_CHECKS))('returns upload URLs in the lab folder for a %s', async (role) => {
    ACCESS_CHECKS[role].mockReturnValue(true);

    const result = await handler(buildEvent(), {} as any, () => {});

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).Files[0].Key).toBe(
      `${ORG_ID}/${LAB_ID}/aws-healthomics/${TRANSACTION_ID}/sample1_R1_001.fastq.gz`,
    );
  });
});
