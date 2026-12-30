# Manual test log

Running log of manual testing for changes whose error paths are not covered by the E2E suite. See
[Testing expectations](docs/development/contributing.md#testing-expectations). Happy paths belong in the Playwright E2E
suite; this file records the manual verification that sits outside it.

Each entry lists the change, the steps, and the outcome. Leave steps unchecked until they have actually been run, and
record the environment and date alongside the result.

---

## Migrate front-end auth from Amplify JS v5 to v6

Amplify JS v5 reaches end of support on 1 March 2027. The front-end used Amplify only for Cognito auth, across 6 files
and 11 `Auth.*` call sites. This change moves to `aws-amplify` v6 and drops `amazon-cognito-identity-js` and the unused
`@aws-amplify/ui-vue`.

Auth call sites now have unit coverage in `test/app/composables/useAuth.test.ts`, `test/app/repository/factory.test.ts`,
`test/app/stores/labs.test.ts`, `test/app/plugins/amplify.test.ts`, and the auth utils under `test/app/utils/`
(`auth-guard`, `amplify-auth-config`, `amplify-oauth-storage`, `string-utils`). End-to-end sign-in and Google SSO still
need a deployed Cognito pool.

Code constraints from the migration spike (full Q&A lives in the feature spec, not this repository):

- `getRefreshedToken` throws when Amplify returns no tokens after refresh, otherwise the Bearer header is dropped.
- Concurrent EG-110 retries share one module-scoped refresh in `factory.ts` so the token-store write is not raced.
- The OAuth listener is imported in `plugins/amplify.ts` before `Amplify.configure`.
- Sign-in distinguishes `NotAuthorizedException` on `error.name`, not `error.code`.

### Automated checks

| Check                                                                               | Result                                                                            |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `pnpm lint` (front-end)                                                             | Passes                                                                            |
| `pnpm test` (front-end)                                                             | Passes                                                                            |
| `npx nuxt build` (production)                                                       | Succeeds                                                                          |
| `grep -rn "amazon-cognito-identity-js\|@aws-amplify/ui-vue" packages/front-end/src` | No matches                                                                        |
| `npx tsc --noEmit`                                                                  | 43 pre-existing `TS6059` rootDir warnings about test files; none from this change |

### Manual steps

Run against a deployed environment with a real Cognito pool. Not yet executed. Google SSO, password sign-in, token
refresh, route guards, session carry-over, and `pnpm run test-e2e` on quality are merge-blocking. The boxes below cover
runtime verification only; Jest/lint/build are recorded in Automated checks.

- [ ] **Password sign-in, correct credentials** — sign in at `/signin`; lands on `/labs` with orgs loaded.
- [ ] **Password sign-in, wrong credentials** — shows "Incorrect email or password. Please try again.", _not_ the
      generic network toast. Covered by unit tests; still confirm in the browser.
- [ ] **Google SSO** — "Sign in with Google" completes through `auth/callback.vue` and lands on `/`. Confirm in the
      network tab that a request to `/oauth2/token` is actually made. **Test a production build, not `nuxt dev`.** The
      listener lives in `plugins/amplify.ts` (eager entry, before `Amplify.configure`); `/auth/callback` is exempt from
      the route guard. Failed exchange toasts and redirects to `/signin` (`handleOAuthCallback`, unit-tested).
- [ ] **Abandoned Google SSO** — click "Sign in with Google", then Back from the hosted UI. Password sign-in and
      navigation must not hang. Amplify's 5-minute `inflightOAuthDeadline` is the backstop; the app does not clear
      Amplify's inflight flag from other tabs. Do not start a second-tab sign-in while consent is still open.
- [ ] **Transparent token refresh** — with a session open, wait for the ID token to expire (or shorten pool token
      validity), then navigate. The user stays signed in, is not bounced to `/signin`, and sees no error toast.
- [ ] **Concurrent refresh** — trigger parallel requests that hit an `EG-110` retry (e.g. switch organisation, then
      immediately navigate). Amplify de-dupes the Cognito call; `factory.ts` serialises the token-store write across
      HttpFactory subclasses (unit-tested).
- [ ] **Sign out** — `signOut` → `/signin` clears the user store, resets analytics, and shows no spurious error toasts
      (the EGV-231 regression).
- [ ] **Route guarding** — signed-in on `/signin` → `/labs`; signed-out on an authed page → `/signin`;
      `/accept-invitation` and `/reset-password` token handling; superuser `/admin` redirects; `/auth/callback` is not
      bounced to `/signin` mid-exchange. Covered by `test/app/utils/auth-guard.test.ts`; still confirm in the browser.
- [ ] **Session after deploy** — confirm an existing v5 session either continues or asks for a single sign-in, then
      persists. Do not treat a forced re-login as guaranteed until this has been checked against a real pool.
- [ ] **Full E2E suite** on `quality` across all four user types (`pnpm run test-e2e`). Google SSO happy path stays
      manual-only (hosted UI); no Playwright case in this change.

### Operator comms (paste at v1.6 deploy)

Draft release-note text is in `CHANGELOG.md` under `[Unreleased]`. Paste the following into the operator Slack channel
when this front-end ships:

> _Easy Genomics — Amplify v6 auth upgrade (v1.6)_
>
> The next front-end deploy upgrades the Cognito client library (Amplify JS v5 → v6). After deploy, **you may be asked
> to sign in once**. Existing sessions are expected to carry over; if you are signed out, sign in again and the session
> should persist as before.
>
> No accounts, passwords, or data are affected.
>
> If someone is bounced to `/signin` on every subsequent page load, that is _not_ this migration — escalate it as a
> token-storage regression. Google SSO should still complete through `/auth/callback` onto `/`.
>
> No Cognito / CDK / user-pool change. Support line if asked: “authentication library upgrade — sign in if prompted, no
> other action needed.”

---

## Run result export APIs (backend)

Preview, enqueue, and poll endpoints copy or zip outputs from completed laboratory runs. There is no UI on this branch,
so Playwright E2E is deferred to the front-end follow-up. Unit tests cover auth 403, source/destination lab-prefix
confinement, ZIP size, empty output, expiry, SQS worker failure paths, lab manager/technician grants, IAM, and multipart
copy ranges. The worker uses a per-job FIFO group and a DLQ (`maxReceiveCount: 3`) so one large copy cannot block the
lab for a day. Expired `.exports/` jobs/archives are swept on the next enqueue.

### Manual steps

Run against a deployed environment with at least two completed runs in one lab. Not yet executed.

- [ ] **Preview** — POST `/laboratory/run/request-run-export-preview` for completed runs; `CanDownloadAsZip` is true
      under 5 GB and false above it; `work/` and `.exports/` objects are omitted.
- [ ] **Unauthorized caller** — a user without org/lab access gets 403 on preview, enqueue, and status; no SQS message.
- [ ] **Cross-lab source** — a completed run whose `OutputS3Url` sits under another org/lab prefix is rejected (403);
      listing/copy does not run.
- [ ] **ZIP download** — enqueue `Destination: Download`, poll status until COMPLETED, download the presigned ZIP.
      Single-run filename includes the run name; files sit under one `{runName}-{runId}/` folder.
- [ ] **S3 copy** — enqueue without `DestinationPrefix`; objects land at `{org}/{lab}/exports/{runName}-{runId}/...`
      (not a double-nested run folder). Custom prefixes stay under the lab root and still get a per-run subfolder.
- [ ] **ZIP over 5 GB** — enqueue Download for oversized output returns 400; S3/LIMS still works.
- [ ] **Expired job** — after one hour, status poll returns 400 and the archive/status objects are deleted.
- [ ] **Cleanup sweep** — request a second export after the first ZIP expires; the previous archive under
      `.exports/archives/` is gone.
- [ ] **Large S3 copy timeout** — a huge multi-run S3 export fails with a timeout message rather than leaving PROCESSING
      forever; other labs/jobs can still enqueue.
- [ ] **E2E** — add a Playwright happy path (preview → enqueue → status) with the UI PR.

---

## Workflow key outputs (declare, download, send)

Lab managers declare selected-result patterns per HealthOmics workflow. Lab Settings → Connections turns Copy to S3 and
Microreact on/off for the lab (plus S3 destinations and the Microreact token). Completed runs send from Selected
results: download, or Send to… S3 / Microreact. When Copy to S3 is on and a results bucket is set, every completed
HealthOmics run also auto-copies all declared results into `<run name>-<run id>/` under that bucket. Microreact is never
automatic. Unit tests cover pattern matching, enqueue/copy, destination validation, and technician access. Playwright
E2E for the send path is still outstanding.

### Manual steps

Run against a deployed environment with a completed HealthOmics run that has output files. Not yet executed.

- [ ] **Declare** — on a completed HealthOmics run All files → Mark results (or Selected results → Mark more); save;
      patterns appear for later runs of the same workflow.
- [ ] **Technician declare** — a technician can save selected results.
- [ ] **Connections Copy to S3** — Lab Settings → Connections: turn Copy to S3 on, set a results bucket and at least one
      named destination; reload keeps them.
- [ ] **Connections Microreact** — turn Microreact on with a token saved; without a token the Send dialog disables
      Microreact and links to Connections.
- [ ] **Invalid destination URI** — a non-`s3://` URI in Connections is rejected and not saved.
- [ ] **Lab-data prefix blocked** — a destination under `{orgId}/{labId}/` is rejected (400) and the worker will not
      copy there.
- [ ] **Foreign output prefix** — a run whose OutputS3Url sits outside `{OrganizationId}/{LaboratoryId}/` cannot list or
      send selected results.
- [ ] **Download** — Download one result / zip selected works under the 1000-file-per-role and 2000-key zip-all caps;
      above either cap the UI toasts instead of silently omitting files.
- [ ] **Empty matches** — a pattern that matches nothing on this run shows zero files; zip is not offered.
- [ ] **Auto-copy to results bucket** — with Copy to S3 on and a results bucket set, a newly completed HealthOmics run
      shows a Copied/Sending row on the Delivery card under Selected results.
- [ ] **Send to S3** — tick results → Send to… → choose a lab destination → Delivery card shows Sending then Copied
      under `<prefix>/<run name>-<run id>/`.
- [ ] **Send to Microreact** — tick a CSV/TSV metadata result (+ optional Newick trees) → Send to… → Microreact;
      Delivery card shows the project link when it succeeds.
- [ ] **Send both** — one Send to… with S3 and Microreact queues both; statuses update independently.
- [ ] **Rejected / missing token at send** — remove the token, then send to Microreact; run records Failed with a clear
      message.
- [ ] **No matching metadata file** — Microreact metadata pattern matches nothing; export fails with that message.
- [ ] **Oversize files** — a matching file over 10 MB (or files totaling over 25 MB) fails without calling Microreact.
- [ ] **Failed enqueue** — if SQS delivery enqueue fails after the run is already COMPLETED, a status-check retry still
      delivers (notification is not stamped until enqueue succeeds).
- [ ] **E2E outstanding** — lab-manager Playwright: declare selected results → Send to S3 (and Microreact with token)
      from a completed HealthOmics run.

---

## Create HealthOmics workflow — preselected parameter file

The parameter selector defaults to "Upload JSON file" (`FILE`). The ZIP and JSON inputs are native file inputs, so
choosing a file does not emit a `UForm` change event. Create Workflow stayed disabled until the user opened that
dropdown and chose FILE again. `onWorkflowZipChange` and `onParameterTemplateFileChange` in
`EGCreateOmicsWorkflowForm.vue` now call `validate(path, { silent: true })` on the form ref, which reruns the existing
validator and updates `canSubmit`.

Front-end Jest cannot mount this component. There is no Playwright spec for create-workflow. The steps below are the
manual check.

### Manual steps

Sign in as a lab manager or above, against a lab that can create HealthOmics workflows. Not yet executed (15 Oct 2026) —
this environment has no local Nuxt config and no signed-in session.

- [ ] **Valid files, FILE left selected** — open Create Workflow, enter a name, leave "Upload JSON file" selected,
      upload a `.zip` then a `.json`. Create Workflow enables without opening the parameter dropdown.
- [ ] **Wrong parameter extension** — upload a non-`.json` parameter file. Create Workflow stays disabled, and the
      parameter file field shows an error.
- [ ] **Wrong ZIP extension** — upload a non-`.zip` definition. Create Workflow stays disabled, and the ZIP field shows
      an error.

---

## Data Collections — samples made only of FASTA files (EGV-331)

A sample holding only FASTA files was saved as `single_end`, so launching it failed with "Single-end sample requires at
least one FASTQ file." The Assembled preset's `assembly_fasta` column was never filled. This change adds an `assembled`
layout and a "One sample per FASTA file" grouping preset. The sheet maps `assembled` samples, and `single_end` samples
holding only FASTA, to `assembly_fasta`. A FASTA-only sample in a collection with a required read column gets an error
that names the mismatch. Unit tests in shared-lib cover grouping, layout and role mapping for `.fa`, `.fasta`, `.fna`
and `.fa.gz`. There is no Playwright spec for the import wizard or launch.

### Automated checks

| Check                    | Result                                            |
| ------------------------ | ------------------------------------------------- |
| `pnpm lint` (all three)  | Passes                                            |
| `pnpm test` (shared-lib) | 381 tests pass, including `openapi-guard.test.ts` |
| `pnpm test` (back-end)   | 1370 tests pass                                   |
| `pnpm test` (front-end)  | 350 tests pass                                    |

### Manual steps

Run on 16 Oct 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack). Signed in as
the lab-manager test user, in Test Laboratory. Test files: `WI-01.fasta`, `WI-02.fa`, `WI-03.fna`, `WI-04.fa.gz`,
`WI-05.fasta`.

