import { Duration, NestedStack } from 'aws-cdk-lib';
import { Schedule, Rule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource, SqsDlq, SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import { DOMAIN_STACK_FOLDERS } from './domain-stack-folders';
import { IamConstruct, IamConstructProps } from '../constructs/iam-construct';
import { LambdaConstruct } from '../constructs/lambda-construct';
import { OrgEmailAssetsBucketConstruct } from '../constructs/org-email-assets-bucket-construct';
import { SesConstruct } from '../constructs/ses-construct';
import { QueueDetails, Queues, SqsConstruct } from '../constructs/sqs-construct';
import { EasyGenomicsNestedStackProps } from '../types/back-end-stack';
import { runCostCaptureQueueArn, runCostCaptureQueueUrl } from '../utils/run-cost-capture-queue';

/**
 * Easy Genomics nested stack: lambdas, SQS, SES, IAM.
 *
 * NOTE: This stack does NOT own the easy-genomics DynamoDB tables. Tables are
 * created by the parent `EasyGenomicsApiStack` and injected here via
 * `props.dynamoDBTables` so that:
 *   1. `cdk import` (which only walks a single template per invocation) can
 *      adopt the tables during the documented split-stack migration. See
 *      `docs/operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md`.
 *   2. The same `Map<string, Table>` reference is shared in-process with
 *      `DataProvisioningNestedStack` without needing CloudFormation exports.
 *
 * IAM policy statements in this nested stack reference table ARNs by string
 * template (built from `props.namePrefix`), so they continue to work
 * regardless of which stack physically owns the table resources.
 *
 * Async work is published directly to FIFO SQS queues (no SNS hop). Each
 * former SNS→SQS pair was 1:1 with no fan-out, so collapsing them saves
 * Topic + TopicPolicy + Subscription resources per queue.
 */
export class EasyGenomicsNestedStack extends NestedStack {
  readonly props: EasyGenomicsNestedStackProps;

  iam: IamConstruct;
  lambda: LambdaConstruct;
  orgEmailAssetsBucket: OrgEmailAssetsBucketConstruct;
  ses: SesConstruct;
  sqs: SqsConstruct;
  /**
   * DLQ for the laboratory-run DynamoDB Stream subscriber. Held as a class field so
   * `setupIamPolicies` can grant `sqs:SendMessage` on it; the queue itself is wired into the
   * Lambda's event source via `lambdaFunctionsResources` below.
   */
  laboratoryRunStreamDlq!: Queue;
  /** DLQ for the run-completion notification sender queue. See constructor for wiring detail. */
  notificationDlq!: Queue;
  /** DLQ for the AI failure-classification consumer. See constructor for wiring detail. */
  classificationDlq!: Queue;
  /** DLQ for run-export copies/zips that time out or crash the worker. */
  runExportDlq!: Queue;
  /** DLQ for key-output copies to an external bucket that time out or keep failing. */
  keyOutputDeliveryDlq!: Queue;
  /**
   * Shared DLQ for lab-storage remove/protect workers. Without it a failing message retries for
   * the full retention window on a lab-scoped FIFO group and blocks every later mutation for that lab.
   */
  laboratoryStorageDlq!: Queue;
  /** DLQ for run status updates that keep failing. */
  laboratoryRunUpdateDlq!: Queue;

  constructor(scope: Construct, id: string, props: EasyGenomicsNestedStackProps) {
    super(scope, id);
    this.props = props;

    // Dead-letter queue for the run-completion notification sender. A message that fails to
    // send (systemic SES failure, not a single bad address — those are caught inside the
    // sender) lands here after 3 attempts for manual inspection instead of blocking the queue.
    this.notificationDlq = new Queue(this, `${this.props.namePrefix}-laboratory-run-notification-dlq`, {
      queueName: `${this.props.namePrefix}-laboratory-run-notification-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // Dead-letter queue for the AI failure-classification consumer. Without it a record
    // that keeps failing is retried until it expires and then vanishes, leaving the run
    // stuck at `AnalysisStatus: Queued` with no trace of why.
    this.classificationDlq = new Queue(this, `${this.props.namePrefix}-laboratory-run-failure-classification-dlq`, {
      queueName: `${this.props.namePrefix}-laboratory-run-failure-classification-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // Without a DLQ a timed-out copy is retried for the 1-day retention and, with a
    // lab-scoped FIFO group, blocks every other export in that laboratory.
    this.runExportDlq = new Queue(this, `${this.props.namePrefix}-run-export-dlq`, {
      queueName: `${this.props.namePrefix}-run-export-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // A failing copy must not sit on the lab's FIFO group and block later deliveries.
    this.keyOutputDeliveryDlq = new Queue(this, `${this.props.namePrefix}-key-output-delivery-dlq`, {
      queueName: `${this.props.namePrefix}-key-output-delivery-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    this.laboratoryStorageDlq = new Queue(this, `${this.props.namePrefix}-laboratory-storage-dlq`, {
      queueName: `${this.props.namePrefix}-laboratory-storage-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // A run whose status can never be read (deleted on the platform, revoked token) is retried
    // three times and then parked here, instead of being retried until it expires.
    this.laboratoryRunUpdateDlq = new Queue(this, `${this.props.namePrefix}-laboratory-run-update-dlq`, {
      queueName: `${this.props.namePrefix}-laboratory-run-update-dlq.fifo`,
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    this.sqs = new SqsConstruct(this, `${this.props.constructNamespace}-sqs`, {
      namePrefix: this.props.namePrefix,
      envType: this.props.envType,
      queues: <Queues>{
        ['organization-management-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
        },
        ['laboratory-management-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
        },
        ['user-management-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
        },
        ['laboratory-run-update-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
          deadLetterQueue: { queue: this.laboratoryRunUpdateDlq, maxReceiveCount: 3 },
        },
        // Failure classification consumer. Visibility timeout is generous (5 min) to
        // accommodate Bedrock invocation latency and occasional throttling without
        // double-processing the same record.
        ['laboratory-run-failure-classification-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(5),
          enforceSSL: true,
          deadLetterQueue: { queue: this.classificationDlq, maxReceiveCount: 3 },
        },
        ['laboratory-run-notification-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(5),
          enforceSSL: true,
          deadLetterQueue: { queue: this.notificationDlq, maxReceiveCount: 3 },
        },
        ['user-invite-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
        },
        ['folder-download-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
        },
        ['laboratory-storage-removal-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
          deadLetterQueue: { queue: this.laboratoryStorageDlq, maxReceiveCount: 3 },
        },
        ['laboratory-storage-protection-queue']: <QueueDetails>{
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
          deadLetterQueue: { queue: this.laboratoryStorageDlq, maxReceiveCount: 3 },
        },
        ['run-export-queue']: <QueueDetails>{
          // ~11 nested-stack resources (queue + DLQ + 4 Functions/Roles + event source).
          // Log retention stays in the sibling stack. Runtime prefix/grant checks
          // bound writes; IAM stays bucket-wildcard because destinations are lab-granted.
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
          deadLetterQueue: { queue: this.runExportDlq, maxReceiveCount: 3 },
        },
        ['key-output-delivery-queue']: <QueueDetails>{
          // Destinations are an external s3:// URI. Same-account writes succeed on the
          // role's identity policy alone; another account's bucket must grant this role.
          // Runtime checks reject platform buckets, laboratory data prefixes, and the
          // run's own output bucket. s3:CopyObject is not an IAM action.
          fifo: true,
          retentionPeriod: Duration.days(1),
          visibilityTimeout: Duration.minutes(15),
          enforceSSL: true,
          deadLetterQueue: { queue: this.keyOutputDeliveryDlq, maxReceiveCount: 3 },
        },
      },
    });

    this.iam = new IamConstruct(this, `${this.props.constructNamespace}-iam`, {
      ...(<IamConstructProps>props), // Typecast to IamConstructProps
    });

    // DynamoDB tables are created by the parent `EasyGenomicsApiStack` and
    // injected via `props.dynamoDBTables`. See class JSDoc for the rationale
    // (this layout is required for `cdk import` to be able to adopt the
    // tables during the documented split-stack migration).

    // Dedicated dead-letter queue for the laboratory-run DynamoDB Stream subscriber. The stream
    // subscriber drives bookkeeping for the TTL -> S3 deletion cascade; poison records here
    // can't be retried from the stream itself (stream records age out), so we route failures
    // here for manual inspection rather than blocking the stream.
    this.laboratoryRunStreamDlq = new Queue(this, `${this.props.namePrefix}-laboratory-run-stream-dlq`, {
      queueName: `${this.props.namePrefix}-laboratory-run-stream-dlq`,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    const laboratoryRunTable = this.props.dynamoDBTables.get(`${this.props.namePrefix}-laboratory-run-table`);
    if (!laboratoryRunTable) {
      throw new Error(
        `EasyGenomicsNestedStack: missing required injected table "${this.props.namePrefix}-laboratory-run-table".`,
      );
    }

    // Constructed ahead of `setupIamPolicies()` (rather than alongside `this.ses` below) because
    // that method's IAM policy statement reads `this.orgEmailAssetsBucket.bucket.bucketArn`.
    // S3 bucket names are global across every AWS account, so the account ID keeps two deployments
    // that share a namePrefix (same envType and envName) from claiming the same name.
    const orgEmailAssetsBucketName = `${this.props.env.account!}-${this.props.namePrefix}-org-email-assets-bucket`;
    if (orgEmailAssetsBucketName.length > 63) {
      throw new Error(`S3 Bucket Name: "${orgEmailAssetsBucketName}" is too long`);
    }
    this.orgEmailAssetsBucket = new OrgEmailAssetsBucketConstruct(
      this,
      `${this.props.constructNamespace}-org-email-assets`,
      {
        bucketName: orgEmailAssetsBucketName,
        envType: this.props.envType,
        appDomainName: this.props.appDomainName,
      },
    );

    this.setupIamPolicies();

    this.lambda = new LambdaConstruct(this, `${this.props.constructNamespace}`, {
      ...this.props,
      iamPolicyStatements: this.iam.policyStatements, // Pass declared Easy Genomics IAM policies for attaching to respective Lambda function
      lambdaFunctionsDir: 'src/app/controllers/easy-genomics',
      excludeDirs: DOMAIN_STACK_FOLDERS,
      lambdaFunctionsNamespace: `${this.props.constructNamespace}`,
      lambdaFunctionsResources: {
        // Used for setting specific resources for a given Lambda function (e.g. environment settings, trigger events)
        '/easy-genomics/list-api-docs': {
          // Ship swagger-ui-dist in this Lambda so its CSS/JS are served from our own
          // origin (no external CDN). Scoped here so only the docs handler carries it.
          nodeModules: ['swagger-ui-dist'],
        },
        '/easy-genomics/user/create-user-invitation-request': {
          environment: {
            COGNITO_USER_POOL_CLIENT_ID: this.props.userPoolClient?.userPoolClientId!,
            COGNITO_USER_POOL_ID: this.props.userPool?.userPoolId!,
            JWT_SECRET_KEY: this.props.jwtSecretKey,
          },
        },
        '/easy-genomics/user/create-bulk-user-invitation-requests': {
          environment: {
            SQS_USER_INVITE_QUEUE_URL: this.sqs.sqsQueues.get('user-invite-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/user/add-bulk-laboratory-users': {
          timeoutSeconds: 60,
        },
        '/easy-genomics/user/process-create-user-invites': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('user-invite-queue')!, { batchSize: 10 })],
          environment: {
            COGNITO_USER_POOL_CLIENT_ID: this.props.userPoolClient?.userPoolClientId!,
            COGNITO_USER_POOL_ID: this.props.userPool?.userPoolId!,
            JWT_SECRET_KEY: this.props.jwtSecretKey,
          },
        },
        '/easy-genomics/user/confirm-user-invitation-request': {
          environment: {
            COGNITO_KMS_KEY_ID: this.props.cognitoIdpKmsKey?.keyId!,
            COGNITO_KMS_KEY_ARN: this.props.cognitoIdpKmsKey?.keyArn!,
            COGNITO_USER_POOL_CLIENT_ID: this.props.userPoolClient?.userPoolClientId!,
            COGNITO_USER_POOL_ID: this.props.userPool?.userPoolId!,
            JWT_SECRET_KEY: this.props.jwtSecretKey,
          },
        },
        '/easy-genomics/user/create-user-forgot-password-request': {
          environment: {
            COGNITO_USER_POOL_CLIENT_ID: this.props.userPoolClient?.userPoolClientId!,
            COGNITO_USER_POOL_ID: this.props.userPool?.userPoolId!,
          },
        },
        '/easy-genomics/user/confirm-user-forgot-password-request': {
          environment: {
            COGNITO_KMS_KEY_ID: this.props.cognitoIdpKmsKey?.keyId!,
            COGNITO_KMS_KEY_ARN: this.props.cognitoIdpKmsKey?.keyArn!,
            COGNITO_USER_POOL_CLIENT_ID: this.props.userPoolClient?.userPoolClientId!,
            COGNITO_USER_POOL_ID: this.props.userPool?.userPoolId!,
            JWT_SECRET_KEY: this.props.jwtSecretKey,
          },
        },
        '/easy-genomics/user/delete-user-request': {
          environment: {
            COGNITO_USER_POOL_CLIENT_ID: this.props.userPoolClient?.userPoolClientId!,
            COGNITO_USER_POOL_ID: this.props.userPool?.userPoolId!,
            JWT_SECRET_KEY: this.props.jwtSecretKey,
            SQS_USER_DELETION_QUEUE_URL: this.sqs.sqsQueues.get('user-management-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/user/process-delete-user': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('user-management-queue')!, { batchSize: 1 })],
        },
        '/easy-genomics/organization/create-organization': {
          environment: {
            SEQERA_API_BASE_URL: this.props.seqeraApiBaseUrl,
          },
        },
        '/easy-genomics/organization/update-organization': {
          environment: {
            SEQERA_API_BASE_URL: this.props.seqeraApiBaseUrl,
          },
        },
        '/easy-genomics/organization/create-organization-logo-upload-request': {
          environment: {
            ORG_EMAIL_ASSETS_BUCKET_NAME: this.orgEmailAssetsBucket.bucket.bucketName,
          },
        },
        '/easy-genomics/organization/delete-organization': {
          environment: {
            SQS_ORGANIZATION_DELETION_QUEUE_URL:
              this.sqs.sqsQueues.get('organization-management-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/organization/process-delete-organization': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('organization-management-queue')!, { batchSize: 1 })],
        },
        '/easy-genomics/laboratory/create-laboratory': {
          environment: {
            SEQERA_API_BASE_URL: this.props.seqeraApiBaseUrl,
          },
          nodeModules: ['@aws-sdk/client-omics'],
        },
        '/easy-genomics/laboratory/update-laboratory': {
          environment: {
            SEQERA_API_BASE_URL: this.props.seqeraApiBaseUrl,
          },
          nodeModules: ['@aws-sdk/client-omics'],
        },
        '/easy-genomics/laboratory/delete-laboratory': {
          environment: {
            SQS_LABORATORY_DELETION_QUEUE_URL: this.sqs.sqsQueues.get('laboratory-management-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/process-delete-laboratory': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('laboratory-management-queue')!, { batchSize: 1 })],
        },
        '/easy-genomics/laboratory/run/create-laboratory-run': {
          environment: {
            SQS_LABORATORY_RUN_UPDATE_QUEUE_URL: this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/run/update-laboratory-run': {
          environment: {
            SQS_LABORATORY_RUN_UPDATE_QUEUE_URL: this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/run/process-update-laboratory-run': {
          events: [
            new SqsEventSource(this.sqs.sqsQueues.get('laboratory-run-update-queue')!, {
              batchSize: 5,
              reportBatchItemFailures: true,
            }),
          ],
          environment: {
            SEQERA_API_BASE_URL: this.props.seqeraApiBaseUrl,
            SQS_LABORATORY_RUN_FAILURE_CLASSIFICATION_QUEUE_URL:
              this.sqs.sqsQueues.get('laboratory-run-failure-classification-queue')?.queueUrl || '',
            SQS_LABORATORY_RUN_NOTIFICATION_QUEUE_URL:
              this.sqs.sqsQueues.get('laboratory-run-notification-queue')?.queueUrl || '',
            SQS_KEY_OUTPUT_DELIVERY_QUEUE_URL: this.sqs.sqsQueues.get('key-output-delivery-queue')?.queueUrl || '',
            HEALTHOMICS_RATES_REFRESH_ENABLED: String(this.props.healthomicsRatesRefresh?.enabled !== false),
            // Created by the usage nested stack, which this stack is deployed after.
            SQS_RUN_COST_CAPTURE_QUEUE_URL: runCostCaptureQueueUrl(this.runCostCaptureQueueLocation()),
          },
        },
        // Async classifier consumer for FAILED runs. Idempotent (skips runs that already
        // have FailureOwner set). Timeout is sized for Bedrock invocation latency; the
        // batchSize stays at 1 so a single slow LLM call cannot block a batch of records.
        '/easy-genomics/laboratory/run/process-classify-laboratory-run-failure': {
          events: [
            new SqsEventSource(this.sqs.sqsQueues.get('laboratory-run-failure-classification-queue')!, {
              batchSize: 1,
            }),
          ],
          timeoutSeconds: 60,
          memorySizeMb: 512,
          environment: {
            // Per-lab BYOK: provider, model, and API key all live on the Laboratory
            // record / SSM. The only env var we still pass is the Bedrock region
            // fallback, used when a lab picks Bedrock without setting a region.
            BEDROCK_REGION: this.props.env.region ?? '',
          },
        },
        // DynamoDB Stream subscriber on the laboratory-run table. Handles REMOVE events
        // (TTL or manual delete) and updates the data tagging table so the scheduled
        // cleanup Lambda can later GC orphaned S3 files (see plan: "Permanent tag and
        // S3 expiry"). Stream view is OLD_IMAGE (configured on the table).
        '/easy-genomics/laboratory/run/process-laboratory-run-stream': {
          events: [
            new DynamoEventSource(laboratoryRunTable, {
              startingPosition: StartingPosition.TRIM_HORIZON,
              batchSize: 100,
              maxBatchingWindow: Duration.seconds(5),
              retryAttempts: 3,
              bisectBatchOnError: true,
              onFailure: new SqsDlq(this.laboratoryRunStreamDlq),
              reportBatchItemFailures: true,
            }),
          ],
        },
        '/easy-genomics/laboratory/run/request-laboratory-run-status-check': {
          environment: {
            SQS_LABORATORY_RUN_UPDATE_QUEUE_URL: this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/run/request-laboratory-run-failure-analysis': {
          environment: {
            SQS_LABORATORY_RUN_FAILURE_CLASSIFICATION_QUEUE_URL:
              this.sqs.sqsQueues.get('laboratory-run-failure-classification-queue')?.queueUrl || '',
          },
        },
        // Scheduled poller (every 2 minutes, matching the front-end's own poll cadence) that
        // finds every non-terminal run and re-enqueues a status check, so terminal
        // transitions are detected without an open browser. See process-poll-active-runs.lambda.ts.
        '/easy-genomics/laboratory/run/process-poll-active-runs': {
          environment: {
            SQS_LABORATORY_RUN_UPDATE_QUEUE_URL: this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueUrl || '',
          },
          callbacks: [
            (lambdaFunction) => {
              new Rule(this, `${this.props.namePrefix}-poll-active-runs-schedule`, {
                ruleName: `${this.props.namePrefix}-poll-active-runs-schedule`,
                schedule: Schedule.rate(Duration.minutes(2)),
                description: 'Finds non-terminal runs and re-enqueues status checks for the notification pipeline.',
                targets: [new LambdaFunction(lambdaFunction)],
              });
            },
          ],
        },
        // SQS consumer for the run-completion notification queue. See
        // process-notify-laboratory-run-completion.lambda.ts and NotificationService.
        '/easy-genomics/laboratory/run/process-notify-laboratory-run-completion': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('laboratory-run-notification-queue')!, { batchSize: 5 })],
        },
        '/easy-genomics/organization/workflow-access/list-workflow-catalog': {
          environment: {
            SEQERA_API_BASE_URL: this.props.seqeraApiBaseUrl,
          },
          timeoutSeconds: 60,
          memorySizeMb: 1024,
        },
        '/easy-genomics/file/request-folder-download-job': {
          environment: {
            SQS_FOLDER_DOWNLOAD_QUEUE_URL: this.sqs.sqsQueues.get('folder-download-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/file/process-folder-download-job': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('folder-download-queue')!, { batchSize: 1 })],
          timeoutSeconds: 900,
          memorySizeMb: 3008,
        },
        '/easy-genomics/laboratory/storage/remove-laboratory-storage-items': {
          environment: {
            SQS_LABORATORY_STORAGE_REMOVAL_QUEUE_URL:
              this.sqs.sqsQueues.get('laboratory-storage-removal-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/storage/process-remove-laboratory-storage-items': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('laboratory-storage-removal-queue')!, { batchSize: 1 })],
          timeoutSeconds: 900,
        },
        '/easy-genomics/laboratory/storage/edit-laboratory-storage-protection': {
          environment: {
            SQS_LABORATORY_STORAGE_PROTECTION_QUEUE_URL:
              this.sqs.sqsQueues.get('laboratory-storage-protection-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/storage/process-edit-laboratory-storage-protection': {
          events: [
            new SqsEventSource(this.sqs.sqsQueues.get('laboratory-storage-protection-queue')!, { batchSize: 1 }),
          ],
          timeoutSeconds: 900,
        },
        '/easy-genomics/laboratory/run/request-run-export-job': {
          environment: {
            SQS_RUN_EXPORT_QUEUE_URL: this.sqs.sqsQueues.get('run-export-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/laboratory/run/process-run-export-job': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('run-export-queue')!, { batchSize: 1 })],
          timeoutSeconds: 900,
          memorySizeMb: 3008,
        },
        '/easy-genomics/workflow-key-outputs/request-run-key-output-delivery': {
          environment: {
            SQS_KEY_OUTPUT_DELIVERY_QUEUE_URL: this.sqs.sqsQueues.get('key-output-delivery-queue')?.queueUrl || '',
          },
        },
        '/easy-genomics/workflow-key-outputs/process-deliver-workflow-key-outputs': {
          events: [new SqsEventSource(this.sqs.sqsQueues.get('key-output-delivery-queue')!, { batchSize: 1 })],
          timeoutSeconds: 900,
          memorySizeMb: 3008,
        },
        // Scheduled (daily) S3 deletion sweep that completes the run-retention cascade. Walks
        // every lab's FILE# rows, deletes the underlying S3 object + tagging-table rows for
        // files whose last referencing run has TTL'd out, and skips anything tagged Permanent.
        // Then reconciles the bucket against surviving runs to pick up outputs orphaned by runs
        // that expired before this cascade existed, and drains the RUNOUTPUT# rows, deleting each
        // expired run's results/ prefix and generated sample sheet unless a surviving run still
        // publishes into that prefix. A fixed 30-day quiet period keeps the reconciliation away
        // from uploads whose run has not been launched yet.
        // `DRY_RUN=false` enables real deletes (any other value, including unset, stays dry-run).
        // Set to `true` temporarily to audit eligibility without deleting.
        //
        // Both output paths are on: go-forward markers (stream-recorded results/ + sample
        // sheets) and the orphan pass that records leftover folders from runs that expired
        // before this cascade existed. MAX_ORPHAN_FOLDERS_PER_LAB_SWEEP is pinned here rather
        // than left to the code default so the backlog drains at a reviewable rate.
        //
        // Runtime `assertLaboratoryHasS3BucketAccess` / `assertKeyUnderLabPrefix` bound blast radius; IAM
        // still uses `s3://*/*` because lab buckets are provisioned per org at data-setup time.
        '/easy-genomics/data-collections/process-expired-laboratory-data': {
          timeoutSeconds: 900,
          memorySizeMb: 1024,
          environment: {
            DRY_RUN: 'false',
            OUTPUT_DELETION_ENABLED: 'true',
            ORPHAN_RECONCILIATION_ENABLED: 'true',
            MAX_ORPHAN_FOLDERS_PER_LAB_SWEEP: '100',
          },
          callbacks: [
            (lambdaFunction) => {
              new Rule(this, `${this.props.namePrefix}-expired-laboratory-data-schedule`, {
                ruleName: `${this.props.namePrefix}-expired-laboratory-data-schedule`,
                schedule: Schedule.cron({ minute: '0', hour: '4' }),
                description: 'Daily sweep that deletes S3 objects whose last referencing run has expired.',
                targets: [new LambdaFunction(lambdaFunction)],
              });
            },
          ],
        },
        // Daily Cost Explorer sync: batch GetCostAndUsage by TAG:RunId, write BilledCost
        // onto LaboratoryRun. Never call CE from user-facing routes.
        // Gated by cost-explorer.enabled (default false) so accounts without CE
        // do not deploy a failing scheduled Lambda.
        '/easy-genomics/laboratory/run/process-sync-run-costs': this.props.costExplorerEnabled
          ? {
              timeoutSeconds: 900,
              memorySizeMb: 1024,
              callbacks: [
                (lambdaFunction) => {
                  new Rule(this, `${this.props.namePrefix}-run-cost-sync-schedule`, {
                    ruleName: `${this.props.namePrefix}-run-cost-sync-schedule`,
                    schedule: Schedule.cron({ minute: '0', hour: '5' }),
                    description: 'Daily AWS Cost Explorer sync for billed per-run costs.',
                    targets: [new LambdaFunction(lambdaFunction)],
                  });
                },
              ],
            }
          : { skip: true },
      },
      environment: {
        // Defines the common environment settings for all lambda functions
        ACCOUNT_ID: this.props.env.account!,
        REGION: this.props.env.region!,
        DOMAIN_NAME: this.props.appDomainName,
        ENV_TYPE: this.props.envType,
        ENV_NAME: this.props.envName,
        NAME_PREFIX: this.props.namePrefix,
        // Common rather than per-lambda: default-email-branding.ts is reached from several
        // senders, and a missing value there renders a broken image rather than failing loudly.
        ORG_EMAIL_ASSETS_CDN_DOMAIN: this.orgEmailAssetsBucket.distributionDomainName,
      },
    });

    this.ses = new SesConstruct(this, `${this.props.constructNamespace}-ses`, {
      awsAccount: this.props.env.account!,
      awsRegion: this.props.env.region!,
      appDomainName: this.props.appDomainName,
      awsHostedZoneId: this.props.awsHostedZoneId,
      emailSender: `no.reply@${this.props.appDomainName}`,
      envType: this.props.envType,
      envName: this.props.envName,
    });

    // Nag Suppressions
    NagSuppressions.addResourceSuppressions(
      this,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason: 'Need access to all organization and laboratory nf token parameters',
          appliesTo: [
            `Resource::arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
          ], // optional
        },
      ],
      true,
    );
  }

  /**
   * Resources a Lambda needs to invoke a lab's configured Bedrock model.
   *
   * Each lab picks its own model id, so no single ARN can be pinned. Two ARN
   * shapes are required because newer models (Claude 4.x, Nova) are only served
   * through cross-region inference profiles, not by their bare foundation-model
   * id — granting the profile alone still fails, because Bedrock authorises the
   * foundation model in whichever destination region it routes the call to.
   * Foundation-model ARNs have no account part by design.
   */
  private bedrockInvokeModelResources = (): string[] => [
    `arn:aws:bedrock:${this.props.env.region!}:${this.props.env.account!}:inference-profile/*`,
    'arn:aws:bedrock:*::foundation-model/*',
  ];

  // Easy Genomics specific IAM policies
  private runCostCaptureQueueLocation = () => ({
    namePrefix: this.props.namePrefix,
    region: this.props.env.region!,
    account: this.props.env.account!,
  });

  private setupIamPolicies = () => {
    // /easy-genomics/organization/create-organization
    this.iam.addPolicyStatements('/easy-genomics/organization/create-organization', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/read-organization
    this.iam.addPolicyStatements('/easy-genomics/organization/read-organization', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/read-organization-reports
    this.iam.addPolicyStatements('/easy-genomics/organization/read-organization-reports', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/list-organizations
    this.iam.addPolicyStatements('/easy-genomics/organization/list-organizations', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:Scan'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/update-organization
    this.iam.addPolicyStatements('/easy-genomics/organization/update-organization', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/create-organization-logo-upload-request
    this.iam.addPolicyStatements('/easy-genomics/organization/create-organization-logo-upload-request', [
      new PolicyStatement({
        resources: [`${this.orgEmailAssetsBucket.bucket.bucketArn}/*`],
        actions: ['s3:PutObject'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/request-organization-branding-test-email
    this.iam.addPolicyStatements('/easy-genomics/organization/request-organization-branding-test-email', [
      new PolicyStatement({
        resources: [
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/${this.props.appDomainName}`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/*@*`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:template/*`,
        ],
        actions: ['ses:SendTemplatedEmail'],
        effect: Effect.ALLOW,
        conditions: {
          StringEquals: {
            'ses:FromAddress': `no.reply@${this.props.appDomainName}`,
          },
        },
      }),
    ]);
    // /easy-genomics/organization/delete-organization
    this.iam.addPolicyStatements('/easy-genomics/organization/delete-organization', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table/index/*`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('organization-management-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/process-delete-organization
    this.iam.addPolicyStatements('/easy-genomics/organization/process-delete-organization', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/organization/user/add-organization-user
    this.iam.addPolicyStatements('/easy-genomics/organization/user/add-organization-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:PutItem'],
      }),
    ]);
    // /easy-genomics/organization/user/edit-organization-epidemiologist
    this.iam.addPolicyStatements('/easy-genomics/organization/user/edit-organization-epidemiologist', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/user/edit-organization-user
    this.iam.addPolicyStatements('/easy-genomics/organization/user/edit-organization-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/organization/user/list-organization-users
    this.iam.addPolicyStatements('/easy-genomics/organization/user/list-organization-users', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
    ]);
    // /easy-genomics/organization/user/list-organization-users-details
    this.iam.addPolicyStatements('/easy-genomics/organization/user/list-organization-users-details', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:BatchGetItem'],
      }),
    ]);
    // /easy-genomics/organization/user/request-organization-user
    this.iam.addPolicyStatements('/easy-genomics/organization/user/request-organization-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
      }),
    ]);
    // /easy-genomics/organization/user/remove-organization-user
    this.iam.addPolicyStatements('/easy-genomics/organization/user/remove-organization-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/create-laboratory
    this.iam.addPolicyStatements('/easy-genomics/laboratory/create-laboratory', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        // Seed ALLOW row for the lab's configured S3Bucket on create.
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-s3-access-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/github-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-healthomics`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-seqera`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/microreact-access-token`,
        ],
        actions: ['ssm:PutParameter'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`arn:aws:omics:${this.props.env.region!}:${this.props.env.account!}:configuration/*`],
        actions: ['omics:GetConfiguration'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/read-laboratory
    this.iam.addPolicyStatements('/easy-genomics/laboratory/read-laboratory', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/github-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-healthomics`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-seqera`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/microreact-access-token`,
        ],
        actions: ['ssm:GetParameter'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/request-laboratory
    this.iam.addPolicyStatements('/easy-genomics/laboratory/request-laboratory', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/list-laboratories
    this.iam.addPolicyStatements('/easy-genomics/laboratory/list-laboratories', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/update-laboratory
    this.iam.addPolicyStatements('/easy-genomics/laboratory/update-laboratory', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:GetBucketLocation'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/github-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-healthomics`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-seqera`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/microreact-access-token`,
        ],
        actions: ['ssm:GetParameter', 'ssm:PutParameter'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`arn:aws:omics:${this.props.env.region!}:${this.props.env.account!}:configuration/*`],
        actions: ['omics:GetConfiguration'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: this.bedrockInvokeModelResources(),
        actions: ['bedrock:InvokeModel'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/edit-laboratory-epidemiologist-sharing
    this.iam.addPolicyStatements('/easy-genomics/laboratory/edit-laboratory-epidemiologist-sharing', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/run/request-shared-laboratory-run
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-shared-laboratory-run', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-workflow-key-outputs-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/run/list-shared-laboratory-runs
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/list-shared-laboratory-runs', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-workflow-key-outputs-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/run/request-shared-laboratory-run-results
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-shared-laboratory-run-results', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-workflow-key-outputs-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/update-laboratory-retention — retention attrs only (no Seqera/VPC side effects).
    this.iam.addPolicyStatements('/easy-genomics/laboratory/update-laboratory-retention', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/delete-laboratory
    this.iam.addPolicyStatements('/easy-genomics/laboratory/delete-laboratory', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/github-access-token`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-healthomics`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-seqera`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/microreact-access-token`,
        ],
        actions: ['ssm:DeleteParameter'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-management-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/process-delete-laboratory
    this.iam.addPolicyStatements('/easy-genomics/laboratory/process-delete-laboratory', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/user/add-laboratory-user
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/add-laboratory-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/user/add-bulk-laboratory-users
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/add-bulk-laboratory-users', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/user/edit-laboratory-user
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/edit-laboratory-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/user/update-laboratory-user-notification-preference
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/update-laboratory-user-notification-preference', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/user/list-laboratory-users
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/list-laboratory-users', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
    ]);
    // /easy-genomics/laboratory/user/list-laboratory-users-details
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/list-laboratory-users-details', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:BatchGetItem'],
      }),
    ]);
    // /easy-genomics/laboratory/user/remove-laboratory-user
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/remove-laboratory-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/laboratory/user/request-laboratory-user
    this.iam.addPolicyStatements('/easy-genomics/laboratory/user/request-laboratory-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
      }),
    ]);

    // /easy-genomics/user/list-all-users
    this.iam.addPolicyStatements('/easy-genomics/user/list-all-users', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
        ],
        actions: ['dynamodb:Scan'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/list-user-self
    this.iam.addPolicyStatements('/easy-genomics/user/list-user-self', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/update-user-request
    this.iam.addPolicyStatements('/easy-genomics/user/update-user-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:DeleteItem', 'dynamodb:Query', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table/index/*`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/update-user-last-accessed-info
    this.iam.addPolicyStatements('/easy-genomics/user/update-user-last-accessed-info', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/delete-user-request
    this.iam.addPolicyStatements('/easy-genomics/user/delete-user-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table/index/*`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table/index/*`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:cognito-idp:${this.props.env.region!}:${this.props.env.account!}:userpool/${this.props.userPool?.userPoolId}`,
        ],
        actions: ['cognito-idp:AdminDeleteUser'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('user-management-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/user/process-delete-user
    this.iam.addPolicyStatements('/easy-genomics/user/process-delete-user', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/create-laboratory-run
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/create-laboratory-run', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        // UpdateItem: best-effort RunInputProfile / PreRunCostEstimate attach after add().
        actions: ['dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      // Data tagging table: best-effort association of input files with the workflow tag.
      // create-laboratory-run reads/writes TAG/FILE/MAP rows via LaboratoryDataTaggingService.
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-data-tagging-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-data-tagging-table/index/*`,
        ],
        actions: [
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:DeleteItem',
          'dynamodb:Query',
          'dynamodb:BatchGetItem',
        ],
        effect: Effect.ALLOW,
      }),
      // Input profile: HeadObject sizes + sample sheet GetObject for cost estimation.
      // Scoped to the shared lab bucket (same naming as data-provisioning-nested-stack).
      new PolicyStatement({
        resources: [
          `arn:aws:s3:::${this.props.env.account!}-${this.props.namePrefix}-lab-bucket`,
          `arn:aws:s3:::${this.props.env.account!}-${this.props.namePrefix}-lab-bucket/*`,
        ],
        actions: ['s3:GetObject', 's3:HeadObject', 's3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/request-estimate-run-cost (pre-run historical estimate; no CE)
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-estimate-run-cost', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:s3:::${this.props.env.account!}-${this.props.namePrefix}-lab-bucket`,
          `arn:aws:s3:::${this.props.env.account!}-${this.props.namePrefix}-lab-bucket/*`,
        ],
        actions: ['s3:GetObject', 's3:HeadObject', 's3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      // Records a review-step block: the event, and the day's count in the same transaction.
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-run-limit-event-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-usage-daily-total-table`,
        ],
        actions: ['dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/read-laboratory-run
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/read-laboratory-run', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/list-laboratory-runs
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/list-laboratory-runs', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/request-laboratory-run-status-check
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-laboratory-run-status-check', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/request-laboratory-run-failure-analysis
    // Reads the Laboratory row for authorization + LLM config presence, reads and
    // marks its own laboratory-run row as Queued, then hands the run to the
    // classification consumer. It never calls an LLM itself.
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-laboratory-run-failure-analysis', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-failure-classification-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/process-poll-active-runs
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-poll-active-runs', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/process-notify-laboratory-run-completion
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-notify-laboratory-run-completion', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:BatchGetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/${this.props.appDomainName}`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/*@*`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:template/*`,
        ],
        actions: ['ses:SendTemplatedEmail'],
        effect: Effect.ALLOW,
        conditions: {
          StringEquals: {
            'ses:FromAddress': `no.reply@${this.props.appDomainName}`,
          },
        },
      }),
    ]);

    // Data tagging table ARNs reused by run-side lambdas that propagate `ExpiresAt` into
    // `LaboratoryRunUsages` entries. Re-declared inline because the canonical declaration of
    // `laboratoryDataTaggingTableArn` lives further down in this method body for proximity to
    // the data-collections route policies.
    const laboratoryDataTaggingTableArnForRunLambdas = `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-data-tagging-table`;
    const dataTaggingUsagePropagationStatement = new PolicyStatement({
      resources: [laboratoryDataTaggingTableArnForRunLambdas],
      actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
      effect: Effect.ALLOW,
    });

    // /easy-genomics/laboratory/run/request-apply-run-retention-policy
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-apply-run-retention-policy', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      dataTaggingUsagePropagationStatement,
    ]);

    // /easy-genomics/laboratory/run/update-laboratory-run
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/update-laboratory-run', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
      dataTaggingUsagePropagationStatement,
    ]);

    // /easy-genomics/laboratory/run/process-update-laboratory-run
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-update-laboratory-run', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
        ],
        actions: ['ssm:GetParameter'],
        effect: Effect.ALLOW,
      }),
      // Run cost capture prices HealthOmics runs with the rates process-refresh-healthomics-rates stores.
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/${this.props.namePrefix}/healthomics-rates/current`,
        ],
        actions: ['ssm:GetParameter'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-update-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-failure-classification-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-run-notification-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('key-output-delivery-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [runCostCaptureQueueArn(this.runCostCaptureQueueLocation())],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`arn:aws:omics:${this.props.env.region!}:${this.props.env.account!}:run/*`],
        actions: ['omics:GetRun', 'omics:ListRunTasks'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-workflow-key-outputs-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:iam::${this.props.env.account!}:role/${this.props.namePrefix}-easy-genomics-omics-access-role`,
        ],
        actions: ['sts:AssumeRole', 'sts:TagSession'],
        effect: Effect.ALLOW,
      }),
      dataTaggingUsagePropagationStatement,
    ]);

    // /easy-genomics/laboratory/run/process-classify-laboratory-run-failure
    // Reads the parent Laboratory row to honour the per-lab HealthOmicsLlmEnabled
    // / SeqeraLlmEnabled toggles, then reads + writes its own row in the
    // laboratory-run table to attach FailureOwner / FailureSummary / FailureAction.
    // Bedrock InvokeModel is scoped to the configured foundation model when set;
    // the SQS event source provides ReceiveMessage / DeleteMessage automatically.
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-classify-laboratory-run-failure', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: this.bedrockInvokeModelResources(),
        actions: ['bedrock:InvokeModel'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        // Per-lab BYOK API key (for openai / anthropic providers). SecureString.
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-healthomics`,
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/llm-api-key-seqera`,
        ],
        actions: ['ssm:GetParameter'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        // HealthOmics log enrichment (opt-in per lab): read the failed run's
        // engine log stream so the classifier can send a redacted excerpt to the LLM.
        resources: [
          `arn:aws:logs:${this.props.env.region!}:${this.props.env.account!}:log-group:/aws/omics/WorkflowLog:*`,
        ],
        actions: ['logs:GetLogEvents'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/process-laboratory-run-stream
    // DynamoDB Stream subscriber: reads OLD images (no DDB Query/Get needed beyond stream
    // permissions), looks up the parent Laboratory record, patches LaboratoryRunUsages entries
    // on the data-tagging table, and writes the RUNOUTPUT# row that hands the expired run's
    // output prefix to the scheduled sweep. DLQ + SendMessage cover the onFailure routing.
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-laboratory-run-stream', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/stream/*`,
        ],
        actions: [
          'dynamodb:DescribeStream',
          'dynamodb:GetRecords',
          'dynamodb:GetShardIterator',
          'dynamodb:ListStreams',
        ],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [laboratoryDataTaggingTableArnForRunLambdas],
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [this.laboratoryRunStreamDlq.queueArn],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/delete-laboratory-run
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/delete-laboratory-run', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/user/create-user-invitation-request
    this.iam.addPolicyStatements('/easy-genomics/user/create-user-invitation-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:cognito-idp:${this.props.env.region!}:${this.props.env.account!}:userpool/${this.props.userPool?.userPoolId}`,
        ],
        actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminUpdateUserAttributes'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/${this.props.appDomainName}`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/*@*`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:template/*`,
        ],
        actions: ['ses:SendTemplatedEmail'],
        effect: Effect.ALLOW,
        conditions: {
          StringEquals: {
            'ses:FromAddress': `no.reply@${this.props.appDomainName}`,
          },
        },
      }),
    ]);
    // /easy-genomics/user/create-bulk-user-invitation-requests
    this.iam.addPolicyStatements('/easy-genomics/user/create-bulk-user-invitation-requests', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('user-invite-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/process-create-user-invites
    this.iam.addPolicyStatements('/easy-genomics/user/process-create-user-invites', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
        ],
        actions: ['dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:cognito-idp:${this.props.env.region!}:${this.props.env.account!}:userpool/${this.props.userPool?.userPoolId}`,
        ],
        actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminUpdateUserAttributes'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/${this.props.appDomainName}`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:identity/*@*`,
          `arn:aws:ses:${this.props.env.region!}:${this.props.env.account!}:template/*`,
        ],
        actions: ['ses:SendTemplatedEmail'],
        effect: Effect.ALLOW,
        conditions: {
          StringEquals: {
            'ses:FromAddress': `no.reply@${this.props.appDomainName}`,
          },
        },
      }),
    ]);
    // /easy-genomics/user/confirm-user-invitation-request
    this.iam.addPolicyStatements('/easy-genomics/user/confirm-user-invitation-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-unique-reference-table`,
        ],
        actions: ['dynamodb:DeleteItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-organization-user-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [this.props.cognitoIdpKmsKey?.keyArn!],
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:cognito-idp:${this.props.env.region!}:${this.props.env.account!}:userpool/${this.props.userPool?.userPoolId}`,
        ],
        actions: [
          'cognito-idp:AdminEnableUser',
          'cognito-idp:AdminSetUserPassword',
          'cognito-idp:AdminUpdateUserAttributes',
        ],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/create-user-forgot-password-request
    this.iam.addPolicyStatements('/easy-genomics/user/create-user-forgot-password-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:cognito-idp:${this.props.env.region!}:${this.props.env.account!}:userpool/${this.props.userPool!.userPoolId}`,
        ],
        actions: ['cognito-idp:AdminGetUser', 'cognito-idp:ForgotPassword'],
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/user/confirm-user-forgot-password-request
    this.iam.addPolicyStatements('/easy-genomics/user/confirm-user-forgot-password-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-user-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [this.props.cognitoIdpKmsKey?.keyArn!],
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:cognito-idp:${this.props.env.region!}:${this.props.env.account!}:userpool/${this.props.userPool!.userPoolId}`,
        ],
        actions: ['cognito-idp:AdminGetUser', 'cognito-idp:ConfirmForgotPassword'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/list-buckets
    this.iam.addPolicyStatements('/easy-genomics/list-buckets', [
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListAllMyBuckets', 's3:GetBucketTagging'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/file/request-file-download-url
    this.iam.addPolicyStatements('/easy-genomics/file/request-file-download-url', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:GetBucketLocation', 's3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject'], // Required to generate pre-signed S3 Urls for downloading with GetObject request
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/file/request-list-bucket-objects
    this.iam.addPolicyStatements('/easy-genomics/file/request-list-bucket-objects', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/file/request-top-level-bucket-objects
    this.iam.addPolicyStatements('/easy-genomics/file/request-top-level-bucket-objects', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/file/request-search-bucket-objects
    this.iam.addPolicyStatements('/easy-genomics/file/request-search-bucket-objects', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/file/request-folder-download-job
    this.iam.addPolicyStatements('/easy-genomics/file/request-folder-download-job', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:PutObject', 's3:GetObject'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('folder-download-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/file/request-folder-download-job-status
    this.iam.addPolicyStatements('/easy-genomics/file/request-folder-download-job-status', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/file/process-folder-download-job
    this.iam.addPolicyStatements('/easy-genomics/file/process-folder-download-job', [
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject', 's3:PutObject'],
        effect: Effect.ALLOW,
      }),
    ]);

    const laboratoryRunTableReadResources = [
      `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
      `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
    ];
    const laboratoryTableReadResources = [
      `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
      `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
    ];

    // /easy-genomics/laboratory/run/request-run-export-preview
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-run-export-preview', [
      new PolicyStatement({
        resources: laboratoryRunTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: laboratoryTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/request-run-export-job
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-run-export-job', [
      new PolicyStatement({
        resources: laboratoryRunTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: laboratoryTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('run-export-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/request-run-export-job-status
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/request-run-export-job-status', [
      new PolicyStatement({
        resources: laboratoryTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject', 's3:DeleteObject'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/laboratory/run/process-run-export-job
    this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-run-export-job', [
      new PolicyStatement({
        resources: laboratoryRunTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: laboratoryTableReadResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: [
          's3:GetObject',
          's3:PutObject',
          's3:CopyObject',
          's3:AbortMultipartUpload',
          's3:ListMultipartUploadParts',
        ],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/upload/create-file-upload-request
    this.iam.addPolicyStatements('/easy-genomics/upload/create-file-upload-request', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:GetBucketLocation'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:PutObject'], // Required to generate pre-signed S3 Urls for uploading with PutObject request
        effect: Effect.ALLOW,
      }),
    ]);
    // /easy-genomics/upload/create-file-upload-sample-sheet
    this.iam.addPolicyStatements('/easy-genomics/upload/create-file-upload-sample-sheet', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        // Bucket-level action: this handler calls s3:GetBucketLocation on the bucket itself.
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:GetBucketLocation'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        // Object-level actions must target the object ARN (bucket/key), not the bucket ARN.
        // s3:GetObject authorises the HeadObject existence check (S3 has no s3:HeadObject action);
        // s3:PutObject writes the generated sample sheet.
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject', 's3:PutObject'],
        effect: Effect.ALLOW,
      }),
    ]);

    const laboratoryWorkflowAccessTableArn = `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-workflow-access-table`;
    const laboratoryWorkflowAccessTableAnyIndex = `${laboratoryWorkflowAccessTableArn}/index/*`;

    // /easy-genomics/organization/workflow-access/list-workflow-catalog
    this.iam.addPolicyStatements('/easy-genomics/organization/workflow-access/list-workflow-catalog', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: ['*'],
        actions: ['omics:ListWorkflows', 'omics:ListShares'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/nf-access-token`,
        ],
        actions: ['ssm:GetParameter'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/organization/workflow-access/list-workflow-access-assignments
    this.iam.addPolicyStatements('/easy-genomics/organization/workflow-access/list-workflow-access-assignments', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [laboratoryWorkflowAccessTableArn, laboratoryWorkflowAccessTableAnyIndex],
        actions: ['dynamodb:Query'],
      }),
    ]);

    // /easy-genomics/organization/workflow-access/edit-workflow-access-batch
    this.iam.addPolicyStatements('/easy-genomics/organization/workflow-access/edit-workflow-access-batch', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [laboratoryWorkflowAccessTableArn, laboratoryWorkflowAccessTableAnyIndex],
        actions: ['dynamodb:PutItem', 'dynamodb:DeleteItem'],
      }),
    ]);

    const laboratoryS3AccessTableArn = `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-s3-access-table`;
    const laboratoryS3AccessTableAnyIndex = `${laboratoryS3AccessTableArn}/index/*`;

    const s3BucketCatalogIam = [
      new PolicyStatement({
        resources: ['*'],
        actions: ['s3:ListAllMyBuckets', 's3:GetBucketTagging'],
        effect: Effect.ALLOW,
      }),
    ];

    // /easy-genomics/organization/s3-access/list-s3-bucket-catalog
    this.iam.addPolicyStatements('/easy-genomics/organization/s3-access/list-s3-bucket-catalog', s3BucketCatalogIam);

    // /easy-genomics/organization/s3-access/list-s3-access-assignments
    this.iam.addPolicyStatements('/easy-genomics/organization/s3-access/list-s3-access-assignments', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [laboratoryS3AccessTableArn, laboratoryS3AccessTableAnyIndex],
        actions: ['dynamodb:Query'],
      }),
    ]);

    // /easy-genomics/organization/s3-access/edit-s3-access-batch
    this.iam.addPolicyStatements('/easy-genomics/organization/s3-access/edit-s3-access-batch', [
      new PolicyStatement({
        // Query labs in the org; UpdateItem clears Laboratory.S3Bucket when its grant is revoked.
        // Scan finds every lab's default bucket before a whole-bucket grant.
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query', 'dynamodb:UpdateItem', 'dynamodb:Scan'],
      }),
      new PolicyStatement({
        // Query reads a lab's stored grants, which non-system-admin saves compare against before writing.
        resources: [laboratoryS3AccessTableArn, laboratoryS3AccessTableAnyIndex],
        actions: ['dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:DeleteItem'],
      }),
    ]);

    // /easy-genomics/laboratory/s3-access/list-granted-buckets
    this.iam.addPolicyStatements('/easy-genomics/laboratory/s3-access/list-granted-buckets', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
      new PolicyStatement({
        resources: [laboratoryS3AccessTableArn, laboratoryS3AccessTableAnyIndex],
        actions: ['dynamodb:Query'],
      }),
      ...s3BucketCatalogIam,
    ]);

    const laboratoryDataTaggingTableArn = `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-data-tagging-table`;
    const laboratoryDataTaggingTableAnyIndex = `${laboratoryDataTaggingTableArn}/index/*`;

    const laboratoryDataTaggingDynamoResources = [laboratoryDataTaggingTableArn, laboratoryDataTaggingTableAnyIndex];
    const laboratoryDataTaggingDynamoActions = [
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
      'dynamodb:Query',
      'dynamodb:BatchGetItem',
    ];

    const laboratoryReadForSequenceCollections = [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
      }),
    ];

    // /easy-genomics/data-collections/list-tags
    this.iam.addPolicyStatements('/easy-genomics/data-collections/list-tags', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        // GetItem + PutItem cover the lazy-create of the lab's singleton permanent TAG# row on
        // first listTags call (see `ensurePermanentTag` in `laboratory-data-tagging-service`).
        actions: ['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:PutItem'],
      }),
    ]);

    // /easy-genomics/data-collections/create-tag
    this.iam.addPolicyStatements('/easy-genomics/data-collections/create-tag', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/update-tag
    this.iam.addPolicyStatements('/easy-genomics/data-collections/update-tag', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/delete-tag
    this.iam.addPolicyStatements('/easy-genomics/data-collections/delete-tag', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/request-list-file-tags
    this.iam.addPolicyStatements('/easy-genomics/data-collections/request-list-file-tags', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        // listFileTags hides usages whose run row is gone. That lookup is a Query on the run table.
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/data-collections/add-tags-to-files
    this.iam.addPolicyStatements('/easy-genomics/data-collections/add-tags-to-files', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/edit-batch
    this.iam.addPolicyStatements('/easy-genomics/data-collections/edit-batch', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/edit-sample-batch
    this.iam.addPolicyStatements('/easy-genomics/data-collections/edit-sample-batch', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/list-files-by-tag
    this.iam.addPolicyStatements('/easy-genomics/data-collections/list-files-by-tag', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
    ]);

    // /easy-genomics/data-collections/request-laboratory-bucket-objects
    this.iam.addPolicyStatements('/easy-genomics/data-collections/request-laboratory-bucket-objects', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    const sequenceSetDataCollectionRoutes = [
      '/easy-genomics/data-collections/list-samples',
      '/easy-genomics/data-collections/add-files-to-sample',
      '/easy-genomics/data-collections/remove-files-from-sample',
      '/easy-genomics/data-collections/list-sample-files',
      '/easy-genomics/data-collections/list-sequence-collections',
      '/easy-genomics/data-collections/list-sequence-collection-samples',
      '/easy-genomics/data-collections/create-sequence-collection',
      '/easy-genomics/data-collections/add-samples-to-sequence-collection',
      '/easy-genomics/data-collections/update-sequence-collection-schema',
      '/easy-genomics/data-collections/edit-sequence-collection',
      '/easy-genomics/data-collections/delete-sample',
      '/easy-genomics/data-collections/delete-sequence-collection',
      '/easy-genomics/data-collections/add-tags-to-samples',
      '/easy-genomics/data-collections/edit-sample-batch',
      '/easy-genomics/data-collections/request-list-sample-tags',
      '/easy-genomics/data-collections/list-samples-by-tag',
      '/easy-genomics/data-collections/create-bulk-samples',
    ];
    for (const route of sequenceSetDataCollectionRoutes) {
      this.iam.addPolicyStatements(route, [
        ...laboratoryReadForSequenceCollections,
        new PolicyStatement({
          resources: laboratoryDataTaggingDynamoResources,
          actions: laboratoryDataTaggingDynamoActions,
        }),
      ]);
    }

    // create-sample may expand regex matches via lab bucket listing
    this.iam.addPolicyStatements('/easy-genomics/data-collections/create-sample', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    // request-unlinked-bucket-objects lists S3 inputs then reads file rows from the tagging table
    this.iam.addPolicyStatements('/easy-genomics/data-collections/request-unlinked-bucket-objects', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
    ]);

    this.iam.addPolicyStatements('/easy-genomics/data-collections/create-bulk-samples', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        // CopyObject is authorised as s3:GetObject (+ GetObjectTagging) on the source and
        // s3:PutObject (+ PutObjectTagging) on the destination; S3 has no s3:CopyObject action.
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject', 's3:GetObjectTagging', 's3:PutObject', 's3:PutObjectTagging'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/data-collections/request-sequence-collection-sample-sheet
    this.iam.addPolicyStatements('/easy-genomics/data-collections/request-sequence-collection-sample-sheet', [
      ...laboratoryReadForSequenceCollections,
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        // Object-level actions must target the object ARN (bucket/key), not the bucket ARN.
        // s3:GetObject authorises the HeadObject existence check (S3 has no s3:HeadObject action);
        // s3:PutObject writes the generated sample sheet.
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject', 's3:PutObject'],
        effect: Effect.ALLOW,
      }),
    ]);

    // The Price List API has no resource-level permissions.
    const laboratoryStoragePricingPolicy = new PolicyStatement({
      resources: ['*'],
      actions: ['pricing:GetProducts'],
      effect: Effect.ALLOW,
    });

    // /easy-genomics/data-collections/process-expired-laboratory-data
    // Daily scheduled S3 retention sweep. Needs to scan all laboratories, read+mutate the
    // tagging table for every lab, and call s3:DeleteObject on the underlying objects.
    this.iam.addPolicyStatements('/easy-genomics/data-collections/process-expired-laboratory-data', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Scan', 'dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        // Expired run outputs are deleted by prefix, which needs the surviving runs' OutputS3Url
        // values to confirm no live run still publishes into that prefix.
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        // Query is the live-run fence. GetItem re-checks a usage's run immediately before delete.
        // UpdateItem stamps ExpiresAt from the lab retention policy.
        actions: ['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        // Wildcard bucket: lab S3Bucket values come from org provisioning. The sweep Lambda
        // calls `assertLaboratoryHasS3BucketAccess` + `assertKeyUnderLabPrefix` before each delete.
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:DeleteObject'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        // Bucket-level ARN (no `/*`): required to enumerate a run's results/ prefix before
        // deleting it. Object deletes are still authorised by the object-ARN statement above.
        // GetBucketLocation resolves the region for the nightly storage snapshot's price.
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket', 's3:GetBucketLocation'],
        effect: Effect.ALLOW,
      }),
      laboratoryStoragePricingPolicy,
    ]);

    // /easy-genomics/laboratory/storage/* — the lab Storage page. Every route rebuilds the
    // inventory (lab GetItem, run Query, tagging-table FILE#/SAMPLE# Query, bucket listing) and
    // writes the STORAGE#SUMMARY snapshot row; edit-protection and remove add tag writes / deletes.
    const laboratoryStorageRoutePolicies = [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: laboratoryDataTaggingDynamoResources,
        actions: laboratoryDataTaggingDynamoActions,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket', 's3:GetBucketLocation'],
        effect: Effect.ALLOW,
      }),
      laboratoryStoragePricingPolicy,
    ];
    for (const route of [
      '/easy-genomics/laboratory/storage/list-laboratory-storage',
      '/easy-genomics/laboratory/storage/request-laboratory-storage-scan',
    ]) {
      this.iam.addPolicyStatements(route, laboratoryStorageRoutePolicies);
    }
    const laboratoryStorageEnqueuePolicies = [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ];
    // HTTP remove/protect only enqueue; workers run the inventory + S3/Dynamo work.
    this.iam.addPolicyStatements('/easy-genomics/laboratory/storage/remove-laboratory-storage-items', [
      ...laboratoryStorageEnqueuePolicies,
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-storage-removal-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);
    this.iam.addPolicyStatements('/easy-genomics/laboratory/storage/edit-laboratory-storage-protection', [
      ...laboratoryStorageEnqueuePolicies,
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('laboratory-storage-protection-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);
    this.iam.addPolicyStatements('/easy-genomics/laboratory/storage/process-remove-laboratory-storage-items', [
      ...laboratoryStorageRoutePolicies,
      new PolicyStatement({
        // Runtime `assertLaboratoryHasS3BucketAccess` / `assertKeyUnderLabPrefix` bound which keys are deleted.
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:DeleteObject'],
        effect: Effect.ALLOW,
      }),
    ]);
    this.iam.addPolicyStatements(
      '/easy-genomics/laboratory/storage/process-edit-laboratory-storage-protection',
      laboratoryStorageRoutePolicies,
    );

    // /easy-genomics/organization/storage/list-organization-storage — reads snapshot rows only.
    this.iam.addPolicyStatements('/easy-genomics/organization/storage/list-organization-storage', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [laboratoryDataTaggingTableArn],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    const laboratoryS3AccessReadPolicy = new PolicyStatement({
      resources: [laboratoryS3AccessTableArn, laboratoryS3AccessTableAnyIndex],
      actions: ['dynamodb:Query'],
    });

    // assertLaboratoryHasS3BucketAccess → isDataTaggedS3Bucket needs GetBucketTagging.
    // Without this, suppressError returns undefined and every assert denies (deploy lockout).
    const laboratoryS3AccessCatalogCheckPolicy = new PolicyStatement({
      resources: ['*'],
      actions: ['s3:GetBucketTagging'],
      effect: Effect.ALLOW,
    });

    // Append (do not replace): addPolicyStatements uses Map.set and would drop the
    // route's earlier DynamoDB/S3/SSM statements if we passed only the new policy.
    const laboratoryS3AccessEnforcementRoutes = [
      '/easy-genomics/file/request-list-bucket-objects',
      '/easy-genomics/file/request-top-level-bucket-objects',
      '/easy-genomics/file/request-search-bucket-objects',
      '/easy-genomics/file/request-file-download-url',
      '/easy-genomics/file/request-folder-download-job',
      '/easy-genomics/file/request-folder-download-job-status',
      '/easy-genomics/file/process-folder-download-job',
      '/easy-genomics/laboratory/run/request-shared-laboratory-run-results',
      '/easy-genomics/laboratory/run/request-run-export-preview',
      '/easy-genomics/laboratory/run/request-run-export-job',
      '/easy-genomics/laboratory/run/request-run-export-job-status',
      '/easy-genomics/laboratory/run/process-run-export-job',
      '/easy-genomics/upload/create-file-upload-request',
      '/easy-genomics/upload/create-file-upload-sample-sheet',
      '/easy-genomics/data-collections/request-laboratory-bucket-objects',
      '/easy-genomics/data-collections/request-unlinked-bucket-objects',
      '/easy-genomics/data-collections/create-sample',
      '/easy-genomics/data-collections/create-bulk-samples',
      '/easy-genomics/data-collections/add-files-to-sample',
      '/easy-genomics/data-collections/remove-files-from-sample',
      '/easy-genomics/data-collections/add-tags-to-files',
      '/easy-genomics/data-collections/edit-batch',
      '/easy-genomics/data-collections/request-list-file-tags',
      '/easy-genomics/data-collections/request-sequence-collection-sample-sheet',
      '/easy-genomics/data-collections/process-expired-laboratory-data',
      // Recording sample run usage runs the access check; the hook swallows its denial.
      '/easy-genomics/laboratory/run/create-laboratory-run',
      '/easy-genomics/laboratory/run/update-laboratory-run',
      '/easy-genomics/laboratory/run/request-apply-run-retention-policy',
      '/easy-genomics/laboratory/run/process-laboratory-run-stream',
      '/easy-genomics/laboratory/run/process-update-laboratory-run',
      '/easy-genomics/laboratory/storage/process-edit-laboratory-storage-protection',
      '/easy-genomics/laboratory/storage/process-remove-laboratory-storage-items',
    ];

    for (const route of laboratoryS3AccessEnforcementRoutes) {
      const existing = this.iam.policyStatements.get(route) ?? [];
      this.iam.addPolicyStatements(route, [
        ...existing,
        laboratoryS3AccessReadPolicy,
        laboratoryS3AccessCatalogCheckPolicy,
      ]);
    }

    // update-laboratory also migrates access rows (needs catalog list + table writes).
    const updateLaboratoryExisting = this.iam.policyStatements.get('/easy-genomics/laboratory/update-laboratory') ?? [];
    this.iam.addPolicyStatements('/easy-genomics/laboratory/update-laboratory', [
      ...updateLaboratoryExisting,
      new PolicyStatement({
        resources: [laboratoryS3AccessTableArn, laboratoryS3AccessTableAnyIndex],
        actions: ['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:Query'],
      }),
      ...s3BucketCatalogIam,
    ]);

    // ── easy-genomics/workflow-run-preset ──────────────────────────────────────
    // Every preset handler resolves the Laboratory first (to authorise the caller), then
    // reads or writes the preset table.
    const workflowRunPresetTableArn = `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-workflow-run-preset-table`;
    const workflowRunPresetTableAnyIndex = `${workflowRunPresetTableArn}/index/*`;
    const workflowRunPresetDynamoResources = [workflowRunPresetTableArn, workflowRunPresetTableAnyIndex];

    const laboratoryReadForWorkflowRunPresets = [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ];

    // /easy-genomics/workflow-run-preset/list-workflow-run-presets
    this.iam.addPolicyStatements('/easy-genomics/workflow-run-preset/list-workflow-run-presets', [
      ...laboratoryReadForWorkflowRunPresets,
      new PolicyStatement({
        resources: workflowRunPresetDynamoResources,
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/workflow-run-preset/create-workflow-run-preset
    // Query enforces the per-workflow cap and name uniqueness before the PutItem.
    this.iam.addPolicyStatements('/easy-genomics/workflow-run-preset/create-workflow-run-preset', [
      ...laboratoryReadForWorkflowRunPresets,
      new PolicyStatement({
        resources: workflowRunPresetDynamoResources,
        actions: ['dynamodb:Query', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/workflow-run-preset/update-workflow-run-preset
    this.iam.addPolicyStatements('/easy-genomics/workflow-run-preset/update-workflow-run-preset', [
      ...laboratoryReadForWorkflowRunPresets,
      new PolicyStatement({
        resources: workflowRunPresetDynamoResources,
        actions: ['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // /easy-genomics/workflow-run-preset/delete-workflow-run-preset
    this.iam.addPolicyStatements('/easy-genomics/workflow-run-preset/delete-workflow-run-preset', [
      ...laboratoryReadForWorkflowRunPresets,
      new PolicyStatement({
        resources: workflowRunPresetDynamoResources,
        actions: ['dynamodb:GetItem', 'dynamodb:DeleteItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    // ── easy-genomics/workflow-key-outputs ─────────────────────────────────────
    // Same authorisation shape as workflow run presets: resolve the Laboratory,
    // then read or write the per-lab workflow definition. Preview also lists the
    // completed run's output objects to infer globs and match counts.
    const workflowKeyOutputsTableArn = `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-workflow-key-outputs-table`;
    const workflowKeyOutputsTableAnyIndex = `${workflowKeyOutputsTableArn}/index/*`;
    const workflowKeyOutputsDynamoResources = [workflowKeyOutputsTableArn, workflowKeyOutputsTableAnyIndex];

    const laboratoryReadForWorkflowKeyOutputs = [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table`,
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-table/index/*`,
        ],
        actions: ['dynamodb:Query'],
        effect: Effect.ALLOW,
      }),
    ];

    this.iam.addPolicyStatements('/easy-genomics/workflow-key-outputs/list-workflow-key-outputs', [
      ...laboratoryReadForWorkflowKeyOutputs,
      new PolicyStatement({
        resources: workflowKeyOutputsDynamoResources,
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    this.iam.addPolicyStatements('/easy-genomics/workflow-key-outputs/edit-workflow-key-outputs', [
      ...laboratoryReadForWorkflowKeyOutputs,
      new PolicyStatement({
        resources: workflowKeyOutputsDynamoResources,
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem'],
        effect: Effect.ALLOW,
      }),
    ]);

    this.iam.addPolicyStatements('/easy-genomics/workflow-key-outputs/request-preview-workflow-key-outputs', [
      ...laboratoryReadForWorkflowKeyOutputs,
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      laboratoryS3AccessReadPolicy,
      laboratoryS3AccessCatalogCheckPolicy,
    ]);

    this.iam.addPolicyStatements('/easy-genomics/workflow-key-outputs/request-run-workflow-key-outputs', [
      ...laboratoryReadForWorkflowKeyOutputs,
      new PolicyStatement({
        resources: workflowKeyOutputsDynamoResources,
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      laboratoryS3AccessReadPolicy,
      laboratoryS3AccessCatalogCheckPolicy,
    ]);

    // Queue manual S3 and Microreact sends for the delivery consumer below, recording them on the run.
    this.iam.addPolicyStatements('/easy-genomics/workflow-key-outputs/request-run-key-output-delivery', [
      ...laboratoryReadForWorkflowKeyOutputs,
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: workflowKeyOutputsDynamoResources,
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [`${this.sqs.sqsQueues.get('key-output-delivery-queue')?.queueArn || ''}`],
        actions: ['sqs:SendMessage'],
        effect: Effect.ALLOW,
      }),
    ]);

    // UpdateItem and the Microreact token record the Microreact export result on the run.
    this.iam.addPolicyStatements('/easy-genomics/workflow-key-outputs/process-deliver-workflow-key-outputs', [
      new PolicyStatement({
        resources: [
          `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
        ],
        actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: workflowKeyOutputsDynamoResources,
        actions: ['dynamodb:GetItem'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [
          `arn:aws:ssm:${this.props.env.region!}:${this.props.env.account!}:parameter/easy-genomics/organization/*/laboratory/*/microreact-access-token`,
        ],
        actions: ['ssm:GetParameter'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*'],
        actions: ['s3:ListBucket'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: ['arn:aws:s3:::*/*'],
        actions: ['s3:GetObject', 's3:PutObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
        effect: Effect.ALLOW,
      }),
      new PolicyStatement({
        resources: [this.orgEmailAssetsBucket.bucket.arnForObjects('*')],
        actions: ['s3:PutObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
        effect: Effect.DENY,
      }),
    ]);

    // /easy-genomics/laboratory/run/process-sync-run-costs
    // Daily Cost Explorer sync. Scoped ce:GetCostAndUsage only — never grant ce:* to lab roles.
    // Only when cost-explorer.enabled (Lambda itself is also skipped when disabled).
    if (this.props.costExplorerEnabled) {
      this.iam.addPolicyStatements('/easy-genomics/laboratory/run/process-sync-run-costs', [
        new PolicyStatement({
          resources: [
            `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table`,
            `arn:aws:dynamodb:${this.props.env.region!}:${this.props.env.account!}:table/${this.props.namePrefix}-laboratory-run-table/index/*`,
          ],
          actions: ['dynamodb:Scan', 'dynamodb:Query', 'dynamodb:UpdateItem'],
          effect: Effect.ALLOW,
        }),
        new PolicyStatement({
          resources: ['*'],
          actions: ['ce:GetCostAndUsage', 'ce:GetDimensionValues'],
          effect: Effect.ALLOW,
        }),
      ]);
    }
  };
}
