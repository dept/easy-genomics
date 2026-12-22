import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { GetParameterCommandOutput, ParameterNotFound } from '@aws-sdk/client-ssm';
import { ListComputeEnvsResponse } from '@easy-genomics/shared-lib/lib/app/types/nf-tower/nextflow-tower-api';
import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import {
  InvalidRequestError,
  LaboratoryAccessTokenUnavailableError,
  LaboratoryLlmConfigurationInvalidError,
  LaboratoryNameTakenError,
  LaboratorySeqeraCredentialsIncorrectError,
  RequiredIdNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import {
  UpdateLaboratory,
  UpdateLaboratorySchema,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { migrateS3AccessOnDefaultModeChange } from '@BE/services/easy-genomics/laboratory-s3-access-default-migration';
import { LaboratoryS3AccessService } from '@BE/services/easy-genomics/laboratory-s3-access-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { migrateWorkflowAccessOnDefaultModeChange } from '@BE/services/easy-genomics/laboratory-workflow-access-default-migration';
import { LLMClassificationService } from '@BE/services/llm-classification/llm-classification-service';
import { OmicsService } from '@BE/services/omics-service';
import { SsmService } from '@BE/services/ssm-service';
import { logApiGatewayEventWithoutSecrets } from '@BE/utils/api-gateway-log-utils';
import { validateOrganizationAdminAccess, validateSystemAdminAccess } from '@BE/utils/auth-utils';
import { assertHealthOmicsVpcConfigurationIsActive } from '@BE/utils/laboratory-omics-vpc-utils';
import { assertLaboratoryHasS3BucketAccess } from '@BE/utils/laboratory-s3-access-utils';
import { microreactAccessTokenParameterName } from '@BE/utils/microreact-project';
import { httpRequest, REST_API_METHOD } from '@BE/utils/rest-api-utils';

const laboratoryService = new LaboratoryService();
const ssmService = new SsmService();
const omicsService = new OmicsService();
const s3AccessService = new LaboratoryS3AccessService();
const llmClassificationService = new LLMClassificationService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  logApiGatewayEventWithoutSecrets(event);
  try {
    // Get Path Parameter
    const id: string = event.pathParameters?.id || '';
    if (id === '') throw new RequiredIdNotFoundError();

    const userId: string = event.requestContext.authorizer.claims['cognito:username'];
    // Put Request Body
    const request: UpdateLaboratory = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    // Data validation safety check
    if (!UpdateLaboratorySchema.safeParse(request).success) {
      throw new InvalidRequestError();
    }

    // Lookup by LaboratoryId to confirm existence before updating
    const existing: Laboratory = await laboratoryService.queryByLaboratoryId(id);

    // Only System Admins and Organisation Admins are allowed to edit laboratories
    if (!(validateSystemAdminAccess(event) || validateOrganizationAdminAccess(event, existing.OrganizationId))) {
      throw new UnauthorizedAccessError();
    }

    if (
      request.NextFlowTowerEnabled &&
      !(await validateExistingNextFlowIntegration(
        existing,
        request.NextFlowTowerApiBaseUrl,
        request.NextFlowTowerWorkspaceId,
        request.NextFlowTowerAccessToken,
      ))
    ) {
      throw new LaboratorySeqeraCredentialsIncorrectError();
    }

    // A saved API key is scoped to whichever provider it was entered for. If the admin
    // switches HealthOmics LLM provider to one that requires a key (openai/anthropic),
    // the previously-saved key belongs to the old provider and must not be silently reused.
    if (
      (request.HealthOmicsLlmProvider === 'openai' || request.HealthOmicsLlmProvider === 'anthropic') &&
      request.HealthOmicsLlmProvider !== existing.HealthOmicsLlmProvider &&
      !request.HealthOmicsLlmApiKey
    ) {
      throw new InvalidRequestError('A new API key is required when changing the AI Failure Analysis provider.');
    }

    // Re-validated on every save while mode stays VPC, even for edits unrelated to networking
    // (e.g. renaming a disabled lab). If ops deletes the referenced Configuration, such a lab
    // becomes un-editable until an admin switches mode back to RESTRICTED — an accepted tradeoff
    // of always validating against the live AWS state rather than trusting the last-known status.
    if (request.AwsHealthOmicsNetworkingMode === 'VPC') {
      await assertHealthOmicsVpcConfigurationIsActive(request.AwsHealthOmicsVpcConfigurationName!, omicsService);
    }

    // Only enforce when the lab's configured bucket is changing. The S3 access UI
    // re-sends the existing S3Bucket when toggling EnableNewBucketsByDefault; asserting
    // against the *new* default mode would fail before migration rewrites ALLOW/DENY rows
    // (e.g. default-on → strict: current bucket often has no ALLOW row yet).
    if (request.S3Bucket && request.S3Bucket !== existing.S3Bucket) {
      await assertLaboratoryHasS3BucketAccess(
        {
          ...existing,
          EnableNewBucketsByDefault: request.EnableNewBucketsByDefault ?? existing.EnableNewBucketsByDefault,
        },
        request.S3Bucket,
        s3AccessService,
      );
    }

    // Live probe only when the stored LLM config actually changes. Probing on
    // every laboratory save would add a provider round-trip to an unrelated
    // action.
    for (const platform of ['AWS HealthOmics', 'Seqera Cloud'] as const) {
      const isOmics = platform === 'AWS HealthOmics';
      const provider = isOmics ? request.HealthOmicsLlmProvider : request.SeqeraLlmProvider;
      const modelId = isOmics ? request.HealthOmicsLlmModelId : request.SeqeraLlmModelId;
      let apiKey = isOmics ? request.HealthOmicsLlmApiKey : request.SeqeraLlmApiKey;

      const changed =
        provider !== (isOmics ? existing.HealthOmicsLlmProvider : existing.SeqeraLlmProvider) ||
        modelId !== (isOmics ? existing.HealthOmicsLlmModelId : existing.SeqeraLlmModelId) ||
        apiKey !== undefined;

      if (!changed || !provider || !modelId) continue;

      // The front end normalizes an untouched API-key field to `undefined` before
      // submitting, so a save that only fixes e.g. a typo'd model ID never resupplies
      // the key. Without this, probing with no key would reject the whole save as
      // CONFIG_INCOMPLETE even though a working key is already on file for this platform.
      if (apiKey === undefined && (provider === 'openai' || provider === 'anthropic')) {
        const hasExistingKey = isOmics ? existing.HasHealthOmicsLlmApiKey : existing.HasSeqeraLlmApiKey;
        if (hasExistingKey) {
          apiKey = await fetchExistingLlmApiKey(existing, isOmics ? 'llm-api-key-healthomics' : 'llm-api-key-seqera');
        }
      }

      const configError = await llmClassificationService.validateConfig({
        provider,
        modelId,
        apiKey,
        bedrockRegion: process.env.BEDROCK_REGION || process.env.AWS_REGION,
      });
      if (configError) throw new LaboratoryLlmConfigurationInvalidError(configError.message);
    }

    const response = await laboratoryService
      .update(
        {
          ...existing,
          Name: request.Name,
          Description: request.Description,
          Status: 'Active',
          S3Bucket: request.S3Bucket, // S3 Bucket Full Name
          AwsHealthOmicsEnabled: request.AwsHealthOmicsEnabled,
          AwsHealthOmicsNetworkingMode: request.AwsHealthOmicsNetworkingMode,
          AwsHealthOmicsVpcConfigurationName: request.AwsHealthOmicsVpcConfigurationName,
          NextFlowTowerEnabled: request.NextFlowTowerEnabled,
          NextFlowTowerApiBaseUrl: request.NextFlowTowerApiBaseUrl,
          NextFlowTowerWorkspaceId: request.NextFlowTowerWorkspaceId,
          RunRetentionMonths: request.RunRetentionMonths,
          RetentionKeepInputData: request.RetentionKeepInputData ?? existing.RetentionKeepInputData,
          RetentionIncludePrePolicyData: request.RetentionIncludePrePolicyData ?? existing.RetentionIncludePrePolicyData,
          RunListStatusPollIntervalSeconds:
            request.RunListStatusPollIntervalSeconds ?? existing.RunListStatusPollIntervalSeconds,
          RunDetailProgressPollIntervalSeconds:
            request.RunDetailProgressPollIntervalSeconds ?? existing.RunDetailProgressPollIntervalSeconds,
          EnableNewWorkflowsByDefault: request.EnableNewWorkflowsByDefault ?? existing.EnableNewWorkflowsByDefault,
          EnableNewBucketsByDefault: request.EnableNewBucketsByDefault ?? existing.EnableNewBucketsByDefault,
          // Map LLM settings directly from the request (not `?? existing`) so selecting
          // "None" (sent as undefined) clears the field via the full-item PUT overwrite.
          HealthOmicsLlmProvider: request.HealthOmicsLlmProvider,
          HealthOmicsLlmModelId: request.HealthOmicsLlmModelId,
          SeqeraLlmProvider: request.SeqeraLlmProvider,
          SeqeraLlmModelId: request.SeqeraLlmModelId,
          // Same direct-mapping rationale: an unchecked toggle (undefined) clears the flag.
          HealthOmicsLogEnrichmentEnabled: request.HealthOmicsLogEnrichmentEnabled,
          NotificationsEnabled: request.NotificationsEnabled,
          FailureAnalysisEnabled: request.FailureAnalysisEnabled,
          // `?? existing` so callers that send a partial lab (e.g. the S3 access page) keep these.
          MicroreactEnabled: request.MicroreactEnabled ?? existing.MicroreactEnabled,
          S3DeliveryEnabled: request.S3DeliveryEnabled ?? existing.S3DeliveryEnabled,
          ResultsBucketUri:
            request.ResultsBucketUri === '' ? undefined : request.ResultsBucketUri ?? existing.ResultsBucketUri,
          ResultsDestinations: request.ResultsDestinations ?? existing.ResultsDestinations,
          ModifiedAt: new Date().toISOString(),
          ModifiedBy: userId,
        },
        existing,
      )
      .catch((error: any) => {
        if (error instanceof TransactionCanceledException) {
          throw new LaboratoryNameTakenError();
        } else {
          throw error;
        }
      });

    const previousDefaultOn = existing.EnableNewWorkflowsByDefault === true;
    const nextDefaultOn = response.EnableNewWorkflowsByDefault === true;
    if (previousDefaultOn !== nextDefaultOn) {
      await migrateWorkflowAccessOnDefaultModeChange({
        organizationId: existing.OrganizationId,
        laboratoryId: existing.LaboratoryId,
        previousDefaultOn,
        nextDefaultOn,
      });
    }

    const previousBucketsDefaultOn = existing.EnableNewBucketsByDefault === true;
    const nextBucketsDefaultOn = response.EnableNewBucketsByDefault === true;
    if (previousBucketsDefaultOn !== nextBucketsDefaultOn) {
      await migrateS3AccessOnDefaultModeChange({
        organizationId: existing.OrganizationId,
        laboratoryId: existing.LaboratoryId,
        previousDefaultOn: previousBucketsDefaultOn,
        nextDefaultOn: nextBucketsDefaultOn,
      });
    }

    // Update NextFlow AccessToken in SSM if new value supplied
    if (request.NextFlowTowerAccessToken) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${existing.OrganizationId}/laboratory/${existing.LaboratoryId}/nf-access-token`,
        Description: `Easy Genomics Laboratory ${existing.LaboratoryId} NF AccessToken`,
        Value: request.NextFlowTowerAccessToken,
        Type: 'SecureString',
        Overwrite: true,
      });
    }

    if (request.GitHubAccessToken) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${existing.OrganizationId}/laboratory/${existing.LaboratoryId}/github-access-token`,
        Description: `Easy Genomics Laboratory ${existing.LaboratoryId} GitHub AccessToken`,
        Value: request.GitHubAccessToken,
        Type: 'SecureString',
        Overwrite: true,
      });
    }

    // Update BYOK LLM API keys per integration if new values were supplied.
    // Absent on requests that only flip toggles, so existing keys are preserved.
    if (request.HealthOmicsLlmApiKey) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${existing.OrganizationId}/laboratory/${existing.LaboratoryId}/llm-api-key-healthomics`,
        Description: `Easy Genomics Laboratory ${existing.LaboratoryId} HealthOmics BYOK LLM API key`,
        Value: request.HealthOmicsLlmApiKey,
        Type: 'SecureString',
        Overwrite: true,
      });
    }
    if (request.SeqeraLlmApiKey) {
      await ssmService.putParameter({
        Name: `/easy-genomics/organization/${existing.OrganizationId}/laboratory/${existing.LaboratoryId}/llm-api-key-seqera`,
        Description: `Easy Genomics Laboratory ${existing.LaboratoryId} Seqera BYOK LLM API key`,
        Value: request.SeqeraLlmApiKey,
        Type: 'SecureString',
        Overwrite: true,
      });
    }
    // Empty string clears the token (third-party credential). Undefined leaves it unchanged.
    if (request.MicroreactAccessToken === '') {
      try {
        await ssmService.deleteParameter({
          Name: microreactAccessTokenParameterName(existing.OrganizationId, existing.LaboratoryId),
        });
      } catch (err: any) {
        if (!(err instanceof ParameterNotFound) && err?.name !== 'ParameterNotFound') {
          throw err;
        }
      }
    } else if (request.MicroreactAccessToken) {
      await ssmService.putParameter({
        Name: microreactAccessTokenParameterName(existing.OrganizationId, existing.LaboratoryId),
        Description: `Easy Genomics Laboratory ${existing.LaboratoryId} Microreact access token`,
        Value: request.MicroreactAccessToken,
        Type: 'SecureString',
        Overwrite: true,
      });
    }

    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};

async function fetchExistingLlmApiKey(
  laboratory: Laboratory,
  ssmSuffix: 'llm-api-key-healthomics' | 'llm-api-key-seqera',
): Promise<string | undefined> {
  try {
    const param: GetParameterCommandOutput = await ssmService.getParameter({
      Name: `/easy-genomics/organization/${laboratory.OrganizationId}/laboratory/${laboratory.LaboratoryId}/${ssmSuffix}`,
      WithDecryption: true,
    });
    return param?.Parameter?.Value;
  } catch {
    return undefined;
  }
}

async function validateExistingNextFlowIntegration(
  laboratory: Laboratory,
  baseApiUrl?: string,
  workspaceId?: string,
  accessToken?: string,
): Promise<boolean> {
  // Existing integration requires at minimum the Seqera BaseApiUrl
  if (!baseApiUrl || baseApiUrl === '') {
    return false;
  }

  if (!accessToken || accessToken === '') {
    try {
      const getNextFlowAccessToken: GetParameterCommandOutput = await ssmService.getParameter({
        Name: `/easy-genomics/organization/${laboratory.OrganizationId}/laboratory/${laboratory.LaboratoryId}/nf-access-token`,
        WithDecryption: true,
      });
      if (!getNextFlowAccessToken.Parameter || !getNextFlowAccessToken.Parameter.Value) {
        throw new InvalidRequestError();
      }
      accessToken = getNextFlowAccessToken.Parameter.Value;
    } catch (err: any) {
      throw new LaboratoryAccessTokenUnavailableError('Could not find access token for lab');
    }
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
