import { randomUUID } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';
import { ConditionalCheckFailedException, QueryCommandOutput } from '@aws-sdk/client-dynamodb';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import type {
  LaboratoryStorageSummary,
  LaboratoryStorageTotals,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-storage';
import {
  FileTagAssignment,
  LaboratoryDataTag,
  LaboratoryDataTagKind,
  LaboratoryRunUsageSummary,
  ListFilesByTagResponse,
  ListLaboratoryDataTagsResponse,
  S3TaggedObjectRef,
  WorkflowPlatform,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/data-collections';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import type { LaboratoryS3Access } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-s3-access';
import {
  ListSampleTagsResponse,
  ListSamplesByTagResponse,
  SampleTagAssignment,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/samples';
import {
  BatchTagNotFoundError,
  NotABatchTagError,
  SampleNotFoundError,
  S3BucketMismatchError,
  S3KeyOutOfPrefixError,
  TagNameAlreadyExistsError,
} from '@easy-genomics/shared-lib/src/app/utils/HttpError';
import { v5 as uuidv5 } from 'uuid';
import { DynamoDBService } from '../dynamodb-service';
import { liveRunIdsForLaboratory, usagesStillLive } from './live-run-ids';
import { LaboratoryS3AccessService } from '@BE/services/easy-genomics/laboratory-s3-access-service';
import { assertLaboratoryHasS3BucketAccess as assertLabS3Access } from '@BE/utils/laboratory-s3-access-utils';

const TABLE_NAME = `${process.env.NAME_PREFIX}-laboratory-data-tagging-table`;
const s3AccessService = new LaboratoryS3AccessService();
const GSI1_NAME = 'Gsi1Pk_Index';

/** Namespace UUID for v5 workflow tag ids (stable per lab + platform + workflow identity). */
const WORKFLOW_TAG_ID_NAMESPACE = 'a3d8f7e2-4c1b-5d6e-9f8a-0b1c2d3e4f5a';

/**
 * Namespace UUID for v5 permanent tag ids (one stable id per laboratory). The permanent tag is a
 * lazily-created singleton per laboratory — its id is derived from the laboratory id under this
 * namespace so the same id is recovered after stack rebuilds, restores, and concurrent first
 * reads.
 */
const PERMANENT_TAG_ID_NAMESPACE = '7b2c6f81-9d3a-4e25-8f47-12a4d8b6e9c0';

/** Fixed display name for every laboratory's singleton permanent tag. */
const PERMANENT_TAG_NAME = 'Permanent';
/** Fixed red palette used to distinguish the permanent tag chip in the UI from user tags. */
const PERMANENT_TAG_COLOR = '#DC2626';

function deterministicPermanentTagId(laboratoryId: string): string {
  return uuidv5(laboratoryId, PERMANENT_TAG_ID_NAMESPACE);
}

export function permanentTagIdForLaboratory(laboratoryId: string): string {
  return deterministicPermanentTagId(laboratoryId);
}

function isConditionalCheckFailed(e: unknown): boolean {
  return (
    e instanceof ConditionalCheckFailedException ||
    (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'ConditionalCheckFailedException')
  );
}

export { isConditionalCheckFailed };

function deterministicWorkflowTagId(
  laboratoryId: string,
  platform: WorkflowPlatform,
  externalId: string,
  versionName: string,
): string {
  return uuidv5(`${laboratoryId}\u0000${platform}\u0000${externalId}\u0000${versionName}`, WORKFLOW_TAG_ID_NAMESPACE);
}

/**
 * Deterministic palette used for auto-assigned workflow tag colors. Mirrors the
 * preset palette exposed in the data tagging UI so workflow chips look at home
 * next to user-created tags.
 */
const WORKFLOW_TAG_COLOR_PALETTE = ['#5B4FD4', '#85B7EB', '#F09595', '#97C459', '#ED93B1', '#EF9F27', '#B4B2A9'];

/** 2^32 — wraps the running hash to an unsigned 32-bit range without bitwise operators (satisfies no-bitwise lint). */
const UINT32_RANGE = 2 ** 32;

function pickWorkflowTagColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) % UINT32_RANGE;
  }
  return WORKFLOW_TAG_COLOR_PALETTE[h % WORKFLOW_TAG_COLOR_PALETTE.length];
}

function workflowGsiSk(platform: WorkflowPlatform, externalId: string, versionName?: string): string {
  return `${platform}#${externalId}#${versionName ?? ''}`;
}

function workflowGsiPk(laboratoryId: string): string {
  return `${laboratoryId}#WORKFLOW`;
}

/**
 * Inverse of {@link workflowGsiSk}. Workflow TAG rows store identity on `Gsi1Sk` as
 * `{platform}#{externalId}#{version}` so we can recover Kind/Platform when legacy rows
 * omitted scalar attributes.
 */
function parseWorkflowIdentityFromGsiSk(gsk: unknown): {
  Platform: WorkflowPlatform;
  WorkflowExternalId: string;
  WorkflowVersionName: string;
} | null {
  if (typeof gsk !== 'string' || !gsk.length) {
    return null;
  }
  const platforms: WorkflowPlatform[] = ['AWS HealthOmics', 'Seqera Cloud'];
  for (const platform of platforms) {
    const prefix = `${platform}#`;
    if (!gsk.startsWith(prefix)) {
      continue;
    }
    const tail = gsk.slice(prefix.length);
    const i = tail.indexOf('#');
    if (i === -1) {
      return { Platform: platform, WorkflowExternalId: tail, WorkflowVersionName: '' };
    }
    return {
      Platform: platform,
      WorkflowExternalId: tail.slice(0, i),
      WorkflowVersionName: tail.slice(i + 1),
    };
  }
  return null;
}

export function encodeS3ObjectRef(bucket: string, key: string): string {
  return Buffer.from(JSON.stringify({ bucket, key }), 'utf8').toString('base64url');
}

export function decodeS3ObjectRef(ref: string): { bucket: string; key: string } {
  const parsed = JSON.parse(Buffer.from(ref, 'base64url').toString('utf8')) as { bucket: string; key: string };
  return parsed;
}

function skTag(tagId: string): string {
  return `TAG#${tagId}`;
}

function skFile(ref: string): string {
  return `FILE#${ref}`;
}

function skMap(tagId: string, ref: string): string {
  return `MAP#${tagId}#${ref}`;
}

const SK_STORAGE_SUMMARY = 'STORAGE#SUMMARY';

function skRunOutput(runId: string): string {
  return `RUNOUTPUT#${runId}`;
}

/**
 * Bookkeeping row written when a laboratory run row is removed (TTL or manual delete), capturing
 * where that run's outputs and generated sample sheet live. The run record is the only place
 * those locations are stored, and it is gone by the time the scheduled sweep runs — so the stream
 * subscriber hands them over here for `process-expired-laboratory-data` to act on later.
 *
 * Rows are retained after the sweep finishes (stamped `CompletedAt`) rather than deleted. The
 * sweep's orphan reconciliation pass walks the bucket looking for run folders left behind by runs
 * that expired before this cascade existed, and these rows are how it remembers which folders it
 * has already dealt with — without them it would re-list every historical run folder every night.
 */
export type ExpiredRunOutput = {
  RunId: string;
  S3Bucket: string;
  /** Normalised (trailing-slash) prefix of the run's output directory, e.g. `org/lab/platform/run/results/`. */
  OutputPrefix?: string;
  /**
   * Exact object keys of sample sheets sitting at the run folder root. A list rather than a
   * single key because the reconciliation backfill discovers sheets by name and a folder can
   * legitimately hold more than one (e.g. a sheet regenerated under a new run name).
   */
  SampleSheetKeys?: string[];
  /**
   * FASTQ keys at the run folder root that had no tagging row. The input sweep never sees
   * them. Recorded here so the same output delete path removes them once the folder is old
   * and no surviving run lists the key.
   */
  UntaggedInputKeys?: string[];
  /**
   * The run folder itself, exactly `{org}/{lab}/{platform}/{runId}/`. The sweep deletes every
   * object under it except ones marked Permanent and ones a surviving run still lists.
   */
  RunFolderPrefix?: string;
  RecordedAt: string;
  /** Set once the recorded outputs and sample sheets are gone. */
  CompletedAt?: string;
  /** Set once this marker has nothing left to delete, including when it never had a run folder. */
  FolderCleanedAt?: string;
};

export function skSample(setId: string): string {
  return `SAMPLE#${setId}`;
}

function skMapSequenceSet(tagId: string, setId: string): string {
  return `MAP#${tagId}#SAMPLE#${setId}`;
}

function gsi1PkForTag(laboratoryId: string, tagId: string): string {
  return `${laboratoryId}#TAG#${tagId}`;
}

export class LaboratoryDataTaggingService extends DynamoDBService {
  public assertKeyUnderLabPrefix(laboratory: Laboratory, key: string): void {
    const root = `${laboratory.OrganizationId}/${laboratory.LaboratoryId}/`;
    if (!key.startsWith(root)) {
      throw new S3KeyOutOfPrefixError();
    }
  }

  public async assertLaboratoryHasS3BucketAccess(
    laboratory: Laboratory,
    bucket: string,
  ): Promise<LaboratoryS3Access[]> {
    if (!bucket) {
      throw new S3BucketMismatchError();
    }
    return assertLabS3Access(laboratory, bucket, s3AccessService);
  }

  public async listTags(laboratoryId: string): Promise<ListLaboratoryDataTagsResponse> {
    const tags: LaboratoryDataTag[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const response: QueryCommandOutput = await this.queryItems({
        TableName: TABLE_NAME,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :tagPrefix)',
        ExpressionAttributeNames: {
          '#pk': 'LaboratoryId',
          '#sk': 'Sk',
        },
        ExpressionAttributeValues: {
          ':pk': { S: laboratoryId },
          ':tagPrefix': { S: 'TAG#' },
        },
        /** Strongly consistent read so tag metadata matches FILE# rows updated in the same session (e.g. workflow seeding). */
        ConsistentRead: true,
        ...(startKey ? { ExclusiveStartKey: startKey as never } : {}),
      });

      for (const item of response.Items || []) {
        tags.push(this.tagRowToModel(unmarshall(item) as Record<string, unknown>));
      }
      startKey = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (startKey);

    tags.sort((a, b) => a.Name.localeCompare(b.Name));
    return { Tags: tags };
  }

