<script setup lang="ts">
  import { LabUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user-unified';
  import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import {
    LaboratoryRolesEnum,
    LaboratoryRolesEnumSchema,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/roles';
  import { ButtonVariantEnum } from '@FE/types/buttons';
  import { DeletedResponse, EditUserResponse } from '@FE/types/api';
  import {
    useFavouriteWorkflowsStore,
    useRunStore,
    useSeqeraPipelinesStore,
    useToastStore,
    useUiStore,
    useWorkflowKeyOutputsStore,
  } from '@FE/stores';
  import useUser from '@FE/composables/useUser';
  import { LaboratoryUserDetails } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-user-details';
  import { OrganizationUserDetails } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user-details';
  import { isEpidemiologistForLab, revokeLeavesOrganization } from '@FE/utils/epidemiologist-labs';
  import { LaboratoryUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-user';
  import { getRunListStatusPollIntervalMs } from '@easy-genomics/shared-lib/src/app/utils/laboratory-run-progress-polling';
  import { isCompletedHealthOmicsWorkflowRun } from '@easy-genomics/shared-lib/src/app/utils/workflow-key-output-delivery';
  import { v4 as uuidv4 } from 'uuid';
  import { Pipeline as SeqeraPipeline } from '@easy-genomics/shared-lib/src/app/types/nf-tower/nextflow-tower-api';
  import type { LabOmicsWorkflow } from '@FE/stores/omicsWorkflows';
  import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
  import { FavouriteWorkflow } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
  import EGDataCollectionsPage from '@FE/components/EGDataCollectionsPage.vue';
  import type { DataCollectionsTab } from '@FE/components/EGDataCollectionsTabBar.vue';
  import { TableSort } from './EGTable.vue';
  import { ensureLabInActiveOrg } from '@FE/utils/ensure-lab-in-active-org';
  import { isLaboratoryRunOwnedByUser } from '@FE/utils/laboratory-run-ownership';
  import { pipelineRunsIncludeVersion } from '@FE/utils/pipeline-runs-table';
  import { canDeletePrivateOmicsWorkflow } from '@FE/utils/omics-workflow-ownership';
  import { workflowAccessPath } from '@FE/utils/org-lab-navigation';

  const props = defineProps<{
    superuser?: boolean;
    labId: string;
    initialTab: string | undefined;
  }>();

  const { $api } = useNuxtApp();
  const $router = useRouter();
  const { updateDefaultLab } = useUser();

  const runStore = useRunStore();
  const labStore = useLabsStore();
  const uiStore = useUiStore();
  useInitialPendingRequests('loadLabData');
  const userStore = useUserStore();
  const seqeraPipelinesStore = useSeqeraPipelinesStore();
  const omicsWorkflowsStore = useOmicsWorkflowsStore();
  const favouriteWorkflowsStore = useFavouriteWorkflowsStore();
  const runsTableRefreshKey = ref(0);

  const { stringSortCompare } = useSort();

  const labUsers = ref<LabUser[]>([]);
  // Lab members plus people who only see this lab's shares as epidemiologists.
  type LabUsersRow = LabUser & { member: boolean; epidemiologist: boolean; details?: OrganizationUserDetails };
  const labUsersRows = ref<LabUsersRow[]>([]);
  const organizationLaboratoryIds = ref<string[]>([]);
  const pendingEpidemiologistRevoke = ref<LabUsersRow | null>(null);
  const seqeraPipelines = computed<SeqeraPipeline[]>(() => seqeraPipelinesStore.pipelinesForLab(props.labId));
  const omicsWorkflows = computed<LabOmicsWorkflow[]>(() => omicsWorkflowsStore.workflowsForLab(props.labId));
  const workflowsSearchQuery = ref('');
  const filteredOmicsWorkflows = computed<LabOmicsWorkflow[]>(() => {
    const query = workflowsSearchQuery.value.trim().toLowerCase();
    if (!query) return omicsWorkflows.value;
    return omicsWorkflows.value.filter((workflow) => {
      const source = workflow.source === 'SHARED' ? 'shared' : 'private';
      return `${workflow.name ?? ''} ${workflow.description ?? ''} ${source}`.toLowerCase().includes(query);
    });
  });
  const canAddUsers = computed<boolean>(() => userStore.canAddLabUsers(props.labId));
  const canCreateOmicsWorkflows = computed<boolean>(() => userStore.canEditLabUsers(props.labId));
  const workflowToDelete = ref<LabOmicsWorkflow | null>(null);
  const isDeleteWorkflowDialogOpen = ref<boolean>(false);
  const showAddUserModule = ref(false);
  const searchOutput = ref('');
  const runToCancel = ref<LaboratoryRun | null>(null);
  const isCancelDialogOpen = ref<boolean>(false);
  const isMissingPATModalOpen = ref<boolean>(false);
  const isOpen = ref(false);
  const primaryMessage = ref('');
  const userToRemove = ref();
  const missingPAT = ref<boolean>(false);
  const tabIndex = ref(0);
  /** Prevents infinite loop: only refresh lab once when HasNextFlowTowerAccessToken is null */
  const hasRefreshedLabForNullToken = ref(false);
  let intervalId: number | undefined;

  const lab = computed<Laboratory | null>(() => labStore.labs[props.labId] ?? null);
  const orgId = computed<string | null>(() => lab.value?.OrganizationId ?? null);
  const canManageWorkflowAccess = computed<boolean>(
    () => !props.superuser && !!orgId.value && userStore.isOrgAdminForOrg(orgId.value),
  );
  const labName = computed<string>(() => lab.value?.Name || '');
  const runListStatusPollIntervalMs = computed<number>(() =>
    getRunListStatusPollIntervalMs(lab.value?.RunListStatusPollIntervalSeconds),
  );

  const usersHeadingId = 'lab-users-heading';

  /** Prevents duplicate redirects when multiple watchers or lifecycle hooks fire. */
  const hasRedirectedForOrgMismatch = ref(false);

  async function redirectIfLabOrgMismatch(forceReload = false): Promise<boolean> {
    if (hasRedirectedForOrgMismatch.value) {
      return true;
    }
    const redirected = await ensureLabInActiveOrg({
      labId: props.labId,
      superuser: props.superuser,
      forceReload,
    });
    if (redirected) {
      hasRedirectedForOrgMismatch.value = true;
    }
    return redirected;
  }

  /** Pipeline Runs table footer; only when Settings → Run retention (months) is greater than zero. */
  const runRecordsRetentionNotice = computed((): string | undefined => {
    // ?? applies default-for-missing only; explicit 0 must stay 0 (footnote hidden).
    const months = lab.value?.RunRetentionMonths ?? 6;
    if (months <= 0) return undefined;
    return `Run records are deleted ${months} month${months > 1 ? 's' : ''} after a run reaches a final status, per retention policy.`;
  });

  /**
   * Fetch Lab details, pipelines, workflows, runs, and Lab users before component mount and start periodic fetching
   */
  onBeforeMount(async () => {
    await loadLabData();

    if (await redirectIfLabOrgMismatch()) {
      return;
    }

    await pollFetchLaboratoryRuns();
  });

  onMounted(async () => {
    setTabIndex();

    if (intervalId) {
      clearTimeout(intervalId);
    }
    intervalId = window.setTimeout(pollFetchLaboratoryRuns, runListStatusPollIntervalMs.value);

    await updateDefaultLab(props.labId);

    // Analytics: lab viewed (lab id hashed, never sent raw).
    const analytics = useAnalytics();
    const labIdHash = await analytics.hashId(props.labId);
    analytics.track('lab_viewed', {
      lab_id_hash: labIdHash,
      tab: activeTabKey.value,
    });
  });

  onBeforeRouteLeave(() => {
    if (intervalId) {
      clearTimeout(intervalId);
    }
  });

  // Page Tabs

  const { items: tabItems } = useLabSectionNav(() => props.labId);

  usePageTitle(() => {
    const base = labName.value ? labName.value : 'Lab';
    const tab = tabItems.value[tabIndex.value];
    if (!tab || tab.key === 'dashboard') return base;
    return `${tab.label} — ${base}`;
  });

  const activeTabKey = computed(() => tabItems.value[tabIndex.value]?.key || '');

  const dataCollectionsExplorerTab = ref<DataCollectionsTab>('samples');

  // Section title in the page header; lab/org context stays in the header chip.
  // Dashboard keeps its own heading inside EGDashboard (lab name only).
  const pageTitle = computed(() => {
    const tab = tabItems.value[tabIndex.value];
    if (!tab || tab.key === 'dashboard') {
      return labName.value;
    }
    return tab.label;
  });

  const pageDescription = computed(() => {
    const descriptions: Record<string, string> = {
      runs: 'Every run in this lab, with its status and results.',
      seqeraPipelines: 'View your Seqera pipelines',
      omicsWorkflows: 'The workflows this lab can run, and where each comes from.',
      dataCollections: "Your lab's samples, grouped into collections ready to run.",
      storage: 'What this lab is keeping in its bucket, grouped by run.',
      users: 'Who has access to this lab, and what each person can do.',
      sharing: 'Choose which completed runs epidemiologists in this organization can see.',
      details: 'Lab-wide settings for everyone, plus your own notifications.',
    };
    return descriptions[activeTabKey.value] || '';
  });

  const storageScannedAt = computed(() => useStorageStore().labStorage[props.labId]?.ScannedAt);

  function setTabIndex() {
    const requestedTab = (props.initialTab ?? '').trim().toLowerCase();

    const tabLabelAliases: Record<string, string[]> = {
      dashboard: ['dashboard'],
      runs: ['pipeline runs', 'lab runs', 'runs'],
      seqeraPipelines: ['seqera pipelines', 'seqera workflows'],
      omicsWorkflows: ['healthomics workflows'],
      storage: ['storage'],
      users: ['users', 'lab users'],
      sharing: ['sharing'],
      details: ['settings'],
    };

    if (requestedTab) {
      const tabMatchIndex = tabItems.value.findIndex((tab) => {
        const aliases = tabLabelAliases[tab.key] ?? [tab.label.toLowerCase()];
        return aliases.includes(requestedTab);
      });

      if (tabMatchIndex !== -1) {
        tabIndex.value = tabMatchIndex;
        return;
      }
    }

    if (!props.superuser) {
      const dashboardIndex = tabItems.value.findIndex((tab) => tab.key === 'dashboard');
      if (dashboardIndex !== -1) {
        tabIndex.value = dashboardIndex;
        return;
      }
    }

    tabIndex.value = 0;
  }

  // Keep tab in sync when navigating via query (e.g. Dashboard "View all" → Pipeline Runs)
  watch(
    () => props.initialTab,
    () => setTabIndex(),
  );

  function handleTabChange(newIndex: number) {
    const fromTab = tabItems.value[tabIndex.value]?.key || '';
    const toTab = tabItems.value[newIndex]?.key || '';
    $router.push({ query: { ...$router.currentRoute.query, tab: tabItems.value[newIndex].label } });
    tabIndex.value = newIndex;

    // Analytics: lab tab navigation.
    useAnalytics().track('lab_tab_changed', { from_tab: fromTab, to_tab: toTab });
  }

  function openLabSettingsFromDataCollections(): void {
    const settingsIndex = tabItems.value.findIndex((tab) => tab.key === 'details');
    if (settingsIndex !== -1) handleTabChange(settingsIndex);
  }

  // Lab Runs Tab

  type LaboratoryRunTableItem = LaboratoryRun & { lastUpdated: string; searchIndex: string };

  const TERMINAL_STATUSES = ['FAILED', 'SUCCEEDED', 'CANCELLED', 'COMPLETED', 'DELETED'];

  /**
   * Runs cancelled during this session. Cancelling only signals the compute platform; the
   * LaboratoryRun record is updated later by the status check pipeline, so these are shown as
   * cancelled until the server reports a terminal status of its own.
   */
  const locallyCancelledRunIds = ref<Set<string>>(new Set());

  const runsTableSort = ref<TableSort>({ column: 'CreatedAt', direction: 'desc' });

  const runsTableFilterMyRunsOnly = ref<boolean>(false);
  const runsSearchQuery = ref<string>('');

  const runsTableItems = ref<LaboratoryRunTableItem[]>([]);

  function matchesRunSearch(run: LaboratoryRunTableItem, rawQuery: string): boolean {
    const query = rawQuery.trim().toLowerCase();

    if (!query) {
      return true;
    }

    const equalsIndex = query.indexOf('=');

    if (equalsIndex > -1) {
      const fieldRaw = query.slice(0, equalsIndex);
      const valueRaw = query.slice(equalsIndex + 1);

      const field = fieldRaw.replace(/^"+|"+$/g, '').trim();
      const value = valueRaw.replace(/^"+|"+$/g, '').trim();

      if (field && value) {
        const fieldMap: Record<string, keyof LaboratoryRunTableItem> = {
          status: 'Status',
          runname: 'RunName',
          name: 'RunName',
          owner: 'Owner',
          workflow: 'WorkflowName' as keyof LaboratoryRunTableItem,
          workflowname: 'WorkflowName' as keyof LaboratoryRunTableItem,
          id: 'RunId' as keyof LaboratoryRunTableItem,
          runid: 'RunId' as keyof LaboratoryRunTableItem,
          platform: 'Platform' as keyof LaboratoryRunTableItem,
        };

        const mappedKey = fieldMap[field] ?? (field as keyof LaboratoryRunTableItem);
        const runValue = (run as any)[mappedKey];

        if (runValue != null) {
          return String(runValue).toLowerCase().includes(value);
        }
      }
      // if parsing fails or field is unknown, fall back to full-text search below
    }

    const haystack = run.searchIndex;

    return haystack.includes(query);
  }

  const filteredRunsTableItems = computed<LaboratoryRunTableItem[]>(() => {
    const items = !runsSearchQuery.value.trim()
      ? runsTableItems.value
      : runsTableItems.value.filter((run) => matchesRunSearch(run, runsSearchQuery.value));

    // Display-only override. Status checks read the untouched runsTableItems, so the server keeps
    // being polled for the run's real status.
    return items.map((run) =>
      locallyCancelledRunIds.value.has(run.RunId) && !TERMINAL_STATUSES.includes(run.Status)
        ? { ...run, Status: 'CANCELLED' }
        : run,
    );
  });

  const runsTableColumns = computed(() => {
    const showVersion = pipelineRunsIncludeVersion(filteredRunsTableItems.value);
    return [
      { key: 'RunName', label: 'Run Name', sortable: true },
      { key: 'WorkflowName', label: 'Workflow', sortable: true },
      { key: 'CreatedAt', label: 'Created At', sortable: true },
      { key: 'lastUpdated', label: 'Last updated', sortable: true },
      { key: 'Status', label: 'Status', sortable: true, class: 'w-32', rowClass: 'w-32' },
      ...(showVersion ? [{ key: 'WorkflowVersionName', label: 'Version', sortable: true }] : []),
      { key: 'Owner', label: 'Owner', sortable: true },
      { key: 'actions', label: 'Actions' },
    ];
  });

  // fetch the runs any time any of the inputs change; apply "My runs only" client-side
  watchEffect(async () => {
    uiStore.setRequestPending('loadLabRuns');

    // without this following line, watchEffect doesn't pick up runsTableSort as a reactive dependency...
    runsTableSort.value;

    // laboratory run polling refresh key
    runsTableRefreshKey.value;

    const myRunsOnly = runsTableFilterMyRunsOnly.value;
    const currentUser = {
      id: userStore.currentUserDetails.id,
      email: userStore.currentUserDetails.email,
    };

    try {
      let labRuns = await $api.labs.listLabRuns(props.labId);
      if (myRunsOnly) {
        labRuns = labRuns.filter((labRun) => isLaboratoryRunOwnedByUser(labRun, currentUser));
      }

      runsTableItems.value = labRuns
        .map((labRun) => {
          const lastUpdated = labRun.ModifiedAt ?? labRun.CreatedAt ?? '';
          const searchIndex = [
            labRun.RunName,
            labRun.Description,
            (labRun as any).WorkflowName,
            labRun.Status,
            labRun.Owner,
            (labRun as any).RunId,
            (labRun as any).Platform,
            labRun.CreatedAt,
            labRun.ModifiedAt,
            lastUpdated,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

          return {
            ...labRun,
            lastUpdated,
            searchIndex,
          };
        })
        .sort((a: any, b: any) =>
          stringSortCompare(
            a[runsTableSort.value.column],
            b[runsTableSort.value.column],
            runsTableSort.value.direction,
          ),
        );
    } catch (error) {
      console.error('Failed to load lab runs:', error);
      useToastStore().error('Failed to load runs. Please refresh.');
      runsTableItems.value = [];
    } finally {
      uiStore.setRequestComplete('loadLabRuns');
    }
  });

  function runsActionItems(run: LaboratoryRun): object[] {
    const buttons: object[][] = [
      [{ label: 'View Details', click: () => viewRunDetails(run) }],
      [{ label: 'View Files', click: () => viewRunDetails(run, 'File Manager') }],
    ];

    if (canSetKeyOutputsForRun(run)) {
      buttons.push([{ label: 'Mark selected results', click: () => viewSetKeyOutputsForRun(run) }]);
    }

    if (['SUBMITTED', 'STARTING', 'RUNNING'].includes(run.Status)) {
      buttons.push([{ label: 'Cancel Run', click: () => initCancelRun(run), isHighlighted: true }]);
    }

    return buttons;
  }

  function canSetKeyOutputsForRun(run: LaboratoryRun): boolean {
    return isCompletedHealthOmicsWorkflowRun(run);
  }

  function viewRunDetails(run: LaboratoryRun, tab: string = 'Run Details') {
    $router.push({
      path: `/labs/${props.labId}/run/${run.RunId}`,
      query: { tab },
    });
  }

  function viewSetKeyOutputsForRun(run: LaboratoryRun): void {
    $router.push({
      path: `/labs/${props.labId}/run/${run.RunId}`,
      query: { tab: 'All files', declareKeyOutputs: '1' },
    });
  }

  function initCancelRun(run: LaboratoryRun) {
    runToCancel.value = run;
    isCancelDialogOpen.value = true;
  }

  // Users Tab

  const usersTableColumns = [
    { key: 'displayName', label: 'Name', sortable: true, sort: stringSortCompare },
    { key: 'actions', label: 'Lab Access' },
    { key: 'epidemiologist', label: 'Epidemiologist' },
  ];

  const usersTableItems = computed(() => {
    let filteredLabUsers = labUsersRows.value;

    if (searchOutput.value.trim()) {
      filteredLabUsers = labUsersRows.value.filter((labUser: LabUser) => {
        const searchString = `${labUser.displayName} ${labUser.UserEmail}`.toLowerCase();
        return searchString.includes(searchOutput.value.toLowerCase());
      });
    }

    return filteredLabUsers.sort((userA, userB) => {
      // Lab Manager users first
      if (userA.LabManager && !userB.LabManager) return -1;
      if (!userA.LabManager && userB.LabManager) return 1;
      // then Lab Technicians
      if (userA.LabTechnician && !userB.LabTechnician) return -1;
      if (!userA.LabTechnician && userB.LabTechnician) return 1;
      // then sort by name
      return stringSortCompare(userA.displayName, userB.displayName);
    });
  });

  const usersSearchStatusMessage = computed(() => {
    const q = searchOutput.value.trim();
    if (!q) return '';
    const count = usersTableItems.value.length;
    if (count === 0) return `No users match "${q}"`;
    const noun = count === 1 ? 'user' : 'users';
    return `${count} ${noun} match "${q}"`;
  });

  const isUsersTabLoading = computed(() =>
    useUiStore().anyRequestPending([
      'loadLabData',
      'getLabUsers',
      'assignLabRole',
      'addUserToLab',
      'removeUserFromLab',
    ]),
  );

  function showRemoveUserDialog(user: LabUser) {
    userToRemove.value = user;
    primaryMessage.value = `Are you sure you want to remove ${user.displayName} from ${labName.value}?`;
    isOpen.value = true;
  }

  // Seqera Pipelines Tab

  const seqeraPipelinesTableColumns = [
    { key: 'Name', label: 'Name' },
    { key: 'description', label: 'Description' },
    { key: 'actions', label: 'Actions' },
  ];

  const seqeraPipelinesActionItems = (pipeline: any) => [
    [{ label: 'Run', click: () => viewRunSeqeraPipeline(pipeline) }],
  ];

  function viewRunSeqeraPipeline(pipeline: SeqeraPipeline) {
    $router.push({
      path: `/labs/${props.labId}/run-pipeline/${pipeline.pipelineId}`,
      query: {
        seqeraRunTempId: uuidv4(),
      },
    });
  }

  // Omics Workflows Tab

  function canDeleteOmicsWorkflow(workflow: LabOmicsWorkflow): boolean {
    return canDeletePrivateOmicsWorkflow({
      workflow,
      isOrgAdmin: userStore.isOrgAdmin(),
    });
  }

  const omicsWorkflowsTableColumns = [
    { key: 'favourite', label: '' },
    { key: 'Name', label: 'Name' },
    { key: 'description', label: 'Description' },
    { key: 'source', label: 'Source' },
    { key: 'actions', label: '' },
  ];

  function omicsWorkflowsActionItems(workflow: LabOmicsWorkflow) {
    const items: object[][] = [];
    const primaryItems: object[] = [];

    primaryItems.push({
      label: 'Selected results',
      description: 'Rename or remove marked output files',
      icon: 'i-heroicons-flag',
      click: () => viewSetKeyOutputs(workflow),
    });

    items.push(primaryItems);

    if (canDeleteOmicsWorkflow(workflow)) {
      items.push([
        {
          label: 'Delete workflow',
          description: 'Asks you to confirm first',
          icon: 'i-heroicons-trash',
          click: () => {
            workflowToDelete.value = workflow;
            isDeleteWorkflowDialogOpen.value = true;
          },
          isHighlighted: true,
        },
      ]);
    }

    return items;
  }

  function viewSetKeyOutputs(workflow: LabOmicsWorkflow): void {
    if (!workflow.id) return;
    $router.push({
      path: `/labs/${props.labId}/deliver-key-outputs/${encodeURIComponent(workflow.id)}`,
      query: {
        tab: 'selected-results',
        ...(workflow.name ? { workflowName: workflow.name } : {}),
      },
    });
  }

  async function handleDeleteOmicsWorkflow(): Promise<void> {
    const workflow = workflowToDelete.value;
    const workflowId = workflow?.id;
    if (!workflowId) {
      isDeleteWorkflowDialogOpen.value = false;
      return;
    }

    uiStore.setRequestPending('deleteOmicsWorkflow');
    try {
      await omicsWorkflowsStore.deleteWorkflow(props.labId, workflowId);
      useToastStore().success(`Deleted "${workflow?.name || 'workflow'}".`);
      workflowToDelete.value = null;
      isDeleteWorkflowDialogOpen.value = false;
    } catch (error) {
      console.error('Failed to delete workflow', error);
      useToastStore().error(
        error instanceof Error && error.message ? error.message : 'Unable to delete this workflow.',
      );
    } finally {
      uiStore.setRequestComplete('deleteOmicsWorkflow');
    }
  }

  function isWorkflowFavourited(workflowId: string): boolean {
    return favouriteWorkflowsStore.isFavourited(props.labId, workflowId);
  }

  async function toggleFavouriteWorkflow(workflow: LabOmicsWorkflow) {
    const favourite: FavouriteWorkflow = {
      WorkflowId: workflow.id ?? '',
      WorkflowName: workflow.name ?? '',
      Description: workflow.description ?? undefined,
      Platform: 'AWS HealthOmics',
      LaboratoryId: props.labId,
    };

    await favouriteWorkflowsStore.toggleFavourite(favourite);
  }

  function viewRunOmicsWorkflow(workflow: LabOmicsWorkflow) {
    $router.push({
      path: `/labs/${props.labId}/run-workflow/${workflow.id}`,
      query: {
        omicsRunTempId: uuidv4(),
      },
    });
  }

  // the rest

  function showRedirectModal() {
    isMissingPATModalOpen.value = true;
  }

  function switchToSettingsTab() {
    isMissingPATModalOpen.value = false;
    tabIndex.value = tabItems.value.findIndex((tab) => tab.key === 'details');
    $router.push({ query: { ...$router.currentRoute.query, tab: tabItems.value[tabIndex.value].label } });
  }

  async function handleRemoveUserFromLab() {
    let maybeDisplayName = 'user';
    try {
      isOpen.value = false;
      useUiStore().setRequestPending('removeUserFromLab');
      const { displayName, UserId } = userToRemove.value;
      maybeDisplayName = displayName;

      const res: DeletedResponse = await $api.labs.removeUser(props.labId, UserId);

      if (res?.Status !== 'Success') {
        throw new Error(`Failed to remove ${displayName} from ${labName.value}`);
      }

      useToastStore().success(`Successfully removed ${displayName} from ${labName.value}`);
    } catch (error) {
      useToastStore().error(`Failed to remove ${maybeDisplayName} from ${labName.value}`);
    } finally {
      await getLabUsers();
      userToRemove.value = undefined;
      useUiStore().setRequestComplete('removeUserFromLab');
    }
  }

  async function handleAssignLabRole({ user, role }: { user: LabUser; role: LaboratoryRolesEnum }) {
    const { displayName, UserId } = user;
    const isLabManager = role === LaboratoryRolesEnumSchema.enum.LabManager;

    try {
      useUiStore().setRequestPending('assignLabRole');

      const res: EditUserResponse = await $api.labs.editUserLabAccess(props.labId, UserId, isLabManager);

      if (res?.Status !== 'Success') {
        throw new Error(`Failed to assign the ${role} role to ${displayName} in ${labName.value}`);
      }

      useToastStore().success(`Successfully assigned the ${role} role to ${displayName} in ${labName.value}`);
    } catch (error) {
      useToastStore().error(`Failed to assign the ${role} role to ${displayName} in ${labName.value}`);
    } finally {
      await getLabUsers();
      useUiStore().setRequestComplete('assignLabRole');
    }
  }

  function getAssignedLabRole(labUserDetails: LaboratoryUserDetails): LaboratoryRolesEnum {
    if (labUserDetails.LabManager) {
      return LaboratoryRolesEnumSchema.enum.LabManager;
    }
    return LaboratoryRolesEnumSchema.enum.LabTechnician;
  }

  function getLabUser(labUserDetails: LaboratoryUserDetails, labUsers: LaboratoryUser[]): LabUser {
    const labUser = labUsers.find((labUser) => labUser.UserId === labUserDetails.UserId);
    if (!labUser) {
      throw new Error(`Lab user not found for user ID: ${labUserDetails.UserId}`);
    }
    const assignedRole = getAssignedLabRole(labUserDetails);

    const displayName = useUser().displayName({
      preferredName: labUserDetails.PreferredName ?? null,
      firstName: labUserDetails.FirstName ?? null,
      lastName: labUserDetails.LastName ?? null,
      email: labUserDetails.UserEmail,
    });

    return {
      ...labUserDetails,
      status: labUser.Status,
      assignedRole,
      displayName,
    } as LabUser;
  }

  async function getLabUsers(): Promise<void> {
    useUiStore().setRequestPending('getLabUsers');
    try {
      const _labUsersDetails: LaboratoryUserDetails[] = await $api.labs.usersDetails(props.labId);
      const _labUsers: LaboratoryUser[] = await $api.labs.listLabUsersByLabId(props.labId);
      labUsers.value = _labUsersDetails.map((user) => getLabUser(user, _labUsers));
      labUsersRows.value = await withEpidemiologistRows(labUsers.value);
    } catch (error) {
      console.error('Error retrieving lab users', error);
      useToastStore().error('Failed to retrieve lab users');
    } finally {
      useUiStore().setRequestComplete('getLabUsers');
    }
  }

  async function withEpidemiologistRows(members: LabUser[]): Promise<LabUsersRow[]> {
    const memberRows = members.map((member) => ({ ...member, member: true, epidemiologist: false }));
    if (!orgId.value || !userStore.canEditLabUsers(props.labId)) return memberRows;
    try {
      const [orgUsers, orgLabs] = await Promise.all([
        $api.orgs.usersDetailsByOrgId(orgId.value) as Promise<OrganizationUserDetails[]>,
        $api.labs.list(orgId.value),
      ]);
      organizationLaboratoryIds.value = orgLabs.map((orgLab) => orgLab.LaboratoryId);
      const detailsById = new Map(orgUsers.map((user) => [user.UserId, user]));
      const rows = memberRows.map((row) => {
        const details = detailsById.get(row.UserId);
        return { ...row, details, epidemiologist: isEpidemiologistForLab(details, props.labId) };
      });
      const memberIds = new Set(members.map((member) => member.UserId));
      const epidemiologistOnly = orgUsers
        .filter((user) => !memberIds.has(user.UserId) && isEpidemiologistForLab(user, props.labId))
        .map(
          (user) =>
            ({
              ...user,
              LaboratoryId: props.labId,
              LabManager: false,
              LabTechnician: false,
              status: user.OrganizationUserStatus,
              displayName: useUser().displayName({
                preferredName: user.PreferredName ?? null,
                firstName: user.FirstName ?? null,
                lastName: user.LastName ?? null,
                email: user.UserEmail,
              }),
              member: false,
              epidemiologist: true,
              details: user,
            }) as unknown as LabUsersRow,
        );
      return [...rows, ...epidemiologistOnly];
    } catch (error) {
      console.error('Error retrieving epidemiologist access for lab users', error);
      return memberRows;
    }
  }

  function onEpidemiologistToggle(row: LabUsersRow) {
    if (row.epidemiologist && row.details) {
      const hasActiveLab = Object.values(row.details.OrganizationAccess?.[orgId.value!]?.LaboratoryAccess ?? {}).some(
        (lab) => lab.Status === 'Active',
      );
      if (revokeLeavesOrganization(row.details, props.labId, organizationLaboratoryIds.value, hasActiveLab)) {
        pendingEpidemiologistRevoke.value = row;
        return;
      }
    }
    void setEpidemiologistForLab(row, !row.epidemiologist);
  }

  async function setEpidemiologistForLab(row: LabUsersRow, epidemiologist: boolean) {
    pendingEpidemiologistRevoke.value = null;
    if (!orgId.value) return;
    try {
      useUiStore().setRequestPending('editEpidemiologist');
      await $api.orgs.editEpidemiologist(orgId.value, epidemiologist, { userId: row.UserId }, props.labId);
      useToastStore().success(
        epidemiologist
          ? `${row.displayName} now sees what ${labName.value} shares in Reports`
          : `${row.displayName} no longer sees what ${labName.value} shares`,
      );
    } catch (error) {
      console.error(error);
      useToastStore().error(`Failed to update epidemiologist access for ${row.displayName}`);
    } finally {
      await getLabUsers();
      useUiStore().setRequestComplete('editEpidemiologist');
    }
  }

  async function loadLabData(): Promise<void> {
    useUiStore().setRequestPending('loadLabData');
    try {
      await labStore.loadLab(props.labId);
    } catch (error) {
      console.error('Error retrieving Lab data', error);
    } finally {
      useUiStore().setRequestComplete('loadLabData');
    }
  }

  async function pollFetchLaboratoryRuns() {
    runsTableRefreshKey.value++;
    await requestLabRunStatusCheck();
    intervalId = window.setTimeout(pollFetchLaboratoryRuns, runListStatusPollIntervalMs.value);
  }

  async function requestLabRunStatusCheck() {
    try {
      const nonTerminalRunIds = runsTableItems.value
        .filter((run) => !TERMINAL_STATUSES.includes(run.Status))
        .map((run) => run.RunId);

      if (nonTerminalRunIds.length > 0) {
        await $api.labs.requestLabRunStatusCheck(props.labId, nonTerminalRunIds);
      }
    } catch (error) {
      console.error('Failed to request lab run status check', error);
    }
  }

  watch(runListStatusPollIntervalMs, (next, prev) => {
    if (next === prev || intervalId == null) return;
    clearTimeout(intervalId);
    intervalId = window.setTimeout(pollFetchLaboratoryRuns, next);
  });

  async function getSeqeraPipelines(): Promise<void> {
    useUiStore().setRequestPending('getSeqeraPipelines');
    try {
      await seqeraPipelinesStore.loadPipelinesForLab(props.labId);
    } catch (error) {
      console.error('Error retrieving pipelines', error);
    } finally {
      useUiStore().setRequestComplete('getSeqeraPipelines');
    }
  }

  async function getOmicsWorkflows(): Promise<void> {
    useUiStore().setRequestPending('getOmicsWorkflows');
    try {
      await omicsWorkflowsStore.loadWorkflowsForLab(props.labId);
    } catch (error) {
      console.error('Error retrieving pipelines', error);
    } finally {
      useUiStore().setRequestComplete('getOmicsWorkflows');
    }
  }

  // this anticipates these store values being needed on run click
  async function getSeqeraRuns(): Promise<void> {
    useUiStore().setRequestPending('getSeqeraRuns');
    try {
      await runStore.loadSeqeraRunsForLab(props.labId);
    } catch (error) {
      console.error('Error retrieving Seqera runs', error);
    } finally {
      useUiStore().setRequestComplete('getSeqeraRuns');
    }
  }

  // this anticipates these store values being needed on run click
  async function getOmicsRuns(): Promise<void> {
    useUiStore().setRequestPending('getOmicsRuns');
    try {
      await runStore.loadOmicsRunsForLab(props.labId);
    } catch (error) {
      console.error('Error retrieving Omics runs', error);
    } finally {
      useUiStore().setRequestComplete('getOmicsRuns');
    }
  }

  function updateSearchOutput(newVal: any) {
    searchOutput.value = newVal;
  }

  function updateRunsSearchQuery(newVal: string) {
    runsSearchQuery.value = newVal;
  }

  function updateWorkflowsSearchQuery(newVal: string) {
    workflowsSearchQuery.value = newVal;
  }

  async function handleUserAddedToLab() {
    await getLabUsers();
  }

  async function handleCancelDialogAction() {
    const runId = runToCancel.value?.RunId;
    const runName = runToCancel.value?.RunName;
    const runPlatform = runToCancel.value?.Platform;
    // Cancellation targets the compute platform's own run id, not the Easy Genomics RunId.
    const externalRunId = runToCancel.value?.ExternalRunId;

    if (!runId || !runName || !runPlatform) {
      throw new Error('runToCancel is missing required information');
    }

    const statusAtCancel = runToCancel.value?.Status || 'unknown';

    if (!externalRunId) {
      useToastStore().error('This run is not yet registered with its compute platform, so it cannot be cancelled');
      isCancelDialogOpen.value = false;
      return;
    }

    try {
      if (runPlatform === 'Seqera Cloud') {
        uiStore.setRequestPending('cancelSeqeraRun');
        await $api.seqeraRuns.cancelPipelineRun(props.labId, externalRunId);
      } else {
        uiStore.setRequestPending('cancelOmicsRun');
        await $api.omicsRuns.cancelWorkflowRun(props.labId, externalRunId);
      }

      locallyCancelledRunIds.value = new Set(locallyCancelledRunIds.value).add(runId);

      // Analytics: run cancelled (platform + status only; no run name / id).
      useAnalytics().track('run_cancelled', {
        platform: runPlatform === 'Seqera Cloud' ? 'seqera' : 'omics',
        status_at_cancel: statusAtCancel,
      });
    } catch (e) {
      useToastStore().error('Failed to cancel run');
    }

    isCancelDialogOpen.value = false;
    uiStore.setRequestComplete('cancelSeqeraRun');
    uiStore.setRequestComplete('cancelOmicsRun');

    // Only refresh a platform the lab can actually reach; otherwise the fetch fails and toasts a
    // misleading error about the platform the user never touched.
    if (lab.value?.NextFlowTowerEnabled && !missingPAT.value) {
      await getSeqeraRuns();
    }
    if (lab.value?.AwsHealthOmicsEnabled) {
      await getOmicsRuns();
    }
  }

  async function handleDetailsUpdated() {
    await loadLabData();

    // the tabs can change after details are updated from adding/removing a compute integration, so update tab index
    setTimeout(setTabIndex, 100); // there's a slight delay to get around a race condition
  }

  /** Tracks which lab we've already run secondary fetches for; avoids re-running when watch re-fires for same reference */
  const lastProcessedLabRef = ref<Laboratory | null>(null);

  // Reset guards when navigating to a different lab
  watch(
    () => props.labId,
    () => {
      hasRefreshedLabForNullToken.value = false;
      hasRedirectedForOrgMismatch.value = false;
      lastProcessedLabRef.value = null;
      void loadLabData();
    },
  );

  watch(
    () => userStore.currentOrgId,
    async (orgId) => {
      // Skip when org is cleared (logout) or a lab load is already in flight.
      if (!orgId || props.superuser || uiStore.isRequestPending('loadLabData') || uiStore.isLoggingOut) {
        return;
      }
      // Force reload on org switch so we don't trust a stale persisted lab org id.
      await redirectIfLabOrgMismatch(true);
    },
  );

  watch(lab, async (newLab) => {
    if (newLab === null) {
      return;
    }

    if (!props.superuser && uiStore.isRequestPending('loadLabData')) {
      return;
    }

    // Avoid running secondary fetches multiple times for the same lab object (e.g. re-entrant or duplicate watch runs)
    if (lastProcessedLabRef.value === newLab) {
      return;
    }

    // Org check without reloading: ensureLabInActiveOrg(load) would assign a new lab object and re-trigger this watch.
    if (
      !props.superuser &&
      !hasRedirectedForOrgMismatch.value &&
      userStore.currentOrgId &&
      newLab.OrganizationId &&
      userStore.currentOrgId !== newLab.OrganizationId
    ) {
      hasRedirectedForOrgMismatch.value = true;
      await navigateTo('/labs');
      return;
    }

    lastProcessedLabRef.value = newLab;

    const promises = [getLabUsers()];

    if (props.superuser) {
      // superuser doesn't view pipelines/workflows or runs so just fetch the users
      await Promise.all(promises);
      return;
    }

    promises.push(favouriteWorkflowsStore.load());

    if (newLab.NextFlowTowerEnabled) {
      if (newLab.HasNextFlowTowerAccessToken == null) {
        // Current lab doesn't have the correct details — refresh at most once to avoid infinite loop
        if (uiStore.isRequestPending('loadLabData')) {
          // In the process of loading the lab, which will trigger this code again when it completes
        } else if (!hasRefreshedLabForNullToken.value) {
          hasRefreshedLabForNullToken.value = true;
          await loadLabData();
          // loadLabData() assigns a new lab in the store; watch will run again with that new reference and then run the fetches below (lastProcessedLabRef will differ)
        }
      } else if (!newLab.HasNextFlowTowerAccessToken) {
        // Seqera enabled but creds not present, show the modal
        missingPAT.value = true;
        showRedirectModal();
      } else {
        // fetch the Seqera stuff
        missingPAT.value = false;
        promises.push(getSeqeraPipelines());
        promises.push(getSeqeraRuns());
      }
    }

    if (newLab.AwsHealthOmicsEnabled) {
      // fetch the Omics stuff
      promises.push(getOmicsWorkflows());
      promises.push(getOmicsRuns());
    }

    await Promise.all(promises);
  });
</script>

<template>
  <EGSidebarNav
    v-if="lab"
    aria-label="Lab sections"
    :items="tabItems"
    :model-value="tabIndex"
    @update:model-value="handleTabChange"
  />

  <div
    v-if="activeTabKey !== 'dashboard'"
    :class="{ 'lab-data-collections-shell flex min-h-0 flex-col': activeTabKey === 'dataCollections' }"
  >
    <EGPageHeader
      :class="{ 'shrink-0': activeTabKey === 'dataCollections' }"
      :title="pageTitle"
      :description="pageDescription"
      :show-back="false"
      :is-loading="uiStore.isRequestPending('loadLabData')"
    >
      <div
        v-if="!superuser && activeTabKey === 'omicsWorkflows' && (canManageWorkflowAccess || canCreateOmicsWorkflows)"
        class="flex shrink-0 items-center gap-3"
      >
        <template v-if="canManageWorkflowAccess && orgId">
          <span class="bg-background-light-grey text-muted whitespace-nowrap rounded-full px-2 py-0.5 text-xs">
            Org admins only
          </span>
          <EGButton
            variant="secondary"
            label="Manage workflow access"
            @click="$router.push(workflowAccessPath(orgId, labId))"
          />
        </template>
        <EGButton
          v-if="canCreateOmicsWorkflows"
          label="Create workflow"
          @click="$router.push(`/labs/${labId}/create-workflow`)"
        />
      </div>
      <div v-if="activeTabKey === 'storage' && orgId" class="flex shrink-0 items-center gap-3">
        <span v-if="storageScannedAt" class="text-muted whitespace-nowrap text-xs leading-none">
          Scanned {{ formatStorageScannedAt(storageScannedAt) }}
        </span>
        <EGButton
          label="Rescan"
          variant="secondary"
          icon="i-heroicons-arrow-path"
          :loading="uiStore.isRequestPending('rescanLabStorage')"
          :disabled="uiStore.isRequestPending('rescanLabStorage') || uiStore.isRequestPending('editLabStorage')"
          @click="useStorageStore().rescanLabStorage(orgId, labId)"
        />
      </div>
      <EGButton
        v-if="!superuser && activeTabKey === 'users'"
        u-button-type="button"
        label="Add lab users"
        :disabled="!canAddUsers"
        @click="showAddUserModule = true"
      />
      <UModal v-model="showAddUserModule">
        <UCard>
          <template #header>
            <h2 class="text-lg font-semibold">Add users to {{ labName }}</h2>
          </template>
          <EGAddLabUsersModule
            v-if="!!orgId"
            @added-user-to-lab="handleUserAddedToLab()"
            :org-id="orgId"
            :lab-id="labId"
            :lab-name="labName"
            :lab-users="labUsers"
          />
          <template #footer>
            <div class="flex justify-end">
              <EGButton u-button-type="button" variant="secondary" label="Done" @click="showAddUserModule = false" />
            </div>
          </template>
        </UCard>
      </UModal>
    </EGPageHeader>

    <!-- Data Collections -->
    <div
      v-if="activeTabKey === 'dataCollections'"
      role="tabpanel"
      id="panel-dataCollections"
      aria-labelledby="tab-dataCollections"
      tabindex="0"
      class="mt-4 flex min-h-0 flex-1 flex-col"
    >
      <h2 class="sr-only">Sequence collections</h2>
      <EGDataCollectionsPage
        :lab-id="labId"
        @update:explorer-tab="dataCollectionsExplorerTab = $event"
        @open-settings="openLabSettingsFromDataCollections"
      />
    </div>

    <div
      v-if="activeTabKey === 'storage' && orgId"
      role="tabpanel"
      id="panel-storage"
      aria-labelledby="tab-storage"
      tabindex="0"
      class="mt-4"
    >
      <EGLabStorage :org-id="orgId" :lab-id="labId" />
    </div>
  </div>

  <!-- Dashboard tab: tabindex enables programmatic focus after tab click; outline suppressed intentionally (focus is moved from the tab, not via Tab). -->
  <div
    v-if="activeTabKey === 'dashboard'"
    role="tabpanel"
    id="panel-dashboard"
    aria-labelledby="tab-dashboard"
    tabindex="0"
    class="outline-none focus:outline-none"
  >
    <EGDashboard :lab-id="labId" />
  </div>

  <!-- Runs tab -->
  <div v-if="activeTabKey === 'runs'" role="tabpanel" id="panel-runs" aria-labelledby="tab-runs" tabindex="0">
    <h2 class="sr-only">Pipeline runs</h2>
    <div class="mb-6">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
        <EGSearchInput
          @input-event="updateRunsSearchQuery"
          label="Search runs"
          placeholder="Search runs"
          :disabled="useUiStore().anyRequestPending(['loadLabData', 'loadLabRuns'])"
          class="w-full max-w-[408px]"
        />
        <div class="flex items-center gap-2">
          <UToggle
            id="pipeline-runs-my-runs-only"
            v-model="runsTableFilterMyRunsOnly"
            aria-labelledby="pipeline-runs-my-runs-only-label"
          />
          <label id="pipeline-runs-my-runs-only-label" for="pipeline-runs-my-runs-only" class="text-body text-sm">
            My runs only
          </label>
        </div>
      </div>
      <p class="text-muted mt-1 text-xs">
        Search by all run fields or use queries like
        <span class="font-mono">"status"=completed</span>
        .
      </p>
    </div>

    <EGTable
      :row-click-action="viewRunDetails"
      :table-data="filteredRunsTableItems"
      :columns="runsTableColumns"
      v-model:sort="runsTableSort"
      :is-loading="useUiStore().anyRequestPending(['loadLabData', 'loadLabRuns'])"
      :show-pagination="!useUiStore().anyRequestPending(['loadLabData', 'loadLabRuns'])"
    >
      <template #RunName-data="{ row: run }">
        <div v-if="run.RunName" class="text-body text-sm font-medium">{{ run.RunName }}</div>
        <div v-if="run.Description" class="text-muted line-clamp-1 text-xs font-normal">{{ run.Description }}</div>
      </template>

      <template #CreatedAt-data="{ row: run }">
        <div class="text-body text-sm font-medium" :title="formatCompactDateTime(run.CreatedAt) || undefined">
          {{ formatRelativeDateTime(run.CreatedAt) }}
        </div>
      </template>

      <template #lastUpdated-data="{ row: run }">
        <EGProgressBar
          v-if="
            !['FAILED', 'SUCCEEDED', 'CANCELLED', 'COMPLETED', 'DELETED', 'ABORTED'].includes(run.Status) &&
            (run.ProgressPercent != null || (run.TasksCompleted != null && run.TasksTotal != null))
          "
          variant="inline"
          :percent="run.ProgressPercent"
          :completed="run.TasksCompleted"
          :total="run.TasksTotal"
        />
        <template v-else>
          <div class="text-body text-sm font-medium" :title="formatCompactDateTime(run.ModifiedAt) || undefined">
            {{ formatRelativeDateTime(run.ModifiedAt) }}
          </div>
        </template>
      </template>

      <template #Status-data="{ row: run }">
        <EGStatusChip :status="run.Status" />
      </template>

      <template #WorkflowName-data="{ row: run }">
        <div class="text-body text-sm font-medium">
          {{ run.WorkflowName || '—' }}
        </div>
      </template>

      <template #WorkflowVersionName-data="{ row: run }">
        <div class="text-body text-sm font-medium">
          {{ run.WorkflowVersionName || '—' }}
        </div>
      </template>

      <template #Owner-data="{ row: run }">
        <div class="text-body max-w-full truncate text-sm font-medium" :title="run.Owner || undefined">
          {{ run.Owner }}
        </div>
      </template>

      <template #actions-data="{ row }">
        <div class="flex justify-end">
          <EGActionButton
            menu-label="Run actions"
            :items="runsActionItems(row)"
            class="ml-2"
            @click="$event.stopPropagation()"
          />
        </div>
      </template>

      <template #empty-state>
        <div class="text-muted flex h-24 items-center justify-center font-normal">
          {{
            runsTableFilterMyRunsOnly
              ? 'There are no runs initiated by you in this Lab'
              : 'There are no Runs in your Lab'
          }}
        </div>
      </template>
    </EGTable>
    <p v-if="runRecordsRetentionNotice" class="text-muted mt-3 max-w-3xl text-xs leading-relaxed">
      {{ runRecordsRetentionNotice }}
    </p>
  </div>

  <!-- Seqera Pipelines tab -->
  <div
    v-if="activeTabKey === 'seqeraPipelines'"
    role="tabpanel"
    id="panel-seqeraPipelines"
    aria-labelledby="tab-seqeraPipelines"
    tabindex="0"
  >
    <h2 class="sr-only">Seqera pipelines</h2>
    <EGTable
      :row-click-action="viewRunSeqeraPipeline"
      :table-data="seqeraPipelines"
      :columns="seqeraPipelinesTableColumns"
      :is-loading="useUiStore().anyRequestPending(['loadLabData', 'getSeqeraPipelines'])"
      :show-pagination="!useUiStore().anyRequestPending(['loadLabData', 'getSeqeraPipelines'])"
    >
      <template #Name-data="{ row: pipeline }">
        <div class="flex items-center">
          {{ pipeline?.name }}
        </div>
      </template>

      <template #description-data="{ row: pipeline }">
        {{ pipeline?.description }}
      </template>

      <template #actions-data="{ row }">
        <div class="flex justify-end">
          <EGActionButton
            menu-label="Pipeline actions"
            :items="seqeraPipelinesActionItems(row)"
            class="ml-2"
            @click="$event.stopPropagation()"
          />
        </div>
      </template>

      <template #empty-state>
        <div class="text-muted flex h-24 items-center justify-center font-normal">
          There are no Pipelines assigned to this Lab
        </div>
      </template>
    </EGTable>
  </div>

  <!-- HealthOmics Workflows tab -->
  <div
    v-if="activeTabKey === 'omicsWorkflows'"
    role="tabpanel"
    id="panel-omicsWorkflows"
    aria-labelledby="tab-omicsWorkflows"
    tabindex="0"
    class="omics-workflows-table"
  >
    <h2 class="sr-only">HealthOmics workflows</h2>
    <div class="mb-6">
      <EGSearchInput
        label="Search workflows"
        placeholder="Search workflows"
        :disabled="useUiStore().anyRequestPending(['loadLabData', 'getOmicsWorkflows'])"
        class="w-full max-w-[408px]"
        @input-event="updateWorkflowsSearchQuery"
      />
    </div>
    <EGTable
      :row-click-action="viewRunOmicsWorkflow"
      :table-data="filteredOmicsWorkflows"
      :columns="omicsWorkflowsTableColumns"
      :is-loading="useUiStore().anyRequestPending(['loadLabData', 'getOmicsWorkflows'])"
      :show-pagination="!useUiStore().anyRequestPending(['loadLabData', 'getOmicsWorkflows'])"
    >
      <template #favourite-data="{ row: workflow }">
        <button
          type="button"
          class="focus-visible:outline-primary-500 flex items-center justify-center rounded-full p-0.5 transition-all duration-150 hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          :aria-label="
            isWorkflowFavourited(workflow.id ?? '') ? 'Remove workflow from favorites' : 'Add workflow to favorites'
          "
          :title="
            isWorkflowFavourited(workflow.id ?? '') ? 'Remove workflow from favorites' : 'Add workflow to favorites'
          "
          @click.stop="toggleFavouriteWorkflow(workflow)"
        >
          <UIcon
            :name="isWorkflowFavourited(workflow.id ?? '') ? 'i-heroicons-star-solid' : 'i-heroicons-star'"
            class="h-5 w-5"
            :class="
              isWorkflowFavourited(workflow.id ?? '') ? 'text-amber-400' : 'text-neutral-300 hover:text-amber-400'
            "
            aria-hidden="true"
          />
        </button>
      </template>

      <template #Name-data="{ row: workflow }">
        <div class="flex items-center">
          {{ workflow?.name }}
        </div>
      </template>

      <template #description-data="{ row: workflow }">
        <span v-if="workflow?.description" class="text-body text-sm">{{ workflow.description }}</span>
        <span v-else class="text-muted text-sm">No description</span>
      </template>

      <template #source-data="{ row: workflow }">
        <UBadge
          size="sm"
          class="rounded-xl border-0 font-serif ring-0"
          :class="
            workflow?.source === 'SHARED' ? 'bg-alert-blue-muted text-alert-blue' : 'bg-primary-muted text-primary-dark'
          "
        >
          {{ workflow?.source === 'SHARED' ? 'Shared' : 'Private' }}
        </UBadge>
      </template>

      <template #actions-data="{ row: workflow }">
        <div class="flex items-center justify-end gap-2 whitespace-nowrap">
          <button
            type="button"
            class="hover:border-primary hover:text-primary focus-visible:outline-primary-500 inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-900 transition-colors hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label="Run workflow"
            title="Run workflow"
            @click.stop="viewRunOmicsWorkflow(workflow)"
          >
            <UIcon name="i-heroicons-play-solid" class="h-4 w-4" aria-hidden="true" />
            Run
          </button>
          <EGActionButton
            menu-label="Workflow actions"
            :items="omicsWorkflowsActionItems(workflow)"
            @click="$event.stopPropagation()"
          />
        </div>
      </template>

      <template #empty-state>
        <div class="text-muted flex h-24 items-center justify-center font-normal">
          {{
            workflowsSearchQuery.trim()
              ? 'No workflows match your search'
              : 'There are no Workflows assigned to this Lab'
          }}
        </div>
      </template>
    </EGTable>
  </div>

  <!-- Lab Users tab: outline suppressed on programmatic focus from sidebar tab click (see dashboard tab comment). -->
  <div
    v-if="activeTabKey === 'users'"
    role="tabpanel"
    id="panel-users"
    aria-labelledby="tab-users"
    tabindex="0"
    class="outline-none focus:outline-none"
    :aria-busy="isUsersTabLoading"
  >
    <section :aria-labelledby="usersHeadingId">
      <EGText :id="usersHeadingId" tag="h2" class="sr-only">Lab users</EGText>

      <EGSearchInput
        @input-event="updateSearchOutput"
        label="Search users"
        placeholder="Search users"
        :disabled="useUiStore().anyRequestPending(['loadLabData', 'getLabUsers', 'addUserToLab'])"
        class="my-6 w-full max-w-[408px]"
      />
      <p class="sr-only" aria-live="polite" aria-atomic="true">{{ usersSearchStatusMessage }}</p>

      <EGDialog
        action-label="Remove User"
        :action-variant="ButtonVariantEnum.enum.destructive"
        cancel-label="Cancel"
        :cancel-variant="ButtonVariantEnum.enum.secondary"
        @action-triggered="handleRemoveUserFromLab"
        :primary-message="primaryMessage"
        v-model="isOpen"
      />

      <EGDialog
        action-label="Remove access"
        :action-variant="ButtonVariantEnum.enum.destructive"
        cancel-label="Cancel"
        :cancel-variant="ButtonVariantEnum.enum.secondary"
        :primary-message="`Remove ${pendingEpidemiologistRevoke?.displayName}'s epidemiologist access to ${labName}?`"
        :secondary-message="`This is ${pendingEpidemiologistRevoke?.displayName}'s only role in the organization, so this also removes them from the organization.`"
        :model-value="pendingEpidemiologistRevoke !== null"
        @update:model-value="
          (open: boolean) => {
            if (!open) pendingEpidemiologistRevoke = null;
          }
        "
        @action-triggered="pendingEpidemiologistRevoke && setEpidemiologistForLab(pendingEpidemiologistRevoke, false)"
      />

      <EGTable
        :table-data="usersTableItems"
        :columns="usersTableColumns"
        :is-loading="isUsersTabLoading"
        :show-pagination="!isUsersTabLoading"
        :labelled-by="usersHeadingId"
        wide-last-column
      >
        <template #displayName-data="{ row: labUser }">
          <div class="flex items-center">
            <EGUserDisplay :name="labUser.displayName" :email="labUser.UserEmail" />
          </div>
        </template>

        <template #actions-data="{ row: labUser }">
          <span v-if="!labUser.member" class="text-muted text-sm">No lab access</span>
          <div v-else class="flex items-center">
            <EGUserRoleDropdownNew
              :show-remove-from-lab="true"
              :key="labUser?.LabManager"
              :disabled="
                useUiStore().anyRequestPending(['loadLabData', 'getLabUsers']) ||
                !userStore.canEditLabUsers(labId) ||
                userStore.isSuperuser
              "
              :user="labUser"
              @assign-lab-role="handleAssignLabRole($event)"
              @remove-user-from-lab="showRemoveUserDialog($event.user)"
            />
          </div>
        </template>
        <template #epidemiologist-data="{ row: labUser }">
          <UToggle
            :model-value="labUser.epidemiologist"
            :disabled="
              useUiStore().anyRequestPending(['loadLabData', 'getLabUsers', 'editEpidemiologist']) ||
              !userStore.canEditLabUsers(labId) ||
              userStore.isSuperuser
            "
            :aria-label="`Epidemiologist for ${labName}: ${labUser.displayName}`"
            @change="onEpidemiologistToggle(labUser)"
          />
        </template>

        <template #empty-state>
          <div class="text-muted flex h-24 items-center justify-center font-normal" role="status">
            There are no users in your Lab
          </div>
        </template>
      </EGTable>
    </section>
  </div>

  <div
    v-if="activeTabKey === 'sharing'"
    role="tabpanel"
    id="panel-sharing"
    aria-labelledby="tab-sharing"
    tabindex="0"
    class="outline-none focus:outline-none"
  >
    <EGLaboratoryEpidemiologistSharing :lab-id="props.labId" :runs="runsTableItems" />
  </div>

  <!-- Lab Details: outline suppressed on programmatic focus from sidebar tab click (see dashboard tab comment). -->
  <div
    v-if="activeTabKey === 'details'"
    role="tabpanel"
    id="panel-details"
    aria-labelledby="tab-details"
    tabindex="0"
    class="outline-none focus:outline-none"
  >
    <EGFormLabDetails @updated="handleDetailsUpdated" />
  </div>

  <EGDialog
    action-label="Cancel Run"
    :action-variant="ButtonVariantEnum.enum.destructive"
    @action-triggered="handleCancelDialogAction"
    :primary-message="`Are you sure you would like to cancel ${runToCancel?.RunName}?`"
    secondary-message="This will stop any progress made."
    v-model="isCancelDialogOpen"
    :buttons-disabled="uiStore.anyRequestPending(['cancelSeqeraRun', 'cancelOmicsRun'])"
  />

  <EGDialog
    action-label="Delete workflow"
    :action-variant="ButtonVariantEnum.enum.destructive"
    cancel-label="Cancel"
    :cancel-variant="ButtonVariantEnum.enum.secondary"
    @action-triggered="handleDeleteOmicsWorkflow"
    :primary-message="
      workflowToDelete?.name ? `Delete the “${workflowToDelete.name}” workflow?` : 'Delete this workflow?'
    "
    secondary-message="Only workflows you created can be deleted. This cannot be undone."
    v-model="isDeleteWorkflowDialogOpen"
    :buttons-disabled="uiStore.isRequestPending('deleteOmicsWorkflow')"
  />

  <EGDialog
    action-label="Okay"
    :action-variant="ButtonVariantEnum.enum.primary"
    @action-triggered="switchToSettingsTab"
    primary-message="No Personal Access Token found"
    secondary-message="A Personal Access Token is required to run a pipeline. Please click 'Edit' in the next screen to set it."
    v-model="isMissingPATModalOpen"
  />
</template>

<style scoped lang="scss">
  .lab-data-collections-shell {
    /* main mt-6 + bottom breathing room (matches prior syncRootHeight margin) */
    height: calc(100vh - var(--header-height) - 1.5rem - 1rem);
    min-height: 28rem;
  }

  /* Narrow unlabeled favorite column; name keeps the usual emphasis on the 2nd cell. */
  .omics-workflows-table :deep(thead tr th:first-child),
  .omics-workflows-table :deep(tbody tr td:first-child) {
    width: 3rem;
    min-width: 3rem;
    max-width: 3.5rem;
    padding-left: 1.25rem;
    padding-right: 0;
    text-align: center;
    font-weight: 400;
    color: inherit;
  }

  .omics-workflows-table :deep(thead tr th:nth-child(2)) {
    width: auto;
    padding-left: 0.5rem;
    text-align: left;
  }

  .omics-workflows-table :deep(tbody tr td:nth-child(2)) {
    padding-left: 0.5rem;
    color: black;
    font-weight: 500;
  }

  /* Run + overflow menu need more than EGTable's default 50px last column. */
  .omics-workflows-table :deep(thead tr th:last-child),
  .omics-workflows-table :deep(tbody tr td:last-child) {
    width: auto;
    min-width: 11rem;
    white-space: nowrap;
  }
</style>
