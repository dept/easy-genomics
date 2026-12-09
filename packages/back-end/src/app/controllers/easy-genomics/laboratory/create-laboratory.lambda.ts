import crypto from 'crypto';
import { ConditionalCheckFailedException, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { ListComputeEnvsResponse } from '@easy-genomics/shared-lib/lib/app/types/nf-tower/nextflow-tower-api';
import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import {
  InvalidRequestError,
  LaboratoryAlreadyExistsError,
  LaboratoryNameTakenError,
  LaboratorySeqeraCredentialsIncorrectError,
  OrganizationNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import {
  CreateLaboratory,
  CreateLaboratorySchema,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory';
import { Organization } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization';
import {
  DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
  DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
} from '@easy-genomics/shared-lib/src/app/utils/laboratory-run-progress-polling';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryS3AccessService } from '@BE/services/easy-genomics/laboratory-s3-access-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OmicsService } from '@BE/services/omics-service';
import { SsmService } from '@BE/services/ssm-service';
import { logApiGatewayEventWithoutSecrets } from '@BE/utils/api-gateway-log-utils';
import { validateOrganizationAdminAccess } from '@BE/utils/auth-utils';
import { assertHealthOmicsVpcConfigurationIsActive } from '@BE/utils/laboratory-omics-vpc-utils';
import { microreactAccessTokenParameterName } from '@BE/utils/microreact-project';
import { httpRequest, REST_API_METHOD } from '@BE/utils/rest-api-utils';

const organizationService = new OrganizationService();
const laboratoryService = new LaboratoryService();
const s3AccessService = new LaboratoryS3AccessService();
const ssmService = new SsmService();
const omicsService = new OmicsService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  logApiGatewayEventWithoutSecrets(event);
  try {
    const currentUserId = event.requestContext.authorizer.claims['cognito:username'];
    // Post Request Body
    const request: CreateLaboratory = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    // Data validation safety check
    if (!CreateLaboratorySchema.safeParse(request).success) {
      throw new InvalidRequestError();
    }

    // Only Organisation Admins are allowed create laboratories
    if (!validateOrganizationAdminAccess(event, request.OrganizationId)) {
      throw new UnauthorizedAccessError();
    }

    // Validate OrganizationId exists before creating Laboratory
    const organization: Organization = await organizationService.get(request.OrganizationId);
    if (!organization) {
      throw new OrganizationNotFoundError();
    }

    if (
      request.NextFlowTowerEnabled &&
      !(await validateNewNextFlowIntegration(
        request.NextFlowTowerApiBaseUrl,
        request.NextFlowTowerWorkspaceId,
        request.NextFlowTowerAccessToken,
      ))
    ) {
      throw new LaboratorySeqeraCredentialsIncorrectError();
    }

    if (request.AwsHealthOmicsNetworkingMode === 'VPC') {
      await assertHealthOmicsVpcConfigurationIsActive(request.AwsHealthOmicsVpcConfigurationName!, omicsService);
    }

    // Automatically create an S3 Bucket for this Lab based on the LaboratoryId, and must be less than 63
    const laboratoryId: string = crypto.randomUUID().toLowerCase();

    const response = await laboratoryService
      .add({
        OrganizationId: organization.OrganizationId,
        LaboratoryId: laboratoryId,
        Name: request.Name,
        Description: request.Description,
        Status: 'Active',
        S3Bucket: request.S3Bucket, // S3 Bucket Full Name
        AwsHealthOmicsEnabled: request.AwsHealthOmicsEnabled ?? organization.AwsHealthOmicsEnabled ?? false,
        AwsHealthOmicsNetworkingMode: request.AwsHealthOmicsNetworkingMode,
        AwsHealthOmicsVpcConfigurationName: request.AwsHealthOmicsVpcConfigurationName,
        NextFlowTowerEnabled: request.NextFlowTowerEnabled ?? organization.NextFlowTowerEnabled ?? false,
        NextFlowTowerApiBaseUrl: request.NextFlowTowerApiBaseUrl,
        NextFlowTowerWorkspaceId: request.NextFlowTowerWorkspaceId,
        RunListStatusPollIntervalSeconds:
          request.RunListStatusPollIntervalSeconds ?? DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
        RunDetailProgressPollIntervalSeconds:
          request.RunDetailProgressPollIntervalSeconds ?? DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
        HealthOmicsLlmProvider: request.HealthOmicsLlmProvider,
        HealthOmicsLlmModelId: request.HealthOmicsLlmModelId,
        SeqeraLlmProvider: request.SeqeraLlmProvider,
        SeqeraLlmModelId: request.SeqeraLlmModelId,
        HealthOmicsLogEnrichmentEnabled: request.HealthOmicsLogEnrichmentEnabled,
        MicroreactEnabled: request.MicroreactEnabled,
        S3DeliveryEnabled: request.S3DeliveryEnabled,
        ResultsBucketUri: request.ResultsBucketUri,
        ResultsDestinations: request.ResultsDestinations,
        CreatedAt: new Date().toISOString(),
        CreatedBy: currentUserId,
      })
      .catch((error: any) => {
        if (error instanceof ConditionalCheckFailedException) {
          throw new LaboratoryAlreadyExistsError();
        } else if (error instanceof TransactionCanceledException) {
          throw new LaboratoryNameTakenError();
        } else {
          throw error;
        }
      });

    // Seed ALLOW for the lab's configured default bucket (strict mode otherwise blocks S3 APIs).
    const s3Bucket = request.S3Bucket?.trim();
    if (s3Bucket) {
      await s3AccessService.upsert({
        LaboratoryId: laboratoryId,
        BucketName: s3Bucket,
        OrganizationId: organization.OrganizationId,
        Effect: 'ALLOW',
      });
    }

    // Store NextFlow AccessToken in SSM if value supplied
    if (request.NextFlowTowerAccessToken) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${organization.OrganizationId}/laboratory/${laboratoryId}/nf-access-token`,
        Description: `Easy Genomics Laboratory ${laboratoryId} NF AccessToken`,
        Value: request.NextFlowTowerAccessToken,
        Type: 'SecureString',
        Overwrite: false,
      });
    }

    // Store BYOK LLM API keys in SSM per integration. Bedrock doesn't need a key
    // (uses platform Lambda IAM); openai / anthropic do. HealthOmics and Seqera
    // use independent keys so a lab can mix providers across integrations.
    if (request.HealthOmicsLlmApiKey) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${organization.OrganizationId}/laboratory/${laboratoryId}/llm-api-key-healthomics`,
        Description: `Easy Genomics Laboratory ${laboratoryId} HealthOmics BYOK LLM API key`,
        Value: request.HealthOmicsLlmApiKey,
        Type: 'SecureString',
        Overwrite: false,
      });
    }
    if (request.SeqeraLlmApiKey) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${organization.OrganizationId}/laboratory/${laboratoryId}/llm-api-key-seqera`,
        Description: `Easy Genomics Laboratory ${laboratoryId} Seqera BYOK LLM API key`,
        Value: request.SeqeraLlmApiKey,
        Type: 'SecureString',
        Overwrite: false,
      });
    }

    if (request.GitHubAccessToken) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${organization.OrganizationId}/laboratory/${laboratoryId}/github-access-token`,
        Description: `Easy Genomics Laboratory ${laboratoryId} GitHub AccessToken`,
        Value: request.GitHubAccessToken,
        Type: 'SecureString',
        Overwrite: false,
      });
    }

    if (request.MicroreactAccessToken) {
      await ssmService.putParameter({
        Name: microreactAccessTokenParameterName(organization.OrganizationId, laboratoryId),
        Description: `Easy Genomics Laboratory ${laboratoryId} Microreact access token`,
        Value: request.MicroreactAccessToken,
        Type: 'SecureString',
        Overwrite: false,
      });
    }

    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};

async function validateNewNextFlowIntegration(
  baseApiUrl?: string,
  workspaceId?: string,
  accessToken?: string,
): Promise<boolean> {
  // New integration requires at minimum the Seqera BaseApiUrl and AccessToken
  if ((!baseApiUrl && !accessToken) || (baseApiUrl === '' && accessToken === '')) {
    return false;
  }

  // Build Query Parameters for calling NextFlow Tower
  const apiParameters: URLSearchParams = new URLSearchParams();
  apiParameters.set('workspaceId', `${workspaceId || ''}`); // WorkspaceId can be empty

  const nfResponse: ListComputeEnvsResponse = await httpRequest<ListComputeEnvsResponse>(
    `${baseApiUrl}/compute-envs?${apiParameters.toString()}`,
    REST_API_METHOD.GET,
    { Authorization: `Bearer ${accessToken}` },
  ).catch(() => {
    throw new LaboratorySeqeraCredentialsIncorrectError();
  });
  return !!nfResponse;
}