- [x] **Group with the FASTA preset** — Import data, Upload from computer, all 5 files, then **One sample per FASTA
      file**. The regex fills with no typing, and 5 files give 5 samples.
- [x] **Review counts** — with WI-05 excluded, Review shows "0 paired · 0 single-end · 4 assembled" and no "needs
      review". Each row's status is `assembled`.
- [x] **Stored layout** — the 4 created samples list as `Layout: assembled`, `ContentsSummary: 1 file`.
- [x] **Assembled launch** — an Assembled collection of the 4 samples, then Launch Workflow, then Continue. No error,
      and the run wizard opens with the sheet as `input`. The sheet is `sample,fasta` with one row per sample, and the
      URIs end in `.fasta`, `.fa`, `.fna` and `.fa.gz`.
- [x] **Mismatch** — the same 4 samples in a Paired collection. Continue returns 400 EG-102, and the toast reads "WI-02:
      this sample holds an assembled genome (FASTA) and no FASTQ reads, but column "fastq_1" needs reads. Use a sequence
      collection with the Assembled preset." The run wizard does not open.
- [x] **Manual build pre-selects assembled** — Files tab, WI-05.fasta, Build sample manually. The layout is pre-selected
      as "Assembled genome (FASTA)".
- [x] **Fallback for a FASTA-only `single_end` sample** — WI-05 saved as Single-end, then put in an Assembled collection
      and launched. The request returns 200 and the sheet row is `WI-05,s3://…/WI-05.fasta`.
- [x] **FASTQ unchanged** — paired fixtures `NA1287820K_R1_001.fastq.gz` and `_R2_` with the default preset. Review
      shows "1 paired · 0 single-end" and no assembled count. A Paired collection launches with `sample,fastq_1,fastq_2`
      and R1 and R2 in place.
- [x] **Upload picker accepts `.fna`** — found during this run: the upload input's `accept` list omitted `.fna`, so the
      file dialog could not pick one (drag and drop worked). The list now includes `.fna`, and the running wizard reads
      `.fastq,.fq,.gz,.fasta,.fa,.fna,.fa.gz`.

---

## Data Collections — import wizard "Folder" field, blank in an allowed folder (EGV-329, EGV-334)

The S3 source step's "Prefix" field is now labelled "Folder", and the listing notices say "folder". When Search in is an
allowed folder, Folder may be left blank to list the allowed folder itself, and the import label defaults to that
folder's name. In this lab's own folder, a Folder that is blank, spaces only or slashes only still disables Continue.
Front-end unit tests cover the Continue rule, the label default and the notice copy. There is no Playwright spec for the
import wizard.

### Automated checks

| Check                   | Result         |
| ----------------------- | -------------- |
| `pnpm lint` (front-end) | Passes         |
| `pnpm test` (front-end) | 365 tests pass |

### Manual steps

Run on 19 Oct 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack). Signed in as
the lab-manager test user in Test Laboratory, and as the system-admin test user for S3 access. Test files:
`NA1287820K_R1_001.fastq.gz` and `_R2_` in `egv-329-qa/` at the root of the dev-demo lab bucket, set as the lab's
allowed folder for the run.

- [x] **Copy** — the field reads **Folder**, with hint "inside this lab's folder" and placeholder `sequencing/run-1/`.
      `does-not-exist` → Continue shows "No files found in s3://…/does-not-exist/ — check the bucket and folder." No
      wizard step from Source to Confirm contains the word "prefix".
- [x] **Lab folder, blank** — with Search in = This lab's folder, a Folder that is empty, spaces only, `/`, or a slash
      with spaces around it shows the `*` and "Enter a folder to continue.", and Continue is disabled.
- [x] **Lab folder, typed** — `aws-healthomics/` lists 128 files. The listing request's `S3Prefix` is
      `{org}/{lab}/aws-healthomics/`, the same as on `development`, and the back-end is unchanged.
- [x] **Allowed folder, blank** — with Search in = `egv-329-qa/`: no `*`, no help line, hint "optional, inside
      egv-329-qa/", and Searches `s3://851725267090-dev-demo-lab-bucket/egv-329-qa/`. The same holds for spaces only,
      `/`, and a slash with spaces around it.
- [x] **Allowed folder import** — Continue lists the 2 top-level files as 1 paired sample. Confirm shows Source
      `s3://…/egv-329-qa/` and batch `egv-329-qa`. The import succeeds; `CopyJobs[].DestKey` is
      `{org}/{lab}/imports/egv-329-qa/NA1287820K_R1_001.fastq.gz` (and `_R2_`), and both copies exist in S3.
- [x] **Switching back** — with Folder blank, Search in → This lab's folder brings back the `*` and the help line, and
      Continue disables. Back to the allowed folder enables it. Changing the bucket and back resets Search in to This
      lab's folder, with Continue disabled.
