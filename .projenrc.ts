import { awscdk, javascript, typescript, LicenseOptions } from 'projen';
import {
  ArrowParens,
  HTMLWhitespaceSensitivity,
  JestOptions,
  PrettierOptions,
  ProseWrap,
  QuoteProps,
  TrailingComma,
  TypescriptConfigExtends,
  TypescriptConfigOptions,
} from 'projen/lib/javascript';
import { pathsToModuleNameMapper } from 'ts-jest';
import { ApacheLicense } from './projenrc/apache-license';
import { setupProjectFolders } from './projenrc/easy-genomics-project-setup';
import { GithubActionsApiDiffCheck } from './projenrc/github-actions-api-diff-check';
import { GithubActionsCICDRelease } from './projenrc/github-actions-cicd-release';
import { GithubDependabot } from './projenrc/github-dependabot';
import { Husky } from './projenrc/husky';
import { Nx } from './projenrc/nx';
import { PnpmWorkspace } from './projenrc/pnpm';
import { VscodeSettings } from './projenrc/vscode';

const defaultReleaseBranch = 'main';
const cdkVersion = '2.260.0';
// Keep in step with the Lambda runtime in packages/back-end/src/infra/constructs/lambda-construct.ts
// and with .nvmrc, which projen does not manage.
const nodeVersion = '24.22.1';
const pnpmVersion = '9.15.0';
const awsSdkClientOmicsVersion = '^3.1090.0';
const authorName = 'DEPT® Agency';
const copyrightOwner = authorName;
const copyrightPeriod = `${new Date().getFullYear()}`;

const prettierOptions: PrettierOptions = {
  settings: {
    printWidth: 120,
    tabWidth: 2,
    singleQuote: true,
    semi: true,
    trailingComma: TrailingComma.ALL,
    arrowParens: ArrowParens.ALWAYS,
    bracketSpacing: true,
    htmlWhitespaceSensitivity: HTMLWhitespaceSensitivity.IGNORE,
    proseWrap: ProseWrap.ALWAYS,
    quoteProps: QuoteProps.PRESERVE,
    useTabs: false,
    vueIndentScriptAndStyle: true,
    bracketSameLine: false,
    plugins: ['prettier-plugin-tailwindcss'],
  },
  ignoreFileOptions: {
    // add any Projen ready-only generated config files here
    ignorePatterns: [
      '.eslintrc.json',
      '.github/pull_request_template.md',
      '.prettierrc.json',
      '.vscode/settings.json',
      'nx.json',
      '.eslintrc.json',
      'cdk.json',
      'cdk.out/',
      'tsconfig*.json',
      '*.d.ts',
    ],
  },
};

// Changing compiler options will require that you re-run projen twice.
// As the jestConfig is reliant on the current (pre-projen run) version of ./tsconfig.json
const eslintGlobalRules = {
  'no-unused-vars': 'off',
  '@typescript-eslint/no-unused-vars': ['error'],
  'semi': ['error', 'always'],
  'comma-dangle': ['error', 'always-multiline'],
  'space-before-function-paren': 'off',
  'no-console': 'off',
  'arrow-parens': ['error', 'always'],
  'no-new': 'off',
  'no-empty': 'error',
  'prettier/prettier': 'off',
  'require-await': 'off',
  'array-callback-return': 'error',
  '@typescript-eslint/indent': 'off',
  'import/named': 'off',
};

const tsConfigOptions: TypescriptConfigOptions = {
  compilerOptions: {
    baseUrl: '.',
    rootDir: '.',
    // Add '@App/' as a path import alias for '<rootDir>/src/app/'
    lib: ['ES2022'],
    module: 'CommonJS',
    target: 'ES2022',
    declaration: true,
    esModuleInterop: true,
    forceConsistentCasingInFileNames: true,
    skipLibCheck: true,
    noImplicitAny: true,
    strict: true,
    paths: {
      '@/*': ['../../*'],
      '@BE/*': ['packages/back-end/src/app/*'],
      '@FE/*': ['packages/front-end/src/app/*'],
      '@SharedLib/*': ['packages/shared-lib/src/app/*'],
    },
    // noUnusedLocals: false,
  },
  include: ['packages/back-end/src/**/*.ts', 'packages/front-end/src/**/*.ts', 'packages/shared-lib/src/**/*.ts'],
  exclude: [],
};

const jestOptions: JestOptions = {
  jestConfig: {
    // Add all the special paths to let Jest resolve them properly
    moduleNameMapper: {
      ...(tsConfigOptions.compilerOptions?.paths
        ? pathsToModuleNameMapper(tsConfigOptions.compilerOptions?.paths, {
            prefix: '<rootDir>/',
          })
        : {}),
    },
    coveragePathIgnorePatterns: ['/node_modules/'],
  },
  junitReporting: false,
  extraCliOptions: ['--detectOpenHandles'],
};

// Jest memory settings, shared by all three packages. The test/infra/** suites synthesize
// full CDK stacks (~1.4GB heap each); collecting v8 coverage over them multiplied worker
// memory enough to exceed the 16GB CI runner and to OOM-kill a lab operator's laptop
// mid-deploy (exit 1, no Jest summary). Coverage is not gated or uploaded anywhere, so it is
// dropped; run `jest --coverage` locally on demand when a report is needed.
// workerIdleMemoryLimit recycles a worker between suites, capping what one worker accumulates
// but not how many run at once; maxWorkers caps the concurrent peak, which is what exhausts a
// machine with less memory than a CI runner.
// Spread at each use site: projen appends its own default CLI flags to the array it is given,
// so sharing one instance across the three packages accumulates the other packages' flags.
const jestMemoryCliOptions = ['--workerIdleMemoryLimit=2GB'];
const jestMemoryConfig = { collectCoverage: false, maxWorkers: '50%' };

const licenseOptions: LicenseOptions = {
  spdx: 'Apache-2.0',
  copyrightOwner: copyrightOwner,
  copyrightPeriod: copyrightPeriod,
};

