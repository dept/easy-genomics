# Changelog

All notable changes to Easy Genomics are documented in this file.

The format is loosely based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Conventional Commits](https://www.conventionalcommits.org/) for commit messages.

> For step-by-step upgrade instructions, see [docs/deployment/upgrading.md](./docs/deployment/upgrading.md).

## [v1.7.1] — Account-scoped org email assets bucket

Hotfix for v1.7. **Tier 1** upgrade — no DynamoDB, schema, or configuration changes, but deployments on v1.5 or later
must copy their uploaded org logos into a new bucket (see Migration).

### Fixed

- **Deploys no longer fail because another AWS account already owns the `org-email-assets` bucket name.** S3 bucket
  names are global across every AWS account, and this bucket was named only from your `namePrefix`
  (`{envType}-{envName}`). Any account whose envType and envName matched another account's deployment failed
  CloudFormation early validation with
  `Resource of type 'AWS::S3::Bucket' with identifier '{namePrefix}-org-email-assets-bucket' already exists`, before any
  change was applied.

  The bucket is now named `{aws-account-id}-{namePrefix}-org-email-assets-bucket`, the same account-scoped pattern the
  other Easy Genomics buckets already use. The back-end synth now also fails if any S3 bucket with a fixed name does not
  start with the account ID.

  **If you applied the local workaround** that put the account ID in front of the bucket name, nothing changes for you
  on upgrade and you can drop the patch — this release produces the same name.

### Migration

Deploying v1.7.1 over v1.5 or later **replaces the bucket**: CloudFormation creates the new, empty bucket and removes
the old one from the stack. With `envType: prod` the old bucket is retained in your account with its contents; with any
other envType it is deleted, contents included. The platform's default email images are uploaded to the new bucket
automatically, and the email image address (the CloudFront domain) does not change, so saved organization logo URLs keep
working once their files are copied across.

Copy uploaded organization logos with the AWS CLI, using your own account ID and `namePrefix`:

```bash
# Before deploying v1.7.1: back up uploaded org logos (needed outside prod, where the old bucket is deleted)
aws s3 sync s3://{namePrefix}-org-email-assets-bucket ./org-email-assets-backup
# After deploying v1.7.1: restore them into the new bucket
aws s3 sync ./org-email-assets-backup s3://{aws-account-id}-{namePrefix}-org-email-assets-bucket
# Optional, once logos render in a branded test email: remove the retained prod bucket
aws s3 rb s3://{namePrefix}-org-email-assets-bucket --force
```

Until the restore runs, organization logos that CloudFront has not already cached show as broken images in email. If no
organization has uploaded a logo, there is nothing to copy.

## [Unreleased]

Content here is folded into the next tagged release (planned as **v1.6**). Until that tag is cut, treat this as the
draft release note for operators.

### Changed

- **The two back-end REST APIs now have distinct names and descriptions.** Both were deployed as
  `{namePrefix}-easy-genomics-apigw` with the same description, so there was no way to tell them apart in the API
  Gateway console. They are now named after the stack that publishes each one's URL — `{namePrefix}-main-back-end-apigw`
  (serving `/aws-healthomics` and `/nf-tower`) and `{namePrefix}-easy-genomics-api-apigw` (serving `/easy-genomics`) —
  and each carries a description saying which paths it serves.

  This also separates their CloudWatch metrics. API Gateway dimensions metrics by `ApiName`, so while the two shared a
  name their `Count`, `Latency` and `4XX`/`5XX` series were silently aggregated and could not be alarmed on
  individually.

  **No invoke URL changes and nothing is replaced** — the CloudFormation logical ids are untouched, so each API keeps
  its physical id and its invoke URL. Expect two in-place `AWS::ApiGateway::RestApi` updates in your `cdk diff`.

  **If you have CloudWatch alarms or dashboards on these APIs, repoint them.** API Gateway dimensions its metrics by
  `ApiName`, so renaming moves each API's `Count`, `Latency` and `4XX`/`5XX` series to the new name. Anything built
  against `{namePrefix}-easy-genomics-apigw` will not error — it will simply stop reporting data.

- **Front-end authentication upgraded from AWS Amplify JS v5 to v6.** Amplify is used only for Cognito sign-in,
  sign-out, Google SSO, and token refresh. There is no back-end, user-pool, or CDK change.

### Fixed

- **Sample-linked files survive the nightly retention sweep, and labs can free that storage from Data Collections
  (EGV-405 follow-up).** The sweep keeps every file a sample still links to, which stopped accidental data loss but left
  no product path to drop sample data. From the Samples tab, lab users can **Manage files** (remove selected files from
  a sample) or **Delete sample** (also available for a multi-select of samples that are not marked Permanent). Both
  actions use the same lab role checks as other Data Collections APIs. A Permanent sample cannot be deleted and its
  files cannot be removed until **Keep permanently** is turned off — the sweep only keeps those files while the sample
  link exists. Deleting a sample clears its links on every file and removes it from sequence collections that contain
  it. Once a file belongs to no sample, that file's own Permanent tag, run usage, and the nightly sweep apply again.
  Confirmations warn that unlinked files may be deleted by the sweep and cannot be recovered (bucket versioning is off).
  The Storage page still refuses to delete app-tracked files; free them via this Data Collections flow first.

- **Workflows and runs no longer fail after a locally built front-end deploy.** The front-end talks to two APIs: one
  serving `/aws-healthomics` and `/nf-tower`, one serving `/easy-genomics`. Both REST APIs are created with the same
  name, and the build identified the first by that name, so it could pick the wrong one — every workflow, run and run
  status request then went to an API that does not serve those paths and was rejected `403 Forbidden` with
  `MissingAuthenticationTokenException` (API Gateway's response for an undefined path, not an authentication problem),
  while the rest of the platform kept working. The lab page showed "Failed to load workflows / Omics runs / shared
  workflows". Both URLs now come from the back-end CloudFormation stack outputs, which are unambiguous, so no URL has to
  be exported or copied into `easy-genomics.yaml` by hand. The build prints each URL with its source and the paths it
  serves, and fails rather than producing a bundle in which the two are identical. Deployments that predate the v1.5 API
  split are unaffected and continue to run against a single API.

  **If you exported `AWS_API_GATEWAY_URL` to work around this, unset it before upgrading.** It is no longer needed, it
  overrides the resolved value, and a stale one reintroduces the fault. The build now refuses to proceed when the
  variable names an API the stack does not publish, rather than deploying a broken bundle. See the pre-upgrade checklist
  in `docs/deployment/upgrading.md`.

- **Deploying no longer runs the unit test suite.** `pnpm run build-and-deploy` builds each package through its `build`
  target, which runs Jest and ESLint before packaging. On a machine with less memory than a CI runner the operating
  system killed the Jest workers part-way through, so the build failed and nothing was deployed. A new
  **`pnpm run build-and-deploy-no-tests`** command deploys exactly the same artifacts without running the tests or the
  linter, and is now the command the deployment guides use. `pnpm run build-and-deploy` is unchanged and still runs the
  full suite first, for developers who want it. The release pipeline is unaffected and still runs every package's tests
  as its release gate.

- **Jest no longer collects v8 coverage in `shared-lib` and `front-end`, and caps its worker count.** Both packages ran
  the suite with coverage on and no limit on concurrent workers; back-end already had coverage disabled. Coverage is not
  gated or uploaded anywhere, so it is dropped in all three packages — run `jest --coverage` locally on demand when a
  report is needed. Workers are now capped at half the available cores, which bounds peak memory on smaller machines.

### Migration

**You may be asked to sign in once after this front-end is deployed.** Amplify v6 uses the same
`CognitoIdentityServiceProvider.<clientId>.<username>.*` localStorage layout as v5, so existing sessions are expected to
carry over; confirm against a real user pool before treating a forced re-login as guaranteed. No accounts, data, or
passwords are affected. After any one-time sign-in, sessions persist as before.

If a user is signed out again on every page load after that first login, that is _not_ this migration effect — treat it
as a token-storage regression.

## [v1.5.1] — Private org email assets

Hotfix for v1.5. **Tier 1** upgrade — no DynamoDB, schema, or configuration changes.

### Fixed

- **`org-email-assets` bucket no longer requires a public-read policy.** v1.5 attached an `AnyPrincipal` `s3:GetObject`
  policy to this bucket and opted out of two Block Public Access controls, so any AWS account with **account-level S3
  Block Public Access enabled** failed to deploy: CloudFormation returned `AccessDenied` on `AWS::S3::BucketPolicy` and
  the nested stack rolled back. The bucket is now fully private and its email-branding images are served through a
  dedicated CloudFront distribution using Origin Access Control.

  **Operators no longer need to relax S3 Block Public Access**, and any local workaround patch replacing
  `blockPublicAccess` with `BLOCK_ALL` and deleting the `addToResourcePolicy(...)` call can be dropped — this release
  supersedes it.

  Org logo uploads are unaffected: the browser still `PUT`s to S3 with a presigned URL. Uploaded logo keys are now
  versioned (`{organizationId}/logo-{timestamp}.{ext}`) so a replaced logo appears in the next email immediately instead
  of rendering from CloudFront cache.

### Migration

No schema change, no data migration, and no backfill. Organization logo URLs persisted by v1.5 keep resolving: only the
host is rewritten at read time, and the object stays at its original key.

**If your v1.5 deploy failed and rolled back**, check the stack status before doing anything — it decides whether any
cleanup is needed at all:

- `UPDATE_ROLLBACK_COMPLETE` — an update failed on a deployment that already existed. The stack is intact and updatable,
  so **deploy v1.5.1 straight over it; nothing needs deleting.** This is the usual case when upgrading.
- `ROLLBACK_COMPLETE` — the stack's first creation failed. CloudFormation cannot update this state, so the stack must be
  deleted first, which leaves the `{namePrefix}-*` DynamoDB tables behind with deletion protection enabled.

See [§7.1 Recovering from a failed deploy](./docs/deployment/upgrading.md#71-recovering-from-a-failed-deploy) for both
paths, including the one case that can still block a redeploy: a table the failed release _added_ is retained rather
than deleted during a rollback, so it can be left orphaned and must be removed before deploying again.

## [v1.5] — Back-End API stack split

Released 2026-09-02.

> **DATA-LOSS HAZARD for existing deployments.** See
> [`docs/operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md`](./docs/operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md)
> BEFORE merging or deploying this release.

### Summary

The back-end CloudFormation topology is split to stay under the 500-resource-per-stack limit. The previous single
`*-main-back-end-stack` (which aggregated `easy-genomics`, `aws-healthomics`, `nf-tower`, auth, VPC, data provisioning,
etc.) now synthesizes as multiple top-level stacks:

- `*-main-back-end-stack` — shared platform infra (VPC, KMS, Cognito) + the `aws-healthomics` and `nf-tower` REST API.
- `*-easy-genomics-api-stack` — the easy-genomics REST API, Lambdas, SNS/SQS, DynamoDB tables, and data provisioning.
- `*-api-domain-stack` (optional) — custom domain + base-path routing when `apiDomainName`, `awsApiCertificateArn`, and
  `awsHostedZoneId` are configured.

This is a **breaking CloudFormation change** for any environment that has already been deployed. The eight easy-genomics
DynamoDB tables must be migrated from the old nested stack to the new top-level stack via `cdk import`; a plain
`cdk deploy --all` of the new code against an un-migrated environment is destructive.

### Added

- `packages/back-end/src/infra/stacks/easy-genomics-api-stack.ts` — new top-level stack owning the easy-genomics REST
  API and its dependencies.
- `packages/back-end/src/infra/stacks/api-domain-stack.ts` — optional shared-domain fan-out stack for presenting the
  split REST APIs behind a single custom domain.
- `packages/back-end/src/infra/guardrails/stack-resource-budget.ts` — synth-time guardrail that fails the build if any
  synthesized stack approaches the CloudFormation 500-resource hard limit.
- `packages/back-end/scripts/preflight-deletion-protection.ts` — pre-deploy safety check wired into the back-end
  `deploy` / `build-and-deploy` tasks. Runs two checks back-to-back before handing control to `cdk deploy`:

  1. **Table arming.** If any easy-genomics DynamoDB table is missing deletion protection or PITR, the preflight
     auto-executes Phase 0 of the migration (on-demand backup, `dynamodb:UpdateTable DeletionProtectionEnabled=true`,
     and `dynamodb:UpdateContinuousBackups PointInTimeRecoveryEnabled=true`) and halts the deploy with a clear "Phase 0
     done, now do Phases 1-5" report.
  2. **Migration state.** If every table is already compliant, the preflight queries CloudFormation for the resources of
     `*-main-back-end-stack`. If the easy-genomics nested stack is still present, the migration is pending and the
     preflight halts the deploy with a friendly "migration pending" report instead of letting `cdk deploy` trigger the
     noisy CloudFormation rollback that would otherwise fire when DynamoDB rejects the nested-stack `DeleteTable` calls.
     If CloudFormation is unreachable (expired credentials, missing `cloudformation:ListStackResources` permission,
     throttling), the preflight fails closed — `cdk deploy` would have failed a moment later anyway on its own first CFN
     call, and halting here produces a much clearer error.

  Pass `--no-auto-arm` for read-only behaviour on check 1 (fails with manual CLI fix-up commands instead of mutating
  anything) if the deploying principal isn't authorised to arm. There is intentionally no full-bypass flag: tables that
  don't exist yet are already a no-op for the preflight, so fresh / greenfield deploys complete silently without needing
  one.

- AWS SDK-backed `AwsCustomResource` arming in `dynamodb-construct.ts` that calls
  `dynamodb:UpdateTable DeletionProtectionEnabled=true` and
  `dynamodb:UpdateContinuousBackups PointInTimeRecoveryEnabled=true` on every deploy. Redundant for freshly-created
  tables (CDK properties already set the same flags) but critical for tables adopted via `cdk import`, where
  CloudFormation otherwise leaves the physical flags untouched.
- `docs/operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md` — full, environment-agnostic migration runbook
  covering pre-merge arming (Phase 0), post-merge CI behaviour, retain bridge (Phase 1), detach (Phase 2), `cdk import`
  (Phase 3), smoke-test (Phase 4), cleanup (Phase 5), and rollback procedures.
- Front-end `EASY_GENOMICS_API_URL` runtime override so split deployments can route easy-genomics traffic to the new
  API's invoke URL without affecting `aws-healthomics` / `nf-tower` calls.

### Changed

- `packages/back-end/src/infra/constructs/dynamodb-construct.ts` now unconditionally pins `RemovalPolicy.RETAIN`,
  `deletionProtection: true`, and `PointInTimeRecoveryEnabled: true` in **every** environment — `dev`, `demo`,
  `pre-prod`, and `prod`. Rationale is documented in the migration runbook:
  1. Non-prod runs of AWS HealthOmics workflows are expensive; losing the laboratory-run metadata in dev/demo costs real
     time and money to recreate.
  2. Keeping retain semantics uniform across envs means the migration is rehearsed end-to-end in lower environments
     before touching prod. The L1 `DeletionPolicy` / `UpdateReplacePolicy` are also explicitly overridden to `Retain` as
     belt-and-braces.
- `packages/back-end/src/infra/constructs/lambda-construct.ts` now requires an explicitly-owned API Gateway and
  validates route ownership at synth time. Stacks that don't own a REST API cannot accidentally register routes on a
  neighbour stack's API.
- Back-end `deploy` / `build-and-deploy` tasks gained a preflight step; `deploy` also now passes `--all` to `cdk deploy`
  so the CLI doesn't require the operator to name each synthesized stack.
- Front-end `HttpFactory` prefers `EASY_GENOMICS_API_URL` when set, falling back to `BASE_API_URL` for single-URL legacy
  deployments. Path prefixes (`/easy-genomics`, `/aws-healthomics`, `/nf-tower`) are unchanged.

### Migration

Every existing deployment — open-source self-hosted included — must follow the migration runbook in full. The TL;DR is:

1. **Phase 0 — arming (automatic):** the first time `pnpm run build-and-deploy` runs against an un-armed environment
   (locally or via CI), the preflight script takes an on-demand backup of every easy-genomics table, arms deletion
   protection, enables PITR, and halts the deploy with a clear "Phase 0 done, now do Phase 1–5" message. This is
   idempotent and zero-downtime. Sections 0.1–0.4 of the runbook document the equivalent AWS CLI commands if you'd
   rather do it by hand (for example, to pre-arm production before the split PR is merged).
2. **Post-merge CI behaviour:** until the per-environment migration completes, CI red-builds on every deploy. The first
   red-build arms the environment (see above). Subsequent red-builds fail inside CloudFormation: deletion protection
   rejects the `DeleteTable` calls, the old stack rolls back, the environment stays fully functional.
3. **At migration time, per environment:** execute Phases 1–5 of the runbook (retain-bridge deploy → detach →
   `cdk import` → smoke-test → cleanup).

Rolling back before Phase 3 is always safe because the tables are retained in-place with deletion protection; see the
`Rollback procedure` section of the runbook for the full matrix.

### Who does this affect

- **You have an existing Easy Genomics deployment:** yes, you must follow the runbook.
- **You're deploying Easy Genomics for the first time:** no migration needed and no special flags required. The
  preflight reports every easy-genomics table as "missing (fresh deploy; skipping)" and exits cleanly. All subsequent
  deploys will continue to pass the preflight because the new construct provisions tables with deletion protection +
  PITR from day one.
