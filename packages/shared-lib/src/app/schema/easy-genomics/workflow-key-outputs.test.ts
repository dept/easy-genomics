import { RequestRunKeyOutputDeliverySchema } from './workflow-key-outputs';

const LAB_ID = '11111111-1111-4111-8111-111111111111';
const METADATA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = { LaboratoryId: LAB_ID, RunId: 'run-1', KeyOutputIds: [METADATA_ID] };

describe('RequestRunKeyOutputDeliverySchema', () => {
  it('accepts an S3 send, a Microreact send, or both', () => {
    expect(RequestRunKeyOutputDeliverySchema.safeParse({ ...base, S3DestinationUri: 's3://b/p/' }).success).toBe(true);
    expect(
      RequestRunKeyOutputDeliverySchema.safeParse({ ...base, Microreact: { MetadataKeyOutputId: METADATA_ID } }).success,
    ).toBe(true);
  });

  it('rejects a send with no destination or no selected results', () => {
    expect(RequestRunKeyOutputDeliverySchema.safeParse(base).success).toBe(false);
    expect(
      RequestRunKeyOutputDeliverySchema.safeParse({ ...base, KeyOutputIds: [], S3DestinationUri: 's3://b/p/' }).success,
    ).toBe(false);
  });

  it('rejects a metadata table that is not one of the selected results', () => {
    const result = RequestRunKeyOutputDeliverySchema.safeParse({
      ...base,
      Microreact: { MetadataKeyOutputId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(['Microreact', 'MetadataKeyOutputId']);
  });
});