const root = new typescript.TypeScriptProject({
  authorName: authorName,
  authorOrganization: true,
  defaultReleaseBranch: defaultReleaseBranch,
  description:
    'Easy Genomics web application to help simplify genomic analysis of sequenced genetic data for bioinformaticians utilizing AWS HealthOmics & NextFlow Tower',
  eslint: true,
  jest: true,
  jestOptions: jestOptions,
  githubOptions: {
    pullRequestLintOptions: {
      semanticTitle: true,
      semanticTitleOptions: {
        types: ['feat', 'fix', 'hotfix', 'release', 'refactor', 'chore', 'docs', 'infra'],
      },
    },
  },
  homepage: 'https://github.com/twobulls/easy-genomics',
  licensed: false, // we apply the Apache 2.0 license later
  minNodeVersion: nodeVersion,
  name: '@easy-genomics/root',
  packageManager: javascript.NodePackageManager.PNPM,
  prettier: true,
  prettierOptions,
  // Use the pinned workspace projen version (avoid `pnpm dlx` drift).
  projenCommand: 'pnpm exec projen',
  projenrcTs: true,
  sampleCode: false,
  tsconfig: tsConfigOptions,
  // Disable default github actions workflows generated
  // by projen as we will generate our own later (that uses nx)
  depsUpgradeOptions: { workflow: false },
  buildWorkflow: false,
  pullRequestTemplate: false,
  release: false,
  devDeps: [
    '@aws-sdk/types',
    '@commitlint/cli',
    '@commitlint/config-conventional',
    '@commitlint/cz-commitlint',
    '@types/aws-lambda',
    '@types/uuid',
    '@typescript-eslint/eslint-plugin@^7',
    '@typescript-eslint/parser@^7',
    '@useoptic/optic@^1.0.9',
    'aws-sdk-client-mock',
    'aws-sdk-client-mock-jest',
    'cz-conventional-changelog',
    // eslint 9 is a breaking change: https://github.com/projen/projen/issues/3950#issuecomment-2481314810
    'eslint@^8',
    'eslint-plugin-prettier',
    'husky',
    'lint-staged',
    'validate-branch-name',
    'prettier',
  ],
});

// Apply the global ESLint rules to the root project
if (root.eslint) {
  root.eslint.addRules({ ...eslintGlobalRules });
  root.eslint.addOverride({
    files: ['packages/*/src/**/*.{js,ts,vue}'],
    rules: {
      'import/no-extraneous-dependencies': 'off',
    },
  });
  // Use eslint-config-prettier to disable conflicting rules; avoid eslint-plugin-prettier runtime dependency.
  root.eslint.addExtends('plugin:@typescript-eslint/recommended', 'prettier');
}
root.removeScript('build');
root.addScripts({
  // Development convenience scripts
  ['build-back-end']:
    'pnpm nx run-many --targets=build --projects=@easy-genomics/shared-lib,@easy-genomics/back-end --verbose=true --outputStyle=stream',
  ['build-front-end']:
    'nx reset && pnpm nx run-many --targets=build --projects=@easy-genomics/shared-lib,@easy-genomics/front-end --verbose=true',
  ['build-and-deploy']:
    'pnpm nx run-many --targets=build --projects=@easy-genomics/shared-lib,@easy-genomics/back-end --verbose=true --outputStyle=stream && ' +
    'pnpm nx run-many --targets=deploy --projects=@easy-genomics/back-end --verbose=true --outputStyle=stream && ' +
    'pnpm nx run-many --targets=build --projects=@easy-genomics/shared-lib,@easy-genomics/front-end --verbose=true --outputStyle=stream && ' +
    'pnpm nx run-many --targets=deploy --projects=@easy-genomics/front-end --verbose=true --outputStyle=stream',
  ['build-and-deploy-no-tests']: 'export SKIP_TESTS=1 && pnpm run build-and-deploy',
  ['prettier']: "prettier --write '{**/*,*}.{js,ts,vue,scss,json,md,html,mdx}'",
  ['upgrade']:
    'pnpm dlx projen upgrade && ' +
    'pnpm nx run-many --targets=upgrade --projects=@easy-genomics/shared-lib,@easy-genomics/back-end,@easy-genomics/front-end',
  // CI/CD convenience scripts
  // outputStyle=stream (not static): static buffers the whole target output and dumps it
  // at once on failure; the GitHub runner closes the pipe when the process exits, so the
  // tail of large dumps — including the Jest summary and the actual failure — gets lost.
  // Single nx invocation: the deploy target's dependsOn already builds shared-lib and the
  // app once. A separate build invocation with NX_SKIP_NX_CACHE=true re-ran the ENTIRE
  // build (jest + cdk synth) a second time inside the deploy invocation (~7.5 min wasted).
  ['cicd-build-deploy-back-end']:
    'export CI_CD=true NX_SKIP_NX_CACHE=true && ' +
    'pnpm nx run-many --targets=deploy --projects=@easy-genomics/back-end --outputStyle=stream',
  ['cicd-build-deploy-front-end']:
    'export CI_CD=true NX_SKIP_NX_CACHE=true && ' +
    'pnpm nx run-many --targets=deploy --projects=@easy-genomics/front-end --outputStyle=stream',
  ['prepare']: 'husky || true', // Enable Husky each time projen is synthesized
  ['projen']: 'nx reset; pnpm exec projen', // Clear NX cache each time projen is synthesized to avoid cache disk-space overconsumption
  ['pre-commit']: 'lint-staged',
});

root.addFields({
  'lint-staged': {
    '{**/*,*}.{js,ts,vue,scss,json,md,html,mdx}': ['prettier --write'],
    'packages/front-end/src/**/*.{js,ts}': ['pnpm --prefix packages/front-end run lint'],
    'packages/back-end/src/**/*.{js,ts}': ['pnpm --prefix packages/back-end run lint'],
    'packages/shared-lib/src/**/*.{js,ts}': ['pnpm --prefix packages/shared-lib run lint'],
  },
});

// Override pull-request-lint workflow to use `pull_request` instead of `pull_request_target`
// (GitHub blocks `pull_request_target` by default on public repositories)
const prLintWorkflow = root.tryFindObjectFile('.github/workflows/pull-request-lint.yml');
prLintWorkflow?.addOverride('on.pull_request', {
  types: ['labeled', 'opened', 'synchronize', 'reopened', 'ready_for_review', 'edited'],
});
prLintWorkflow?.addDeletionOverride('on.pull_request_target');