- [x] **Clean up** — the allowed folder is cleared (the lab's grants read `allowedPrefixes: {}` again) and `egv-329-qa/`
      at the bucket root is deleted. The imported sample (batch `egv-329-qa`) and its `imports/egv-329-qa/` copies stay:
      samples can't be deleted, and the sample points at the copies.

---

## Data Collections — import wizard skips grouping for FASTA-only listings (EGV-332)

When a listing has FASTA files and no FASTQ, the import wizard applies the "One sample per FASTA file" preset and goes
from Source straight to Tags. Back still reaches Group files with that preset selected. Review hides the paired and
single-end counts and lists the files that matched nothing. A truncated listing never skips. FASTQ, mixed FASTA + FASTQ
and other-file listings keep the grouping step as before. Unit tests in shared-lib and front-end cover the detection and
the skip rule. There is no Playwright spec for the import wizard.

### Automated checks

| Check                               | Result         |
| ----------------------------------- | -------------- |
| `pnpm lint` (shared-lib, front-end) | Passes         |
| `pnpm test` (shared-lib)            | 402 tests pass |
| `pnpm test` (front-end)             | 365 tests pass |

### Manual steps

Run on 19 Oct 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack), stacked on
#985. Signed in as the lab-manager test user, in Test Laboratory. S3 test folders under the lab's `egv-332-qa/`:
`fasta/` (`WI-01.fasta`, `WI-02.fa`, `WI-03.fna`, `WI-04.fa.gz`, `WI-01.fasta.fai`, `WI-02.fa.gz.md5`), `fastq/`
(`NA1287820K_R1_001.fastq.gz` and `_R2_`), `mixed/` (the same R1 and R2 plus `ref.fa`) and `bam/` (`QA-01.bam`). Upload
files: `E332-01.fasta`, `E332-02.fa`, `E332-03.fna` and `E332-04.fa.gz`.

- [x] **S3, FASTA with sidecars** — `fasta/` → Continue lands on Tags. Review shows "4 assembled" with no paired or
      single-end chip, and the unmatched notice lists `WI-01.fasta.fai` and `WI-02.fa.gz.md5`.
- [x] **Step stays reachable** — Back from Tags opens Group files with "One sample per FASTA file" selected ("From 6
      files → 4 samples"). Editing the regex to `(?<sample>WI-0[12])\.(?:fasta|fa)$` changes Review to "2 assembled".
- [x] **Re-list FASTQ** — back to Source, then `fastq/`. Group files opens on "R1 and R2 (any separator)", and Review
      shows "1 paired · 0 single-end".
- [x] **Mixed, unchanged** — `mixed/` opens Group files on the default preset with `ref.fa` unmatched. Review shows "1
      paired · 0 single-end".
- [x] **BAM only, unchanged** — `bam/` opens Group files on the default preset with 0 samples and `QA-01.bam` unmatched.
- [x] **Upload, FASTA only** — the 4 E332 files → Upload & continue lands on Tags, and Review shows "4 assembled".
      Create 4 samples sends `Layout: "assembled"` for each, and batch `egv-332-qa-upload` lists E332-01 to E332-04.
- [x] **Launch** — an Assembled collection of the 4 samples, then Launch Workflow, then Continue. The run wizard opens,
      and the sheet is `sample,fasta` with one row per sample, ending in `.fasta`, `.fa`, `.fna` and `.fa.gz`. No run
      was submitted.
- [ ] **Truncated listing** — covered by its unit test only; a 5000-key folder isn't worth building for QA.
- [x] **Clean up** — the collection and the `egv-332-qa/` S3 folder are deleted. The 4 samples stay, since samples can't
      be deleted.

## Data Collections — FASTA files imported together with FASTQ reads (EGV-340)

In a listing with FASTQ, a FASTA whose name without its extension is a sample ID, in the same folder, joins that sample
when it has both an R1 and an R2. The sample is saved as `paired_end_with_extras`. Any other FASTA joins no sample: a
notice on Group files and Review lists its S3 URI with a copy button, for use as a workflow parameter. Review counts
paired samples that gained a FASTA. Gzipped FASTA files reach a Reference FASTA sheet column. The Playwright spec
`lab-manager/Data_Collections_Import_Fasta_With_Fastq.spec.e2e.ts` covers the upload path up to Review.

### Automated checks

| Check                                                                  | Result                                         |
| ---------------------------------------------------------------------- | ---------------------------------------------- |
| `pnpm lint` (shared-lib, front-end)                                    | Passes                                         |
| `pnpm test` (shared-lib)                                               | 439 tests pass                                 |
| `pnpm test` (front-end)                                                | 384 tests pass                                 |
| `pnpm test` (back-end, pre-commit hook)                                | 1377 tests pass                                |
| `Data_Collections_Import_Fasta_With_Fastq.spec.e2e.ts` (local, branch) | Passes, with the lab name set to the local lab |

### Manual steps

Run on 26 Oct 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack). Signed in as
the lab-manager test user, in Test Laboratory. S3 test folder under the lab's `egv-340-qa/`: `A_R1.fastq.gz`,
`A_R2.fastq.gz`, `A.fasta`, `B_R1.fastq.gz`, `B_R2.fastq.gz`, `B.fa.gz` and `ref.fa`. Upload files: the same four FASTQ
files plus `ref.fa`; `C_R1.fastq.gz` and `C_R2.fastq.gz`; `D1.fasta` and `D2.fasta`.

- [x] **S3, same-name and shared FASTA** — `egv-340-qa/` → Group files shows "From 7 files → 2 samples" and a notice
      listing only `s3://<lab bucket>/<org>/<lab>/egv-340-qa/ref.fa`, with a copy button. Review shows "2 paired · 2
      with FASTA": A holds `A_R1`, `A_R2` and `A.fasta`; B holds `B_R1`, `B_R2` and `B.fa.gz`.
- [x] **Saved samples** — Copy & create 2 samples (batch `egv-340-qa-s3`) saves A and B as `paired_end_with_extras`, "3
      files · R1 + R2 + ref". The six read and FASTA files are copied to `{org}/{lab}/imports/egv-340-qa/`; `ref.fa` is
      not copied.
- [x] **Launch** — a collection of A and B with the Paired preset plus a custom `fasta` column (role Reference FASTA),
      then Launch Workflow, then Continue. The sheet is `sample,fastq_1,fastq_2,fasta`, with `A.fasta` and `B.fa.gz` in
      the `fasta` column. No run was submitted.
- [x] **Upload, shared FASTA** — the four FASTQ files plus `ref.fa` → "From 5 files → 2 samples". The notice lists
      `ref.fa` at its lab-bucket key under `aws-healthomics/<transaction>/`. Review shows "2 paired" with no FASTA
      count.
- [x] **Upload, FASTQ only, unchanged** — `C_R1` and `C_R2` → "From 2 files → 1 samples", no notice, Review "1 paired".
- [x] **Upload, FASTA only, unchanged** — `D1.fasta` and `D2.fasta` → the wizard lands on Tags, and Review shows "2
      assembled" with no notice.
- [ ] **Illumina-style names** — not handled: the sample ID keeps the `_S1_L001` suffix, so `A.fasta` stays shared.
      Covered by a unit test; follow-up ticket pending the client's file names.
- [x] **Clean up** — the collection and the `egv-340-qa/` S3 folder are deleted. Samples A and B stay, since samples
      can't be deleted, and the files from the three uploads stay in the lab bucket as unlinked files.

## S3 Lab Access — whole-bucket grants (EGV-333)

A system admin can tick **Whole bucket** on a lab's granted bucket. The lab can then import from any folder in it except
organization folders, typing the folder from the bucket root under **Search in → Whole bucket**. The grant is refused on
any lab's default bucket, only a system admin can set or clear it, and the read guard still refuses every organization
folder at list and copy time. The Playwright spec `sys-admin/S3_Lab_Access_Whole_Bucket.spec.e2e.ts` ticks the box and
discards the change, so it never alters shared S3 access.

### Automated checks

| Check                                                    | Result                                            |
| -------------------------------------------------------- | ------------------------------------------------- |
| `pnpm lint` (shared-lib, back-end, front-end)            | Passes                                            |
| `pnpm test` (shared-lib)                                 | 429 tests pass, including `openapi-guard.test.ts` |
| `pnpm test` (back-end)                                   | 1412 tests pass                                   |
| `pnpm test` (front-end)                                  | 396 tests pass                                    |
| `S3_Lab_Access_Whole_Bucket.spec.e2e.ts` (local, branch) | Passes                                            |

### Manual steps

Run on 26 Oct 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack), as the
system-admin, organization-admin and lab-manager test users, in Test Laboratory, which has "Enable new buckets by
default" on. The drop bucket is a data-tagged bucket that is no lab's default bucket. Test files in it:
`egv-333-qa/sequencer-drop/run-1/S1_R1_001.fastq.gz` and `_R2_001`, plus a decoy pair under a UUID-shaped organization
folder, `<uuid>/egv-333-decoy-lab/`. The local back-end runs with the developer's AWS credentials, so the deployed IAM
change (`dynamodb:Scan`) is covered by the infra test, not by this run.

- [x] **Checkbox follows the grant** — Whole bucket is enabled on a granted bucket, and disabled once access is revoked.
- [x] **Save** — with `/x/` typed in Allowed folder, ticking Whole bucket disables the field, and Save sends
      `{ granted: true, allowsWholeBucket: true }` with no folder. After a reload the box is ticked and the field is
      empty and disabled.
- [x] **Discard all** — unticking shows "1 laboratory has unsaved S3 access changes."; Discard all restores the tick.
- [x] **Refused on a default bucket** — ticking Whole bucket on the lab's default bucket and saving returns 400
      (EG-102), and the toast names the bucket: "Whole-bucket access is not allowed on <bucket>: it is a laboratory's
      default bucket".
