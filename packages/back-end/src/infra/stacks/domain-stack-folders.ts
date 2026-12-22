/**
 * Every top-level folder under `src/app/controllers/easy-genomics` is listed in
 * exactly one of these, and `domain-stack-folders.test.ts` enforces it. A new
 * domain starts in its own nested stack so the core stack stays under
 * CloudFormation's per-template limits; see docs/development/architecture.md#domain-stacks.
 */

/** Domain folders built by `EasyGenomicsNestedStack` (the core stack). */
export const CORE_DOMAIN_FOLDERS: string[] = [
  'data-collections',
  'file',
  'laboratory',
  'organization',
  'upload',
  'user',
  'workflow-key-outputs',
  'workflow-run-preset',
];

/** Domain folders built by their own nested stack; the core stack excludes them. */
export const DOMAIN_STACK_FOLDERS: string[] = ['usage'];