// Defines the Easy Genomics 'shared-lib' subproject
const sharedLib = new typescript.TypeScriptProject({
  parent: root,
  name: '@easy-genomics/shared-lib',
  outdir: './packages/shared-lib',
  defaultReleaseBranch: defaultReleaseBranch,
  docgen: false,
  jest: true,
  jestOptions: {
    extraCliOptions: [...jestMemoryCliOptions],
    jestConfig: { ...jestMemoryConfig },
  },
  sampleCode: false,
  authorName: authorName,
  authorOrganization: true,
  licensed: false, // we apply the Apache 2.0 license later
  // Use same settings from root project
  packageManager: root.package.packageManager,
  projenCommand: root.projenCommand,
  minNodeVersion: root.minNodeVersion,
  deps: [
    '@aws-sdk/client-cloudformation@^3.786.0',
    '@aws-sdk/client-cognito-identity-provider',
    `@aws-sdk/client-omics@${awsSdkClientOmicsVersion}`,
    '@aws-sdk/client-s3',
    '@aws-sdk/client-secrets-manager@^3.782.0',
    // aws-cdk-lib 2.26x emits cloud-assembly schema v54, which requires CDK CLI >=2.1129.0;
    // older frozen resolutions (2.1007.0) satisfy ^2.260.0 semver-wise but fail `cdk synth`.
    'aws-cdk@^2.1129.0',
    // Pin to the same CDK line as back-end/front-end: an unpinned spec froze at ^2.189.0,
    // leaving a second aws-cdk-lib instance in the lockfile whose types clash with 2.26x.
    `aws-cdk-lib@^${cdkVersion}`,
    'aws-lambda',
    'js-yaml',
    'strnum',
    'uuid',
    'zod',
  ],
  devDeps: [
    '@types/aws-lambda',
    '@types/js-yaml',
    '@types/uuid',
    '@redocly/cli@~1.34.17',
    `aws-cdk-lib@^${cdkVersion}`,
    'openapi-typescript',
    'tsx',
    'typescript-json-schema@^0.68.0',
    'zod-to-json-schema@~3.24.6',
  ],
  tsconfig: {
    ...tsConfigOptions,
    compilerOptions: {
      ...tsConfigOptions.compilerOptions,
      baseUrl: '.',
      paths: {
        '@BE/*': ['../packages/back-end/src/app/*'],
        '@FE/*': ['../packages/front-end/src/app/*'],
        '@SharedLib/*': ['src/app/*'],
      },
    },
  },
});
sharedLib.addScripts({
  ['lint']: "eslint 'src/**/*.{js,ts}' --fix",
});
sharedLib.addTask('generate:openapi', { exec: 'tsx src/app/openapi/generate-openapi.ts' });
sharedLib.addTask('generate:healthomics-rates', { exec: 'tsx src/app/utils/generate-healthomics-rates.ts' });
sharedLib.addTask('lint:openapi', { exec: 'redocly lint src/app/openapi/easy-genomics-api.yaml' });
sharedLib.addTask('generate:api-types', {
  exec: 'openapi-typescript src/app/openapi/easy-genomics-api.yaml -o src/app/types/easy-genomics/generated.d.ts',
});
sharedLib.preCompileTask.prependExec('pnpm run generate:api-types');

// Suppress pnpm pack's verbose file listing in CI output
const sharedLibPackTask = sharedLib.tasks.tryFind('package');
sharedLibPackTask?.reset('mkdir -p dist/js');
sharedLibPackTask?.exec('pnpm pack --pack-destination dist/js 2>&1 | tail -5');

if (sharedLib.eslint) {
  sharedLib.eslint.addRules({ ...eslintGlobalRules });
  // Keep ESLint independent from prettier plugin runtime resolution under pnpm.
  sharedLib.eslint.addExtends('prettier');
}