- [x] **Organization admin** — sees Whole bucket and Allowed folder read-only.
- [x] **Wizard** — `list-granted-buckets` returns the drop bucket in `wholeBuckets`. Search in offers **Whole bucket**,
      the Folder hint reads "from the bucket root", and Continue stays disabled for a blank Folder and `/`.
- [x] **Tenancy** — Folder `<uuid>/egv-333-decoy-lab/` returns 403 (EG-103), shown as a toast: "S3 prefix must be inside
      this laboratory's folder or outside every organization's folder".
- [x] **Import** — Folder `egv-333-qa/sequencer-drop/run-1/` lists "From 2 files → 1 samples". Copy & create 1 samples
      (batch `egv-333-qa-whole-bucket`) creates the sample and copies both files to `{org}/{lab}/imports/run-1/`.
- [x] **Narrow grant unchanged** — after unticking and setting Allowed folder `egv-333-qa/sequencer-drop/run-1/`,
      `list-granted-buckets` returns it in `allowedPrefixes` with `wholeBuckets` empty, and a blank Folder lists the
      run.
- [x] **Mode switch** — with the box ticked and saved, the organization admin turns "Enable new buckets by default" off
      and back on, saving each time. The box stays ticked both times.
- [ ] **System admin mode switch** — not possible: saving "Enable new buckets by default" as a system admin returns 403
      from `update-laboratory`, which only allows organization admins. Existing behaviour, ticketed separately.
- [x] **Clean up** — the grant is unticked and saved, and the test files are deleted from the drop bucket. The `S1`
      sample stays, since samples can't be deleted.

---

## Admin S3 and Workflow access — system admins can save the default toggles (EGV-347)

On **Admin view → S3 access**, a system admin's save of **Enable new buckets by default** returned 403 "Unauthorized
access", because the toggle saves through `update-laboratory`, which accepted only the lab's organization admin. The
page's bucket grants save through `edit-s3-access-batch`, which already accepted system admins. **Workflow access**
saves **Enable new workflows by default** through the same endpoint. `update-laboratory` now accepts a system admin or
the organization admin of the lab's stored organization. Unit tests cover the system-admin path, the 403 for everyone
else, and the check running against the stored `OrganizationId`.

### Automated checks

| Check                  | Result          |
| ---------------------- | --------------- |
| `pnpm lint` (back-end) | Passes          |
| `pnpm test` (back-end) | 1378 tests pass |

### Manual steps

Run on 28 Oct 2026 by hand, against `development`'s local back-end and then the branch's (`dev-demo` stack). Signed in
as the system-admin test user, in Influenza Genomics.

- [x] **Reproduce on `development`** — S3 access, flip **Enable new buckets by default**, **Save all changes**. Returns
      403 "Unauthorized access" and the toggle reverts on reload.
- [x] **S3 default on the branch** — the same save succeeds, and the toggle keeps its new value after a reload.
- [x] **Workflow default on the branch** — Workflow access, flip **Enable new workflows by default**, save, then flip it
      back and save. No 403, and the toggle keeps its value after a reload.
- [ ] **Quality** — on a lab with a whole-bucket grant, turn **Enable new buckets by default** off and on, saving each
      time. The grant survives both saves.

---

## Keep permanently on samples and files (EGV-387)

Permanent protection on a sample stays on the sample row. The retention sweep treats a file as permanent when that
file's `SampleIds` includes a permanent sample, so tagging, deleting a tag, or setting a batch must not drop those
links. The Files tab lock and expiry come from the data-collections store.

Not yet verified by hand. No E2E test was added.

### Manual steps

- [ ] **Sample on** — open Data Collections, Samples tab. Mark a sample **Keep permanently**. The sample shows the lock,
      and its expiry reads **Never**.
- [ ] **Sample off** — choose **Remove permanent**. The lock goes away and the expiry is no longer **Never**.
- [ ] **Files on** — open the Files tab. Select an unlinked file, choose **Keep permanently**. The row shows the lock
      and **Never**.
- [ ] **Files off** — choose **Remove permanent**. The lock goes away and the expiry is no longer **Never**.
- [ ] **Shared file** — a file that belongs to two samples stays protected after only one of those samples is unmarked.

---

## Run limits — review step shows the server's limit block at launch (EGV-382)

The review step shows a lab's run limits from the verdict the estimate call returns: a warning with "Launch anyway", a
block with launch disabled, a Samples row, and "Not enough runs to estimate". The server checks the limits again at
launch, so a run the review step allowed can still be refused when the lab's limits or run history changed in between.
That refusal (EG-339 or EG-340) must replace the review step's state with the server's block message instead of the
generic "Failed to submit" toast. Unit tests in the front-end cover every state and the limit-error detection. The E2E
spec `Run_Limits_Review_Lab_Manager.spec.e2e.ts` covers the sample block and "Launch anyway" on HealthOmics. This path
needs two users at once, so it is manual.

### Automated checks

| Check                   | Result         |
| ----------------------- | -------------- |
| `pnpm lint` (front-end) | Passes         |
| `pnpm test` (front-end) | 446 tests pass |

### Manual steps

Environment: Date:

- [ ] **Pass first** — as a lab technician, open the review step on a 2-sample HealthOmics run in a lab with no limits.
      No limit row or message shows, and the button reads "Launch Workflow Run".
- [ ] **Set a block in another tab** — as an organization admin, set `SamplesBlockAbove: 1` on the same lab.
- [ ] **Launch** — back on the review step, click **Launch Workflow Run**.
- [ ] **Server block shown** — the red "This run can't be launched" message shows the server's EG-340 text, launch is
      disabled, the label is not "Launch anyway", and exactly one toast shows the same text.
- [ ] **Seqera** — repeat on a Seqera pipeline review step. The result is the same.

---

## HealthOmics run Selected results / All files mark flow

HealthOmics completed runs use Overview / Selected results / All files pills. Mark results in All files opens a modal,
keeps existing selected results in the draft (including when opened via "Mark more" / `?declareKeyOutputs=1`), and Save
replaces the workflow definition with that full draft. Folder marks store `dir/*` and match every file under that
prefix, including nested paths.

### Automated checks

| Check                                                  | Result                                                                  |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `pnpm test` (shared-lib)                               | Description / parseKeyOutputsJson edge cases; whole-folder nested match |
| `pnpm test` (back-end key-outputs + toRunRelativePath) | Folder placeholders stay null; Description validation                   |
| `pnpm test` (front-end `s3-folder-stats`)              | Recursive folder count helper                                           |
| Lab Manager E2E test 13                                | All files + Mark results seeds existing selected-result count           |

### Manual steps

Environment: Date:

- [ ] **Seed preserved** — on a workflow that already has selected results, open a completed run → All files → Mark
      results (or Selected results → Mark more). Bottom bar shows the existing count before any new tick. Save without
      changes stays disabled; Cancel leaves the prior selected results intact.
- [ ] **Mark a folder** — tick a folder, set Name/Description, Mark. Selected results shows a match count that includes
      nested files (not "No matches"). Save, reopen Selected results / another run of the same workflow — the folder
      role is still there.
- [ ] **Mark a file + Expand/Collapse** — expand one folder by chevron (children load). Expand all / Collapse all
      toggles. Mark a file, Save, confirm it appears under Selected results.
- [ ] **Failed analysis UI** — open Overview on a failed HealthOmics run with a failed manual analysis. The analysis
      error text shows; stalled analysis still has **Check again**.

---

## Run limits — warned and blocked launches on Run costs (EGV-391)

Organization admins open the Warned and Blocked cards on Usage › Run costs to list each launch behind them. The list
comes from `list-run-limit-events`, which only organization and system admins may call. Events are recorded by the
estimate and launch handlers into the `run-limit-event` table added in the first EGV-391 PR.

### Automated checks

| Check                    | Result                                            |
| ------------------------ | ------------------------------------------------- |
| `pnpm lint` (front-end)  | Passes                                            |
| `pnpm test` (shared-lib) | 593 tests pass, including `openapi-guard.test.ts` |
| `pnpm test` (front-end)  | 579 tests pass                                    |

### Manual steps

Run on 26 Nov 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack), Default
Organization. The `run-limit-event` table is not deployed on `dev-demo` yet, so every list request fails there.

- [x] **Open the list** — org admin, Usage › Run costs › 30 days. The cards show Warned 1 (from the daily counts) and
      Blocked 0. Only the Warned card opens a list, and the slide-over is titled "Warned launches · Last 30 days".
- [x] **Failed load** — with the table missing, the request returns an error. Found during this run: the panel then read
      "None in this period." under a card showing 1. It now reads "Couldn't load these launches." with **Try again**,
      next to the error toast, and Try again sends the request again.
- [x] **Store registered** — found during this run: opening the slide-over threw
      `useRunLimitEventsStore is not     defined`, because the store was missing from `stores/index.ts`, where Nuxt
      auto-imports stores from. It is now registered there and cleared on sign-out.
- [x] **Lab manager** — `GET /easy-genomics/usage/list-run-limit-events?organizationId=…&period=30d&kind=blocked` with
      the lab-manager test user's token returns 403 EG-103.

Then on 26 Nov 2026, after both EGV-391 branches were deployed to `dev-demo`, with the branch's front-end against the
deployed API, Test Laboratory, workflow `k-florek/workshop-main`, collection `egv-372-sequence` (2 samples):

