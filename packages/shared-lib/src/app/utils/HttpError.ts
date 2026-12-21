export default class HttpError extends Error {
  public statusCode: number;
  public errorCode: string;

  constructor(
    public rawMessage: string | Record<string, any> | undefined,
    statusCode: number,
    errorCode: string,
    messageOpt?: string, // optional additional message
  ) {
    super(
      typeof rawMessage === 'object'
        ? JSON.stringify(rawMessage)
        : (messageOpt ? `${rawMessage}: ${messageOpt}` : rawMessage) || '',
    );
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

/**
 * Simple wrapper for a 404 error
 *
 * Is a pre-configured error with:
 * - StatusCode: 404
 *
 * @param messageOpt - optional additional message
 */
export class NotFoundError extends HttpError {
  constructor(messageOpt?: string) {
    super('Not found', 404, 'EG-101', messageOpt);
  }
}

/**
 * Missing ID in path error
 *
 * @param field
 * @param messageOpt - optional additional message
 */
export class RequiredIdNotFoundError extends HttpError {
  constructor(field: string = 'id', messageOpt?: string) {
    super(`Required ${field} is missing`, 400, 'EG-102', messageOpt);
  }
}

/**
 * Invalid body parameters request
 *
 * @param messageOpt - optional additional message
 */
export class InvalidRequestError extends HttpError {
  constructor(messageOpt?: string) {
    super('Invalid request', 400, 'EG-102', messageOpt);
  }
}

// User Access

/**
 * User name does not have the required access for the endpoint
 *
 * @param messageOpt - optional additional message
 */
export class UnauthorizedAccessError extends HttpError {
  constructor(messageOpt?: string) {
    super('Unauthorized access', 403, 'EG-103', messageOpt);
  }
}

/**
 * Laboratory is not permitted to use this workflow (allowlist).
 */
export class WorkflowAccessDeniedError extends HttpError {
  constructor(messageOpt?: string) {
    super('Workflow access denied', 403, 'EG-104', messageOpt);
  }
}

/**
 * The users organization access in Authorizer is out of date
 *
 * @param message - optional additional message
 */
export class ExpiredOrganizationAccessError extends HttpError {
  constructor(messageOpt?: string) {
    super('Expired organization access', 409, 'EG-110', messageOpt);
  }
}

// Organization Errors

/**
 * Organization already exists
 *
 * @param message - optional additional message
 */
export class OrganizationAlreadyExistsError extends HttpError {
  constructor(messageOpt?: string) {
    super('Organization already exists', 400, 'EG-201', messageOpt);
  }
}

/**
 * Organization failed to delete
 *
 * @param message - optional additional message
 */
export class OrganizationDeleteFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super('Organization deletion failed', 500, 'EG-202', messageOpt);
  }
}

/**
 * Organization not found
 *
 * @param messageOpt - optional additional message
 */
export class OrganizationNotFoundError extends HttpError {
  constructor(messageOpt?: string) {
    super('Organization Not Found', 404, 'EG-203', messageOpt);
  }
}

/**
 * Organization name is already taken by another resource
 *
 * @param messageOpt - optional additional message
 */
export class OrganizationNameTakenError extends HttpError {
  constructor(messageOpt?: string) {
    super('Organization name already taken', 409, 'EG-204', messageOpt);
  }
}

// Organization Users

/**
 * Organization User already exists
 *
 * @param messageOpt - optional additional message
 */
export class OrganizationUserAlreadyExistsError extends HttpError {
  constructor(messageOpt?: string) {
    super('Organization User already exists', 400, 'EG-211', messageOpt);
  }
}

/**
 * Organization User failed to delete
 *
 * @param messageOpt - optional additional message
 */
export class OrganizationUserDeleteFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super('Removing user from organization failed', 500, 'EG-212', messageOpt);
  }
}

/**
 * Organization User not found
 *
 * @param organizationId
 * @param userId
 * @param messageOpt - optional additional message
 */
export class OrganizationUserNotFoundError extends HttpError {
  constructor(organizationId: string, userId: string, messageOpt?: string) {
    super(`User '${userId}' for organization '${organizationId}' could not be found`, 404, 'EG-213', messageOpt);
  }
}

/**
 * Organization has no users
 *
 * @param messageOpt - optional additional message
 */
export class NoUsersFoundError extends HttpError {
  constructor(messageOpt?: string) {
    super('Unable to find Users for Organization', 404, 'EG-214', messageOpt);
  }
}

/**
 * Organization User status can not reverted to Invited
 *
 * @param messageOpt - optional additional message
 */
export class OrganizationUserStatusError extends HttpError {
  constructor(status: string, messageOpt?: string) {
    super(`User Organization Status already '${status}', cannot update Status to 'Invited'`, 409, 'EG-215', messageOpt);
  }
}