// Defines the Easy Genomics 'back-end' subproject
const backEndApp = new awscdk.AwsCdkTypeScriptApp({
  parent: root,
  name: '@easy-genomics/back-end',
  outdir: './packages/back-end',
  cdkVersion: cdkVersion,
  defaultReleaseBranch: defaultReleaseBranch,
  docgen: false,
  eslint: true,
  jest: true,
  jestOptions: {
    extraCliOptions: [...jestMemoryCliOptions],
    jestConfig: {
      ...jestMemoryConfig,
      // Ensure Jest can resolve tsconfig path aliases used by lambda handlers/tests.
      moduleNameMapper: {
        '^@BE/(.*)$': '<rootDir>/src/app/$1',
        '^@SharedLib/(.*)$': '<rootDir>/../shared-lib/src/app/$1',
        '^@FE/(.*)$': '<rootDir>/../front-end/src/app/$1',
        '^@easy-genomics/shared-lib/lib/app/(.*)$': '<rootDir>/../shared-lib/src/app/$1',
      },
    },
  },
  lambdaAutoDiscover: false,
  requireApproval: awscdk.ApprovalLevel.NEVER,
  sampleCode: false,
  authorName: authorName,
  authorOrganization: true,
  licensed: false, // we apply the Apache 2.0 license later
  packageManager: root.package.packageManager,
  projenCommand: root.projenCommand,
  minNodeVersion: root.minNodeVersion,
  tsconfig: {
    ...tsConfigOptions,
    compilerOptions: {
      baseUrl: '.',
      paths: {
        '@BE/*': ['src/app/*'],
        '@FE/*': ['../front-end/src/app/*'],
        '@SharedLib/*': ['../shared-lib/src/app/*'],
        // Some packages import shared-lib via its compiled output path.
        // During tests/ts-jest compilation in a workspace, `lib/` may not exist yet,
        // so we map those deep imports to the source tree.
        '@easy-genomics/shared-lib/lib/app/*': ['../shared-lib/src/app/*'],
      },
    },
  },
  deps: [
    '@aws-crypto/client-node',
    '@aws-sdk/client-bedrock-runtime@3.782.0',
    '@aws-sdk/client-cloudformation@^3.786.0',
    '@aws-sdk/client-cloudwatch-logs@3.782.0',
    '@aws-sdk/client-cognito-identity-provider',
    '@aws-sdk/client-cost-explorer@3.782.0',
    '@aws-sdk/client-pricing@3.782.0',
    '@aws-sdk/client-dynamodb',
    `@aws-sdk/client-omics@${awsSdkClientOmicsVersion}`,
    '@aws-sdk/client-ses',
    '@aws-sdk/client-sns',
    '@aws-sdk/client-sqs',
    '@aws-sdk/client-ssm',
    '@aws-sdk/client-sso-oidc',
    '@aws-sdk/client-sts',
    '@aws-sdk/client-s3',
    '@aws-sdk/client-secrets-manager@^3.782.0',
    '@aws-sdk/lib-dynamodb',
    '@aws-sdk/lib-storage',
    '@aws-sdk/s3-request-presigner',
    '@aws-sdk/types',
    '@aws-sdk/util-dynamodb',
    '@easy-genomics/shared-lib@workspace:*',
    'archiver',
    'aws-cdk-lib',
    'aws-lambda',
    'base64-js',
    'cdk-nag',
    'dotenv',
    'jsonwebtoken',
    'swagger-ui-dist@^5.17.14',
    'uuid',
  ],
  devDeps: [
    '@aws-sdk/types',
    '@types/aws-lambda',
    '@types/express',
    '@types/jsonwebtoken',
    '@types/node',
    '@types/archiver',
    '@types/swagger-ui-dist',
    '@types/uuid',
    'aws-jwt-verify',
    'aws-sdk-client-mock',
    'eslint-plugin-prettier',
    'express',
    'prettier',
    'tsx',
  ],
});
backEndApp.addScripts({
  ['cdk-audit']: 'export CDK_AUDIT=true && pnpm exec projen build',
  // `projen build` already runs compile + test + synth + package internally; the previous
  // `projen compile && projen test && projen build` chain executed compile and the full
  // jest suite twice per build.
  ['build']: 'pnpm exec projen build',
  // Pre-deploy safety check. Runs before every `cdk deploy` and, on the
  // first run against an un-armed environment, automatically takes an
  // on-demand backup, enables `DeletionProtectionEnabled`, and enables
  // PITR on every existing easy-genomics DynamoDB table before
  // CloudFormation gets a chance to issue DeleteTable during the
  // stack-split migration. Missing tables (fresh / greenfield deploys)
  // are skipped, so there is no bypass flag; the guard is always on.
  // See `scripts/preflight-deletion-protection.ts` and
  // `docs/operations/migration-runbooks/EASY_GENOMICS_PROD_MIGRATION.md`.
  ['preflight-deletion-protection']: 'tsx scripts/preflight-deletion-protection.ts',
  // DynamoDB allows only one GSI create or delete per UpdateTable. When cdk.out
  // would apply two or more GSI mutations to an existing table (the UAT failure
  // mode when staging lands PollStatus + WorkflowExternalId together), this
  // script deploys intermediate waves of one mutation each, then the final
  // `cdk deploy` below applies the last remaining index. No-op when every
  // existing table already matches cdk.out or only needs one change.
  ['deploy-dynamodb-gsi-waves']: 'tsx scripts/deploy-dynamodb-gsi-waves.ts',
  // Idempotent seed of ALLOW rows for each lab's configured S3Bucket. Kept as a standalone
  // script for manual re-runs; `deploy` now runs it through `run-deploy-migrations` instead
  // of calling it directly (see below), so it only executes once per environment.
  ['migrate-laboratory-s3-access-seed']: 'tsx scripts/migrate-laboratory-s3-access-seed.ts',
  // Deploy-gated, opt-in migration runner. Registered migrations run at most once per
  // environment, tracked in an SSM ledger at /${NAME_PREFIX}/deploy-migrations/applied. See
  // `scripts/deploy-migrations/registry.ts` and `scripts/README.md` for the full contract.
  ['run-deploy-migrations']: 'tsx scripts/run-deploy-migrations.ts',
  // NOTE: `--all` is required now that the back-end synthesizes multiple
  // top-level stacks (`*-main-back-end-stack`, `*-easy-genomics-api-stack`,
  // and optionally `*-api-domain-stack`). Without it, `cdk deploy` refuses to
  // pick a default and exits with "specify which stacks to use".
  //
  // The preflight guard runs AFTER `cdk bootstrap` (which only touches the
  // CDK toolkit stack, not app resources) and BEFORE any app-stack deploy,
  // so a failing guard aborts without any destructive CloudFormation call.
  // `deploy-dynamodb-gsi-waves` then optionally UpdateStacks currently deployed
  // tables one GSI at a time when an existing table would create/delete more
  // than one GSI (DynamoDB's UpdateTable limit). `--app cdk.out` reuses the cloud
  // assembly produced by the build's synth step instead of synthesizing again
  // (~5 min per synth for this app). Deploy therefore requires a prior `build` —
  // every flow already guarantees that (nx deploy dependsOn build; the
  // build-and-deploy scripts chain build first).
  //
  // Registered `pre` migrations run after the preflight guard and before any stack
  // deploys (they may depend on old table shapes that new code will stop reading), and
  // registered `post` migrations run after stacks deploy (they may depend on
  // newly-created tables/GSIs, e.g. the laboratory-s3-access-table).
  ['deploy']:
    'pnpm cdk bootstrap --app cdk.out && pnpm run preflight-deletion-protection && pnpm run deploy-dynamodb-gsi-waves && pnpm run run-deploy-migrations -- --phase=pre && pnpm exec projen deploy --app cdk.out --all --progress bar --no-color --no-notices && pnpm run run-deploy-migrations -- --phase=post',
  ['build-and-deploy']: 'pnpm -w run build-back-end && pnpm run deploy --require-approval any-change', // Run root build-back-end script to inc shared-lib
  ['build-and-deploy-no-tests']: 'export SKIP_TESTS=1 && pnpm run build-and-deploy',
  ['lint']: "eslint 'src/**/*.{js,ts}' --fix",
  ['local-server']: 'tsx src/local-server/index.ts',
  ['local-server:watch']: 'tsx watch src/local-server/index.ts',
  ['invoke-process-handler']: 'tsx src/local-server/invoke-process-handler.ts',
  ['backfill-omics-run-tags']: 'tsx scripts/backfill-omics-run-tags.ts',
  ['backfill-omics-run-tags:dry-run']: 'tsx scripts/backfill-omics-run-tags.ts --dry-run',
  ['backfill-workflow-run-history-and-usages']: 'tsx scripts/backfill-workflow-run-history-and-usages.ts',
  ['backfill-workflow-run-history-and-usages:dry-run']:
    'tsx scripts/backfill-workflow-run-history-and-usages.ts --dry-run',
  ['backfill-usage-daily-totals']: 'tsx scripts/backfill-usage-daily-totals.ts',
  ['backfill-usage-daily-totals:dry-run']: 'tsx scripts/backfill-usage-daily-totals.ts --dry-run',
  ['seed-workflow-tagging-test-runs']: 'tsx scripts/seed-workflow-tagging-test-runs.ts',
  ['seed-workflow-tagging-test-runs:dry-run']: 'tsx scripts/seed-workflow-tagging-test-runs.ts --dry-run',
  ['seed-dev-environment']: 'tsx scripts/seed-dev-environment.ts',
  ['seed-dev-environment:dry-run']: 'tsx scripts/seed-dev-environment.ts --dry-run',
  ['migrate-lab-s3-bucket-refs']: 'tsx scripts/migrate-lab-s3-bucket-refs.ts',
  ['migrate-lab-s3-bucket-refs:dry-run']: 'tsx scripts/migrate-lab-s3-bucket-refs.ts --dry-run',
});