- [x] **Review block counted once** — limit Samples block above 1. The lab manager reached the review step three times
      (Previous step / Save & Continue). Each estimate returned `block`, and the table holds one `blocked` event (source
      `review`, reason `limitExceeded`, 2 samples). The day's `BlockedLaunches` is 1, and the estimate Lambda logged one
      `RUN_LIMIT_BLOCKED` line and no DynamoDB error.
- [x] **Warned launch recorded** — limits Samples warn above 1, block above 3. **Launch anyway** started HealthOmics run
      1485396 (cancelled straight after). The table holds one `warned` event with the run ID and run name, and the day's
      `WarnedRuns` is 1.
- [x] **Events listed** — org admin, Usage › Run costs › 30 days: the cards read Warned 1 and Blocked 1. Warned launches
      lists Lab Manager, Test Laboratory, "Samples 2 (limit 1)", "Run: egv-372-sequence" and the time; Blocked launches
      lists the same with "Over the limit".
- [x] **Counts recorded before the table existed** — not reproduced: the `dev-demo` totals table was recreated empty
      with this deploy, so every count has its event. Left as is: the window only exists during the first deploy.
- **Follow-up** — the lists show the workflow ID (`4995724`) instead of its name when the period has no finished run for
  that workflow. The name only reaches the daily totals row when a run's cost is added, and the Run costs table falls
  back the same way. Storing it with the warned and blocked counts would fix both.

Test Laboratory's limits were cleared afterwards, as they were before the run.

---

## Run costs — workflow names for warned and blocked launches (EGV-413)

A daily totals row only got a workflow name when a finished run's cost was added, so a workflow with only warned or
blocked launches in the period showed its ID on Run costs and in the launch lists. `RunCostsReportService` now names
such a workflow from the lab's newest named run of it, then the lab's per-workflow cost limit, then the ID. It reads
runs only for labs that still show a workflow by its ID.

### Automated checks

| Check                  | Result                                        |
| ---------------------- | --------------------------------------------- |
| `pnpm test` (back-end) | 1851 tests pass, including 7 new report tests |
| `pnpm lint` (back-end) | Passes                                        |

### Manual steps

Run on 26 Nov 2026 on `dev-demo`, back end from this branch combined with the EGV-391 branches, Default Organization,
Test Laboratory.

- [x] **Before** — with limit Samples block above 1, the lab manager reached the review step for `nf-core/demo-1.0.1` on
      the 2-sample collection `egv-372-sequence` and was blocked. The new totals row had no name, and `list-run-costs`
      returned `5734690` as the workflow name.
- [x] **After** — with this branch deployed, the same report returns `nf-core/demo-1.0.1`, named from the lab's latest
      run of that workflow. The Blocked launches list shows the name too, and the `list-run-costs` log has no errors, so
      the new run-table read is permitted.
- [x] **Named rows untouched** — `k-florek/workshop-main`, already named by its totals row, kept its name.

Test Laboratory's limits were cleared afterwards, as they were before the run.

---

## Remove files from a sample and delete a sample

Permanent samples stay protected: Manage files and Delete are hidden, and the API rejects both until **Keep
permanently** is turned off. Removing files uses each file's own bucket. Freed files show on the Files tab without
waiting for the scan cache to expire.

### Automated checks

- Back-end unit tests cover rejecting a Permanent sample, leaving the sample row in place when unlink or tag-map cleanup
  fails, and `clearMapsForDeletedSample` decrementing a tag count only when the map row was actually deleted.
- Front-end store tests cover listing sample files, putting removed keys back on the Files scan, and clearing that scan
  after a sample delete.
- E2E `Data_Collections_Manage_Sample_Files.spec.e2e.ts` opens Manage files and closes it. Not run here — it needs the
  deployed quality lab.

### Manual steps

Not run in this change. To verify on a lab with Data Collections:

- [ ] **Remove files** — Samples, open **Manage files** on a sample that is not Permanent, select a file, confirm. The
      count drops, and the file appears on the Files tab without Rescan.
- [ ] **Other bucket** — a file whose bucket is not the lab default still leaves the sample, and the success toast
      counts only the files that were removed.
- [ ] **Delete sample** — delete a non-Permanent sample. It leaves the list and any sequence collection that contained
      it. Its files show on the Files tab after switching tabs.
- [ ] **Permanent** — a sample marked **Keep permanently** has no Manage files or Delete action. Bulk **Delete** stays
      disabled while that sample is selected. **Remove permanent**, then delete, succeeds.
- [ ] **Confirmation** — the dialog says unlinked files may be deleted by the nightly sweep and cannot be recovered. It
      does not say a sample Permanent flag still protects the files.

---

## Sticky lab sidebar (EGV-431)

Nested lab pages keep the lab section sidebar. Arrow keys move between those links without leaving the page. Enter,
Space, or a click navigates. The content gutter follows the route, including an organization page and an admin lab page.

### Automated checks

- `packages/front-end/test/app/utils/lab-section-nav.test.ts` covers the admin lab route, `/labs/create/` with a
  trailing slash, an organization page, and a lab with only one platform enabled.

### Manual steps

Checked on 9 Dec 2026 on localhost, signed in as the QA admin, Post migration sample Lab, run `quick_run5`.

- [x] **Sidebar, no Back** — the run page shows the lab sections. No Back control.
- [x] **Arrow keys stay** — Down from Pipeline Runs moved focus to HealthOmics Workflows. The run page stayed open and
      no dialog appeared. Pipeline Runs stayed the selected section.
- [x] **Enter navigates** — Enter on HealthOmics Workflows opened that lab section.
- [x] **Click navigates** — from the run page, clicking Pipeline Runs opened that lab section.
- [x] **Lab page arrows** — on the lab page, Down still switches the section. Up, Home, End, and Space were not pressed.

---

## Data Collections — grouping regex preview rejects unsafe patterns (EGV-371)

The grouping regex preview ran every pattern it was given in the browser. A catastrophic-backtracking pattern such as
`(a|a)*$`, run against a filename like `aaaaaaaaaaaaaaaaaaaaaaaaaaa!.fastq.gz`, froze the tab. The preview now checks
the pattern with `isFilenameRegexSafe`, the same guard the server applies, before grouping. A rejected pattern shows a
message under the Regex field, clears the preview, and blocks continuing. An invalid pattern gets its own message, and
an empty one gets none. This applies to the import wizard's **Group files** step and the Files tab's **Group with
regex** modal.

### Automated checks

| Check                   | Result                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `pnpm lint` (front-end) | Passes                                                                                  |
| `pnpm test` (front-end) | 668 tests pass, including `useRegexGroupingPreview.test.ts` (16 tests)                  |
| Unsafe pattern not run  | `(a\|a)*$`, `(a\|a)*ass`, `^(a\|aa)+$` and `(a+)+$` never reach `groupFilenamesByRegex` |

### Manual steps

Run on 10 Dec 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack). Signed in as
the lab-manager test user, in Test Laboratory. Nothing was created or uploaded: the wizard used the existing
`abcdefg-hijklmn-opqrstuv-wxyz/` folder (an `_R1_001`/`_R2_001` pair) and the modal used two files already on the Files
tab.

- [x] **Wizard, unsafe pattern** — Import data, Amazon S3, that folder, Continue to pattern. Typing `(a|a)*$` shows
      "This pattern isn't allowed. Simplify any repeated group, such as (a|b)* or (a+)+, and keep it under 256
      characters." under Regex, the count reads 0 samples, and **Continue to tags** is disabled.
- [x] **Wizard, invalid pattern** — `(?<sample>` shows "This isn't a valid regular expression." and **Continue to tags**
      stays disabled.
- [x] **Wizard, preset after a rejected pattern** — `(a|a)*$`, then **\_R1 and \_R2**. The message clears, the count
      reads "From 3 files → 1 samples", and **Continue to tags** is enabled.
- [x] **Modal, unsafe pattern** — Files tab, two files selected, Group with regex. `(a+)+$` shows the same message, the
      "did not match" notice disappears, and **Continue to review** is disabled.
- [x] **Modal, invalid pattern** — `(?<sample>` shows the invalid message and **Continue to review** stays disabled.
- [ ] **Freeze reproduction** — not run, as it needs the ticket's `aaaa…!.fastq.gz` files uploaded to the shared lab
      bucket. The unit tests cover that filename.

Found during this run, not changed here: clicking the preset that is already highlighted after typing a custom pattern
does nothing, because presets apply only when the selection changes. Choosing a different preset works.

---

## Epidemiologist access and the Reports switch (EGV-448)

An organization admin turns Reports on from organization Settings. Epidemiologists are existing Easy Genomics users,
added by email on the Epidemiologists tab. Only an organization admin can add someone who is not yet a member; a lab
manager can only toggle people who are already in the organization. Turning the flag off removes the organization
membership only when an organization admin does it and that person is an active epidemiologist with no other role. An
organization admin, a member with labs, a pending invitee, and a deactivated member keep their membership. The Reports
switch sends the organization's current Seqera URL, and `update-organization` keeps the stored URL when a request omits
it and uses the default when it is blank.

Unit coverage: `edit-organization-epidemiologist.lambda.test.ts`, `platform-user-service.test.ts` (the token write),
`update-organization.lambda.test.ts`. No Playwright case. The boxes below are the happy path still to click through.

### Manual steps

Not yet run.

- [ ] **Reports switch** — Organization settings, Settings. Turn Reports on, then off. The organization's Seqera URL on
      that page is unchanged after each save.
- [ ] **Blank Seqera URL** — Organization details, clear **Default Seqera Endpoint URL** and save. After a reload the
      field shows the environment's default Seqera URL.
