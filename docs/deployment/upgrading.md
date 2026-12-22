# Upgrading Easy Genomics

This guide is for lab IT staff who run their own Easy Genomics deployment. DEPT® will notify you of new releases via
chat and share release notes. Once you have the target version, follow the procedure for your upgrade tier.

> Quick-jump: [Tier 1 — Routine](#3-tier-1-routine-upgrade) ·
> [Tier 2 — Additive DynamoDB](#4-tier-2-additive-dynamodb-changes) ·
> [Tier 3 — Breaking Migration](#5-tier-3-breaking-migration)

> **Dry-run notice:** This procedure has not yet been validated end-to-end against a live staging environment. Follow it
> as best-knowledge guidance and report any discrepancies to DEPT®.

---

## 1. Find Your Upgrade Tier

### 1.1 Determine your current version

In your local clone of the repository:

```bash
git describe --tags
```

Or check your deployment's GitHub [Releases](https://github.com/dept/easy-genomics/releases) page to see the latest tag.

### 1.2 Find the target version

DEPT® will share release notes with you when a new version is ready. You can also browse
[GitHub Releases](https://github.com/dept/easy-genomics/releases) directly.

### 1.3 Classify your upgrade

Look up your upgrade pair in the [Version Compatibility Matrix](#8-version-compatibility-matrix) at the bottom of this
page. Every row is labelled **Tier 1**, **Tier 2**, or **Tier 3**.

| Tier                       | What it means                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| **1 — Routine**            | CDK / front-end changes only. No DynamoDB schema changes.                                  |
| **2 — Additive DynamoDB**  | New tables, new streams, new TTL fields, or new GSIs added. Existing data is untouched.    |
| **3 — Breaking Migration** | CloudFormation topology change or one-way data migration. A dedicated runbook is required. |

---

## 2. Pre-Upgrade Checklist (all tiers)

Complete this before starting any upgrade procedure.

- [ ] **AWS credentials are valid.**
  ```bash
  aws sts get-caller-identity
  ```
- [ ] **Your credentials can read the back-end stack outputs.** From v1.5.3 the front-end build resolves both API URLs
      from CloudFormation, so it needs `cloudformation:DescribeStacks` (it no longer needs `apigateway:GET`). Most
      operators already hold this from deploying the back-end.

  ```bash
  aws cloudformation describe-stacks --stack-name "${ENV_TYPE}-${ENV_NAME}-main-back-end-stack" \
    --query 'Stacks[0].Outputs[?OutputKey==`ApiGatewayRestApiUrl`].OutputValue' --output text
  ```

  If this is denied, the build warns and falls back to whatever URLs you supply by hand rather than failing — but it can
  no longer detect a stale override, so grant the permission if you can.

- [ ] **No workflow runs are actively processing.** In-flight runs may lose status updates during the deploy window.
      Check the Easy Genomics UI and wait for any running jobs to finish or be cancelled.
- [ ] **Record your current version.**
  ```bash
  git describe --tags   # save this; you will need it if you roll back
  ```
- [ ] **Your working copy is clean.** `git status` should show no local changes. If you have patched anything locally,
      set it aside with `git stash push -m pre-upgrade` before checking out the new tag: a local edit to an
      infrastructure file can silently conflict with the new release.
- [ ] **`AWS_API_GATEWAY_URL` is not set to a raw API Gateway invoke URL.**

  ```bash
  env | grep AWS_API_GATEWAY_URL   # note the value, if any
  ```

  Check your shell profile and any deploy scripts or notes too, in case the export was made permanent. What to do
  depends on the value:

  | Value                                                 | Action                              |
  | ----------------------------------------------------- | ----------------------------------- |
  | Not set                                               | Nothing to do.                      |
  | `https://<id>.execute-api.<region>.amazonaws.com/...` | `unset AWS_API_GATEWAY_URL`         |
  | Your own domain, e.g. `https://api.yourlab.org`       | **Keep it.** See the warning below. |

  From v1.5.3 both API URLs are read from the back-end CloudFormation stack outputs, so a raw invoke URL no longer needs
  to be set by hand — and if it holds a stale value it overrides the correct one. The build stops with an error naming
  the variable rather than deploying something broken, but unsetting it first saves a failed run.

  > **If you front the platform API with a custom domain, keep `AWS_API_GATEWAY_URL` set to that domain.** There is no
  > `easy-genomics.yaml` field for it, so the export is the only way to supply it. Unsetting it rebuilds the front-end
  > against the raw invoke URL, which bypasses the domain and anything attached to it (WAF rules, IP allowlists, CORS
  > expectations). The build recognises a non-invoke-URL value as a custom domain and will not tell you to unset it.

  Optional: you can delete `aws-easy-genomics-api-url` from `config/easy-genomics.yaml`. It is read from the stack as
  well now. Keep it only if that API is likewise fronted by a custom domain.

- [ ] **Tier 2 and Tier 3 only:** Notify lab users of a maintenance window (~15 min for Tier 2, longer for Tier 3 — see
      the runbook).

---

## 3. Tier 1: Routine Upgrade

No infrastructure or schema changes. Rolling deploy; no downtime expected.

> **Deploy command:** `pnpm run build-and-deploy-no-tests` is the command to use, here and in every guide. It builds and
> deploys the whole solution without running the unit test suite, which a deploy does not need: the suite is
> memory-hungry, and on a machine with less RAM than a CI runner the operating system has killed it part-way through,
> failing the deploy before anything was deployed. The suite still runs in DEPT's release pipeline, so the release you
> are deploying has already been tested.

**Steps**

1. Fetch the new tag and check it out:
   ```bash
   git fetch --tags
   git checkout <target-tag>    # e.g. git checkout v1.3.1
   ```
2. Install dependencies:
   ```bash
   pnpm install
   ```
3. Deploy:
   ```bash
   pnpm run build-and-deploy-no-tests
   ```
   The deploy may pause and ask you to approve IAM or security-group changes (it runs with
   `--require-approval any-change`). Approve when the listed changes match the release notes.
4. Run [post-upgrade smoke tests](#6-post-upgrade-smoke-tests).
5. Confirm with users that the app is working normally.

> **Note:** `pnpm run build-and-deploy-no-tests` may run one or more pending data migrations automatically as part of
> the deploy (see `packages/back-end/scripts/README.md`). These are opt-in, idempotent, and tracked so each runs at most
> once per environment — no separate action is required.

**Rollback**

Always safe. Check out the previous tag and redeploy:

```bash
git checkout <previous-tag>
pnpm install
pnpm run build-and-deploy-no-tests
```

---

## 4. Tier 2: Additive DynamoDB Changes

New tables, streams, TTL fields, or GSIs are added. All changes are purely additive — existing data is untouched. Expect
a ~5–10 min deploy window during which old and new application code may briefly coexist.

**Steps**

1. Complete the [pre-upgrade checklist](#2-pre-upgrade-checklist-all-tiers).

2. Set convenience variables (substitute your environment values):

   ```bash
   export AWS_REGION=us-east-1
   export ENV_TYPE=prod            # dev | demo | pre-prod | prod
   export ENV_NAME=acme            # value of env-name in easy-genomics.yaml
   export NAME_PREFIX="${ENV_TYPE}-${ENV_NAME}"
   ```

3. Take an on-demand backup of all DynamoDB tables:

   ```bash
   for TABLE in \
     organization laboratory user organization-user laboratory-user \
     laboratory-run unique-reference laboratory-workflow-access laboratory-data-tagging; do
     aws dynamodb create-backup \
       --table-name "${NAME_PREFIX}-${TABLE}-table" \
       --backup-name "${NAME_PREFIX}-${TABLE}-pre-upgrade-$(date +%Y%m%d)" \
       --region "$AWS_REGION" \
       --query 'BackupDetails.BackupStatus' \
       --output text
   done
   ```

   Each line should print `CREATING`. Backups complete asynchronously; you do not need to wait before proceeding.

4. Fetch the new tag and check it out:
   ```bash
   git fetch --tags
   git checkout <target-tag>
   ```
5. Install dependencies:
   ```bash
   pnpm install
   ```
6. Deploy:
   ```bash
   pnpm run build-and-deploy-no-tests
   ```
7. Run [post-upgrade smoke tests](#6-post-upgrade-smoke-tests).
8. Confirm with users that the app is working normally.

> **Note:** `pnpm run build-and-deploy-no-tests` may run one or more pending data migrations automatically as part of
> the deploy (see `packages/back-end/scripts/README.md`). These are opt-in, idempotent, and tracked so each runs at most
> once per environment — no separate action is required.

**DynamoDB notes**

- New tables are created automatically by CDK on first deploy. No manual setup is needed.
- All tables use `RemovalPolicy.RETAIN` with deletion protection enabled. A failed or interrupted deploy **cannot delete
  your data**.
- The `unique-reference-table` enforces uniqueness for organisation names and user emails. It is managed transactionally
  by the application — no operator action is needed on upgrade.
- LSIs (Local Secondary Indexes) cannot be added to an existing table. Any release that requires a new LSI on an
  existing table will be classified **Tier 3**, not Tier 2.

**Rollback**

Safe. Redeploy the previous tag:

```bash
git checkout <previous-tag>
pnpm install
pnpm run build-and-deploy-no-tests
```

New empty tables or attributes created by the failed/unwanted upgrade are orphaned but harmless. Delete them manually in
the AWS Console or via the CLI if you want a clean slate.

---

## 5. Tier 3: Breaking Migration

A CloudFormation topology change or one-way data migration is required. **A dedicated runbook is provided for each Tier
3 release.** Do not run any deploy command until you have read the runbook end-to-end.

| Breaking release                   | Runbook                                                                                                                                  |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| v1.4 → v1.5 (back-end stack split) | [`docs/operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md`](../operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md) |

**Rollback**

Rollback safety is phase-dependent. See the **Rollback procedure** section of the relevant runbook for the full decision
matrix. General rules:

- **Before Phase 3 (`cdk import`):** Redeploying the previous tag is always safe. Tables are retained in place with
  deletion protection; no data is at risk.
- **After Phase 3:** Forward-fix only. Tables have been re-parented into the new CloudFormation stack. Rolling back to
  the old stack would orphan the data.

---

## 6. Post-Upgrade Smoke Tests

Run these after every upgrade, regardless of tier, before announcing the upgrade complete to your users.

### 6.1 Application loads

Open the application URL in a browser (your `app-domain-name` from `easy-genomics.yaml`, or the `ApplicationUrl`
CloudFormation output). Confirm the login page renders without errors.

### 6.2 Authentication

Log in as the system admin account. Confirm the dashboard loads.

### 6.3 Data integrity

Verify that existing organisations and laboratories are visible in the UI. If you prefer a direct API check, first
obtain a Cognito ID token (via the Easy Genomics login flow or AWS CLI), then:

```bash
export API_URL=https://<your-api-domain>    # no trailing slash
export COGNITO_TOKEN=<id-token>

# Should return existing organisations — NOT an empty list
curl -s -H "Authorization: Bearer $COGNITO_TOKEN" \
  "${API_URL}/easy-genomics/organization/list-organizations" | jq '.totalItems'

# Should return existing laboratories
curl -s -H "Authorization: Bearer $COGNITO_TOKEN" \
  "${API_URL}/easy-genomics/laboratory/list-laboratories" | jq '.totalItems'
```

### 6.4 Front-end API URLs

The front-end talks to two separate APIs, and a build that points both at the same one leaves the platform working while
every workflow and run page returns 404. Both URLs are resolved automatically from the back-end CloudFormation stack
outputs, so no action is needed on a healthy upgrade — this check confirms it worked.

Open the generated `config/.env.nuxt` and confirm the two values differ:

```
AWS_API_GATEWAY_URL=https://<id-a>.execute-api.<region>.amazonaws.com/prod
AWS_EASY_GENOMICS_API_URL=https://<id-b>.execute-api.<region>.amazonaws.com/prod
```

`AWS_API_GATEWAY_URL` serves `/aws-healthomics` and `/nf-tower`; `AWS_EASY_GENOMICS_API_URL` serves `/easy-genomics`.
Despite its name, `AWS_API_GATEWAY_URL` is **not** the platform API. The build prints both values with their source and
what each one serves, so the build log is the quicker place to check.

If either value looks wrong, see the `AWS_API_GATEWAY_URL` item in the
[pre-upgrade checklist](#2-pre-upgrade-checklist-all-tiers). Editing `config/.env.nuxt` directly has no effect — the
build regenerates it before reading it, and a variable already exported in your shell wins over the file.

On a deployment fronted by a custom domain the two values are your domain and the easy-genomics API URL, not two invoke
URLs. That is expected; the check is that they are not the _same_ value.

After a deploy, hard-reload the application in your browser (Cmd-Shift-R / Ctrl-Shift-R). The API URL is compiled into
the JavaScript bundle, so a cached page keeps calling the old API even after a correct deploy.

### 6.5 CloudWatch error check

In the AWS Console, go to **CloudWatch → Log Groups**. Filter by `${ENV_TYPE}-${ENV_NAME}` and review the last 15
minutes across all Lambda log groups. No `ERROR`-level entries should appear after a healthy deploy.

---

## 7. Rollback Reference

| Tier                  | Redeploy previous tag? | Notes                                                                      |
| --------------------- | ---------------------- | -------------------------------------------------------------------------- |
| 1 — Routine           | ✅ Always safe         | No caveats.                                                                |
| 2 — Additive DynamoDB | ✅ Safe                | Orphaned empty tables/attributes are harmless; delete manually if desired. |
| 3 — Breaking          | ⚠️ Phase-dependent     | Before Phase 3: safe. After Phase 3: forward-fix only. See runbook.        |

### 7.1 Recovering from a failed deploy

The table above covers rolling **back** a release that deployed successfully. This section covers the different case: a
deploy that **never completed** and left CloudFormation mid-rollback.

**Start by reading the stack status. It decides everything, and two of the statuses look alike but mean opposite
things.**

```bash
aws cloudformation list-stacks \
  --query "StackSummaries[?starts_with(StackName,'<namePrefix>') && StackStatus!='DELETE_COMPLETE'].[StackName,StackStatus]" \
  --output table
```

| Status                     | What happened                             | What to do                                                      |
| -------------------------- | ----------------------------------------- | --------------------------------------------------------------- |
| `UPDATE_ROLLBACK_COMPLETE` | An **update** failed on an existing stack | [§7.1.1](#711-a-failed-update) — just redeploy                  |
| `UPDATE_ROLLBACK_FAILED`   | The rollback itself could not finish      | [§7.1.2](#712-a-rollback-that-did-not-finish) — resume it first |
| `ROLLBACK_COMPLETE`        | The stack's **first creation** failed     | [§7.1.3](#713-a-failed-first-creation) — delete and redeploy    |

Only `ROLLBACK_COMPLETE` requires deletion. If your deployment already existed before the upgrade, you are almost
certainly in the first case, and **no cleanup is needed** — do not delete anything.

#### 7.1.1 A failed update

`UPDATE_ROLLBACK_COMPLETE` is a stable, updatable state. CloudFormation rolled the failed update back and your stack is
intact and running the previous version. Fix the cause, then deploy again as normal:

```bash
git fetch --tags && git checkout <target-tag>
pnpm install
pnpm run build-and-deploy-no-tests
```

**One caveat if the failed release added new DynamoDB tables.** Tables carry `RemovalPolicy.RETAIN`, so any table the
update created before failing is _released_ rather than deleted during the rollback — the physical table survives, but
the stack no longer tracks it. The next deploy then fails with `ResourceInUseException: Table already exists` for those
tables only. Check the ones the release introduces:

```bash
aws cloudformation describe-stack-resources --physical-resource-id <namePrefix>-<new>-table \
  --query "StackResources[?ResourceType=='AWS::DynamoDB::Table'].[StackName,LogicalResourceId]" --output text
```

A stack name means it is still tracked — do nothing. An error means it is orphaned. Such a table was created minutes
before the rollback and is empty, so deleting that specific table is safe; confirm with
`aws dynamodb scan --table-name <table> --select COUNT` before you do. **Never** apply this to a table that predates the
failed release.

#### 7.1.2 A rollback that did not finish

`UPDATE_ROLLBACK_FAILED` means CloudFormation could not complete the rollback, usually because a resource would not
delete. The stack accepts no updates until the rollback finishes:

```bash
aws cloudformation continue-update-rollback --stack-name <stack>

# If the same resource keeps blocking it, skip that resource and reconcile it afterwards:
aws cloudformation continue-update-rollback --stack-name <stack> \
  --resources-to-skip <LogicalResourceId>
```

Once it reaches `UPDATE_ROLLBACK_COMPLETE`, follow §7.1.1.

#### 7.1.3 A failed first creation

`ROLLBACK_COMPLETE` only occurs when a stack's **initial creation** failed. CloudFormation cannot update a stack in this
state at all — it must be deleted and recreated. This is the only case that requires deletion.

Find the affected root stacks and delete those; nested stacks go with their parent:

```bash
aws cloudformation delete-stack --stack-name <namePrefix>-easy-genomics-api-stack
aws cloudformation wait stack-delete-complete --stack-name <namePrefix>-easy-genomics-api-stack
```

Delete in dependency order: `*-easy-genomics-api-stack` imports Cognito and KMS values from `*-main-back-end-stack`, so
the api stack goes first. Leave the shared `CDKToolkit` bootstrap stack alone.

**Deleting the stack orphans the DynamoDB tables.** Tables are provisioned with `RemovalPolicy.RETAIN` **and**
`deletionProtection: true` unconditionally — deliberate data protection that does **not** depend on `env-type`, so it
applies to `dev` environments too. They survive the stack deletion (reported as `DELETE_SKIPPED` in the event log) and
keep their explicit names, so the next deploy fails with `ResourceInUseException: Table already exists`.

If the failed deploy was for a **fresh environment with no data worth keeping**, remove them:

```bash
# READ THIS LIST FIRST and confirm every entry belongs to the environment you intend to destroy
aws dynamodb list-tables --query "TableNames[?starts_with(@,'<namePrefix>-')]" --output text

for t in $(aws dynamodb list-tables --query "TableNames[?starts_with(@,'<namePrefix>-')]" --output text); do
  aws dynamodb update-table --table-name "$t" --no-deletion-protection-enabled
  aws dynamodb delete-table --table-name "$t"
done
```

> **On an environment with real data, do not run the loop above.** Adopt the existing tables into the new stack with
> `cdk import` instead, following the same approach as a Tier 3 migration. Deleting a production table is not
> recoverable without a backup.

Before redeploying, also sweep other resources that carry `RETAIN` under the same name prefix:

```bash
aws s3api list-buckets --query "Buckets[?starts_with(Name,'<namePrefix>')].Name" --output text
aws logs describe-log-groups --log-group-name-prefix /aws/lambda/<namePrefix> \
  --query 'logGroups[].logGroupName' --output text
```

---

## 8. Version Compatibility Matrix

Use this table to find your upgrade tier. If you are skipping multiple versions (e.g. v1.2 → v1.4), use the highest tier
that appears in any of the intermediate steps.

| Upgrade         | Tier | Change summary                                                                                                                                                           | Runbook                                                                                             |
| --------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| v1.0.1 → v1.1   | 1    | UI only (skip button)                                                                                                                                                    | —                                                                                                   |
| v1.1 → v1.2     | 2    | Folder download as ZIP, sample sheet upload, smart search; new Lambda dependencies                                                                                       | —                                                                                                   |
| v1.2 → v1.2.1   | 1    | Build config fixes                                                                                                                                                       | —                                                                                                   |
| v1.2.1 → v1.2.2 | 1    | Workflow result file access patches                                                                                                                                      | —                                                                                                   |
| v1.2.2 → v1.3   | 2    | TTL added to `laboratory-run-table`; HealthOmics run tagging                                                                                                             | —                                                                                                   |
| v1.3 → v1.3.1   | 1    | Bug fixes                                                                                                                                                                | —                                                                                                   |
| v1.3.1 → v1.4   | 2    | New `laboratory-data-tagging-table`; DynamoDB stream on `laboratory-run-table`                                                                                           | —                                                                                                   |
| v1.4 → v1.5     | 3    | Back-end CloudFormation stack split; DynamoDB table re-parenting                                                                                                         | [EASY_GENOMICS_PROD_MIGRATION.md](../operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md) |
| v1.5 → v1.5.1   | 1    | `org-email-assets` bucket made private, served via a new CloudFront distribution (OAC); no data migration, no configuration change — drop any local BPA workaround patch | [§7.1](#71-recovering-from-a-failed-deploy) if your v1.5 deploy failed                              |
| v1.7 → v1.7.1   | 1    | `org-email-assets` bucket renamed to `{aws-account-id}-{namePrefix}-org-email-assets-bucket` so its name is globally unique; copy step if upgrading from v1.5 or later   | [CHANGELOG v1.7.1 migration](../../CHANGELOG.md#v171--account-scoped-org-email-assets-bucket)       |

> **Maintainers:** When a new release ships, add a row to this table, classify its tier, and — for Tier 3 releases — add
> the runbook to `docs/operations/migration-runbooks/` before tagging.

---

## 9. Maintainer: Cutting a Release

This section is for **DEPT® engineers** preparing a new Easy Genomics release. Lab operators do not need to read this.

### 9.1 Review what changed

```bash
export PREV_TAG=v1.4          # last released tag
export NEXT_TAG=v1.5          # tag you are about to cut

# Commit summary
git log ${PREV_TAG}..HEAD --oneline

# Infrastructure / CDK changes (tier signal)
git diff ${PREV_TAG}..HEAD -- packages/back-end/src/infra/

# DynamoDB table definitions specifically
git diff ${PREV_TAG}..HEAD -- \
  packages/back-end/src/infra/stacks/ \
  packages/back-end/src/infra/constructs/dynamodb-construct.ts
```

### 9.2 Classify the tier

Work through these rules in order — stop at the first match.

| Rule                                                                            | Tier  |
| ------------------------------------------------------------------------------- | ----- |
| Any CloudFormation stack topology change (stack added, removed, or renamed)     | **3** |
| Any LSI added to an existing table                                              | **3** |
| Any one-way data migration required (attribute rename, key format change, etc.) | **3** |
| Any new DynamoDB table, GSI, stream, or TTL attribute added                     | **2** |
| Front-end or Lambda changes only, no infra changes                              | **1** |

When in doubt, classify higher. A Tier 2 treated as Tier 1 skips the backup step; a Tier 3 treated as Tier 2 skips the
runbook entirely — both are dangerous.

### 9.3 Write the CHANGELOG entry

Add a new section above `## [Unreleased]` (or replace it if this is the unreleased content):

```markdown
## [vX.Y.Z] — <short title>

### Added

- …

### Changed

- …

### Fixed

- …

### Migration

<!-- Tier 2: describe any manual steps (usually none for additive changes) -->
<!-- Tier 3: include the hazard notice and runbook link, e.g.: -->
<!-- > **DATA-LOSS HAZARD for existing deployments.** See [runbook](./docs/operations/migration-runbooks/YOUR_RUNBOOK.md) BEFORE deploying. -->
```

### 9.4 Update the compatibility matrix

Add a row to the [Version Compatibility Matrix](#8-version-compatibility-matrix) table in this file:

```markdown
| v1.4 → v1.5 | 2 | <one-line change summary> | — |
```

For Tier 3 releases, add the runbook path in the last column and place the runbook file in
`docs/operations/migration-runbooks/` before tagging.

### 9.5 Tag and share

```bash
# Create a signed tag
git tag -s ${NEXT_TAG} -m "${NEXT_TAG}"
git push origin ${NEXT_TAG}
```

Then share the release notes with the lab via chat. Include:

- The new version tag (e.g. `v1.5`)
- The upgrade tier and what it means for them (routine / backup needed / follow the runbook)
- A link to this file for the full procedure
- Any Tier 3 runbook link if applicable