if (backEndApp.eslint) {
  backEndApp.eslint.addRules({ ...eslintGlobalRules });
  // `src/local-server/**` is a dev-only entrypoint, so it may import devDependencies.
  // Keep the default rule behavior everywhere else.
  backEndApp.eslint.addRules({
    'import/no-extraneous-dependencies': [
      'error',
      {
        devDependencies: ['**/test/**', '**/build-tools/**', '**/src/local-server/**'],
        optionalDependencies: false,
        peerDependencies: true,
      },
    ],
  });
  backEndApp.eslint.addExtends('prettier');
}
// Defines the Easy Genomics 'front-end' subproject
const frontEndApp = new awscdk.AwsCdkTypeScriptApp({
  parent: root,
  name: '@easy-genomics/front-end',
  outdir: './packages/front-end',
  cdkVersion: cdkVersion,
  defaultReleaseBranch: defaultReleaseBranch,
  docgen: false,
  eslint: true,
  jest: true,
  jestOptions: {
    extraCliOptions: [...jestMemoryCliOptions],
    jestConfig: {
      ...jestMemoryConfig,
      moduleNameMapper: {
        '^@FE/(.*)$': '<rootDir>/src/app/$1',
        '^@SharedLib/(.*)$': '<rootDir>/../shared-lib/src/app/$1',
        '^@BE/(.*)$': '<rootDir>/../back-end/src/app/$1',
        '^aws-amplify/auth$': '<rootDir>/node_modules/aws-amplify/dist/esm/auth/index.mjs',
      },
    },
  },
  lambdaAutoDiscover: false,
  requireApproval: awscdk.ApprovalLevel.NEVER,
  sampleCode: false,
  // Copyright & Licensing
  authorName: authorName,
  authorOrganization: true,
  licensed: false, // we apply the Apache 2.0 license later
  // Use same settings from root project
  packageManager: root.package.packageManager,
  projenCommand: root.projenCommand,
  minNodeVersion: root.minNodeVersion,
  tsconfig: {
    ...tsConfigOptions,
    extends: TypescriptConfigExtends.fromPaths(['./.nuxt/tsconfig.json']),
    compilerOptions: {
      baseUrl: '.',
      lib: ['DOM', 'ES2022'],
      sourceMap: true,
      types: ['node', 'vue'],
      verbatimModuleSyntax: false,
      paths: {
        '@/*': ['../../*'],
        '@FE/*': ['src/app/*'],
        '@BE/*': ['../packages/back-end/src/app/*'],
        '@SharedLib/*': ['../packages/shared-lib/src/app/*'],
        '#app': ['node_modules/nuxt/dist/app'], // Nuxt
        '#ui/*': ['node_modules/@nuxt/ui/dist/runtime/*'], // NuxtUI
      },
    },
    include: ['.nuxt/**/*.d.ts', 'auto-imports.d.ts', 'components.d.ts', '**/*.ts', '**/*d.ts', '**/*.vue'],
  },
  deps: [
    `@aws-sdk/client-omics@${awsSdkClientOmicsVersion}`,
    '@aws-sdk/client-s3',
    '@aws-sdk/s3-request-presigner',
    '@aws-sdk/util-format-url',
    '@easy-genomics/shared-lib@workspace:*',
    '@iconify-json/heroicons',
    '@iconify-json/lucide',
    '@iconify-json/logos@1.2.10',
    '@nuxt/ui@2.18.4', // Lock to version 2.18.4 due to input text bug
    '@pinia/nuxt',
    '@playwright/test',
    '@smithy/types',
    '@smithy/url-parser',
    '@vueuse/core',
    '@vueuse/integrations',
    '@vueuse/nuxt',
    // Exact pin: token-storage defaults have changed within 6.x minors, and the
    // front-end upgrade task would otherwise float aws-amplify unattended.
    'aws-amplify@6.22.0',
    'axios@^1.20.0',
    'cdk-nag',
    'class-variance-authority',
    'clsx',
    'date-fns',
    'dotenv',
    'esrun',
    'file-saver',
    'jwt-decode',
    // Pinned to an exact 3.21.x. 3.21.3–3.21.8 broke `nuxt dev` for ssr:false apps
    // (Vite Node IPC socket 500s, nuxt/nuxt#35114; "No entry found in rollupOptions.input",
    // nuxt/nuxt#35033). 3.21.9 fixed both on 3.x ("use spa entry for vite-node fallback").
    // Before moving this pin, check that `nuxt dev` serves /signin, / and /labs with 200s.
    'nuxt@3.21.11',
    'pinia',
    'pinia-plugin-persistedstate',
    'playwright',
    'playwright-core',
    'playwright-slack-report',
    'posthog-js',
    'prettier-plugin-tailwindcss',
    'sass',
    'tailwind-merge',
    'tailwindcss',
    'unplugin-vue-components',
    'uuid',
    'zod',
  ],
  devDeps: [
    '@aws-sdk/types',
    '@nuxt/types',
    '@nuxtjs/eslint-config-typescript',
    '@types/node',
    '@types/uuid',
    '@typescript-eslint/parser',
    'eslint-plugin-prettier',
    'eslint-plugin-vue',
    'kill-port',
    'typed-openapi',
    'vue-eslint-parser',
  ],
});
// Front-end synth must run AFTER `nuxt-generate`: WwwHostingConstruct only includes the
// site BucketDeployment when `dist/` exists at synth time. The default projen build embeds
// synth in post-compile — i.e. BEFORE the site is generated — so we remove it from the
// build task and run it explicitly at the end of the `build` script below. This is what
// makes `deploy --app cdk.out` safe for the front-end.
frontEndApp.postCompileTask.reset();
frontEndApp.addScripts({
  // Synth is no longer part of `projen build` (see postCompileTask.reset above), so the
  // cdk-nag audit invokes it directly.
  ['cdk-audit']: 'export CDK_AUDIT=true && pnpm exec projen synth:silent',
  // `projen build` already runs the jest suite internally; the explicit `projen test`
  // step before it ran the full front-end suite twice per build. Synth runs LAST so the
  // assembly includes the generated site (see postCompileTask.reset above).
  ['build']:
    'pnpm run nuxt-reset && pnpm run nuxt-prepare && pnpm exec projen build && pnpm run nuxt-load-settings && pnpm run nuxt-generate && pnpm exec projen synth:silent',
  // `--app cdk.out` reuses the assembly synthesized at the END of the build script above,
  // which includes the BucketDeployment because `dist/` exists by then.
  ['deploy']: 'pnpm cdk bootstrap --app cdk.out && pnpm exec projen deploy --app cdk.out',
  ['build-and-deploy']:
    'pnpm -w run build-front-end && pnpm cdk bootstrap --app cdk.out && pnpm exec projen deploy --app cdk.out --require-approval any-change', // Run root build-front-end script to inc shared-lib
  ['build-and-deploy-no-tests']: 'export SKIP_TESTS=1 && pnpm run build-and-deploy',
  ['nuxt-dev']: 'pnpm -w run build-front-end && pnpm kill-port 3000 && nuxt dev',
  ['nuxt-load-settings']: 'npx esrun nuxt-load-configuration-settings.ts',
  ['nuxt-generate']: 'nuxt generate',
  ['nuxt-prepare']: 'nuxt prepare', // Required to create front-end/.nuxt/tsconfig.json
  ['nuxt-preview']: 'nuxt preview',
  ['nuxt-postinstall']: 'nuxt prepare',
  ['test-e2e']:
    'pnpm run test-e2e:sys-admin && pnpm run test-e2e:org-admin && pnpm run test-e2e:lab-manager && pnpm run test-e2e:lab-technician',
  ['test-e2e:sys-admin']: 'USER_TYPE=sys-admin npx playwright test --project=sys-admin',
  ['test-e2e:org-admin']: 'USER_TYPE=org-admin npx playwright test --project=org-admin',
  ['test-e2e:lab-manager']: 'USER_TYPE=lab-manager npx playwright test --project=lab-manager',
  ['test-e2e:lab-technician']: 'USER_TYPE=lab-technician npx playwright test --project=lab-technician',
  ['test-e2e:sys-admin:headed']: 'USER_TYPE=sys-admin npx playwright test --project=sys-admin --ui',
  ['test-e2e:org-admin:headed']: 'USER_TYPE=org-admin npx playwright test --project=org-admin --ui',
  ['test-e2e:lab-manager:headed']: 'USER_TYPE=lab-manager npx playwright test --project=lab-manager --ui',
  ['test-e2e:lab-technician:headed']: 'USER_TYPE=lab-technician npx playwright test --project=lab-technician --ui',
  ['nuxt-reset']: 'nuxt cleanup',
  ['nftower-spec-to-zod']: "pnpm typed-openapi ../shared-lib/src/app/types/nf-tower/seqera-api-latest.yml -r 'zod'",
  ['lint']: "eslint 'src/**/*.{js,ts}' --fix",
  ['local-server']: 'USE_LOCAL_BACKEND=1 pnpm run nuxt-dev',
});