- [ ] **Add an epidemiologist** — As an organization admin, Epidemiologists tab, enter the email of an existing user who
      is not in the organization, in a different case (`Jane.Doe@lab.org` when the account is `jane.doe@lab.org`). They
      appear in the list with the toggle on. An unknown email shows "No Easy Genomics user has that email." and adds
      nobody.
- [ ] **Add by email, lab manager** — As a lab manager, the Epidemiologists tab has no email form. Only people already
      in the organization are listed.
- [ ] **Grant to an invited or deactivated member** — As an organization admin, enter the email of a pending invitee or
      a deactivated member. The error toast says only an active member can be granted the role, and nothing changes.
- [ ] **Clear the flag, organization admin** — Turn it off for an epidemiologist who is also an organization admin or a
      lab member. They stay in the organization. Turn it off for an active member who is only an epidemiologist. They
      leave the organization. Turn it off for a deactivated member who is only an epidemiologist. They stay,
      deactivated, and only the flag clears.
- [ ] **Clear the flag, lab manager** — As a lab manager, turn it off for a member who is only an epidemiologist. The
      flag clears and they stay in the organization.
- [ ] **Not an epidemiologist** — A pending invitee or a deactivated member who is not an epidemiologist stays in the
      organization if the toggle is switched off.
- [ ] **Reports nav** — After a token refresh, an active epidemiologist sees Reports only while the switch is on.

---

## Lab sharing rules for epidemiologists (EGV-449)

A lab manager opens the lab and sees a **Sharing** tab when Reports is on for the organization. That tab is not inside
Settings, which only an organization admin can open. Grants are saved on their own, so a lab settings save cannot put
them back. A lab manager marks which key output is the distance matrix. A technician can still edit labels, and that
save keeps the mark the lab manager set.

Unit coverage: `edit-laboratory-epidemiologist-sharing.lambda.test.ts`, `request-shared-laboratory-run.lambda.test.ts`,
`edit-workflow-key-outputs.lambda.test.ts`, `laboratory-service.test.ts`. No Playwright case.

### Manual steps

Not yet run. Reports is on, and the signed-in person is a lab manager of the lab and not only an organization admin.

- [ ] **Sharing tab** — Open the lab. Sharing is in the sidebar. Settings is absent. Turn on every completed run, one
      workflow, and one run. Refresh. The same grants are still on.
- [ ] **Distance matrix** — On a workflow's key outputs, tick Distance matrix and save. Reload. The tick is still there.
      Rename that output from Selected results and save. The tick is still there.
- [ ] **Technician** — Sign in as a lab technician. The Sharing tab is absent. Saving a key-output label does not clear
      a distance-matrix tick a lab manager already set, and the technician has no checkbox to add one.

---

## Pull a run's tree and distance matrix (EGV-451)

Choosing a shared run on the new-report page shows whether its tree and distance matrix are included. It does not
download the file contents. The contents route only reads `OutputS3Url` when that prefix starts at the run's own folder,
including a HealthOmics run's external-run folder. A tree is a Newick file. A distance matrix is served only from its
example path, so another CSV in the same folder is not returned.

Unit coverage: `request-shared-laboratory-run-results.lambda.test.ts`, `epidemiologist-sharing.test.ts`,
`s3-service.listing.test.ts`. No Playwright case.

### Manual steps

Not yet run. Reports is on, the signed-in person is an active epidemiologist, and a lab manager has shared a completed
run whose tree is a Newick file inside that run's folder.

- [ ] **Picker** — Reports, New report. Select the shared run. The row says whether the tree and the distance matrix are
      included. The browser does not download the file text.
- [ ] **Missing tree** — A shared run whose example tree is not in the run folder says the tree is missing. A CSV in
      that folder is not shown as the tree.

---

## Match lab sample IDs to cases (EGV-453)

Check matches runs in the browser. A sample ID from the selected run's tree (or its distance matrix, when the tree has
no tips) links to a case when it equals that case ID, or otherwise when it equals that case's Lab sample ID. Rows that
share a Case ID are one case. A blank Case ID is skipped, and matching waits until a Case ID column is chosen. Two
different Case IDs leave the isolate unmatched. Undo drops that one link. The line list is not uploaded.

Unit coverage: `case-match.test.ts`. No Playwright case.

### Manual steps

Not yet run. Reports is on, the signed-in person is an active epidemiologist, and a shared run has a Newick tree whose
tip names are sample IDs.

- [ ] **Same ID** — Map a Case ID column. An isolate whose sample ID equals one case ID appears under Matched, linked by
      Same ID.
- [ ] **Lab sample ID** — A sample ID that is not a case ID, and equals one case's Lab sample ID, is matched and the row
      names that column. A county, age, or date is not used. A value that only contains the ID is not matched. `S1` does
      not match `s1`.
- [ ] **Same case twice** — Two rows with the same Case ID are one case, so the isolate is matched.
- [ ] **Ambiguous** — A Lab sample ID that equals two different Case IDs is listed under Unmatched, with no case, and
      says more than one case.
- [ ] **Undo** — Undo moves that isolate to Unmatched and does not add a Match button.
- [ ] **No upload** — The browser requests the shared tree or matrix only. The line list is not in that request.

---

## Side by side view (EGV-454)

Side by side shows one selected run at a time. Tabs switch between that run’s tree and its distance matrix. A missing
file disables its tab and says why. The table is the lab sample ID plus the kept case columns, lined up by the Check
matches links. Unmatched rows keep the sample ID and blank case cells. Show only these limits the table. Clear selection
clears it. The tree tips or matrix lines for the selection are highlighted. The header counts matches and links back to
Check matches. Case cells are not sent on a request.

Unit coverage: `side-by-side.test.ts` and the existing Newick leaf test. No Playwright case.

### Manual steps

Not yet run. Reports is on, the signed-in person is an active epidemiologist, and at least two shared runs are selected.
One has a Newick tree and a distance matrix. One is missing a tree.

- [ ] **One run** — The tree tab draws that run’s tips beside the kept case columns. A second selected run is not on the
      same tree. Switching runs changes the tree.
- [ ] **Missing file** — The missing tree’s tab is disabled and says no tree was found. The distance matrix tab still
      opens.
- [ ] **Unmatched** — A sample ID with no link shows blank case cells.
- [ ] **Selection** — Selecting rows enables Show only these and Clear selection. Show only these hides the other table
      rows. The same sample IDs are highlighted on the tree or matrix. Clear selection restores the full table.
- [ ] **Check matches** — The header count matches the table, and Check matches scrolls back to that section.
- [ ] **No case upload** — While this section is open, requests contain the run ids only, not a case cell.

---

## PDF with chosen case columns (EGV-455)

Export PDF downloads one file to this computer. It is the side-by-side view on screen: the tree or distance matrix, the
rows currently shown, and the matched and unmatched counts. Columns in the PDF lists the kept case columns. The Case ID
column is always included and every other column starts unticked, so a case column is in the file only when it is
ticked. The last page lists the case columns included and the ones left out, names the run, how the IDs were matched,
and when the line list was loaded, and says that the case data was not stored. It does not name the line list file. The
file is not uploaded.

Unit coverage: `report-pdf.test.ts`. No Playwright case.

### Manual steps

Not yet run. Reports is on, the signed-in person is an active epidemiologist, a shared run with a tree and a distance
matrix is selected, and the line list has a Case ID column plus kept columns such as county, patient_name, and dob, with
accented values such as José Peña.

- [ ] **Download** — Export PDF saves one PDF. The browser does not send that file to Easy Genomics.
- [ ] **On screen** — The PDF shows the tree or matrix tab that is open, the matched and unmatched counts, and only the
      table rows on screen. Show only these limits those rows.
- [ ] **Chosen columns** — Columns in the PDF shows the Case ID column checked and disabled, and every other kept column
      unticked. With nothing ticked, the PDF table has Lab sample ID and the Case ID column only. Ticking county adds
      it, and the line under the checkboxes moves it from Left out to the PDF.
- [ ] **Reset** — Loading another file, or changing a column's use, unticks every column except Case ID.
- [ ] **Readable text** — Select a row so it is highlighted, then export the tree and the matrix. In Preview and Chrome
      the text after the highlight is black, é and ñ print correctly, and the matrix columns line up.
- [ ] **Methods** — The last page lists the case columns included and the ones kept on screen but left out, names the
      run, Same ID or the Lab sample ID column, when the line list was loaded, and that case data was not stored in Easy
      Genomics. It does not name the line list file.

---

## Save a project file and reopen it (EGV-456)

Save project downloads one file, then lists the project in this browser. The file has the kept line-list columns and
their rows, the column mapping, the undone matches, the selected run ids, the active run, and the selected rows. Columns
marked Not shown are left out. It does not include the tree or matrix text. The browser list keeps only the name,
description, status, last edited time, and run ids, per signed-in person and organization; no case rows are stored. Open
from the list asks for the project file. Opening a file restores the report in memory and does not add it to the list. A
run that is no longer shared, or that belongs to another organization, is named and its tree and matrix are not
requested. Export PDF marks a listed project Exported and lists nothing when the project was never saved. Nothing in the
file is sent to Easy Genomics.

Unit coverage: `report-project.test.ts`. No Playwright case.

### Manual steps

Not yet run. Reports is on, the signed-in person is an active epidemiologist, and one shared run is selected with a case
line list that has at least one Not shown column.