  /**
   * Lab-stable id of the singleton permanent tag for the given laboratory. The TAG# row itself
   * is lazily created on first access via {@link ensurePermanentTag}; consumers that just need
   * the id (e.g. to test membership on a FILE# row) can call this without a write.
   */
  public getPermanentTagId(laboratoryId: string): string {
    return deterministicPermanentTagId(laboratoryId);
  }

  /**
   * Returns the laboratory's singleton permanent tag, creating it on first call. Mirrors the
   * lazy-creation pattern used by workflow tags so callers don't have to gate read paths on a
   * separate provisioning step. Safe under concurrent creation: the deterministic id +
   * conditional PutItem makes the second writer observe a `ConditionalCheckFailedException` and
   * read the winning row back.
   */
  public async ensurePermanentTag(laboratory: Laboratory, userId: string): Promise<LaboratoryDataTag> {
    const laboratoryId = laboratory.LaboratoryId;
    const tagId = deterministicPermanentTagId(laboratoryId);
    const existing = await this.getTagRow(laboratoryId, tagId);
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    const tag: LaboratoryDataTag = {
      TagId: tagId,
      Name: PERMANENT_TAG_NAME,
      ColorHex: PERMANENT_TAG_COLOR,
      Kind: 'permanent',
      FileCount: 0,
      CreatedAt: now,
      CreatedBy: userId,
      ModifiedAt: now,
      ModifiedBy: userId,
    };

    try {
      await this.putItem({
        TableName: TABLE_NAME,
        Item: marshall(
          {
            LaboratoryId: laboratoryId,
            Sk: skTag(tagId),
            TagId: tagId,
            Name: PERMANENT_TAG_NAME,
            ColorHex: PERMANENT_TAG_COLOR,
            Kind: 'permanent',
            FileCount: 0,
            CreatedAt: now,
            CreatedBy: userId,
            ModifiedAt: now,
            ModifiedBy: userId,
          },
          { removeUndefinedValues: true },
        ),
        ConditionExpression: 'attribute_not_exists(#pk) AND attribute_not_exists(#sk)',
        ExpressionAttributeNames: { '#pk': 'LaboratoryId', '#sk': 'Sk' },
      });
    } catch (e: unknown) {
      if (isConditionalCheckFailed(e)) {
        const won = await this.getTagRow(laboratoryId, tagId);
        if (won) return won;
      }
      throw e;
    }

    return tag;
  }

  /** Converts a raw TAG row from DynamoDB into the shared LaboratoryDataTag model. */
  private tagRowToModel(row: Record<string, unknown>): LaboratoryDataTag {
    /** Set on workflow TAG rows; Kind/Platform scalars may be missing on legacy or partially-projected items. */
    const gsiSkParsed = parseWorkflowIdentityFromGsiSk(row.Gsi1Sk ?? row.gsi1Sk);

    const rawKindAttr = row.Kind ?? row.kind;
    const rawKind = typeof rawKindAttr === 'string' ? rawKindAttr : 'standard';
    let kind: LaboratoryDataTagKind =
      rawKind === 'batch'
        ? 'batch'
        : rawKind === 'workflow'
          ? 'workflow'
          : rawKind === 'permanent'
            ? 'permanent'
            : 'standard';
    /** Workflow rows always carry platform + external id; infer Kind if an older row omitted it. */
    const hasWorkflowIdentity =
      typeof row.Platform === 'string' &&
      row.Platform.length > 0 &&
      typeof row.WorkflowExternalId === 'string' &&
      (row.WorkflowExternalId as string).length > 0;
    if (kind !== 'batch' && kind !== 'permanent' && hasWorkflowIdentity) {
      kind = 'workflow';
    }
    /** Workflow tags are indexed under Gsi1Pk `{LaboratoryId}#WORKFLOW` — infer Kind when scalars were omitted. */
    const laboratoryId = row.LaboratoryId as string | undefined;
    const gsi1Pk = row.Gsi1Pk as string | undefined;
    const workflowIndexTag =
      typeof laboratoryId === 'string' &&
      laboratoryId.length > 0 &&
      typeof gsi1Pk === 'string' &&
      gsi1Pk === workflowGsiPk(laboratoryId);
    /**
     * Also infer from `Gsi1Sk` alone: some stored rows retain the workflow identity sort key but not Gsi1Pk/Kind
     * (e.g. partial updates). Pattern matches {@link workflowGsiSk} output only for workflow tags.
     */
    if (kind !== 'batch' && kind !== 'permanent' && (workflowIndexTag || gsiSkParsed)) {
      kind = 'workflow';
    }

    let platform = row.Platform as WorkflowPlatform | undefined;
    let workflowExternalId = row.WorkflowExternalId as string | undefined;
    let workflowVersionName = row.WorkflowVersionName as string | undefined;
    if (kind === 'workflow' && (!platform || !workflowExternalId) && gsiSkParsed) {
      platform = platform ?? gsiSkParsed.Platform;
      workflowExternalId = workflowExternalId ?? gsiSkParsed.WorkflowExternalId;
      workflowVersionName = workflowVersionName ?? gsiSkParsed.WorkflowVersionName;
    }

    return {
      TagId: row.TagId as string,
      Name: row.Name as string,
      ColorHex: row.ColorHex as string,
      ...(kind !== 'standard' ? { Kind: kind } : {}),
      FileCount: Number(row.FileCount ?? 0),
      ...(kind === 'workflow'
        ? {
            Platform: platform,
            WorkflowExternalId: workflowExternalId,
            WorkflowVersionName: workflowVersionName,
          }
        : {}),
      CreatedAt: row.CreatedAt as string | undefined,
      CreatedBy: row.CreatedBy as string | undefined,
      ModifiedAt: row.ModifiedAt as string | undefined,
      ModifiedBy: row.ModifiedBy as string | undefined,
    };
  }

  public async createTag(
    laboratory: Laboratory,
    userId: string,
    name: string,
    colorHex: string,
    kind: LaboratoryDataTagKind = 'standard',
  ): Promise<LaboratoryDataTag> {
    if (kind === 'workflow') {
      throw new Error('Workflow tags cannot be created directly; use getOrCreateWorkflowTag.');
    }
    if (kind === 'permanent') {
      throw new Error('Permanent tags cannot be created directly; use getOrCreatePermanentTag.');
    }
    const laboratoryId = laboratory.LaboratoryId;
    const existing = await this.listTags(laboratoryId);
    const normalized = name.trim().toLowerCase();
    // Workflow tags are namespaced by (Platform, WorkflowExternalId, WorkflowVersionName) and are
    // allowed to share display names with user-created tags, so they are excluded from the
    // user-tag uniqueness check.
    if (
      existing.Tags.some((t) => (t.Kind ?? 'standard') !== 'workflow' && t.Name.trim().toLowerCase() === normalized)
    ) {
      throw new TagNameAlreadyExistsError();
    }

    const tagId = randomUUID();
    const now = new Date().toISOString();
    const item = {
      LaboratoryId: laboratoryId,
      Sk: skTag(tagId),
      TagId: tagId,
      Name: name.trim(),
      ColorHex: colorHex,
      ...(kind === 'batch' ? { Kind: 'batch' as const } : {}),
      FileCount: 0,
      CreatedAt: now,
      CreatedBy: userId,
      ModifiedAt: now,
      ModifiedBy: userId,
    };

    await this.putItem({
      TableName: TABLE_NAME,
      Item: marshall(item, { removeUndefinedValues: true }),
      ConditionExpression: 'attribute_not_exists(#pk) AND attribute_not_exists(#sk)',
      ExpressionAttributeNames: {
        '#pk': 'LaboratoryId',
        '#sk': 'Sk',
      },
    });

    return {
      TagId: tagId,
      Name: name.trim(),
      ColorHex: colorHex,
      ...(kind === 'batch' ? { Kind: 'batch' as const } : {}),
      FileCount: 0,
      CreatedAt: now,
      CreatedBy: userId,
      ModifiedAt: now,
      ModifiedBy: userId,
    };
  }

  /**
   * Returns an existing workflow tag for the identity tuple, or null if none exists.
   * Does not create a tag (use {@link getOrCreateWorkflowTag} for that).
   */
  public async findWorkflowTagByIdentity(
    laboratoryId: string,
    args: {
      platform: WorkflowPlatform;
      externalId: string;
      versionName?: string;
    },
  ): Promise<LaboratoryDataTag | null> {
    const gpk = workflowGsiPk(laboratoryId);
    const gsk = workflowGsiSk(args.platform, args.externalId, args.versionName);
    const existing: QueryCommandOutput = await this.queryItems({
      TableName: TABLE_NAME,
      IndexName: GSI1_NAME,
      KeyConditionExpression: '#gpk = :gpk AND #gsk = :gsk',
      ExpressionAttributeNames: { '#gpk': 'Gsi1Pk', '#gsk': 'Gsi1Sk' },
      ExpressionAttributeValues: { ':gpk': { S: gpk }, ':gsk': { S: gsk } },
      Limit: 1,
    });
    if (!(existing.Items || []).length) {
      return null;
    }
    return this.tagRowToModel(unmarshall(existing.Items![0]) as Record<string, unknown>);
  }