// Setup Frontend App ESLint configuration
if (frontEndApp.eslint) {
  frontEndApp.eslint.addRules({ ...eslintGlobalRules });
  frontEndApp.eslint.addExtends('@nuxtjs/eslint-config-typescript', 'prettier', 'plugin:vue/vue3-recommended');
  frontEndApp.eslint.addPlugins('eslint-plugin-vue', 'vue');
}

// Apply additional project setup
new PnpmWorkspace(root);
new VscodeSettings(root);
new Nx(root);
new Husky(root);
new GithubActionsCICDRelease(root, {
  environment: 'quality',
  pnpmVersion: pnpmVersion,
  onPushBranch: 'development',
  // E2E runs on the UAT pipeline (staging) as the pre-release gate; running the full
  // Playwright suite on every development merge added ~22 min per push.
  e2e: false,
});
new GithubActionsCICDRelease(root, {
  environment: 'quality-uat',
  pnpmVersion: pnpmVersion,
  onPushBranch: 'staging',
  e2e: true,
});
// Sandbox release pipeline — intended as an isolated dress-rehearsal environment for
// infrastructure changes before they reach development. Kept manual-dispatch-only because
// the sandbox AWS environment is NOT provisioned yet; with the previous `infra/*` push
// trigger every matching branch push produced a guaranteed-failing run (OIDC role assumption
// fails). To activate: (1) provision a sandbox AWS account, (2) create the
// GitHub_to_AWS_via_FederatedOIDC role there with a trust policy allowing the GitHub OIDC
// subject `repo:dept/easy-genomics:environment:sandbox`, (3) set AWS_ACCOUNT_ID/AWS_REGION
// (+ deploy secrets) on the GitHub `sandbox` environment, then (4) restore
// `onPushBranch: 'infra/*'` and drop `manualDispatchOnly`.
new GithubActionsCICDRelease(root, {
  environment: 'sandbox',
  pnpmVersion: pnpmVersion,
  e2e: false,
  manualDispatchOnly: true,
});
// Hotfix release pipeline — deploys unreviewed hotfix/* heads targeting main.
// Do this before adding the OIDC trust, or a hotfix/* branch can assume AWS credentials:
// (1) GitHub Environment `hotfix` with required reviewers (secrets stay unavailable
//     until someone approves the deployment).
// (2) IAM role GitHub_to_AWS_Hotfix_via_FederatedOIDC, trusted only for
//     `repo:dept/easy-genomics:environment:hotfix`, scoped to the hotfix stacks.
//     Do not add that subject to GitHub_to_AWS_via_FederatedOIDC.
// (3) Environment secrets, values of their own (not copies of quality's):
//     AWS_ACCOUNT_ID, AWS_REGION, AWS_HOSTED_ZONE_ID, AWS_CERTIFICATE_ARN,
//     JWT_SECRET_KEY, SYSTEM_ADMIN_PASSWORD, ORG_ADMIN_PASSWORD,
//     LAB_MANAGER_PASSWORD, LAB_TECHNICIAN_PASSWORD.
//     Vars: ENV_NAME=hotfix, ENV_TYPE=pre-prod, APP_DOMAIN_NAME,
//     SYSTEM_ADMIN_EMAIL, ORG_ADMIN_EMAIL, LAB_MANAGER_EMAIL, LAB_TECHNICIAN_EMAIL,
//     ANALYTICS_ENABLED=false, ANALYTICS_ALLOW_DEV=false.
// Deploys only when the head branch is in this repo, not a fork. Write access is
// what that push requires. author_association MEMBER is not used: private org
// members are reported as CONTRIBUTOR, so that check would skip every deploy.
// Required reviewers are a setting on the GitHub Environment, not in this workflow.
// Turn them on before the OIDC trust for this role can be used.
new GithubActionsCICDRelease(root, {
  environment: 'hotfix',
  pnpmVersion: pnpmVersion,
  onPullRequestHeadBranchPrefix: 'hotfix/',
  onPullRequestBaseBranch: 'main',
  requireSameRepository: true,
  roleName: 'GitHub_to_AWS_Hotfix_via_FederatedOIDC',
  e2e: false,
});
new GithubActionsApiDiffCheck(root, { pnpmVersion });
new GithubDependabot(root, { targetBranch: 'development' });
new ApacheLicense(root, licenseOptions);
new ApacheLicense(backEndApp, licenseOptions);
new ApacheLicense(frontEndApp, licenseOptions);
new ApacheLicense(sharedLib, licenseOptions);

