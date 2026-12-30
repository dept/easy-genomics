import {
  EditLaboratoryEpidemiologistSharingSchema,
  RequestSharedLaboratoryRunResultsSchema,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/epidemiologist-sharing';
import { CreateLaboratory, UpdateLaboratory } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory';
import { LaboratoryRunSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-run';
import {
  EstimateRunCostRequest,
  EstimateRunCostResponse,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-run-cost';
import type {
  LaboratoryStorageSummary,
  OrganizationStorageLab,
  RemoveLaboratoryStorageItemsResponse,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-storage';
import {
  RemoveLaboratoryUserSchema,
  UpdateLaboratoryUserNotificationPreference,
  UpdateLaboratoryUserNotificationPreferenceSchema,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-user';
import type {
  UpdateLaboratoryRunLimits,
  UpdateLaboratoryWorkflowRunLimits,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/easy-genomics-api';
import {
  EpidemiologistSharing,
  ListSharedLaboratoryRunsResponse,
  SharedLaboratoryRun,
  SharedLaboratoryRunResults,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import {
  Laboratory,
  LaboratoryWorkflowCostRow,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
import { LaboratoryUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-user';
import { LaboratoryUserDetails } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-user-details';
import { z } from 'zod';
import HttpFactory from '@FE/repository/factory';
import { DeletedResponse, EditUserResponse, LaboratoryUserBulkResult } from '@FE/types/api';
import { validateApiResponse } from '@FE/utils/api-utils';

class LabsModule extends HttpFactory {
  async create(lab: CreateLaboratory): Promise<Laboratory | undefined> {
    const res = await this.call<Laboratory>('POST', '/laboratory/create-laboratory', lab);

    if (!res) {
      throw new Error('Failed to create Laboratory');
    }

    return res;
  }

  /**
   * List all laboratories for an organization
   * @param orgId
   */
  async list(orgId: string): Promise<Laboratory[]> {
    const res = await this.call<Laboratory[]>('GET', `/laboratory/list-laboratories?organizationId=${orgId}`);

    if (!res) {
      throw new Error('Failed to retrieve Laboratory');
    }

    return res;
  }

  /**
   * Get a Laboratory's details
   * @param labId
   */
  async labDetails(labId: string): Promise<Laboratory> {
    const res = await this.call<Laboratory>('GET', `/laboratory/read-laboratory/${labId}`);

    if (!res) {
      throw new Error('Failed to retrieve Laboratory Details');
    }

    return res;
  }

  /**
   * Update a Laboratory
   * @param labId
   * @param lab
   */
  async update(labId: string, lab: UpdateLaboratory): Promise<Laboratory> {
    const res = await this.call<Laboratory>('PUT', `/laboratory/update-laboratory/${labId}`, lab);

    if (!res) {
      throw new Error('Failed to update Laboratory');
    }

    return res;
  }

  async editEpidemiologistSharing(
    orgId: string,
    labId: string,
    sharing: EpidemiologistSharing,
  ): Promise<EpidemiologistSharing> {
    const input = {
      OrganizationId: orgId,
      LaboratoryId: labId,
      ShareCompletedRuns: sharing.ShareCompletedRuns,
      WorkflowIds: sharing.WorkflowIds,
      RunIds: sharing.RunIds,
    };
    EditLaboratoryEpidemiologistSharingSchema.parse(input);
    const res = await this.call<EpidemiologistSharing>(
      'POST',
      '/laboratory/edit-laboratory-epidemiologist-sharing',
      input,
    );
    if (!res) {
      throw new Error('Failed to update sharing with epidemiologists');
    }
    return res;
  }

  async listSharedLaboratoryRuns(orgId: string): Promise<SharedLaboratoryRun[]> {
    const res = await this.call<ListSharedLaboratoryRunsResponse>(
      'GET',
      `/laboratory/run/list-shared-laboratory-runs?organizationId=${orgId}`,
    );
    if (!res) {
      throw new Error('Failed to load shared runs');
    }
    return res.Runs;
  }

  async requestSharedLaboratoryRunResults(
    orgId: string,
    labId: string,
    runId: string,
  ): Promise<SharedLaboratoryRunResults> {
    const input = { OrganizationId: orgId, LaboratoryId: labId, RunId: runId };
    RequestSharedLaboratoryRunResultsSchema.parse(input);
    const res = await this.call<SharedLaboratoryRunResults>(
      'POST',
      '/laboratory/run/request-shared-laboratory-run-results',
      input,
    );
    if (!res) {
      throw new Error('Failed to load shared run results');
    }
    return res;
  }

  /**
   * Writes only retention fields on a Laboratory (avoids full update-laboratory side effects).
   */
  async updateRetention(
    labId: string,
    retention: Pick<Laboratory, 'RunRetentionMonths' | 'RetentionKeepInputData' | 'RetentionIncludePrePolicyData'>,
  ): Promise<Laboratory> {
    const res = await this.call<Laboratory>('PUT', `/laboratory/update-laboratory-retention/${labId}`, retention);

    if (!res) {
      throw new Error('Failed to update Laboratory retention');
    }

    return res;
  }

  /**
   * Replace a Laboratory's run limits; a field missing from runLimits is cleared
   * @param labId
   * @param runLimits
   */
  async updateRunLimits(labId: string, runLimits: UpdateLaboratoryRunLimits): Promise<Laboratory> {
    const res = await this.call<Laboratory>('PUT', `/usage/update-laboratory-run-limits/${labId}`, runLimits);

    if (!res) {
      throw new Error('Failed to update Laboratory run limits');
    }

    return res;
  }

  /**
   * The workflows a Laboratory has run, plus any with their own limits, with each one's typical run cost
   * @param labId
   */
  async listWorkflowRunLimits(labId: string): Promise<LaboratoryWorkflowCostRow[]> {
    const res = await this.call<LaboratoryWorkflowCostRow[]>(
      'GET',
      `/usage/list-laboratory-workflow-run-limits?laboratoryId=${labId}`,
    );

    if (!res) {
      throw new Error('Failed to retrieve Laboratory workflow run limits');
    }

    return res;
  }

  /**
   * Replace one workflow's cost limits in a Laboratory; an amount missing from the body is cleared,
   * and omitting both removes the workflow's limits
   * @param labId
   * @param body
   */
  async updateWorkflowRunLimits(labId: string, body: UpdateLaboratoryWorkflowRunLimits): Promise<Laboratory> {
    const res = await this.call<Laboratory>('PUT', `/usage/update-laboratory-workflow-run-limits/${labId}`, body);

    if (!res) {
      throw new Error('Failed to update Laboratory workflow run limits');
    }

    return res;
  }

  async applyRunRetentionPolicy(
    labId: string,
    retentionMonths: number,
    options?: { dryRun?: boolean },
  ): Promise<{
    Status: string;
    Updated: number;
    Removed: number;
    Skipped: number;
    TerminalRuns: number;
    RetentionMonthsApplied: number;
    RunsExpireImmediately: number;
    RunsExpirationDateUpdated: number;
    DryRun?: boolean;
  }> {
    const res = await this.call<{
      Status: string;
      Updated: number;
      Removed: number;
      Skipped: number;
      TerminalRuns: number;
      RetentionMonthsApplied: number;
      RunsExpireImmediately: number;
      RunsExpirationDateUpdated: number;
      DryRun?: boolean;
    }>('POST', `/laboratory/run/request-apply-run-retention-policy?laboratoryId=${labId}`, {
      retentionMonths,
      ...(options?.dryRun === true ? { dryRun: true } : {}),
    });

    if (!res) {
      throw new Error('Failed to apply run retention policy');
    }

    return res;
  }

  async listStorage(orgId: string, labId: string): Promise<LaboratoryStorageSummary> {
    const res = await this.call<LaboratoryStorageSummary>(
      'GET',
      `/laboratory/storage/list-laboratory-storage?organizationId=${orgId}&laboratoryId=${labId}`,
    );

    if (!res) {
      throw new Error('Failed to retrieve Laboratory storage');
    }

    return res;
  }

  async rescanStorage(orgId: string, labId: string): Promise<LaboratoryStorageSummary> {
    const res = await this.call<LaboratoryStorageSummary>(
      'POST',
      '/laboratory/storage/request-laboratory-storage-scan',
      {
        OrganizationId: orgId,
        LaboratoryId: labId,
      },
    );

    if (!res) {
      throw new Error('Failed to rescan Laboratory storage');
    }

    return res;
  }

  async editStorageProtection(
    orgId: string,
    labId: string,
    itemIds: string[],
    isProtected: boolean,
  ): Promise<RemoveLaboratoryStorageItemsResponse> {
    const res = await this.call<RemoveLaboratoryStorageItemsResponse>(
      'POST',
      '/laboratory/storage/edit-laboratory-storage-protection',
      { OrganizationId: orgId, LaboratoryId: labId, ItemIds: itemIds, Protected: isProtected },
    );

    if (!res) {
      throw new Error('Failed to update storage protection');
    }

    return res;
  }

  async removeStorageItems(
    orgId: string,
    labId: string,
    itemIds: string[],
  ): Promise<RemoveLaboratoryStorageItemsResponse> {
    const res = await this.call<RemoveLaboratoryStorageItemsResponse>(
      'POST',
      '/laboratory/storage/remove-laboratory-storage-items',
      { OrganizationId: orgId, LaboratoryId: labId, ItemIds: itemIds },
    );

    if (!res) {
      throw new Error('Failed to delete stored data');
    }

    return res;
  }

  /**
   * Read-only storage roll-up for every lab in an organization
   * @param orgId
   */
  async listOrgStorage(orgId: string): Promise<OrganizationStorageLab[]> {
    const res = await this.call<OrganizationStorageLab[]>(
      'GET',
      `/organization/storage/list-organization-storage?organizationId=${orgId}`,
    );

    if (!res) {
      throw new Error('Failed to retrieve organization storage');
    }

    return res;
  }

  /**
   * Delete a laboratory
   * @param labId
   */
  async delete(labId: string): Promise<DeletedResponse> {
    const res = await this.call<DeletedResponse>('DELETE', `/laboratory/delete-laboratory/${labId}`);

    if (!res) {
      throw new Error('Failed to delete Laboratory');
    }

    return res;
  }

  /**
   * Add a user to a laboratory
   * @param labId
   * @param userId
   */
  async addLabUser(labId: string, userId: string): Promise<EditUserResponse> {
    const res = await this.call<EditUserResponse>('POST', '/laboratory/user/add-laboratory-user', {
      LaboratoryId: labId,
      UserId: userId,
      Status: 'Active',
      LabManager: false,
      LabTechnician: true,
    });

    if (!res) {
      throw new Error('Failed to edit Laboratory user');
    }

    return res;
  }

  /**
   * Add multiple existing org users to a laboratory with one role, atomically per user
   * @param labId
   * @param userIds
   * @param isLabManager
   */
  async addBulkLabUsers(labId: string, userIds: string[], isLabManager: boolean): Promise<LaboratoryUserBulkResult[]> {
    const res = await this.call<LaboratoryUserBulkResult[]>('POST', '/laboratory/user/add-bulk-laboratory-users', {
      LaboratoryId: labId,
      Users: userIds.map((userId) => ({
        UserId: userId,
        LabManager: isLabManager,
        LabTechnician: !isLabManager,
      })),
    });

    if (!res) {
      throw new Error('Failed to add users to Laboratory');
    }

    return res;
  }

  /**
   * Edit a user's access in a laboratory
   * @param labId
   * @param userId
   * @param isLabManager
   */
  async editUserLabAccess(labId: string, userId: string, isLabManager: boolean): Promise<EditUserResponse> {
    const res = await this.call<EditUserResponse>('POST', '/laboratory/user/edit-laboratory-user', {
      LaboratoryId: labId,
      UserId: userId,
      Status: 'Active',
      LabManager: isLabManager,
      LabTechnician: !isLabManager,
    });

    if (!res) {
      throw new Error("Failed to edit user's Laboratory access");
    }

    return res;
  }

  /**
   * List all users in a Laboratory
   * @param labId
   */
  async listLabUsersByLabId(labId: string): Promise<LaboratoryUser[]> {
    const res = await this.call<LaboratoryUser[]>(
      'GET',
      `/laboratory/user/list-laboratory-users?laboratoryId=${labId}`,
    );

    if (!res) {
      throw new Error('Failed to retrieve Laboratory users');
    }

    return res;
  }

  /** Every lab membership in an organization, used to count users per lab. */
  async listLabUsersByOrgId(orgId: string): Promise<LaboratoryUser[]> {
    const res = await this.call<LaboratoryUser[]>(
      'GET',
      `/laboratory/user/list-laboratory-users?organizationId=${encodeURIComponent(orgId)}`,
    );

    if (!res) {
      throw new Error('Failed to retrieve Laboratory users');
    }

    return res;
  }

  /**
   * Update the calling user's own notification preference for a Laboratory.
   * Self-service only: the backend resolves the caller's UserId from their auth token,
   * so this can never be used to change another user's preference.
   * @param labId
   * @param notifyOnLabRuns
   * @param additionalEmails Extra addresses to CC when NotifyOnLabRuns fires. Omit to leave the
   *   caller's existing list untouched; pass an array (including []) to replace it.
   */
  async updateMyLabNotificationPreference(
    labId: string,
    notifyOnLabRuns: boolean,
    additionalEmails?: string[],
  ): Promise<LaboratoryUser> {
    const data: UpdateLaboratoryUserNotificationPreference = {
      NotifyOnLabRuns: notifyOnLabRuns,
      ...(additionalEmails !== undefined ? { NotifyOnLabRunsAdditionalEmails: additionalEmails } : {}),
    };

    const parseResult = UpdateLaboratoryUserNotificationPreferenceSchema.safeParse(data);
    if (!parseResult.success) {
      console.error('Error; updateMyLabNotificationPreference; safe parse failed; parseResult: ', parseResult);
      throw new Error(
        `Error; updateMyLabNotificationPreference; safe parse failed; parseResult: ${JSON.stringify(parseResult, null, 2)}`,
      );
    }

    const res = await this.call<LaboratoryUser>(
      'PUT',
      `/laboratory/user/update-laboratory-user-notification-preference/${labId}`,
      data,
    );

    if (!res) {
      throw new Error('Failed to update Laboratory notification preference');
    }

    return res;
  }

  /**
   * List all Laboratories for a user
   * @param userId
   */
  async listLabUsersByUserId(userId: string): Promise<LaboratoryUser[]> {
    const res = await this.call<LaboratoryUser[]>('GET', `/laboratory/user/list-laboratory-users?userId=${userId}`);

    if (!res) {
      throw new Error('Failed to retrieve Laboratory users');
    }

    return res;
  }

  /**
   * Remove a user from a Laboratory
   * @param labId
   * @param userId
   */
  async removeUser(labId: string, userId: string): Promise<DeletedResponse> {
    const input = {
      LaboratoryId: labId,
      UserId: userId,
    };

    try {
      RemoveLaboratoryUserSchema.parse(input);
    } catch (error) {
      throw new Error('Invalid request data. Please check your input and try again.');
    }

    const res = await this.call<DeletedResponse>('POST', '/laboratory/user/remove-laboratory-user', {
      LaboratoryId: labId,
      UserId: userId,
    });

    if (!res) {
      throw new Error('Failed to remove user from Laboratory');
    }

    return res;
  }

  /**
   * Get details for all a Laboratory users
   * @param labId
   */
  async usersDetails(labId: string): Promise<LaboratoryUserDetails[]> {
    const res = await this.call<LaboratoryUserDetails[]>(
      'GET',
      `/laboratory/user/list-laboratory-users-details?laboratoryId=${labId}`,
    );

    if (!res) {
      throw new Error('Failed to retrieve Laboratory users details');
    }

    return res;
  }

  async listLabRuns(labId: string, filters: object = {}): Promise<LaboratoryRun[]> {
    let queryUrl = `/laboratory/run/list-laboratory-runs?LaboratoryId=${encodeURIComponent(labId)}`;

    for (const [filterKey, filterVal] of Object.entries(filters)) {
      queryUrl += `&${encodeURIComponent(filterKey)}=${encodeURIComponent(String(filterVal))}`;
    }

    const res = await this.call<LaboratoryRun[]>('GET', queryUrl);

    if (!res) {
      throw new Error('Failed to retrieve Laboratory runs');
    }

    const LaboratoryRunArraySchema = z.array(LaboratoryRunSchema); // Define an array schema
    validateApiResponse(LaboratoryRunArraySchema, res);
    return res;
  }

  async createLabRun(labRunRequest: LaboratoryRun): Promise<LaboratoryRun> {
    const res = await this.call<any>('POST', '/laboratory/run/create-laboratory-run', labRunRequest);
    if (!res) {
      console.error('Error calling create pipeline run API');
      throw new Error('Failed to create pipeline run');
    }

    validateApiResponse(LaboratoryRunSchema, res);
    return res;
  }

  /**
   * Pre-run historical compute cost estimate (no Cost Explorer calls).
   */
  async estimateRunCost(laboratoryId: string, body: EstimateRunCostRequest): Promise<EstimateRunCostResponse> {
    const res = await this.call<any>(
      'POST',
      `/laboratory/run/request-estimate-run-cost?laboratoryId=${laboratoryId}`,
      body,
    );
    if (!res) {
      throw new Error('Failed to estimate run cost');
    }
    return res;
  }

  async updateLabRun(runId: string, labRunRequest: LaboratoryRun): Promise<LaboratoryRun> {
    const res = await this.call<any>('PUT', `/laboratory/run/update-laboratory-run/${runId}`, labRunRequest);
    if (!res) {
      console.error('Error calling edit laboratory run API');
      throw new Error('Failed to edit laboratory run');
    }

    validateApiResponse(LaboratoryRunSchema, res);
    return res;
  }

  /**
   *  Request status check on all runs not in a terminal state
   *  @param labId
   *  @param runIds
   */
  async requestLabRunStatusCheck(labId: string, runIds: string[]) {
    const res = await this.call<any>(
      'POST',
      `/laboratory/run/request-laboratory-run-status-check?laboratoryId=${labId}`,
      { runIds },
    );
    if (!res) {
      throw new Error('Failed to request lab run status check');
    }
    return res;
  }

  /**
   * Read a single laboratory run. Used to poll analysis status after a manual
   * AI failure analysis request.
   */
  async readLabRun(runId: string): Promise<LaboratoryRun> {
    const res = await this.call<any>('GET', `/laboratory/run/read-laboratory-run/${runId}`);
    validateApiResponse(LaboratoryRunSchema, res);
    return res;
  }

  /**
   * Queue an on-demand AI failure analysis for a failed run.
   */
  async requestLabRunFailureAnalysis(labId: string, runId: string) {
    const res = await this.call<any>(
      'POST',
      `/laboratory/run/request-laboratory-run-failure-analysis?laboratoryId=${labId}`,
      { LaboratoryRunId: runId },
    );
    if (!res) {
      throw new Error('Failed to request AI failure analysis');
    }
    return res;
  }
}

export default LabsModule;