// Laboratory Errors

/**
 * Laboratory already exists
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryAlreadyExistsError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory already exists', 400, 'EG-301', messageOpt);
  }
}

/**
 * Laboratory failed to delete
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryDeleteFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory deletion failed', 500, 'EG-302', messageOpt);
  }
}

/**
 * Laboratory not found
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryNotFoundError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory not found', 404, 'EG-303', messageOpt);
  }
}

/**
 * Laboratory name is already taken by another resource
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryNameTakenError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory name already taken', 409, 'EG-304', messageOpt);
  }
}

/**
 * Organization has no laboratories
 *
 * @param messageOpt - optional additional message
 */
export class NoLabratoriesFoundError extends HttpError {
  constructor(messageOpt?: string) {
    super('Unable to find Laboratories for Organization', 404, 'EG-305', messageOpt);
  }
}

/**
 * Laboratory WorkspaceId Unavailable
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryWorkspaceIdUnavailableError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory WorkspaceId unavailable', 400, 'EG-306', messageOpt);
  }
}

/**
 * Laboratory Access Token Unavailable
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryAccessTokenUnavailableError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory Access Token unavailable', 400, 'EG-307', messageOpt);
  }
}

/**
 * Laboratory Seqera Credentials Incorrect
 *
 * @param messageOpt - optional additional message
 */
export class LaboratorySeqeraCredentialsIncorrectError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory Seqera BaseApiUrl, WorkspaceId, or AccessToken are incorrect', 400, 'EG-308', messageOpt);
  }
}

/**
 * Laboratory LLM provider / model / API key failed live validation
 *
 * Is a pre-configured error with:
 * - StatusCode: 400
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryLlmConfigurationInvalidError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory AI failure analysis configuration is invalid', 400, 'EG-337', messageOpt);
  }
}

/**
 * AI failure analysis is disabled for this laboratory (FailureAnalysisEnabled === false)
 *
 * Is a pre-configured error with:
 * - StatusCode: 400
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryFailureAnalysisDisabledError extends HttpError {
  constructor(messageOpt?: string) {
    super('AI failure analysis is disabled for this laboratory', 400, 'EG-338', messageOpt);
  }
}

/**
 * The run's estimated cost is above the laboratory's cost block amount
 *
 * @param estimateUsd
 * @param blockAboveUsd
 */
export class RunCostLimitExceededError extends HttpError {
  constructor(estimateUsd: number, blockAboveUsd: number, amountSource?: 'workflow') {
    const owner = amountSource === 'workflow' ? "this workflow's" : "this laboratory's";
    super(
      `Estimated run cost of $${estimateUsd.toFixed(2)} is above ${owner} block amount of $${blockAboveUsd.toFixed(2)}. Split the samples into smaller runs, or ask an organization admin to change the limit.`,
      400,
      'EG-339',
    );
  }
}

/**
 * The run's sample count is above the laboratory's sample block amount
 *
 * @param sampleCount
 * @param blockAbove
 */
export class RunSampleLimitExceededError extends HttpError {
  constructor(sampleCount: number, blockAbove: number) {
    super(
      `This run has ${sampleCount} samples, above this laboratory's limit of ${blockAbove}. Split the samples into smaller runs, or ask an organization admin to change the limit.`,
      400,
      'EG-340',
    );
  }
}

/**
 * The run's samples could not be counted while a sample limit, or a cost limit, applies to it
 *
 * @param limit - the limit that needed the count: the laboratory's sample limit, or a cost limit
 */
export class RunSamplesNotCountedError extends HttpError {
  constructor(limit: 'samples' | 'cost' = 'samples') {
    super(
      limit === 'cost'
        ? 'The samples in this run could not be counted, so its cost could not be checked against its cost limit. Check the sample sheet and try again.'
        : 'The samples in this run could not be counted, and this laboratory has a sample limit. Check the sample sheet and try again.',
      400,
      'EG-341',
    );
  }
}

/**
 * The run cost estimate failed while a cost limit applies to the run
 *
 * @param messageOpt - optional additional message
 */
export class RunCostEstimateFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super(
      'The run cost estimate failed, and a cost limit applies to this run, so the run was not started. Try again shortly.',
      500,
      'EG-342',
      messageOpt,
    );
  }
}

/**
 * Laboratory HealthOmics VPC Configuration not found
 *
 * @param configurationName
 * @param messageOpt - optional additional message
 */
export class LaboratoryHealthOmicsConfigurationNotFoundError extends HttpError {
  constructor(configurationName: string, messageOpt?: string) {
    super(`AWS HealthOmics Configuration '${configurationName}' could not be found`, 404, 'EG-309', messageOpt);
  }
}