// Provision templated project folders structure with README.md descriptions.
setupProjectFolders(root);

root.package.addField('packageManager', `pnpm@${pnpmVersion}`);

root.gitignore.addPatterns(
  '*.bkp',
  '*.dtmp',
  '.env',
  '.env.*',
  '.idea',
  '.vscode',
  '.DS_Store',
  'test-reports',
  '.nuxt',
  '.output',
  'dist',
  'config/easy-genomics.yaml',
  'packages/back-end/cdk.context.json',
  'packages/front-end/test-results',
  'packages/front-end/tests/e2e/.auth/*.json',
  'packages/front-end/playwright-report',
  '.pnpm-store',
  // Graphify — opt-in via amer-easy-genomics-dev-ai-tools (local graph never committed)
  'graphify-out/',
  '.graphifyignore',
  '.graphifyignore.with-docs',
  // AI definitions — live in amer-easy-genomics-dev-ai-tools; local symlinks via that repo's setup.sh
  'CLAUDE.md',
  'AGENTS.md',
  '.cursorrules',
  '.mcp.json',
  '.cursor/mcp.json',
  '.cursor/rules/',
  '.claude/',
);
// Exception: Include .env example files (used for local dev setup documentation)
root.gitignore.addPatterns('/.nx/cache', '/.nx/workspace-data');
root.gitignore.addPatterns('!packages/back-end/.env.local.example', '!config/.env.nuxt.local.example');