- [ ] **Save** — Save project downloads one JSON file. The file has no Not shown column. The Reports home lists the
      name, description, In progress, the run count, and the last edited time. Editing the description on the home list
      changes that time.
- [ ] **Browser storage** — In devtools, `localStorage` has `easy-genomics.report-projects.<user id>` with only names,
      dates, status, and run ids. No line-list value appears, and the old `easy-genomics.report-projects` key is not
      written.
- [ ] **Reopen** — Open from the home list asks for the project file. Choosing it returns to side by side with the same
      runs, kept columns, undone match, active run, selected rows, and the name and description from the list. Choosing
      another project's file opens that file and warns that it is not the chosen project. Open a project file inside the
      report does the same without the list.
- [ ] **Title** — A new report is titled New report. Open from the home list shows the project's name while it waits for
      the file, and the name from the file once it is chosen. Saving a new report shows its name.
- [ ] **No line list** — With a line list loaded, open a project saved without one. The line list is cleared.
- [ ] **Unavailable** — After a lab stops sharing that run, opening the file still shows the report. The run says it is
      no longer shared, and the browser does not request its tree or matrix. A file from another organization says its
      runs are from another organization. When the shared runs fail to load, no run is called no longer shared.
- [ ] **Exported** — Export PDF on a saved project changes the home list status to Exported. Export PDF before any save
      adds nothing to the list. Saving again without a change keeps Exported. Changing the line list, the runs, a match,
      the active run, or the selected rows, then saving, sets In progress.
- [ ] **Run unticked** — With two runs and rows selected on the shown run, untick that run. The other run shows with no
      selection, Show only off, and the Tree tab, or the Distance matrix tab when that run has no tree.
- [ ] **Delete** — Delete on the home list removes the project from the list. The downloaded file still opens.
- [ ] **Storage refused** — With site storage blocked or full, Save project still downloads the file and shows an error
      that the list could not be updated.
- [ ] **Other person** — Sign out and sign in as another epidemiologist of the same organization in this browser. The
      home list is empty. Signing back in as the first person shows their list.

---

## Uploads — same lab role check as other lab endpoints (EGV-447)

`create-file-upload-request` and `create-file-upload-sample-sheet` now run the role check the other lab endpoints use.
Right after the lab is loaded, the caller must be a system admin, an org admin of the lab's stored organization, or a
manager or technician in that lab; anyone else gets 403 before the bucket check or any S3 call.

### Automated checks

| Check                                | Result                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                                                      |
| `pnpm test` (back-end)               | 1957 tests pass, including the two new upload handler test files (12 tests) |
| `openapi-guard.test.ts` (shared-lib) | Passes                                                                      |

### Manual steps

Run on 17 Dec 2026 by calling the branch's local back-end directly (`dev-demo` stack), signed in as the lab-technician
test user, whose only lab is Test Laboratory. The sample sheet written by the own-lab call was deleted afterwards; the
upload request only returns presigned URLs and writes nothing.

- [x] **Upload request, own lab** — `create-file-upload-request` for Test Laboratory returns 200, with the key under
      Test Laboratory's folder.
- [x] **Sample sheet, own lab** — `create-file-upload-sample-sheet` for Test Laboratory returns 200, with the sheet
      under Test Laboratory's folder.
- [x] **Upload request, other lab** — the same call with Influenza Genomics' `LaboratoryId` returns 403 "Unauthorized
      access" (EG-103).
- [x] **Sample sheet, other lab** — the same call with Influenza Genomics' `LaboratoryId` returns 403 "Unauthorized
      access" (EG-103).
- [ ] **Quality** — as a lab technician, upload files and launch a run in your own lab. The upload and sample-sheet
      steps behave as before.

---

## Invitations — same org admin check as bulk invitations (EGV-460)

`create-user-invitation-request` now runs the check `create-bulk-user-invitation-requests` already uses: the caller must
be a system admin or an org admin of the organization in the request, otherwise 403. The check runs before the
organization is loaded, so the answer is the same whether or not the organization exists.

### Automated checks

| Check                                | Result                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                                                    |
| `pnpm test` (back-end)               | 1949 tests pass, including the new invitation handler test file (4 tests) |
| `openapi-guard.test.ts` (shared-lib) | Passes                                                                    |

### Manual steps

Run on 17 Dec 2026 by calling the branch's local back-end directly (`dev-demo` stack), signed in as the lab-technician
test user, who isn't an org admin. Both calls used an `example.com` address and were refused before any lookup, so no
user or invitation was created.

- [x] **Unknown organization** — a random `OrganizationId` returns 403 "Unauthorized access" (EG-103).
- [x] **Technician's own organization** — Test Laboratory's organization returns 403 "Unauthorized access" (EG-103).
- [ ] **Org admin** — on the organization's Users tab, invite an address you control. The invitation arrives, and
      **Resend invite** works on the pending row.
- [ ] **System admin** — the same from **Admin view → Organizations**.

---

## Data Collections — import wizard Folder help no longer covers the Folder input (EGV-410)

The info popover beside the import wizard's **Folder** label used to open below its icon, over the Folder input and the
"Searches …" line, and stay open while the pointer was on it, so a typed path was hidden. It now opens above the label
and no longer flips below. Before the fix this only showed in windows tall enough for the panel to fit under the label
(about 1050px); in shorter windows the browser already flipped it above.

### Automated checks

| Check                   | Result                                                                    |
| ----------------------- | ------------------------------------------------------------------------- |
| `pnpm lint` (front-end) | Passes                                                                    |
| `pnpm test` (front-end) | 676 tests pass. Nothing renders `.vue` files, so none cover this popover. |

### Manual steps

Run on 15 Dec 2026 with Playwright, against the branch's front-end and local back-end (`dev-demo` stack). Signed in as
the org-admin test user, in Test Laboratory: Data Collections, Import data, Amazon S3, the lab bucket, Folder field
focused. Nothing was imported, uploaded or created; the wizard stayed on the Source step. Window 1440×1400 unless
stated. Narrow and scrolled windows were not checked.

- [x] **Reproduced before the fix** — hovering the icon opened the panel at y 705–1067, over the Folder input (y
      702–734) and the "Searches …" line (y 766–782). At 1440×1000 the panel was already above the label (y 311–673), so
      the bug did not show there.
- [x] **Hover, typing visible** — after the fix, with the input focused, hovering the icon and typing
      `sequencing/run-1/`: the panel sat at y 311–673, above the input (y 702) and the "Searches …" line (y 738), and
      the typed text stayed visible. Same boxes at 1440×1000.
- [x] **Pointer path into the panel** — moving the pointer straight up from the icon into the panel kept it open. Moving
      the pointer away closed it.
- [x] **Keyboard open** — Focusing the icon (by script, not by Tabbing) and pressing Enter opened the panel in the same
      place, above the input; a second Enter closed it. Space was not pressed.

---

## Account confirmations — request log hides the password and link token (EGV-469)

Accepting an invitation (`confirm-user-invitation-request`) and resetting a password
(`confirm-user-forgot-password-request`) log the request through `logApiGatewayEventWithoutSecrets`, the helper
`create-laboratory` and `update-laboratory` already use. The helper replaces these with `[REDACTED]`:

- body fields ending in `Token`, `ApiKey` or `Password`: the link `Token`, the new `Password`, and the lab access tokens
  and API keys it already hid;
- the `Authorization` header, in any case, in both `headers` and `multiValueHeaders`.

Other fields, such as `FirstName` and `LastName`, are logged as before, and the handlers still read the original
request.

### Automated checks

| Check                                | Result                                      |
| ------------------------------------ | ------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                      |
| `pnpm test` (back-end)               | 1955 tests pass, including 10 new log tests |
| `openapi-guard.test.ts` (shared-lib) | Passes                                      |

### Manual steps

Run on 22 Dec 2026 against the branch's local back-end (`dev-demo` stack). The requests used made-up values, so the link
token was rejected before any AWS call and nothing was written.

- [x] **Password reset** — `POST /easy-genomics/user/confirm-user-forgot-password-request` with a made-up `Token` and
      `Password` returns 400. The server log's `EVENT:` line shows `"Token":"[REDACTED]"` and `"Password":"[REDACTED]"`,
      and neither value appears anywhere in the log.
- [x] **Invitation** — `POST /easy-genomics/user/confirm-user-invitation-request` with the same fields plus `FirstName`
      and `LastName` returns 400. The `EVENT:` line hides `Token` and `Password` and keeps both names.
- [x] **Authorization header** — both requests again with `Authorization: Bearer <made-up value>`. The log shows
      `"authorization": "[REDACTED]"`, and the value appears nowhere in it.
- [ ] **Full invitation acceptance or password reset** — not run. On `dev-demo`, either one would change a shared test
      user's password or need a real inbox. The forgot-password handler test covers the reset path. After deploy, reset
      a test user's password and check the `confirm-user-forgot-password-request` Lambda's CloudWatch log for
      `[REDACTED]`.

---

## Run files — listing checks the lab's S3 access (EGV-464)

`request-top-level-bucket-objects` lists a run's files from the run's stored location (`OutputS3Url`, or `InputS3Url`
for older runs). With a `RunId`, it now checks that location the same way the lab's other listings do:

- the bucket must be one the lab can use;
- the listed prefix must be inside the lab's folder, its allowed folder for that bucket, or a whole-bucket grant.

The check runs on the prefix actually listed, so it also covers the parent folder the explorer may open. Runs stored
anywhere else can no longer be browsed.

The handler also returns typed errors as they are:

- a bucket the lab can't use reports 403 "S3 bucket access denied" (EG-333), instead of 400 "Internal server error";
- a missing lab or run reports its own 404.

### Automated checks

| Check                                | Result                                         |
| ------------------------------------ | ---------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                         |
| `pnpm test` (back-end)               | 1950 tests pass, including 5 new listing tests |
| `openapi-guard.test.ts` (shared-lib) | Passes                                         |

### Manual steps

Run on 22 Dec 2026 against the branch's local back-end and front-end (`dev-demo` stack). Every step was read-only, so
nothing was written.

Calling the API as the lab-technician test user, who is a technician in Test Laboratory only:

- [x] **Run stored outside every organization's folder** — run `test-vpc`, stored at `vpc-test-run/results`, returns 403
      (EG-103), both for its stored folder and for the parent `vpc-test-run/`.
- [x] **HealthOmics run in the lab's folder** — `test-notifications15` returns 200 with its `2234930/` folder.
- [x] **Seqera run in the lab's folder** — a seeded Seqera run returns 200. Its folder is empty on `dev-demo`.

In the app, as the lab-manager test user:

- [x] **All files on a run in the lab's folder** — `test-notifications15` lists `logs/` and `pubdir/`, and `pubdir/`
      expands to `fastqc/`, `fq/` and `multiqc/`.
- [x] **All files on the run stored outside** — `test-vpc` shows "Failed to load folder contents" and "No files found".

Not checked by hand: a run in a bucket the lab can't use (EG-333), because no run on `dev-demo` is in such a bucket. The
unit tests cover it.

---

## Sample sheets — files limited to locations the lab can read (EGV-459)

`create-file-upload-sample-sheet` now checks every R1/R2 file against the locations the lab can read before it looks any
file up or writes the sheet: the lab's own folder, plus the allowed folder or whole-bucket grant stored for that bucket.
It uses the same rule as import and bucket listing. A bucket the lab has no grant for returns 403 (EG-333); a file
outside the lab's readable locations in a granted bucket returns 400 (EG-327). The check runs with or without
`validate=true`.

### Automated checks

| Check                                | Result                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                                                      |
| `pnpm test` (back-end)               | 1965 tests pass, including 8 new ones (6 for the helper, 2 for the handler) |
| `openapi-guard.test.ts` (shared-lib) | Passes                                                                      |

### Manual steps

Run on 17 Dec 2026 by calling the branch's local back-end directly (`dev-demo` stack), signed in as the lab-technician
test user, for their own lab, Test Laboratory. The two sheets written by the own-lab calls were deleted afterwards.

- [x] **Bucket without a grant** — `R1` in `851725267090-dev-demo-org-email-assets-bucket`, with and without
      `validate=true`, for an existing key and a missing one. All return 403 "S3 bucket access denied" (EG-333).
- [x] **Another lab's folder** — `R1` under Influenza Genomics' folder in the lab bucket, `validate=true`. Returns 400
      "S3 key is outside the laboratory prefix" (EG-327).
- [x] **Own lab, validate on** — `R1` set to an existing FASTQ in Test Laboratory's folder, `validate=true`. Returns 200
      and the sheet is written in Test Laboratory's folder.
- [x] **Own lab, upload-style key** — `R1` under `aws-healthomics/<transaction>/` in Test Laboratory's folder, no
      `validate`. Returns 200.
- [x] **Run setup in the UI** — run on 22 Dec 2026 through the branch's local front-end and back-end, as the
      lab-technician test user. Started an `nf-core/demo` run in Test Laboratory, uploaded an R1/R2 FASTQ pair and
      continued past the upload step. The sample sheet call returns 200, the sheet is written in the run's folder inside
      Test Laboratory's folder with both files paired under one sample, and Edit Parameters opens with it as `input`.
- [ ] **Quality** — the same run-setup flow as a lab technician.

## Lab user lists — same role checks as other lab endpoints (EGV-461)

`list-laboratory-users` and `list-laboratory-users-details` now check the caller in each of their three modes, with the
same check as the endpoint the calling screen already uses:

- `?laboratoryId` — system admin, org admin of the lab's organization, or an active member of the lab, as in
  `read-laboratory`. A lab with no members returns an empty list.
- `?organizationId` — system admin, org admin, or an active member of the organization, as in `list-laboratories`.
  Members who aren't admins only get the rows for their own labs.
- `?userId` — a system admin or the user themselves gets every row. An org admin gets the rows in organizations they
  administer, which can be none. Anyone else gets 403.

### Automated checks

| Check                                | Result                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                                                      |
| `pnpm test` (back-end)               | 1957 tests pass, including the 18 new util tests and a 403 case per handler |
| `openapi-guard.test.ts` (shared-lib) | Passes                                                                      |

### Manual steps

Run on 18 Dec 2026 against the branch's local back-end and front-end (`dev-demo` stack). Every step is read-only, so
nothing was written.

Calling the API directly as the lab-technician test user, who is a technician in Test Laboratory only and not an org
admin:

- [x] **Own lab** — Test Laboratory returns 200 with its 5 members on both endpoints.
- [x] **Another lab in the same organization** — Influenza Genomics returns 403 "Unauthorized access" (EG-103) on both
      endpoints.
- [x] **Own organization** — returns only Test Laboratory's rows.
- [x] **Unknown organization** — a random `organizationId` returns 403.
- [x] **Another user** — another member's `userId` returns 403, and the technician's own `UserId` returns 200.

In the app:

- [x] **Lab technician** — `/labs` still shows Test Laboratory's user count (5).
- [x] **Lab manager** — Test Laboratory's **Users** tab lists its 5 members.
- [x] **System admin** — the same tab under **Admin view** lists them too.
- [x] **Org admin** — on the organization's **All users** tab, a user's **Edit user access** drawer lists both of the
      organization's labs with that user's role.

---

## Organization user details — a user looking up their own memberships (EGV-463)

The organization user details lookup by user ID decided whether the caller was asking about themselves by comparing the
requested ID with the Cognito username. Memberships are keyed by the internal user ID, which can differ from the
username. It now compares against the `UserId` token claim and falls back to the Cognito username when the claim is
missing. The only caller is the user access drawer. An unused `Title` mapping that stopped the handler type-checking was
removed in a separate commit.

### Automated checks

| Check                                        | Result                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| `pnpm lint` (back-end)                       | Passes                                                                          |
| `pnpm test` (back-end)                       | 1951 tests pass, including `list-organization-users-details.lambda.test.ts` (6) |
| `pnpm test` (shared-lib, with openapi-guard) | 589 tests pass                                                                  |

### Manual steps

Run on 22 Dec 2026 against the branch's local back-end (`dev-demo` stack). Read-only; nothing was created or changed.
The lab technician test user's `UserId` and Cognito username differ.

- [x] **Before the change** — as the lab technician, the lookup for their own `UserId` returned 403.
- [x] **After the change** — the same call returned 200 with the technician's one membership, Default Organization.
- [x] **User access drawer** — signed in as the organization admin, opening the drawer for the lab technician loads the
      panel: Test Laboratory shows Lab Technician and Influenza Genomics shows Grant access.

---

## Folder downloads — archive location comes from the job ID (EGV-465)

Every folder download stores its zip at `{org}/{lab}/.downloads/archives/{jobId}.zip`. The status endpoint
(`request-folder-download-job-status`) and the cleanup that runs on each new folder download request
(`request-folder-download-job`) now build that key from the job ID: the request's `JobId` in the first, the status
file's name in the second. They no longer use the `ArchiveS3Key` stored inside the status file. The cleanup skips any
file in `.downloads/jobs/` that isn't named `{uuid}.json`. Both handlers share the key builders in
`utils/folder-download-utils.ts`.

### Automated checks

| Check                                | Result                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `pnpm lint` (back-end)               | Passes                                                                      |
| `pnpm test` (back-end)               | 1953 tests pass, including 3 util tests, 2 status tests and 3 cleanup tests |
| `openapi-guard.test.ts` (shared-lib) | Passes                                                                      |

### Manual steps

Run on 21 Dec 2026 against the branch's local back-end and front-end (`dev-demo` stack), with the deployed folder
download worker. The steps wrote a placeholder object in Influenza Genomics' folder and test status files in Test
Laboratory's `.downloads/jobs/`. All of them were removed afterwards.

As the lab-technician test user, who is a technician in Test Laboratory only, with status files written straight to S3
whose `ArchiveS3Key` names the placeholder:

- [x] **Completed job** — the status endpoint returns 200 with a `DownloadUrl` for `…/.downloads/archives/{jobId}.zip`,
      not the placeholder. The link returns 404, because that job has no archive.
- [x] **Expired job** — returns 400 "Download has expired" (EG-102). The status file is removed and the placeholder
      stays.

As the lab-manager test user:

- [x] **Download run folder** — run test-notifications15, **All files**, **Download run folder · 40.04 MB**. The job
      goes from PENDING to PROCESSING to COMPLETED, and the link is for `…/.downloads/archives/{jobId}.zip`. The zip
      downloads (200) with all 65 files.
- [x] **Cleanup on a new request** — the same request removed an expired test status file that named the placeholder,
      and the placeholder stayed. It also removed three expired downloads from October, status files and archives, and
      left a status file that had not expired.

Found during this run, not changed here: the local back-end needs `SQS_FOLDER_DOWNLOAD_QUEUE_URL`, which is blank in
`.env.local.example`. Without it, the download request fails with EG-100, after it has already written the job's status
file.