/**
 * Laboratory HealthOmics VPC Configuration exists but is not ACTIVE
 *
 * @param configurationName
 * @param status
 * @param messageOpt - optional additional message
 */
export class LaboratoryHealthOmicsConfigurationNotActiveError extends HttpError {
  constructor(configurationName: string, status: string, messageOpt?: string) {
    super(
      `AWS HealthOmics Configuration '${configurationName}' is not ACTIVE (status: ${status})`,
      400,
      'EG-310',
      messageOpt,
    );
  }
}

/**
 * Laboratory User already exists
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryUserAlreadyExistsError extends HttpError {
  constructor(message?: string) {
    super(message ? `Laboratory User already exists: ${message}` : 'Laboratory User already exists', 400, 'EG-311');
  }
}

/**
 * Laboratory User failed to delete
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryUserDeleteFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super('Removing user from laboratory failed', 500, 'EG-312', messageOpt);
  }
}

/**
 * Laboratory User not found
 *
 * @param laboratoryId
 * @param userId
 * @param messageOpt - optional additional message
 */
export class LaboratoryUserNotFoundError extends HttpError {
  constructor(laboratoryId: string, userId: string, messageOpt?: string) {
    super(`User '${userId}' for laboratory '${laboratoryId}' could not be found`, 404, 'EG-313', messageOpt);
  }
}

/**
 * Laboratory Run failed to delete
 *
 * @param messageOpt - optional additional message
 */
export class LaboratoryRunDeleteFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super('Removing run from laboratory failed', 500, 'EG-322', messageOpt);
  }
}

/**
 * Laboratory Run not found
 *
 * @param runId
 * @param laboratoryId - optional additional message
 * @param messageOpt - optional additional message
 */
export class LaboratoryRunNotFoundError extends HttpError {
  constructor(runId: string, laboratoryId: string = 'unknown', messageOpt?: string) {
    super(`Run '${runId}' for laboratory '${laboratoryId}' could not be found`, 404, 'EG-323', messageOpt);
  }
}

/**
 * Laboratory Run already exists with this RunId, for a different user than the requester.
 * A same-user collision is treated as an idempotent retry (see LaboratoryRunService.addOrGetExisting)
 * and never reaches this error.
 */
export class LaboratoryRunAlreadyExistsError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory run already exists', 400, 'EG-336', messageOpt);
  }
}

/**
 * Sequence set not found
 *
 * @param sequenceSetId
 * @param messageOpt - optional additional message
 * @deprecated Use {@link SampleNotFoundError}
 */
export class SequenceSetNotFoundError extends HttpError {
  constructor(sequenceSetId: string, messageOpt?: string) {
    super(`Sequence set '${sequenceSetId}' could not be found`, 404, 'EG-324', messageOpt);
  }
}

/**
 * Sample not found
 *
 * @param sampleId
 * @param messageOpt - optional additional message
 */
export class SampleNotFoundError extends HttpError {
  constructor(sampleId: string, messageOpt?: string) {
    super(`Sample '${sampleId}' could not be found`, 404, 'EG-328', messageOpt);
  }
}

/**
 * Data collection not found
 *
 * @param collectionId
 * @param messageOpt - optional additional message
 * @deprecated Use {@link SequenceCollectionNotFoundError}
 */
export class DataCollectionNotFoundError extends HttpError {
  constructor(collectionId: string, messageOpt?: string) {
    super(`Data collection '${collectionId}' could not be found`, 404, 'EG-325', messageOpt);
  }
}

/**
 * Sequence collection not found
 *
 * @param collectionId
 * @param messageOpt - optional additional message
 */
export class SequenceCollectionNotFoundError extends HttpError {
  constructor(collectionId: string, messageOpt?: string) {
    super(`Sequence collection '${collectionId}' could not be found`, 404, 'EG-329', messageOpt);
  }
}

/**
 * Batch tag not found
 */
export class BatchTagNotFoundError extends HttpError {
  constructor(batchTagId: string, messageOpt?: string) {
    super(`Unknown batch: ${batchTagId}`, 404, 'EG-330', messageOpt);
  }
}

/**
 * Tag is not a batch tag
 */
export class NotABatchTagError extends HttpError {
  constructor(messageOpt?: string) {
    super('Tag is not a batch', 400, 'EG-331', messageOpt);
  }
}

/**
 * Tag name already exists
 */
export class TagNameAlreadyExistsError extends HttpError {
  constructor(messageOpt?: string) {
    super('A tag with this name already exists', 409, 'EG-332', messageOpt);
  }
}

/**
 * Workflow run preset not found
 *
 * @param presetId
 * @param messageOpt - optional additional message
 */
export class WorkflowRunPresetNotFoundError extends HttpError {
  constructor(presetId: string, messageOpt?: string) {
    super(`Workflow run preset '${presetId}' could not be found`, 404, 'EG-333', messageOpt);
  }
}

