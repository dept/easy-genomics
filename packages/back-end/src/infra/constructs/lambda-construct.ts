import * as fs from 'fs';
import path from 'path';
import { AssociativeArray, HttpRequest } from '@easy-genomics/shared-lib/src/app/utils/common';
import { aws_lambda, aws_lambda_nodejs, Duration } from 'aws-cdk-lib';
import { ManagedPolicy, PolicyDocument, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { IEventSource, IFunction, Runtime } from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';
import { CommonApiNestedStackProps } from '../types/back-end-stack';

export const LAMBDA_FUNCTION_ROOT_DIR = 'src/app/controllers'; // DO NOT CHANGE

// LambdaConstruct auto-discovers controllers, builds a NodejsFunction for each,
// wires event sources for `process-*` handlers, and exposes them by endpoint
// path via `lambdaFunctions`. HTTP route registration is NOT done here — the
// owning stack's `SpecRestApiConstruct` sources every method/integration/
// authorizer from easy-genomics-api.yaml and resolves each route to a function
// using this map. It deliberately does NOT extend any single domain's
// nested-stack props, so no domain can accidentally inherit another domain's
// API ownership just by sharing Cognito/VPC dependencies.
//
// Per-handler IAM is folded into the Role as an inline policy (instead of a
// separate AWS::IAM::Policy) so each handler costs 2 CFN resources instead of
// 3. Log retention is NOT created here — callers provision it in a sibling
// nested stack via `logGroupNames` to keep Custom::LogRetention out of the
// route-heavy domain templates.
export interface LambdaConstructProps extends CommonApiNestedStackProps {
  lambdaFunctionsDir: string;
  lambdaFunctionsNamespace: string;
  // Folders, relative to lambdaFunctionsDir, whose handlers another stack builds (e.g. 'usage').
  excludeDirs?: string[];
  lambdaFunctionsResources: {
    [key: string]: LambdaFunctionsResources;
  };
  environment?: {
    // Common process.env settings
    [key: string]: string;
  };
}

interface LambdaFunctionsResources {
  events?: IEventSource[];
  callbacks?: ((fn: IFunction) => void)[];
  environment?: {
    // Specific process.env settings
    [key: string]: string;
  };
  timeoutSeconds?: number;
  memorySizeMb?: number;
  // esbuild `nodeModules`: packages to install into the Lambda instead of bundling
  // (e.g. ones that ship non-JS assets read at runtime). Scoped per-endpoint so only
  // the handler that needs them pays the bundle-size cost.
  nodeModules?: string[];
  /** When true, do not build or register this auto-discovered controller. */
  skip?: boolean;
}

// List of allowed "CRUD" Lambda Function operations with respective REST API command mapping
const ALLOWED_LAMBDA_FUNCTION_OPERATIONS: AssociativeArray<HttpRequest> = {
  ['create']: 'POST',
  ['confirm']: 'POST',
  ['list']: 'GET', // List multiple records
  ['read']: 'GET',
  ['update']: 'PUT',
  ['cancel']: 'PUT',
  ['patch']: 'PATCH',
  ['delete']: 'DELETE',
  // Additional Lambda Function operations for managing objects by using the Posted Hash/Partition Key & Sort Key
  ['add']: 'POST',
  ['edit']: 'POST',
  ['request']: 'POST',
  ['remove']: 'POST',
};

export class LambdaConstruct extends Construct {
  private props: LambdaConstructProps;
  readonly lambdaFunctions: Map<string, IFunction> = new Map();
  /**
   * Deterministic `/aws/lambda/<functionName>` log group names for every
   * handler registered by this construct. Used by `LogRetentionNestedStack`
   * so Custom::LogRetention resources live in a separate template.
   */
  readonly logGroupNames: string[] = [];
  private readonly endpointsByFunctionName: Map<string, string> = new Map();

  constructor(scope: Construct, id: string, props: LambdaConstructProps) {
    super(scope, id);
    this.props = props;

    // Find all existing Lambda Functions within specified lambdaFunctionsDir, build each, and wire event triggers
    const lambdaFunctionsRootDir = path.join(__dirname, `../../../${this.props.lambdaFunctionsDir}`);
    const excludedDirs = (this.props.excludeDirs ?? []).map((dir) => path.join(lambdaFunctionsRootDir, dir));
    this.getLambdaFunctions(lambdaFunctionsRootDir, excludedDirs).forEach(
      (lambdaFunction: AssociativeArray<string>) => {
        this.registerLambdaFunction(lambdaFunction);
      },
    );
  }

  /**
   * Registers the Lambda function with the supplied API Gateway REST API.
   * @param lambdaFunction
   */
  private registerLambdaFunction = (lambdaFunction: AssociativeArray<string>) => {
    const lambdaPath: string = path.parse(lambdaFunction.path).dir;
    const lambdaHandlerName: string = path.parse(lambdaFunction.path).name; // Removes .ts
    const lambdaName: string = path.parse(lambdaHandlerName).name; // Removes .lambda
    const lambdaId: string = `${this.props.lambdaFunctionsNamespace}-${lambdaName}`;
    const lambdaApiDir: string = lambdaPath.split(LAMBDA_FUNCTION_ROOT_DIR).pop() || '';
    const lambdaApiEndpoint: string = `${lambdaApiDir}/${lambdaName}`;

    if (this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.skip) {
      return;
    }

    const commonProcessEnv = this.props.environment || undefined;
    const lambdaProcessEnv = this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.environment || undefined;
    const lambdaTimeoutSeconds = this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.timeoutSeconds || 30;
    const lambdaMemorySizeMb = this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.memorySizeMb || 1024;
    const lambdaNodeModules = this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.nodeModules;
    const hasEventSources = (this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.events?.length ?? 0) > 0;

    const functionName = `${this.props.lambdaFunctionsNamespace}-${lambdaName}`.slice(0, 64);
    this.claimFunctionName(functionName, lambdaApiEndpoint);
    this.logGroupNames.push(`/aws/lambda/${functionName}`);

    // Attach relevant IAM policies to Lambda Function matching specific API Endpoint.
    // Folded into the Role as an inline policy so we do not emit a separate
    // AWS::IAM::Policy resource per handler (CloudFormation stack budget).
    const iamPolicyStatements: PolicyStatement[] | undefined = this.props.iamPolicyStatements?.get(lambdaApiEndpoint);
    if (iamPolicyStatements) {
      if (process.env.CI_CD === 'true') {
        console.debug(
          `Attaching IAM Policy to REST API Endpoint: ${lambdaApiEndpoint}\n${JSON.stringify(iamPolicyStatements, null, 2)}`,
        );
      }
    } else {
      console.warn(`WARNING: ${lambdaApiEndpoint} does not have any IAM Policies attached`);
    }

    const role = new Role(this, `${lambdaId}-role`, {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        // Required when supplying a custom role — Function skips its default managed policies.
        ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
        // Replaces the inline xray:Put* statement Tracing.ACTIVE would otherwise add via
        // addToRolePolicy (which would recreate a DefaultPolicy AWS::IAM::Policy resource).
        ManagedPolicy.fromAwsManagedPolicyName('AWSXRayDaemonWriteAccess'),
      ],
      inlinePolicies:
        iamPolicyStatements && iamPolicyStatements.length > 0
          ? {
              handler: new PolicyDocument({ statements: iamPolicyStatements }),
            }
          : undefined,
    });

    // Handlers with event sources need a mutable role so SqsEventSource /
    // DynamoEventSource grants (sqs:ReceiveMessage, dynamodb:GetRecords, …)
    // can land on a DefaultPolicy. Everything else uses withoutPolicyUpdates()
    // so Tracing.ACTIVE's addToRolePolicy call is a silent no-op.
    const functionRole = hasEventSources ? role : role.withoutPolicyUpdates();

    const lambdaHandler: IFunction = new aws_lambda_nodejs.NodejsFunction(this, `${lambdaId}`, {
      runtime: Runtime.NODEJS_24_X,
      timeout: Duration.seconds(lambdaTimeoutSeconds),
      memorySize: lambdaMemorySizeMb,
      functionName,
      entry: `${lambdaFunction.path}`,
      handler: 'handler',
      tracing: aws_lambda.Tracing.ACTIVE,
      role: functionRole,
      bundling: {
        loader: { '.hbs': 'text' },
        externalModules: ['@aws-sdk/*'],
        nodeModules: lambdaNodeModules,
      },
      environment: {
        ...commonProcessEnv, // Common process.env settings
        ...lambdaProcessEnv, // Specific process.env settings
      },
    });

    if (lambdaFunction.command === 'process') {
      // Register Event Source Listeners/Triggers for the respective Lambda function
      this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.events?.forEach((eventSource: IEventSource) => {
        lambdaHandler.addEventSource(eventSource);
      });

      // Register Callback Functions for the respective Lambda function
      this.props.lambdaFunctionsResources[lambdaApiEndpoint]?.callbacks?.forEach((callback) => {
        callback(lambdaHandler);
      });
    }

    // HTTP route registration is handled by the owning stack's
    // SpecRestApiConstruct, which sources every method/integration/authorizer
    // from easy-genomics-api.yaml. Here we only expose the function by its
    // endpoint path so that construct can resolve each spec operation to its
    // backing Lambda ARN (and so Cognito triggers can find `process-*` handlers).
    this.lambdaFunctions.set(lambdaApiEndpoint, lambdaHandler);
  };

  /**
   * Recursive function that finds the paths of each existing Lambda function
   * within the specified directory and resolves the REST API request type for
   * registering with API Gateway.
   *
   * The Lambda function definitions must start with a support REST API command
   * as defined by ALLOWED_LAMBDA_FUNCTION_OPERATIONS or starts with 'process',
   * and ends with '.lambda.ts'.
   *
   * @param directory
   * @param excludedDirs absolute paths of folders to skip
   * @param lambdaFunctions
   */
  /**
   * Lambda function names are capped at 64 characters, so a long namespace can
   * truncate two handlers to the same name. CloudFormation would only report that
   * mid-deploy as an opaque "already exists" error, so fail the synth instead.
   */
  private claimFunctionName = (functionName: string, lambdaApiEndpoint: string) => {
    const existingEndpoint = this.endpointsByFunctionName.get(functionName);
    if (existingEndpoint) {
      const namespace = this.props.lambdaFunctionsNamespace;
      throw new Error(
        `Function name "${functionName}" is produced by both ${existingEndpoint} and ${lambdaApiEndpoint} ` +
          `after truncation to 64 characters (namespace "${namespace}" is ${namespace.length} characters). ` +
          'Shorten env-type/env-name or the handler file name.',
      );
    }
    this.endpointsByFunctionName.set(functionName, lambdaApiEndpoint);
  };

  private getLambdaFunctions = (
    directory: string,
    excludedDirs: string[],
    lambdaFunctions: AssociativeArray<string>[] = [],
  ): AssociativeArray<string>[] => {
    const filesInDirectory: string[] = fs.readdirSync(directory);
    for (const file of filesInDirectory) {
      const absolutePath: string = path.join(directory, file);
      if (fs.statSync(absolutePath).isDirectory()) {
        if (!excludedDirs.includes(absolutePath)) {
          this.getLambdaFunctions(absolutePath, excludedDirs, lambdaFunctions);
        }
      } else {
        if (file.endsWith('.lambda.ts')) {
          const lambdaRestApiCommand: string = file.split('-', 1).pop()!;
          if (lambdaRestApiCommand in ALLOWED_LAMBDA_FUNCTION_OPERATIONS || lambdaRestApiCommand === 'process') {
            lambdaFunctions.push({
              path: absolutePath,
              command: lambdaRestApiCommand, // ALLOWED_LAMBDA_FUNCTION_OPERATIONS key (e.g. 'create', 'list', 'read', etc..)
            });
          }
        }
      }
    }
    return lambdaFunctions;
  };
}
