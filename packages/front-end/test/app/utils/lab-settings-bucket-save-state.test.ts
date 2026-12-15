import { labSettingsBucketSaveState } from '../../../src/app/utils/lab-settings-bucket-save-state';

describe('labSettingsBucketSaveState', () => {
  it('is ready for a lab manager, whatever the bucket', () => {
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: false,
        isLoadingBuckets: true,
        selectedBucket: undefined,
        grantedBuckets: [],
      }),
    ).toBe('ready');
  });

  it('is ready when the bucket is granted', () => {
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: true,
        isLoadingBuckets: false,
        selectedBucket: 'bucket-a',
        grantedBuckets: ['bucket-a', 'bucket-b'],
      }),
    ).toBe('ready');
  });

  it('is loading while buckets load', () => {
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: true,
        isLoadingBuckets: true,
        selectedBucket: 'bucket-a',
        grantedBuckets: ['bucket-a'],
      }),
    ).toBe('loading');
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: true,
        isLoadingBuckets: true,
        selectedBucket: '',
        grantedBuckets: [],
      }),
    ).toBe('loading');
  });

  it('is blocked when the saved bucket is no longer granted', () => {
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: true,
        isLoadingBuckets: false,
        selectedBucket: 'old-bucket',
        grantedBuckets: ['bucket-a'],
      }),
    ).toBe('blocked');
  });

  it('is blocked when the lab has no granted buckets', () => {
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: true,
        isLoadingBuckets: false,
        selectedBucket: 'bucket-a',
        grantedBuckets: [],
      }),
    ).toBe('blocked');
  });

  it.each([undefined, null, '', '   '])('is blocked when no bucket is chosen (%p)', (selectedBucket) => {
    expect(
      labSettingsBucketSaveState({
        isOrgAdmin: true,
        isLoadingBuckets: false,
        selectedBucket,
        grantedBuckets: ['bucket-a'],
      }),
    ).toBe('blocked');
  });
});
