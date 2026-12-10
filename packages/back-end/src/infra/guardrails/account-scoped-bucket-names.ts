import { App, Stack } from 'aws-cdk-lib';
import { CfnBucket } from 'aws-cdk-lib/aws-s3';
import { IConstruct } from 'constructs';

/**
 * S3 bucket names are global across every AWS account. A fixed name built only from the
 * namePrefix (envType-envName) is free in our own accounts and taken in any other account that
 * deploys the same prefix, so the clash only shows up as an "already exists" deploy failure in
 * somebody else's account. This check fails the synth instead.
 *
 * Buckets without a fixed name are skipped: CloudFormation generates a unique name for them.
 *
 * `accountId` is the configured deploy account. The Easy Genomics stacks are created without `env`,
 * so `Stack.account` is always the AWS::AccountId token and can't be compared with a literal name.
 */
export function checkBucketNamesAreAccountScoped(app: App, accountId: string): void {
  const buckets: CfnBucket[] = [];
  const visit = (node: IConstruct) => {
    if (node instanceof CfnBucket) buckets.push(node);
    for (const child of node.node.children) visit(child);
  };
  visit(app);

  const rejected = buckets
    .map((bucket) => ({ path: bucket.node.path, name: resolveBucketName(bucket) }))
    // The L2 Bucket always passes a lazy physical-name token, which resolves to undefined when no
    // name was given, so the raw `bucketName` property can't tell a fixed name from a generated one.
    .filter(({ name }) => name !== undefined)
    .filter(({ name }) => !isAccountScoped(name, accountId))
    .map(({ path, name }) => `  - ${path}: ${JSON.stringify(name)}`);

  if (rejected.length > 0) {
    throw new Error(
      `S3 bucket names must start with the AWS account ID ({account}-...) because bucket names are global:\n${rejected.join('\n')}`,
    );
  }
}

function resolveBucketName(bucket: CfnBucket): unknown {
  return Stack.of(bucket).resolve(bucket.bucketName);
}

function isAccountScoped(resolvedName: unknown, accountId: string): boolean {
  if (typeof resolvedName === 'string') {
    return resolvedName.startsWith(`${accountId}-`);
  }

  const joinParts = (resolvedName as { 'Fn::Join'?: [string, unknown[]] })?.['Fn::Join']?.[1];
  if (!Array.isArray(joinParts)) return false;
  const [firstPart, secondPart] = joinParts;
  const startsWithAccountIdRef = (firstPart as { Ref?: unknown })?.Ref === 'AWS::AccountId';
  return startsWithAccountIdRef && typeof secondPart === 'string' && secondPart.startsWith('-');
}