  /**
   * Workflow tags are auto-created when a run is launched (or backfilled). Each unique
   * (laboratoryId, platform, workflowExternalId, workflowVersionName) tuple gets its own tag,
   * looked up via GSI `Gsi1Pk_Index` so we don't have to scan the partition.
   */
  public async getOrCreateWorkflowTag(
    laboratory: Laboratory,
    userId: string,
    args: {
      platform: WorkflowPlatform;
      externalId: string;
      versionName?: string;
      name: string;
    },
  ): Promise<LaboratoryDataTag> {
    const laboratoryId = laboratory.LaboratoryId;
    const existing = await this.findWorkflowTagByIdentity(laboratoryId, args);
    if (existing) {
      return existing;
    }

    const versionKey = args.versionName ?? '';
    const tagId = deterministicWorkflowTagId(laboratoryId, args.platform, args.externalId, versionKey);
    const existingByPk = await this.getTagRow(laboratoryId, tagId);
    if (existingByPk) {
      const isWorkflow =
        existingByPk.Kind === 'workflow' || !!(existingByPk.Platform && existingByPk.WorkflowExternalId);
      if (isWorkflow) {
        return existingByPk;
      }
      throw new Error('Workflow tag id collision with an existing non-workflow tag');
    }

    const now = new Date().toISOString();
    const trimmedName = args.name.trim() || args.externalId;
    const colorHex = pickWorkflowTagColor(`${args.platform}#${args.externalId}`);
    const gpk = workflowGsiPk(laboratoryId);
    const gsk = workflowGsiSk(args.platform, args.externalId, args.versionName);

    try {
      await this.putItem({
        TableName: TABLE_NAME,
        Item: marshall(
          {
            LaboratoryId: laboratoryId,
            Sk: skTag(tagId),
            TagId: tagId,
            Name: trimmedName,
            ColorHex: colorHex,
            Kind: 'workflow',
            Platform: args.platform,
            WorkflowExternalId: args.externalId,
            WorkflowVersionName: versionKey,
            FileCount: 0,
            Gsi1Pk: gpk,
            Gsi1Sk: gsk,
            CreatedAt: now,
            CreatedBy: userId,
            ModifiedAt: now,
            ModifiedBy: userId,
          },
          { removeUndefinedValues: true },
        ),
        ConditionExpression: 'attribute_not_exists(#pk) AND attribute_not_exists(#sk)',
        ExpressionAttributeNames: { '#pk': 'LaboratoryId', '#sk': 'Sk' },
      });
    } catch (e: unknown) {
      if (isConditionalCheckFailed(e)) {
        const won = await this.findWorkflowTagByIdentity(laboratoryId, args);
        if (won) {
          return won;
        }
        const row = await this.getTagRow(laboratoryId, tagId);
        if (row) {
          return row;
        }
      }
      throw e;
    }

    return {
      TagId: tagId,
      Name: trimmedName,
      ColorHex: colorHex,
      Kind: 'workflow',
      Platform: args.platform,
      WorkflowExternalId: args.externalId,
      WorkflowVersionName: versionKey,
      FileCount: 0,
      CreatedAt: now,
      CreatedBy: userId,
      ModifiedAt: now,
      ModifiedBy: userId,
    };
  }

  public async updateTag(
    laboratoryId: string,
    tagId: string,
    userId: string,
    name?: string,
    colorHex?: string,
  ): Promise<LaboratoryDataTag> {
    const existingRow = await this.getTagRow(laboratoryId, tagId);
    if (!existingRow) {
      throw new Error('Tag not found');
    }
    if (existingRow.Kind === 'workflow') {
      throw new Error('Workflow tags are auto-managed and cannot be edited');
    }
    if (existingRow.Kind === 'permanent') {
      throw new Error('Permanent tags are system-managed and cannot be edited');
    }

    const nextName = name !== undefined ? name.trim() : existingRow.Name;
    const nextColor = colorHex !== undefined ? colorHex : existingRow.ColorHex;
    const now = new Date().toISOString();

    if (name !== undefined) {
      const existing = await this.listTags(laboratoryId);
      const normalized = nextName.toLowerCase();
      if (
        existing.Tags.some(
          (t) =>
            t.TagId !== tagId && (t.Kind ?? 'standard') !== 'workflow' && t.Name.trim().toLowerCase() === normalized,
        )
      ) {
        throw new TagNameAlreadyExistsError();
      }
    }

    const updated: LaboratoryDataTag = {
      ...existingRow,
      Name: nextName,
      ColorHex: nextColor,
      ModifiedAt: now,
      ModifiedBy: userId,
    };

    await this.putItem({
      TableName: TABLE_NAME,
      Item: marshall(
        {
          LaboratoryId: laboratoryId,
          Sk: skTag(tagId),
          TagId: tagId,
          Name: updated.Name,
          ColorHex: updated.ColorHex,
          ...(existingRow.Kind === 'batch' ? { Kind: 'batch' as const } : {}),
          FileCount: updated.FileCount,
          CreatedAt: existingRow.CreatedAt,
          CreatedBy: existingRow.CreatedBy,
          ModifiedAt: now,
          ModifiedBy: userId,
        },
        { removeUndefinedValues: true },
      ),
      ConditionExpression: 'attribute_exists(#pk) AND attribute_exists(#sk)',
      ExpressionAttributeNames: {
        '#pk': 'LaboratoryId',
        '#sk': 'Sk',
      },
    });

    return updated;
  }