/**
 * Owner already holds the maximum number of presets for this workflow
 *
 * @param limit
 * @param messageOpt - optional additional message
 */
export class WorkflowRunPresetLimitReachedError extends HttpError {
  constructor(limit: number, messageOpt?: string) {
    super(`Only ${limit} presets can be saved per workflow`, 409, 'EG-334', messageOpt);
  }
}

/**
 * A preset with the same name already exists for this owner and workflow
 */
export class WorkflowRunPresetNameTakenError extends HttpError {
  constructor(messageOpt?: string) {
    super('A preset with this name already exists', 409, 'EG-335', messageOpt);
  }
}

/**
 * S3 bucket does not match laboratory configuration
 */
export class S3BucketMismatchError extends HttpError {
  constructor(messageOpt?: string) {
    super('S3 bucket does not match laboratory configuration', 400, 'EG-326', messageOpt);
  }
}

/**
 * Laboratory is not permitted to use this S3 bucket (allowlist).
 */
export class S3BucketAccessDeniedError extends HttpError {
  constructor(messageOpt?: string) {
    super('S3 bucket access denied', 403, 'EG-333', messageOpt);
  }
}

/**
 * S3 key is outside the laboratory prefix
 */
export class S3KeyOutOfPrefixError extends HttpError {
  constructor(messageOpt?: string) {
    super('S3 key is outside the laboratory prefix', 400, 'EG-327', messageOpt);
  }
}

/**
 * A shared run's result files could not be listed or read from storage (not a missing or denied file).
 */
export class SharedResultReadError extends HttpError {
  constructor(messageOpt?: string) {
    super('Shared run results could not be read', 502, 'EG-343', messageOpt);
  }
}

/**
 * Laboratory Bucket not found
 *
 * @param laboratoryId
 * @param message - optional additional message
 */
export class LaboratoryBucketNotFoundError extends HttpError {
  constructor(laboratoryId: string, message?: string) {
    super(
      message
        ? `Laboratory '${laboratoryId}' S3 Bucket could not be found: ${message}`
        : `Laboratory '${laboratoryId}' S3 Bucket could not be found`,
      404,
      'EG-314',
    );
  }
}

/**
 * Laboratory does not have access to AWS Health Omics
 *
 * @param messageOpt - optional additional message
 */
export class MissingAWSHealthOmicsAccessError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory does not have AWS HealthOmics enabled', 403, 'EG-315', messageOpt);
  }
}

/**
 * Laboratory does not have access to NextFlow Tower / Seqera Cloud
 *
 * @param messageOpt - optional additional message
 */
export class MissingNextFlowTowerAccessError extends HttpError {
  constructor(messageOpt?: string) {
    super('Laboratory does not have Seqera Cloud / NextFlow Tower enabled', 403, 'EG-316', messageOpt);
  }
}

// User Errors

/**
 * User already exists
 *
 * @param messageOpt - optional additional message
 */
export class UserAlreadyExistsError extends HttpError {
  constructor(messageOpt?: string) {
    super('User already exists', 400, 'EG-401', messageOpt);
  }
}

/**
 * User failed to delete
 *
 * @param messageOpt - optional additional message
 */
export class UserDeleteFailedError extends HttpError {
  constructor(messageOpt?: string) {
    super('User deletion failed', 500, 'EG-402', messageOpt);
  }
}

/**
 * User not found
 *
 * @param messageOpt - optional additional message
 */
export class UserNotFoundError extends HttpError {
  constructor(messageOpt?: string) {
    super('User not found', 404, 'EG-403', messageOpt);
  }
}

/**
 * User name is already taken by another resource
 *
 * @param messageOpt - optional additional message
 */
export class UserNameTakenError extends HttpError {
  constructor(messageOpt?: string) {
    super('User name already taken', 409, 'EG-404', messageOpt);
  }
}

/**
 * User missing organization access
 *
 * @param messageOpt - optional additional message
 */
export class UserNotInOrganizationError extends HttpError {
  constructor(messageOpt?: string) {
    super('User not permitted access without first granted access to the Organization', 409, 'EG-405', messageOpt);
  }
}

// AWS Omics errors

/**
 * Omics Workflow not found
 *
 * @param workflowId
 * @param messageOpt - optional additional message
 */
export class OmicsWorkflowNotFoundError extends HttpError {
  constructor(workflowId: string, messageOpt?: string) {
    super(`Workflow '${workflowId}' could not be found`, 404, 'EG-503', messageOpt);
  }
}

// Seqera Cloud errors

/**
 * Seqera Cloud API error
 */
export class SeqeraApiError extends HttpError {
  constructor(messageOpt?: string) {
    super('Seqera Cloud API error', 400, 'EG-600', messageOpt);
  }
}