// Security: force minimum patched versions for transitive deps with active Dependabot alerts.
// These overrides survive future `pnpm exec projen` runs because they live here, not in package.json.
root.addFields({
  pnpm: {
    overrides: {
      // CVE-2026-12151 (WebSocket DoS), CVE-2026-9679 (header injection),
      // CVE-2026-11525 (SameSite downgrade), CVE-2026-6733 (queue poisoning)
      // Capped at <7: keeps undici within its current major
      undici: '>=6.29.1 <7.0.0',
      // CVE-2026-12143 (CRLF injection via multipart field names)
      // Bare key (no @version selector): pnpm matches selectors against the declared specifier,
      // not the resolved version. @types/node-fetch declares form-data@^3.0.0 but resolves to
      // 4.0.4, so @3/@4 selectors don't match. Bare key catches all paths.
      'form-data': '>=4.0.6',
      // DOMPurify ALLOWED_ATTR permanent pollution + Trusted Types policy bypass
      dompurify: '>=3.4.11',
      // CVE-2026-53655 (file smuggling via PAX size override on intermediary headers)
      tar: '>=7.5.16',
      // CVE-2026-54269 (schema-derived names can shadow runtime-significant properties)
      // Capped at <8: protobufjs 8.x has breaking API changes; all consumers pin ~7
      protobufjs: '>=7.6.5 <8.0.0',
      // CVE-2026-53550 (quadratic-complexity DoS in merge key handling via repeated aliases)
      // Also forces any transitive js-yaml 3.x to resolve to the safe 4.x line
      // Capped at <5: js-yaml 5.x ESM build drops the default export, which breaks
      // openapi-typescript@6 (`import yaml from 'js-yaml'`) in shared-lib generate:api-types
      'js-yaml': '>=4.3.3 <5.0.0',

      // --- PR3: CRITICAL severity ---
      // CVE-2024-55565: newline injection in quoted shell args (RCE in shell pipelines)
      'shell-quote': '>=1.11.0 <2.0.0',
      // CVE-2025-29244 + 3 others + XMLBuilder comment/CDATA injection: entity expansion / encoding bypass DoS and XSS
      'fast-xml-parser': '>=5.10.1 <6.0.0',

      // --- PR3: HIGH severity ---
      // 9 advisories: ReDoS via repeated wildcards and nested extglobs
      // Capped at <10: minimatch 10.x is ESM-only and breaks eslint-plugin-import@2.x CJS default import.
      // eslint-plugin-import declares ^3.1.2 (CJS-compatible); scoped override keeps it on safe 3.x.
      minimatch: '>=9.0.7 <10.0.0',
      'eslint-plugin-import>minimatch': '>=3.1.2 <4.0.0',
      // eslint@8 uses the same old CJS default-function pattern and declares ^3.1.2.
      // The global >=9 override would break eslint's eslint-helpers.js without this scoped pin.
      'eslint>minimatch': '>=3.1.2 <4.0.0',
      // test-exclude@6 (jest coverage) uses the old default-function API and declares ^3.0.4.
      'test-exclude>minimatch': '>=3.1.2 <4.0.0',
      // 6 advisories: ASN.1 recursion, signature forgery, BigInt DoS, basicConstraints bypass
      'node-forge': '>=1.4.0',
      // CVE-2024-37890 + 2 others: memory exhaustion DoS from tiny fragments
      ws: '>=8.21.0',
      // CVE-2024-55565 + 3 others: ReDoS via extglob quantifiers + POSIX method injection
      picomatch: '>=4.0.4',

      // --- PR3: HIGH severity (batch 2) ---
      // CVE-2025-27152, CVE-2024-55417: prototype pollution + unbounded recursion DoS
      flatted: '>=3.4.2',
      // CVE-2024-21501: prototype pollution via __proto__ in defaults merge
      defu: '>=6.1.5',
      // CVE-2024-55970: prototype pollution in fromJS()
      immutable: '>=5.1.5',
      // CVE-2022-24045: HMAC signature not verified — auth bypass
      // Capped at <4: jws 4.x is a breaking rewrite; jsonwebtoken@9.0.2 (prod Lambda dep) declares jws@^3.2.2 (3.x only)
      jws: '>=3.2.3 <4.0.0',
      // CVE-2023-26136: per-instance prototype hijack via cookie.set()
      'js-cookie': '>=3.0.7',
      // CVE-2024-55964: CLI command injection via -c/--cmd flag
      glob: '>=10.5.0',
      // CVE-2025-29823 + 1: host header injection + open redirect via Referer
      koa: '>=2.16.4',
      // CVE-2025-31136: attribute values with unescaped XML special chars
      'fast-xml-builder': '>=1.1.7',
      // GHSA-r9p9-qp4c-cf58: DoS via DOCTYPE entity expansion in SVG (billion laughs variant)
      svgo: '>=4.1.0 <5.0.0',
      // CVE-2021-23337, CVE-2020-28500, CVE-2019-10744: template injection + prototype pollution
      lodash: '>=4.17.23',
      // CVE-2024-55955, CVE-2023-42226: RCE via RegExp.flags + CPU exhaustion DoS
      'serialize-javascript': '>=7.1.3 <8.0.0',

      // --- PR3: MODERATE severity ---
      // CVE-2024-55892 + 3 others: ReDoS in bracket notation + comma parsing
      qs: '>=6.16.1 <7.0.0',
      // CVE-2024-55951 + 3 others: ReDoS in zero-step sequence + brace expansion
      // Capped at <3: 5.x exports a named { expand }, which breaks eslint's minimatch@3 (`expand is not a function`)
      'brace-expansion': '>=2.1.7 <3.0.0',
      // CVE-2024-47764: DoS in BigInt.mod via crafted input
      'bn.js': '>=5.2.3',
      // CVE-2025-27105: stack overflow via deeply nested input
      yaml: '>=2.8.3',
      // CVE-2022-21676: predictable results from non-integer seed
      // Capped at <4.0.0: nanoid v4+ is ESM-only, breaks postcss CJS require()
      nanoid: '>=3.3.18 <4.0.0',
      // CVE-2023-44270: XSS via unescaped </style> in CSS strings
      postcss: '>=8.5.23 <9.0.0',
      // CVE-2024-55566: missing bounds check in v3/v5/v6 with buffer offset
      // Capped at <12: uuid 12+ is ESM-only and breaks jest-junit (CJS consumer)
      uuid: '>=11.1.1 <12.0.0',
      // CVE-2024-55951: uncaught RangeError on deeply nested input
      joi: '>=17.13.4',
      // CVE-2025-29782: NTLMv2 hash disclosure via UNC path in launch-editor
      'launch-editor': '>=2.14.2 <3.0.0',

      // --- PR3: LOW severity ---
      // CVE-2023-0842 + 1: DoS in parsePatch() via crafted unified diffs
      diff: '>=8.0.3',
      // CVE-2024-47764: cookie name/path/domain not sanitized for special chars
      cookie: '>=0.7.0',
      // CVE-2024-55997: response header manipulation via crafted header values
      'on-headers': '>=1.1.0',

      // --- Dependabot follow-up: transitive copies not covered by direct-dep bumps ---
      axios: '>=1.20.0 <2.0.0', // force nx's transitive axios 1.8.4 up (prototype-pollution + SSRF cluster)
      'fast-uri': '>=4.2.3 <5.0.0', // path traversal + host confusion
      tmp: '>=0.2.6', // path traversal + symlink write
      got: '>=11.8.5', // redirect-to-UNIX-socket
      'follow-redirects': '>=1.16.1 <2.0.0', // auth header leak on cross-domain redirect
      '@opentelemetry/core': '>=2.8.0', // unbounded memory alloc in W3C baggage
      h3: '>=1.15.9', // request smuggling + path traversal + SSE injection

      // --- Dependabot wave 1: in-major floors for transitive deps ---
      // CVE-2026-71319: unauthenticated DevTools RPC -> RCE on the dev machine; 3.4.3+ drops simple-git (CVE-2026-102826/7/8/9)
      // Capped at <4: nuxt 3.21.x declares @nuxt/devtools ^3
      '@nuxt/devtools': '>=3.4.4 <4.0.0',
      // CVE-2026-81176 + 7 others: DoS (quadratic uneval expansion, malformed input), __proto__ rejection bypass, shared-memory serialization
      devalue: '>=5.9.3 <6.0.0',
      // CVE-2026-104846, CVE-2026-116580 + 3 others: fromJSON invokes attacker-chosen callables; memory exhaustion / DoS on array and TypedArray lengths
      seroval: '>=1.6.8 <2.0.0',
      // CVE-2026-112945/6 + bundled launch-editor advisories: files outside server.fs.allow served, cross-origin script execution
      // Capped at <8: nuxt 3.21.x builds on vite 7
      vite: '>=7.3.7 <8.0.0',
      // CVE-2026-104844, CVE-2026-9358: quadratic selector parsing + uncontrolled AST recursion DoS; selector keys because two majors are in the tree
      'postcss-selector-parser@6': '>=6.1.5 <7.0.0',
      'postcss-selector-parser@7': '>=7.1.6 <8.0.0',
      // CVE-2026-106444/5/6: JavaScript injection via AST type confusion, own-property bypass, unsafe precompiled template embedding
      handlebars: '>=4.7.10 <5.0.0',
      // CVE-2026-90711: IP spoofing via IPv4-mapped IPv6 trust subnet
      'proxy-addr': '>=2.0.8 <3.0.0',
      // CVE-2026-101910/12/13: SSRF-relevant classifier gaps (NAT64 range, link-local mask, cross-family subnet comparison)
      'ip-address': '>=10.7.1 <11.0.0',
      // browserslist CVE-2026-73088 (crash / prototype write via custom stats); baseline-browser-mapping CVE-2026-45819 (DoS on invalid input)
      browserslist: '>=4.28.7 <5.0.0',
      'baseline-browser-mapping': '>=2.11.0 <3.0.0',
      // GHSA-g2v6-rqmx-r4w6: @vue/server-renderer XSS via missing CR in attribute-name blacklist; this pulls the matching server-renderer.
      // Capped at <3.6 to stay within Vue 3.5
      vue: '>=3.5.42 <3.6.0',
    },
  },
});

// SKIP_TESTS lets the `build-and-deploy-no-tests` scripts deploy without running Jest or
// ESLint: a projen task whose condition exits non-zero is skipped. An unset variable means
// tests run, so CI — which never sets it — keeps the full suite as its release gate. Set it
// through those scripts rather than by hand. `1` and `true` are the accepted values, matching
// the repo's other skip flags (SKIP_JWT_VERIFY, SKIP_STACK_RESOURCE_BUDGET).
const skipTestsCondition = '[ "$SKIP_TESTS" != 1 ] && [ "$SKIP_TESTS" != true ]';
sharedLib.testTask.addCondition(skipTestsCondition);
backEndApp.testTask.addCondition(skipTestsCondition);
frontEndApp.testTask.addCondition(skipTestsCondition);

// Synthesize the project
root.synth();