  public async deleteTag(laboratoryId: string, tagId: string): Promise<void> {
    const tagRow = await this.getTagRow(laboratoryId, tagId);
    if (!tagRow) {
      return;
    }
    if (tagRow.Kind === 'permanent') {
      throw new Error('Permanent tags are system-managed and cannot be deleted');
    }

    const gsiPk = gsi1PkForTag(laboratoryId, tagId);
    let startKey: Record<string, unknown> | undefined;

    const touchedRefs = new Set<string>();

    do {
      const page: QueryCommandOutput = await this.queryItems({
        TableName: TABLE_NAME,
        IndexName: GSI1_NAME,
        KeyConditionExpression: '#gpk = :gpk',
        ExpressionAttributeNames: { '#gpk': 'Gsi1Pk' },
        ExpressionAttributeValues: {
          ':gpk': { S: gsiPk },
        },
        ExclusiveStartKey: startKey as never,
      });

      for (const it of page.Items || []) {
        const row = unmarshall(it) as Record<string, string>;
        const ref = row.Gsi1Sk;
        touchedRefs.add(ref);

        await this.deleteItem({
          TableName: TABLE_NAME,
          Key: marshall({
            LaboratoryId: laboratoryId,
            Sk: row.Sk,
          }),
        });
      }

      startKey = page.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (startKey);

    for (const ref of touchedRefs) {
      const fileRow = await this.getFileRow(laboratoryId, ref);
      if (!fileRow) continue;
      const nextIds = (fileRow.TagIds || []).filter((id) => id !== tagId);
      // Stale usages stay on the row until the sweep deletes the object. Dropping the row here
      // would leave the S3 object with nothing pointing at it.
      const hasUsages = !!fileRow.LaboratoryRunUsages && Object.keys(fileRow.LaboratoryRunUsages).length > 0;
      const hasSampleLinks = (fileRow.SampleIds || []).some((id) => id.length > 0);
      const fileKey = marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) });
      // A sample's permanent protection lives on SampleIds. UpdateItem only writes TagIds so a
      // tag delete cannot drop that link, and the row stays while a sample still points at it.
      if (nextIds.length === 0 && !hasUsages && !hasSampleLinks) {
        await this.deleteItem({
          TableName: TABLE_NAME,
          Key: fileKey,
        });
      } else {
        await this.updateItem({
          TableName: TABLE_NAME,
          Key: fileKey,
          UpdateExpression: 'SET TagIds = :tids, ModifiedAt = :ma',
          ExpressionAttributeValues: marshall({
            ':tids': nextIds,
            ':ma': new Date().toISOString(),
          }),
        });
      }
    }

    await this.deleteItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skTag(tagId) }),
    });
  }

  /**
   * For tag ids present on files but missing from the listTags-derived sets (e.g. eventual
   * consistency right after workflow tagging), load TAG# rows via BatchGetItem and add ids
   * to batchTagIds / workflowTagIds / permanentTagIds so listFileTags partitions correctly.
   */
  private async hydrateKindSetsFromTagIds(
    laboratoryId: string,
    tagIds: Iterable<string>,
    batchTagIds: Set<string>,
    workflowTagIds: Set<string>,
    permanentTagIds: Set<string>,
  ): Promise<void> {
    const toResolve = [...new Set(tagIds)].filter(
      (id) => !batchTagIds.has(id) && !workflowTagIds.has(id) && !permanentTagIds.has(id),
    );
    if (!toResolve.length) return;

    const { items } = await this.batchGetAll(
      TABLE_NAME,
      toResolve.map((tagId) => marshall({ LaboratoryId: laboratoryId, Sk: skTag(tagId) })),
      { consistentRead: true },
    );
    for (const item of items) {
      const tag = this.tagRowToModel(unmarshall(item) as Record<string, unknown>);
      const isWorkflow = tag.Kind === 'workflow' || !!(tag.Platform && tag.WorkflowExternalId);
      if (tag.Kind === 'batch') {
        batchTagIds.add(tag.TagId);
      } else if (tag.Kind === 'permanent') {
        permanentTagIds.add(tag.TagId);
      } else if (isWorkflow) {
        workflowTagIds.add(tag.TagId);
      }
    }
  }

  public async listFileTags(laboratoryId: string, bucket: string, keys: string[]): Promise<FileTagAssignment[]> {
    const out: FileTagAssignment[] = [];
    const liveRunIds = await liveRunIdsForLaboratory(laboratoryId);
    const { batchTagIds, workflowTagIds, permanentTagIds } = await this.getKindIndexedTagIds(laboratoryId);
    const batchTagIdsMutable = new Set(batchTagIds);
    const workflowTagIdsMutable = new Set(workflowTagIds);
    const permanentTagIdsMutable = new Set(permanentTagIds);
    /**
     * Always treat the lab's deterministic permanent tag id as permanent, even if the TAG# row
     * hasn't been provisioned yet (newer labs created before the first `listTags` lazy-create).
     * This keeps file-row partitioning correct under any ordering.
     */
    permanentTagIdsMutable.add(deterministicPermanentTagId(laboratoryId));

    for (let i = 0; i < keys.length; i += 100) {
      const batchKeys = keys.slice(i, i + 100);
      const dynamoKeys = batchKeys.map((key) => ({
        LaboratoryId: laboratoryId,
        Sk: skFile(encodeS3ObjectRef(bucket, key)),
      }));

      const { items } = await this.batchGetAll(
        TABLE_NAME,
        dynamoKeys.map((k) => marshall(k)),
        { consistentRead: true },
      );
      const bySk = new Map<string, string[]>();
      const usagesBySk = new Map<string, Record<string, LaboratoryRunUsageSummary>>();
      const chunkTagIds = new Set<string>();
      for (const item of items) {
        const row = unmarshall(item) as Record<string, unknown>;
        const ids = (row.TagIds as string[]) || [];
        bySk.set(row.Sk as string, ids);
        for (const id of ids) chunkTagIds.add(id);
        const usages = row.LaboratoryRunUsages as Record<string, LaboratoryRunUsageSummary> | undefined;
        if (usages && Object.keys(usages).length > 0) {
          usagesBySk.set(row.Sk as string, usages);
        }
      }

      await this.hydrateKindSetsFromTagIds(
        laboratoryId,
        chunkTagIds,
        batchTagIdsMutable,
        workflowTagIdsMutable,
        permanentTagIdsMutable,
      );

      for (let j = 0; j < batchKeys.length; j++) {
        const key = batchKeys[j];
        const sk = dynamoKeys[j].Sk;
        const rawIds = bySk.get(sk) || [];
        const standard: string[] = [];
        const workflowIds: string[] = [];
        let batchTagId: string | undefined;
        let isPermanent = false;
        for (const id of rawIds) {
          if (permanentTagIdsMutable.has(id)) {
            isPermanent = true;
          } else if (batchTagIdsMutable.has(id)) {
            batchTagId = id;
          } else if (workflowTagIdsMutable.has(id)) {
            workflowIds.push(id);
          } else {
            standard.push(id);
          }
        }
        const usagesMap = usagesStillLive(usagesBySk.get(sk), liveRunIds);
        const usageList = usagesMap
          ? Object.values(usagesMap).sort((a, b) => (b.RunCreatedAt || '').localeCompare(a.RunCreatedAt || ''))
          : undefined;
        const fileRow = items.find((item) => (unmarshall(item) as Record<string, unknown>).Sk === sk);
        const sequenceSetIds =
          fileRow != null
            ? ((unmarshall(fileRow) as Record<string, unknown>).SampleIds as string[] | undefined)
            : undefined;
        out.push({
          Key: key,
          TagIds: standard,
          WorkflowTagIds: workflowIds,
          ...(sequenceSetIds?.length ? { SampleIds: sequenceSetIds } : {}),
          ...(batchTagId ? { BatchTagId: batchTagId } : {}),
          ...(isPermanent ? { IsPermanent: true } : {}),
          ...(usageList && usageList.length ? { LaboratoryRunUsages: usageList } : {}),
        });
      }
    }

    return out;
  }

  /**
   * Idempotently associate a set of input file keys with a workflow tag. The keys must lie under
   * the laboratory prefix; bucket validation is performed by the caller via `assertLaboratoryHasS3BucketAccess`.
   * Re-applying the same workflow tag to a file is a no-op (no FileCount drift, no duplicate MAP rows).
   *
   * Uses an atomic DynamoDB `UpdateItem` (list_append + NOT contains) so concurrent launches cannot
   * drop each other's workflow ids on the same FILE# row; MAP rows and FileCount are updated only
   * when a new MAP link is inserted.
   */
  public async applyWorkflowToFiles(
    laboratory: Laboratory,
    userId: string,
    workflowTagId: string,
    bucket: string,
    keys: string[],
  ): Promise<void> {
    if (!keys.length) return;
    const laboratoryId = laboratory.LaboratoryId;
    await this.assertLaboratoryHasS3BucketAccess(laboratory, bucket);

    const tagRow = await this.getTagRow(laboratoryId, workflowTagId);
    if (!tagRow) throw new Error(`Unknown tag: ${workflowTagId}`);
    const isWorkflow = tagRow.Kind === 'workflow' || !!(tagRow.Platform && tagRow.WorkflowExternalId);
    if (!isWorkflow) {
      throw new Error('applyWorkflowToFiles can only be used with workflow-kind tags');
    }

    for (const key of keys) {
      this.assertKeyUnderLabPrefix(laboratory, key);
      const ref = encodeS3ObjectRef(bucket, key);
      await this.applyWorkflowToSingleFileKey(laboratoryId, userId, workflowTagId, bucket, key, ref);
    }
  }

  /**
   * Atomically appends the workflow tag id to the file row's TagIds list when absent, then
   * ensures a MAP# row exists (insert-only). Heals a missing MAP row when the file row already
   * lists the workflow (e.g. partial failure or client retry).
   */
  private async applyWorkflowToSingleFileKey(
    laboratoryId: string,
    userId: string,
    workflowTagId: string,
    bucket: string,
    key: string,
    ref: string,
  ): Promise<void> {
    const ensureMapAndCount = async (): Promise<void> => {
      const mapInserted = await this.putMapRowIfAbsent(laboratoryId, workflowTagId, ref, bucket, key);
      if (mapInserted) {
        await this.adjustTagFileCount(laboratoryId, workflowTagId, 1);
      }
    };

    const existing = await this.getFileRow(laboratoryId, ref);
    if (existing?.TagIds?.includes(workflowTagId)) {
      await ensureMapAndCount();
      return;
    }

    const now = new Date().toISOString();
    try {
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
        UpdateExpression:
          'SET #tid = list_append(if_not_exists(#tid, :empty), :one), ModifiedBy = :mb, ModifiedAt = :ma, #sb = if_not_exists(#sb, :bucket), #ok = if_not_exists(#ok, :objectKey)',
        ExpressionAttributeNames: {
          '#tid': 'TagIds',
          '#sb': 'S3Bucket',
          '#ok': 'ObjectKey',
        },
        ExpressionAttributeValues: marshall({
          ':empty': [],
          ':one': [workflowTagId],
          ':mb': userId,
          ':ma': now,
          ':bucket': bucket,
          ':objectKey': key,
          ':wfElem': workflowTagId,
        }),
        ConditionExpression: 'attribute_not_exists(#tid) OR NOT contains(#tid, :wfElem)',
      });
    } catch (e: unknown) {
      if (isConditionalCheckFailed(e)) {
        await ensureMapAndCount();
        return;
      }
      throw e;
    }

    await ensureMapAndCount();
  }

  /**
   * Idempotently records a laboratory run's usage of a set of input file keys. Each (file, RunId)
   * pair becomes an entry under the FILE# row's `LaboratoryRunUsages` map so the sequence collections
   * UI can render a per-file analysis history regardless of whether the run participated in
   * workflow tagging (i.e. `WorkflowExternalId` may be missing). Re-invoking with the same RunId
   * is a no-op for already-recorded entries.
   *
   * The FILE# row may not exist yet (e.g. a run with no workflow tag) — the UpdateItem also seeds
   * S3Bucket / ObjectKey when they're absent so the row carries enough metadata to be discovered
   * later by `listFileTags`.
   */
  public async recordLaboratoryRunInputUsage(
    laboratory: Laboratory,
    userId: string,
    bucket: string,
    keys: string[],
    summary: LaboratoryRunUsageSummary,
  ): Promise<void> {
    if (!keys.length) return;
    const laboratoryId = laboratory.LaboratoryId;
    await this.assertLaboratoryHasS3BucketAccess(laboratory, bucket);

    const now = new Date().toISOString();
    for (const key of keys) {
      this.assertKeyUnderLabPrefix(laboratory, key);
      const ref = encodeS3ObjectRef(bucket, key);

      // Step 1: ensure the FILE# row exists with a map at `LaboratoryRunUsages`. UpdateItem with
      // a SET on a nested path requires the parent map to exist, so we initialise it here first.
      // S3Bucket / ObjectKey are seeded only when absent so this never clobbers data from other
      // write paths (e.g. workflow tagging or user tag assignments).
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
        UpdateExpression:
          'SET #lru = if_not_exists(#lru, :emptyMap), #sb = if_not_exists(#sb, :bucket), #ok = if_not_exists(#ok, :objectKey)',
        ExpressionAttributeNames: {
          '#lru': 'LaboratoryRunUsages',
          '#sb': 'S3Bucket',
          '#ok': 'ObjectKey',
        },
        ExpressionAttributeValues: marshall({
          ':emptyMap': {},
          ':bucket': bucket,
          ':objectKey': key,
        }),
      });

      // Step 2: insert this run's usage entry only when the RunId is not already present, making
      // repeat invocations (retries, backfill) idempotent without overwriting an earlier summary.
      try {
        await this.updateItem({
          TableName: TABLE_NAME,
          Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
          UpdateExpression: 'SET #lru.#rid = :summary, ModifiedBy = :mb, ModifiedAt = :ma',
          ExpressionAttributeNames: {
            '#lru': 'LaboratoryRunUsages',
            '#rid': summary.RunId,
          },
          ExpressionAttributeValues: marshall(
            {
              ':summary': summary,
              ':mb': userId,
              ':ma': now,
            },
            { removeUndefinedValues: true },
          ),
          ConditionExpression: 'attribute_not_exists(#lru.#rid)',
        });
      } catch (e: unknown) {
        if (isConditionalCheckFailed(e)) {
          continue;
        }
        throw e;
      }
    }
  }

  /**
   * Patches the `ExpiresAt` value on every `LaboratoryRunUsages` entry for the given `RunId`,
   * across all of its recorded input file rows. Called when a laboratory run transitions to a
   * terminal status and `ExpiresAt` is computed (or recomputed via the retention policy
   * lambda), so the sequence collections page sees an up-to-date expiry without re-reading the
   * run table.
   *
   * `expiresAt === undefined` clears the attribute (used when retention is disabled or the
   * run leaves a terminal status). Silently skips file rows that no longer carry the run id
   * (e.g. cleanup has already run), keeping the operation idempotent.
   */
  public async updateRunUsageExpiresAt(
    laboratory: Laboratory,
    bucket: string,
    runId: string,
    inputFileKeys: string[],
    expiresAt: number | undefined,
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;
    await this.assertLaboratoryHasS3BucketAccess(laboratory, bucket);

    for (const key of inputFileKeys) {
      if (!key || !key.startsWith(`${laboratory.OrganizationId}/${laboratoryId}/`)) continue;
      const ref = encodeS3ObjectRef(bucket, key);
      const now = new Date().toISOString();
      try {
        if (expiresAt === undefined) {
          await this.updateItem({
            TableName: TABLE_NAME,
            Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
            UpdateExpression: 'REMOVE #lru.#rid.#exp SET ModifiedAt = :ma',
            ExpressionAttributeNames: {
              '#lru': 'LaboratoryRunUsages',
              '#rid': runId,
              '#exp': 'ExpiresAt',
            },
            ExpressionAttributeValues: marshall({ ':ma': now }),
            ConditionExpression: 'attribute_exists(#lru) AND attribute_exists(#lru.#rid)',
          });
        } else {
          await this.updateItem({
            TableName: TABLE_NAME,
            Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
            UpdateExpression: 'SET #lru.#rid.#exp = :exp, ModifiedAt = :ma',
            ExpressionAttributeNames: {
              '#lru': 'LaboratoryRunUsages',
              '#rid': runId,
              '#exp': 'ExpiresAt',
            },
            ExpressionAttributeValues: marshall({ ':exp': expiresAt, ':ma': now }),
            ConditionExpression: 'attribute_exists(#lru) AND attribute_exists(#lru.#rid)',
          });
        }
      } catch (e: unknown) {
        if (isConditionalCheckFailed(e)) {
          continue;
        }
        throw e;
      }
    }
  }

  /**
   * Removes the given `RunId` entries from each file's `LaboratoryRunUsages` map. The seed-reset
   * script still calls this when it deletes seed runs. The run-table stream does not: it leaves
   * usages in place so the sweep can recognise an expired input. If a FILE# row ends up with no
   * tags and no usages after the removal, the row itself is deleted.
   *
   * `runIdToInputKeys` is the run's recorded input keys (or any superset) so we know which
   * `FILE#` rows could possibly carry an entry for the given `RunId`; the per-file update
   * gracefully no-ops when the row or entry is already gone (e.g. concurrent cleanups).
   */
  public async removeLaboratoryRunUsageForRunIds(
    laboratory: Laboratory,
    bucket: string,
    runIdToInputKeys: Record<string, string[]>,
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;
    await this.assertLaboratoryHasS3BucketAccess(laboratory, bucket);

    for (const [runId, rawKeys] of Object.entries(runIdToInputKeys)) {
      const keys = (rawKeys || []).filter((k): k is string => typeof k === 'string' && k.length > 0);
      for (const key of keys) {
        // Silently ignore keys outside this lab — defensive, but reachable if a seed script writes
        // mixed lab keys onto a run record.
        if (!key.startsWith(`${laboratory.OrganizationId}/${laboratoryId}/`)) continue;
        const ref = encodeS3ObjectRef(bucket, key);

        try {
          await this.updateItem({
            TableName: TABLE_NAME,
            Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
            UpdateExpression: 'REMOVE #lru.#rid',
            ExpressionAttributeNames: {
              '#lru': 'LaboratoryRunUsages',
              '#rid': runId,
            },
            // Only act on FILE# rows that actually carry this RunId. Avoids creating empty maps
            // on unrelated files, and keeps the operation idempotent under retries.
            ConditionExpression: 'attribute_exists(#lru) AND attribute_exists(#lru.#rid)',
          });
        } catch (e: unknown) {
          if (isConditionalCheckFailed(e)) {
            continue;
          }
          throw e;
        }

        // Re-read the row to decide whether it can be deleted entirely. The row may have other
        // tags, batch assignments, or remaining run usages — only delete when both TagIds and
        // LaboratoryRunUsages are empty.
        const after = await this.getFileRow(laboratoryId, ref);
        if (!after) continue;
        const hasTags = (after.TagIds || []).length > 0;
        const hasUsages = !!after.LaboratoryRunUsages && Object.keys(after.LaboratoryRunUsages).length > 0;
        if (!hasTags && !hasUsages) {
          await this.deleteItem({
            TableName: TABLE_NAME,
            Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
          });
        }
      }
    }
  }

  /**
   * Internal shape used by maintenance flows (e.g. `process-expired-laboratory-data`) to walk
   * every FILE# row in a laboratory partition without leaking the raw DynamoDB schema.
   *
   * Consistency: this is a point-in-time snapshot. FILE# rows can appear/disappear while this
   * query pages (e.g. concurrent tagging writes or another sweep instance). Callers must treat
   * per-row follow-up operations as best-effort (conditional deletes / idempotent cleanup).
   */
  public async listAllFileRowsForLab(laboratoryId: string): Promise<
    Array<{
      Ref: string;
      S3Bucket: string;
      ObjectKey: string;
      TagIds: string[];
      SampleIds?: string[];
      LaboratoryRunUsages?: Record<string, LaboratoryRunUsageSummary>;
    }>
  > {
    const out: Array<{
      Ref: string;
      S3Bucket: string;
      ObjectKey: string;
      TagIds: string[];
      SampleIds?: string[];
      LaboratoryRunUsages?: Record<string, LaboratoryRunUsageSummary>;
    }> = [];

    let startKey: Record<string, unknown> | undefined;
    do {
      const response: QueryCommandOutput = await this.queryItems({
        TableName: TABLE_NAME,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :filePrefix)',
        ExpressionAttributeNames: { '#pk': 'LaboratoryId', '#sk': 'Sk' },
        ExpressionAttributeValues: {
          ':pk': { S: laboratoryId },
          ':filePrefix': { S: 'FILE#' },
        },
        ...(startKey ? { ExclusiveStartKey: startKey as never } : {}),
      });
      for (const item of response.Items || []) {
        const row = unmarshall(item) as Record<string, unknown>;
        const sk = row.Sk as string;
        const ref = typeof sk === 'string' && sk.startsWith('FILE#') ? sk.slice('FILE#'.length) : '';
        if (!ref) continue;
        out.push({
          Ref: ref,
          S3Bucket: row.S3Bucket as string,
          ObjectKey: row.ObjectKey as string,
          TagIds: (row.TagIds as string[]) || [],
          SampleIds: (row.SampleIds as string[]) || undefined,
          LaboratoryRunUsages: (row.LaboratoryRunUsages as Record<string, LaboratoryRunUsageSummary>) || undefined,
        });
      }
      startKey = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (startKey);

    return out;
  }

  /**
   * Deletes a FILE# row and all of its MAP# associations (one per tag id). Decrements
   * `FileCount` on the affected TAG# rows so counts stay consistent with the data
   * collections UI. Used by the scheduled S3 cleanup Lambda after the S3 object itself
   * has been deleted.
   */
  public async deleteFileRowAndAssociations(laboratoryId: string, ref: string): Promise<void> {
    const fileRow = await this.getFileRow(laboratoryId, ref);
    if (!fileRow) return;

    for (const tagId of fileRow.TagIds || []) {
      await this.deleteMapIfExists(laboratoryId, tagId, ref);
      await this.adjustTagFileCount(laboratoryId, tagId, -1);
    }

    await this.deleteItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
    });
  }

  /**
   * Records where an expired run's outputs live so the scheduled sweep can delete them after the
   * run row itself is gone. Idempotent: re-processing the same stream record overwrites an
   * identical row.
   */
  public async recordExpiredRunOutput(laboratoryId: string, output: ExpiredRunOutput): Promise<void> {
    await this.putItem({
      TableName: TABLE_NAME,
      Item: marshall(
        {
          LaboratoryId: laboratoryId,
          Sk: skRunOutput(output.RunId),
          ...output,
        },
        { removeUndefinedValues: true },
      ),
    });
  }

  public async listExpiredRunOutputsForLab(laboratoryId: string): Promise<ExpiredRunOutput[]> {
    const out: ExpiredRunOutput[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const response: QueryCommandOutput = await this.queryItems({
        TableName: TABLE_NAME,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': 'LaboratoryId', '#sk': 'Sk' },
        ExpressionAttributeValues: {
          ':pk': { S: laboratoryId },
          ':prefix': { S: 'RUNOUTPUT#' },
        },
        ...(startKey ? { ExclusiveStartKey: startKey as never } : {}),
      });
      for (const item of response.Items || []) {
        const row = unmarshall(item) as Record<string, unknown>;
        if (typeof row.RunId !== 'string' || typeof row.S3Bucket !== 'string') continue;
        out.push({
          RunId: row.RunId,
          S3Bucket: row.S3Bucket,
          OutputPrefix: typeof row.OutputPrefix === 'string' ? row.OutputPrefix : undefined,
          SampleSheetKeys: Array.isArray(row.SampleSheetKeys)
            ? row.SampleSheetKeys.filter((k): k is string => typeof k === 'string' && k.length > 0)
            : undefined,
          UntaggedInputKeys: Array.isArray(row.UntaggedInputKeys)
            ? row.UntaggedInputKeys.filter((k): k is string => typeof k === 'string' && k.length > 0)
            : undefined,
          RunFolderPrefix: typeof row.RunFolderPrefix === 'string' ? row.RunFolderPrefix : undefined,
          RecordedAt: typeof row.RecordedAt === 'string' ? row.RecordedAt : '',
          CompletedAt: typeof row.CompletedAt === 'string' ? row.CompletedAt : undefined,
          FolderCleanedAt: typeof row.FolderCleanedAt === 'string' ? row.FolderCleanedAt : undefined,
        });
      }
      startKey = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (startKey);
    return out;
  }

  /**
   * Retires a marker row once its objects are gone. The row is kept rather than deleted so the
   * orphan reconciliation pass can skip this run folder on subsequent nights.
   */
  public async markExpiredRunOutputCompleted(laboratoryId: string, runId: string): Promise<void> {
    await this.updateItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skRunOutput(runId) }),
      UpdateExpression: 'SET #completedAt = :completedAt',
      ExpressionAttributeNames: { '#completedAt': 'CompletedAt' },
      ExpressionAttributeValues: marshall({ ':completedAt': new Date().toISOString() }),
    });
  }

  /** Stamps a marker whose run folder has been listed and every deletable object under it is gone. */
  public async markRunFolderCleaned(laboratoryId: string, runId: string): Promise<void> {
    await this.updateItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skRunOutput(runId) }),
      UpdateExpression: 'SET #folderCleanedAt = :folderCleanedAt',
      ExpressionAttributeNames: { '#folderCleanedAt': 'FolderCleanedAt' },
      ExpressionAttributeValues: marshall({ ':folderCleanedAt': new Date().toISOString() }),
    });
  }

  /**
   * Stores the lab's storage inventory snapshot. Items are gzipped into one binary attribute.
   * shortcut: one row caps a lab at roughly 10k inventory items (400 KB item limit); when gzip
   * would blow the item, persist totals with an empty Items list so remove/rescan still succeed.
   */
  public async putStorageSummary(summary: LaboratoryStorageSummary): Promise<void> {
    const { Items, ...totals } = summary;
    // Leave headroom for totals attributes under DynamoDB's 400 KB item limit.
    const maxItemsGzipBytes = 350_000;
    let itemsGzip = gzipSync(JSON.stringify(Items));
    if (itemsGzip.length > maxItemsGzipBytes) {
      console.warn(
        `Storage summary ItemsGzip ${itemsGzip.length}B exceeds ${maxItemsGzipBytes} for lab ${summary.LaboratoryId}; storing totals only`,
      );
      itemsGzip = gzipSync('[]');
    }
    await this.putItem({
      TableName: TABLE_NAME,
      Item: marshall(
        { ...totals, Sk: SK_STORAGE_SUMMARY, ItemsGzip: itemsGzip },
        { removeUndefinedValues: true },
      ),
    });
  }

  public async getStorageSummary(laboratoryId: string): Promise<LaboratoryStorageSummary | null> {
    const res = await this.getItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: SK_STORAGE_SUMMARY }),
    });
    if (!res.Item) return null;
    const row = unmarshall(res.Item);
    const itemsGzip = row.ItemsGzip as Buffer | undefined;
    delete row.Sk;
    delete row.ItemsGzip;
    return {
      ...(row as LaboratoryStorageTotals),
      Items: itemsGzip ? JSON.parse(gunzipSync(itemsGzip).toString('utf8')) : [],
    };
  }

  /** Totals only: the org roll-up never needs the item list, so it is not fetched. */
  public async getStorageTotals(laboratoryId: string): Promise<LaboratoryStorageTotals | null> {
    const res = await this.getItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: SK_STORAGE_SUMMARY }),
      ProjectionExpression:
        'OrganizationId, LaboratoryId, S3Bucket, ScannedAt, TotalBytes, AttachedBytes, NoRunRecordBytes, NoRunRecordFileCount, ProtectedItemCount, RunCount, PricePerGbMonthUsd',
    });
    if (!res.Item) return null;
    const row = unmarshall(res.Item);
    delete row.Sk;
    return row as LaboratoryStorageTotals;
  }

  public async listFilesByTag(
    laboratoryId: string,
    tagId: string,
    limit: number,
    cursor?: string,
  ): Promise<ListFilesByTagResponse> {
    const gsiPk = gsi1PkForTag(laboratoryId, tagId);
    const response: QueryCommandOutput = await this.queryItems({
      TableName: TABLE_NAME,
      IndexName: GSI1_NAME,
      KeyConditionExpression: '#gpk = :gpk',
      ExpressionAttributeNames: { '#gpk': 'Gsi1Pk' },
      ExpressionAttributeValues: {
        ':gpk': { S: gsiPk },
      },
      Limit: limit,
      ExclusiveStartKey: cursor ? (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as never) : undefined,
    });

    const files: S3TaggedObjectRef[] = (response.Items || []).map((item) => {
      const row = unmarshall(item) as Record<string, string>;
      return { Bucket: row.S3Bucket, Key: row.ObjectKey };
    });

    const nextCursor = response.LastEvaluatedKey
      ? Buffer.from(JSON.stringify(response.LastEvaluatedKey), 'utf8').toString('base64url')
      : undefined;

    return { Files: files, NextCursor: nextCursor };
  }

  /** Samples whose row carries the system Permanent tag. One query; the retention sweep reads this. */
  public async listPermanentSampleIds(laboratoryId: string): Promise<Set<string>> {
    const permanentTagId = deterministicPermanentTagId(laboratoryId);
    const ids = new Set<string>();
    let startKey: Record<string, unknown> | undefined;
    do {
      const response: QueryCommandOutput = await this.queryItems({
        TableName: TABLE_NAME,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': 'LaboratoryId', '#sk': 'Sk' },
        ExpressionAttributeValues: {
          ':pk': { S: laboratoryId },
          ':prefix': { S: 'SAMPLE#' },
        },
        ...(startKey ? { ExclusiveStartKey: startKey as never } : {}),
      });
      for (const item of response.Items || []) {
        const row = unmarshall(item) as Record<string, unknown>;
        const tagIds = (row.TagIds as string[]) || [];
        if (!tagIds.includes(permanentTagId)) continue;
        const sampleId =
          (typeof row.SampleId === 'string' && row.SampleId) ||
          (typeof row.Sk === 'string' ? row.Sk.replace(/^SAMPLE#/, '') : '');
        if (sampleId) ids.add(sampleId);
      }
      startKey = response.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (startKey);
    return ids;
  }

  public async applyTagsToFiles(
    laboratory: Laboratory,
    userId: string,
    bucket: string,
    keys: string[],
    addTagIds: string[],
    removeTagIds: string[],
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;
    await this.assertLaboratoryHasS3BucketAccess(laboratory, bucket);

    const add = addTagIds || [];
    const remove = removeTagIds || [];

    const batchTagIds = await this.getBatchTagIdSet(laboratoryId);
    const batchAdds = add.filter((id) => batchTagIds.has(id));
    if (batchAdds.length > 1) {
      throw new Error('Cannot add more than one batch tag at a time');
    }

    for (const tagId of add) {
      const t = await this.getTagRow(laboratoryId, tagId);
      if (!t) throw new Error(`Unknown tag: ${tagId}`);
      if (t.Kind === 'workflow') {
        throw new Error('Workflow tags are auto-managed and cannot be added through this API');
      }
    }
    for (const tagId of remove) {
      const t = await this.getTagRow(laboratoryId, tagId);
      if (!t) throw new Error(`Unknown tag: ${tagId}`);
      if (t.Kind === 'workflow') {
        throw new Error('Workflow tags are auto-managed and cannot be removed through this API');
      }
    }

    for (const key of keys) {
      this.assertKeyUnderLabPrefix(laboratory, key);
      const ref = encodeS3ObjectRef(bucket, key);
      const existing = await this.getFileRow(laboratoryId, ref);
      const tagIds = new Set<string>(existing?.TagIds || []);

      for (const rid of remove) {
        if (tagIds.delete(rid)) {
          await this.deleteMapIfExists(laboratoryId, rid, ref);
          await this.adjustTagFileCount(laboratoryId, rid, -1);
        }
      }

      if (batchAdds.length === 1) {
        for (const bid of [...tagIds]) {
          if (batchTagIds.has(bid)) {
            tagIds.delete(bid);
            await this.deleteMapIfExists(laboratoryId, bid, ref);
            await this.adjustTagFileCount(laboratoryId, bid, -1);
          }
        }
      }

      for (const aid of add) {
        if (!tagIds.has(aid)) {
          tagIds.add(aid);
          await this.putMapRow(laboratoryId, aid, ref, bucket, key);
          await this.adjustTagFileCount(laboratoryId, aid, 1);
        }
      }

      const now = new Date().toISOString();
      const fileKey = marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) });
      if (!existing) {
        if (tagIds.size === 0) continue;
        await this.putItem({
          TableName: TABLE_NAME,
          Item: marshall(
            {
              LaboratoryId: laboratoryId,
              Sk: skFile(ref),
              S3Bucket: bucket,
              ObjectKey: key,
              TagIds: [...tagIds],
              ModifiedAt: now,
              ModifiedBy: userId,
            },
            { removeUndefinedValues: true },
          ),
        });
        continue;
      }
      const hasUsages = !!existing.LaboratoryRunUsages && Object.keys(existing.LaboratoryRunUsages).length > 0;
      const hasSampleLinks = (existing.SampleIds || []).some((id) => id.length > 0);
      // UpdateItem writes TagIds only, so SampleIds and run usages on the existing row stay.
      if (tagIds.size === 0 && !hasUsages && !hasSampleLinks) {
        await this.deleteItem({
          TableName: TABLE_NAME,
          Key: fileKey,
        });
        continue;
      }
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: fileKey,
        UpdateExpression: 'SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb',
        ExpressionAttributeValues: marshall({
          ':tids': [...tagIds],
          ':ma': now,
          ':mb': userId,
        }),
      });
    }
  }

  /**
   * Sets batch assignment for files: at most one batch per file. Does not modify standard tags.
   */
  public async setBatchForFiles(
    laboratory: Laboratory,
    userId: string,
    bucket: string,
    keys: string[],
    mode: { type: 'clear' } | { type: 'existing'; batchTagId: string } | { type: 'new'; name: string },
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;
    await this.assertLaboratoryHasS3BucketAccess(laboratory, bucket);

    let targetBatchId: string | undefined;
    if (mode.type === 'new') {
      const created = await this.createTag(laboratory, userId, mode.name, '#5B4FD4', 'batch');
      targetBatchId = created.TagId;
    } else if (mode.type === 'existing') {
      const row = await this.getTagRow(laboratoryId, mode.batchTagId);
      if (!row) throw new BatchTagNotFoundError(mode.batchTagId);
      if ((row.Kind ?? 'standard') !== 'batch') throw new NotABatchTagError();
      targetBatchId = mode.batchTagId;
    }

    const batchTagIds = await this.getBatchTagIdSet(laboratoryId);

    for (const key of keys) {
      this.assertKeyUnderLabPrefix(laboratory, key);
      const ref = encodeS3ObjectRef(bucket, key);
      const existing = await this.getFileRow(laboratoryId, ref);
      const tagIds = new Set<string>(existing?.TagIds || []);

      for (const bid of [...tagIds]) {
        if (batchTagIds.has(bid)) {
          tagIds.delete(bid);
          await this.deleteMapIfExists(laboratoryId, bid, ref);
          await this.adjustTagFileCount(laboratoryId, bid, -1);
        }
      }

      if (targetBatchId) {
        if (!tagIds.has(targetBatchId)) {
          tagIds.add(targetBatchId);
          await this.putMapRow(laboratoryId, targetBatchId, ref, bucket, key);
          await this.adjustTagFileCount(laboratoryId, targetBatchId, 1);
        }
      }

      const now = new Date().toISOString();
      // Stale usages stay on the row until the sweep deletes the object.
      const hasUsages = !!existing?.LaboratoryRunUsages && Object.keys(existing.LaboratoryRunUsages).length > 0;
      const hasSampleLinks = (existing?.SampleIds || []).some((id) => id.length > 0);
      const fileKey = marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) });
      if (!existing) {
        if (tagIds.size === 0) continue;
        await this.putItem({
          TableName: TABLE_NAME,
          Item: marshall(
            {
              LaboratoryId: laboratoryId,
              Sk: skFile(ref),
              S3Bucket: bucket,
              ObjectKey: key,
              TagIds: [...tagIds],
              ModifiedAt: now,
              ModifiedBy: userId,
            },
            { removeUndefinedValues: true },
          ),
        });
        continue;
      }
      // UpdateItem writes TagIds only, so SampleIds and run usages on the existing row stay.
      if (tagIds.size === 0 && !hasUsages && !hasSampleLinks) {
        await this.deleteItem({
          TableName: TABLE_NAME,
          Key: fileKey,
        });
        continue;
      }
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: fileKey,
        UpdateExpression: 'SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb',
        ExpressionAttributeValues: marshall({
          ':tids': [...tagIds],
          ':ma': now,
          ':mb': userId,
        }),
      });
    }
  }

  /**
   * Sets batch assignment for samples: at most one batch per sample. Does not modify standard tags.
   */
  public async setBatchForSamples(
    laboratory: Laboratory,
    userId: string,
    sampleIds: string[],
    mode: { type: 'clear' } | { type: 'existing'; batchTagId: string } | { type: 'new'; name: string },
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;

    let targetBatchId: string | undefined;
    if (mode.type === 'clear') {
      targetBatchId = undefined;
    } else if (mode.type === 'new') {
      const created = await this.createTag(laboratory, userId, mode.name, '#5B4FD4', 'batch');
      targetBatchId = created.TagId;
    } else {
      const row = await this.getTagRow(laboratoryId, mode.batchTagId);
      if (!row) throw new BatchTagNotFoundError(mode.batchTagId);
      if ((row.Kind ?? 'standard') !== 'batch') throw new NotABatchTagError();
      targetBatchId = mode.batchTagId;
    }

    const batchTagIds = await this.getBatchTagIdSet(laboratoryId);

    for (const setId of sampleIds) {
      const res = await this.getItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        ConsistentRead: true,
      });
      if (!res.Item) throw new SampleNotFoundError(setId);

      const row = unmarshall(res.Item) as Record<string, unknown>;
      const tagIds = new Set<string>((row.TagIds as string[]) || []);

      for (const bid of [...tagIds]) {
        if (batchTagIds.has(bid)) {
          tagIds.delete(bid);
          await this.deleteSequenceSetMapIfExists(laboratoryId, bid, setId);
          await this.adjustTagFileCount(laboratoryId, bid, -1);
        }
      }

      if (targetBatchId && !tagIds.has(targetBatchId)) {
        tagIds.add(targetBatchId);
        await this.putSequenceSetMapRow(laboratoryId, targetBatchId, setId);
        await this.adjustTagFileCount(laboratoryId, targetBatchId, 1);
      }

      const now = new Date().toISOString();
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        UpdateExpression: 'SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb',
        ExpressionAttributeValues: marshall({
          ':tids': [...tagIds],
          ':ma': now,
          ':mb': userId,
        }),
      });
    }
  }

  private async getBatchTagIdSet(laboratoryId: string): Promise<Set<string>> {
    const { Tags } = await this.listTags(laboratoryId);
    return new Set(Tags.filter((t) => (t.Kind ?? 'standard') === 'batch').map((t) => t.TagId));
  }

  /**
   * Single-pass tag listing that returns the batch / workflow / permanent tag id sets used to
   * partition file rows in `listFileTags`. Avoids two `listTags` round-trips on hot paths.
   */
  public async getKindIndexedTagIds(
    laboratoryId: string,
  ): Promise<{ batchTagIds: Set<string>; workflowTagIds: Set<string>; permanentTagIds: Set<string> }> {
    const { Tags } = await this.listTags(laboratoryId);
    const batchTagIds = new Set<string>();
    const workflowTagIds = new Set<string>();
    const permanentTagIds = new Set<string>();
    for (const t of Tags) {
      const kind = t.Kind ?? 'standard';
      if (kind === 'batch') {
        batchTagIds.add(t.TagId);
      } else if (kind === 'permanent') {
        permanentTagIds.add(t.TagId);
      } else if (kind === 'workflow' || !!(t.Platform && t.WorkflowExternalId)) {
        workflowTagIds.add(t.TagId);
      }
    }
    return { batchTagIds, workflowTagIds, permanentTagIds };
  }

  private async putMapRow(
    laboratoryId: string,
    tagId: string,
    ref: string,
    bucket: string,
    key: string,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.putItem({
      TableName: TABLE_NAME,
      Item: marshall(
        {
          LaboratoryId: laboratoryId,
          Sk: skMap(tagId, ref),
          Gsi1Pk: gsi1PkForTag(laboratoryId, tagId),
          Gsi1Sk: ref,
          S3Bucket: bucket,
          ObjectKey: key,
          TagId: tagId,
          CreatedAt: now,
        },
        { removeUndefinedValues: true },
      ),
    });
  }

  /** Returns true if a new MAP# row was written; false if it already existed. */
  private async putMapRowIfAbsent(
    laboratoryId: string,
    tagId: string,
    ref: string,
    bucket: string,
    key: string,
  ): Promise<boolean> {
    const now = new Date().toISOString();
    try {
      await this.putItem({
        TableName: TABLE_NAME,
        Item: marshall(
          {
            LaboratoryId: laboratoryId,
            Sk: skMap(tagId, ref),
            Gsi1Pk: gsi1PkForTag(laboratoryId, tagId),
            Gsi1Sk: ref,
            S3Bucket: bucket,
            ObjectKey: key,
            TagId: tagId,
            CreatedAt: now,
          },
          { removeUndefinedValues: true },
        ),
        ConditionExpression: 'attribute_not_exists(#sk)',
        ExpressionAttributeNames: { '#sk': 'Sk' },
      });
      return true;
    } catch (e: unknown) {
      if (isConditionalCheckFailed(e)) {
        return false;
      }
      throw e;
    }
  }

  private async deleteMapIfExists(laboratoryId: string, tagId: string, ref: string): Promise<void> {
    await this.deleteItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skMap(tagId, ref) }),
    });
  }

  private async adjustTagFileCount(laboratoryId: string, tagId: string, delta: number): Promise<void> {
    const row = await this.getTagRow(laboratoryId, tagId);
    if (!row) return;
    const next = Math.max(0, (row.FileCount || 0) + delta);
    // UpdateItem (rather than putItem) so we don't accidentally drop kind-specific attributes
    // (Platform/WorkflowExternalId/WorkflowVersionName) or GSI keys on workflow-kind tag rows.
    await this.updateItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skTag(tagId) }),
      UpdateExpression: 'SET FileCount = :n, ModifiedAt = :ma',
      ExpressionAttributeValues: marshall({
        ':n': next,
        ':ma': new Date().toISOString(),
      }),
    });
  }

  private async getTagRow(laboratoryId: string, tagId: string): Promise<LaboratoryDataTag | null> {
    const res = await this.getItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skTag(tagId) }),
      ConsistentRead: true,
    });
    if (!res.Item) return null;
    return this.tagRowToModel(unmarshall(res.Item) as Record<string, unknown>);
  }

  public async getFileRow(
    laboratoryId: string,
    ref: string,
  ): Promise<{
    TagIds: string[];
    S3Bucket: string;
    ObjectKey: string;
    SampleIds?: string[];
    LaboratoryRunUsages?: Record<string, LaboratoryRunUsageSummary>;
  } | null> {
    const res = await this.getItem({
      TableName: TABLE_NAME,
      Key: marshall({ LaboratoryId: laboratoryId, Sk: skFile(ref) }),
      ConsistentRead: true,
    });
    if (!res.Item) return null;
    const row = unmarshall(res.Item) as Record<string, unknown>;
    return {
      TagIds: (row.TagIds as string[]) || [],
      S3Bucket: row.S3Bucket as string,
      ObjectKey: row.ObjectKey as string,
      SampleIds: (row.SampleIds as string[]) || undefined,
      LaboratoryRunUsages: (row.LaboratoryRunUsages as Record<string, LaboratoryRunUsageSummary>) || undefined,
    };
  }

  /** Resolve distinct sample ids that contain any of the given S3 keys. */
  public async resolveSampleIdsForKeys(laboratoryId: string, bucket: string, keys: string[]): Promise<string[]> {
    const ids = new Set<string>();
    for (const key of keys) {
      const ref = encodeS3ObjectRef(bucket, key);
      const row = await this.getFileRow(laboratoryId, ref);
      for (const sid of row?.SampleIds || []) {
        ids.add(sid);
      }
    }
    return [...ids];
  }

  public async listSampleTagAssignments(
    laboratoryId: string,
    sequenceSetIds: string[],
  ): Promise<ListSampleTagsResponse> {
    const { batchTagIds, workflowTagIds, permanentTagIds } = await this.getKindIndexedTagIds(laboratoryId);
    const permanentTagId = permanentTagIdForLaboratory(laboratoryId);
    permanentTagIds.add(permanentTagId);

    const out: SampleTagAssignment[] = [];
    for (const setId of sequenceSetIds) {
      const res = await this.getItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        ConsistentRead: true,
      });
      if (!res.Item) {
        out.push({ SampleId: setId, TagIds: [], WorkflowTagIds: [] });
        continue;
      }
      const row = unmarshall(res.Item) as Record<string, unknown>;
      const allTagIds = (row.TagIds as string[]) || [];
      const batchTagId = allTagIds.find((id) => batchTagIds.has(id));
      const workflowIds = allTagIds.filter((id) => workflowTagIds.has(id));
      const standard = allTagIds.filter(
        (id) => !batchTagIds.has(id) && !workflowTagIds.has(id) && !permanentTagIds.has(id),
      );
      const isPermanent = allTagIds.some((id) => permanentTagIds.has(id));
      const usages = row.LaboratoryRunUsages as Record<string, LaboratoryRunUsageSummary> | undefined;
      const usageList = usages
        ? Object.values(usages).sort((a, b) => b.RunCreatedAt.localeCompare(a.RunCreatedAt))
        : undefined;

      out.push({
        SampleId: setId,
        TagIds: standard,
        ...(batchTagId ? { BatchTagId: batchTagId } : {}),
        WorkflowTagIds: workflowIds,
        ...(isPermanent ? { IsPermanent: true } : {}),
        ...(usageList?.length ? { LaboratoryRunUsages: usageList } : {}),
      });
    }
    return { Samples: out };
  }

  public async listSamplesByTag(
    laboratoryId: string,
    tagId: string,
    limit: number,
    cursor?: string,
  ): Promise<ListSamplesByTagResponse> {
    const gsiPk = gsi1PkForTag(laboratoryId, tagId);
    const response: QueryCommandOutput = await this.queryItems({
      TableName: TABLE_NAME,
      IndexName: GSI1_NAME,
      KeyConditionExpression: '#gpk = :gpk AND begins_with(#gsk, :prefix)',
      ExpressionAttributeNames: { '#gpk': 'Gsi1Pk', '#gsk': 'Gsi1Sk' },
      ExpressionAttributeValues: {
        ':gpk': { S: gsiPk },
        ':prefix': { S: 'SAMPLE#' },
      },
      Limit: limit,
      ExclusiveStartKey: cursor ? (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as never) : undefined,
    });

    const sequenceSetIds = (response.Items || [])
      .map((item) => {
        const row = unmarshall(item) as Record<string, string>;
        return row.SampleId || row.Gsi1Sk?.replace(/^SAMPLE#/, '');
      })
      .filter((id): id is string => !!id);

    const nextCursor = response.LastEvaluatedKey
      ? Buffer.from(JSON.stringify(response.LastEvaluatedKey), 'utf8').toString('base64url')
      : undefined;

    return { SampleIds: sequenceSetIds, NextCursor: nextCursor };
  }

  public async applyTagsToSamples(
    laboratory: Laboratory,
    userId: string,
    sequenceSetIds: string[],
    addTagIds: string[],
    removeTagIds: string[],
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;
    const add = addTagIds || [];
    const remove = removeTagIds || [];

    const permanentAdd = new Set<string>();
    const permanentRemove = new Set<string>();
    for (const tagId of add) {
      const t = await this.getTagRow(laboratoryId, tagId);
      if (!t) throw new Error(`Unknown tag: ${tagId}`);
      if (t.Kind === 'workflow') throw new Error('Workflow tags are auto-managed');
      if (t.Kind === 'batch') throw new Error('Batch tags are not supported on samples');
      if (t.Kind === 'permanent') permanentAdd.add(tagId);
    }
    for (const tagId of remove) {
      const t = await this.getTagRow(laboratoryId, tagId);
      if (!t) throw new Error(`Unknown tag: ${tagId}`);
      if (t.Kind === 'workflow') throw new Error('Workflow tags are auto-managed');
      if (t.Kind === 'permanent') permanentRemove.add(tagId);
    }

    for (const setId of sequenceSetIds) {
      const res = await this.getItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        ConsistentRead: true,
      });
      if (!res.Item) throw new SampleNotFoundError(setId);

      const row = unmarshall(res.Item) as Record<string, unknown>;
      const tagIds = new Set<string>((row.TagIds as string[]) || []);

      for (const rid of remove) {
        if (tagIds.delete(rid) && !permanentRemove.has(rid)) {
          await this.deleteSequenceSetMapIfExists(laboratoryId, rid, setId);
          await this.adjustTagFileCount(laboratoryId, rid, -1);
        }
      }

      for (const aid of add) {
        if (!tagIds.has(aid)) {
          tagIds.add(aid);
          // Permanent stays on the sample row. File rows keep their own tag and SampleIds.
          if (!permanentAdd.has(aid)) {
            await this.putSequenceSetMapRow(laboratoryId, aid, setId);
            await this.adjustTagFileCount(laboratoryId, aid, 1);
          }
        }
      }

      const now = new Date().toISOString();
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        UpdateExpression: 'SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb',
        ExpressionAttributeValues: marshall({
          ':tids': [...tagIds],
          ':ma': now,
          ':mb': userId,
        }),
      });
    }
  }

  public async applyWorkflowToSamples(
    laboratory: Laboratory,
    userId: string,
    workflowTagId: string,
    sequenceSetIds: string[],
  ): Promise<void> {
    if (!sequenceSetIds.length) return;
    const laboratoryId = laboratory.LaboratoryId;
    const tagRow = await this.getTagRow(laboratoryId, workflowTagId);
    if (!tagRow) throw new Error(`Unknown tag: ${workflowTagId}`);

    for (const setId of sequenceSetIds) {
      const res = await this.getItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        ConsistentRead: true,
      });
      if (!res.Item) continue;

      const row = unmarshall(res.Item) as Record<string, unknown>;
      const tagIds = new Set<string>((row.TagIds as string[]) || []);
      if (tagIds.has(workflowTagId)) {
        await this.putSequenceSetMapRowIfAbsent(laboratoryId, workflowTagId, setId);
        continue;
      }

      tagIds.add(workflowTagId);
      const now = new Date().toISOString();
      await this.updateItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
        UpdateExpression: 'SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb',
        ExpressionAttributeValues: marshall({
          ':tids': [...tagIds],
          ':ma': now,
          ':mb': userId,
        }),
      });
      const inserted = await this.putSequenceSetMapRowIfAbsent(laboratoryId, workflowTagId, setId);
      if (inserted) await this.adjustTagFileCount(laboratoryId, workflowTagId, 1);
    }
  }

  public async recordLaboratoryRunUsageForSamples(
    laboratory: Laboratory,
    userId: string,
    sequenceSetIds: string[],
    summary: LaboratoryRunUsageSummary,
  ): Promise<void> {
    const laboratoryId = laboratory.LaboratoryId;
    const now = new Date().toISOString();

    for (const setId of sequenceSetIds) {
      try {
        // Step 1: ensure the SAMPLE# row has a map at `LaboratoryRunUsages`. UpdateItem with
        // a SET on a nested path requires the parent map to exist.
        await this.updateItem({
          TableName: TABLE_NAME,
          Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
          UpdateExpression: 'SET #lru = if_not_exists(#lru, :emptyMap)',
          ExpressionAttributeNames: { '#lru': 'LaboratoryRunUsages', '#sk': 'Sk' },
          ExpressionAttributeValues: marshall({ ':emptyMap': {} }),
          ConditionExpression: 'attribute_exists(#sk)',
        });

        // Step 2: record this run's usage entry on the sequence set row.
        await this.updateItem({
          TableName: TABLE_NAME,
          Key: marshall({ LaboratoryId: laboratoryId, Sk: skSample(setId) }),
          UpdateExpression: 'SET LaboratoryRunUsages.#runId = :summary, ModifiedAt = :ma, ModifiedBy = :mb',
          ExpressionAttributeNames: { '#runId': summary.RunId },
          ExpressionAttributeValues: marshall({
            ':summary': summary,
            ':ma': now,
            ':mb': userId,
          }),
        });
      } catch (e: unknown) {
        if (isConditionalCheckFailed(e)) {
          // Set row does not exist — skip
          continue;
        }
        console.warn(`Failed to record run usage for sequence set ${setId}:`, e);
        throw e;
      }
    }
  }

  private async putSequenceSetMapRow(laboratoryId: string, tagId: string, setId: string): Promise<void> {
    const now = new Date().toISOString();
    await this.putItem({
      TableName: TABLE_NAME,
      Item: marshall(
        {
          LaboratoryId: laboratoryId,
          Sk: skMapSequenceSet(tagId, setId),
          Gsi1Pk: gsi1PkForTag(laboratoryId, tagId),
          Gsi1Sk: `SAMPLE#${setId}`,
          SampleId: setId,
          TagId: tagId,
          CreatedAt: now,
        },
        { removeUndefinedValues: true },
      ),
    });
  }

  private async putSequenceSetMapRowIfAbsent(laboratoryId: string, tagId: string, setId: string): Promise<boolean> {
    const now = new Date().toISOString();
    try {
      await this.putItem({
        TableName: TABLE_NAME,
        Item: marshall(
          {
            LaboratoryId: laboratoryId,
            Sk: skMapSequenceSet(tagId, setId),
            Gsi1Pk: gsi1PkForTag(laboratoryId, tagId),
            Gsi1Sk: `SAMPLE#${setId}`,
            SampleId: setId,
            TagId: tagId,
            CreatedAt: now,
          },
          { removeUndefinedValues: true },
        ),
        ConditionExpression: 'attribute_not_exists(#sk)',
        ExpressionAttributeNames: { '#sk': 'Sk' },
      });
      return true;
    } catch (e: unknown) {
      if (isConditionalCheckFailed(e)) return false;
      throw e;
    }
  }

  /** Returns true only when a map row was removed. A missing row is a no-op so a retry does not decrement twice. */
  private async deleteSequenceSetMapIfExists(laboratoryId: string, tagId: string, setId: string): Promise<boolean> {
    try {
      await this.deleteItem({
        TableName: TABLE_NAME,
        Key: marshall({ LaboratoryId: laboratoryId, Sk: skMapSequenceSet(tagId, setId) }),
        ConditionExpression: 'attribute_exists(#sk)',
        ExpressionAttributeNames: { '#sk': 'Sk' },
      });
      return true;
    } catch (e: unknown) {
      if (isConditionalCheckFailed(e)) return false;
      throw e;
    }
  }

  /**
   * Drop MAP rows and tag counts for a sample that is being deleted. Permanent has neither.
   */
  public async clearMapsForDeletedSample(laboratoryId: string, sampleId: string, tagIds: string[]): Promise<void> {
    const permanentTagId = permanentTagIdForLaboratory(laboratoryId);
    for (const tagId of tagIds) {
      if (tagId === permanentTagId) continue;
      const row = await this.getTagRow(laboratoryId, tagId);
      if (row?.Kind === 'permanent') continue;
      const deleted = await this.deleteSequenceSetMapIfExists(laboratoryId, tagId, sampleId);
      if (deleted) await this.adjustTagFileCount(laboratoryId, tagId, -1);
    }
  }
}
