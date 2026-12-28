export type LabSettingsBucketSaveState = 'ready' | 'loading' | 'blocked';

/**
 * Submit requires a usable S3 directory for org admins: the bucket must be one the lab is
 * currently granted access to (present in the loaded list). A previously persisted bucket that
 * is no longer granted (e.g. access revoked) is not accepted, so the admin must pick a valid one.
 * 'loading' is distinct from 'blocked' so the UI only explains a bucket problem once the list is known.
 */
export function labSettingsBucketSaveState(input: {
  isOrgAdmin: boolean;
  isLoadingBuckets: boolean;
  selectedBucket: string | null | undefined;
  grantedBuckets: string[];
}): LabSettingsBucketSaveState {
  if (!input.isOrgAdmin) return 'ready';
  if (input.isLoadingBuckets) return 'loading';
  if (input.selectedBucket == null || input.selectedBucket.trim() === '') return 'blocked';
  return input.grantedBuckets.includes(input.selectedBucket) ? 'ready' : 'blocked';
}
