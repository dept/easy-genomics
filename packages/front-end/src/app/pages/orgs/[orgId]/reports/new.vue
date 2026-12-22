<script setup lang="ts">
  import {
    SharedLaboratoryRun,
    SharedLaboratoryRunResults,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
  import { KeptCaseColumns } from '@FE/utils/case-line-list';
  import { ReviewedIsolate } from '@FE/utils/case-match';
  import {
    lineListForProjectFile,
    SavedLineList,
    SavedReportRun,
    type ReportProjectFile,
  } from '@FE/utils/report-project';

  const route = useRoute();
  const router = useRouter();
  const userStore = useUserStore();
  const { $api } = useNuxtApp();

  const orgId = computed(() => route.params.orgId as string);
  const reportProjects = useReportProjects(orgId);
  const allowed = ref(false);
  const selectedRuns = ref<SharedLaboratoryRun[]>([]);
  const sharedRuns = ref<SharedLaboratoryRun[]>([]);
  const sharedReady = ref(false);
  const lineList = ref<KeptCaseColumns | null>(null);
  const source = ref<SavedLineList | null>(null);
  const openedLineList = ref<SavedLineList | null>(null);
  const lineListRestoreToken = ref(0);
  const undoneKeys = ref<string[]>([]);
  const activeRunKey = ref('');
  const selectedRowKeys = ref<string[]>([]);
  const initialRunKeys = ref<string[]>([]);
  const project = ref<ReportProjectFile | null>(null);
  const requestedProject = ref<{ id: string; name: string } | null>(null);
  const projectName = ref('Report');
  const applyingProject = ref(false);
  const pageTitle = computed(() => {
    if (project.value) return project.value.name;
    if (requestedProject.value) return requestedProject.value.name || 'Open a project';
    return 'New report';
  });
  const review = ref<{
    reviewed: ReviewedIsolate[];
    resultsByRun: Record<string, SharedLaboratoryRunResults | null>;
    loading: boolean;
  }>({ reviewed: [], resultsByRun: {}, loading: false });
  const openInputId = useId();

  const unavailableRuns = computed((): SavedReportRun[] => {
    if (!sharedReady.value || !project.value) return [];
    const shared = new Set(sharedRuns.value.map((run) => `${run.LaboratoryId}:${run.RunId}`));
    return project.value.runs.filter((run) => !shared.has(`${run.LaboratoryId}:${run.RunId}`));
  });

  onBeforeMount(async () => {
    if (!userStore.isEpidemiologistForOrg(orgId.value)) {
      await router.push('/');
      return;
    }

    try {
      await $api.orgs.readReports(orgId.value);
      allowed.value = true;
      const id = route.query.project;
      if (typeof id === 'string') {
        const listed = reportProjects.list().find((item) => item.id === id);
        requestedProject.value = { id, name: listed?.name ?? '' };
      }
    } catch (error) {
      console.error(error);
      useToastStore().error('Reports is not available for your account.');
      await router.push('/');
    }
  });

  watch(
    () => source.value?.fileName,
    (name, previous) => {
      if (applyingProject.value) return;
      if (previous !== undefined && name !== previous) undoneKeys.value = [];
    },
  );

  function savedRuns(): SavedReportRun[] {
    const selected = selectedRuns.value.map((run) => ({
      OrganizationId: run.OrganizationId,
      LaboratoryId: run.LaboratoryId,
      RunId: run.RunId,
      RunName: run.RunName,
    }));
    const selectedKeys = new Set(selected.map((run) => runKey(run)));
    const missing = unavailableRuns.value.filter((run) => !selectedKeys.has(runKey(run)));
    return [...selected, ...missing].sort((left, right) => runKey(left).localeCompare(runKey(right)));
  }

  function runKey(run: SavedReportRun): string {
    return `${run.LaboratoryId}:${run.RunId}`;
  }

  function projectBody(
    file: Pick<ReportProjectFile, 'lineList' | 'undoneKeys' | 'runs' | 'activeRunKey' | 'selectedRowKeys'>,
  ): string {
    return JSON.stringify({
      lineList: file.lineList,
      undoneKeys: file.undoneKeys,
      runs: file.runs,
      activeRunKey: file.activeRunKey,
      selectedRowKeys: file.selectedRowKeys,
    });
  }

  function buildFile(status: ReportProjectFile['status']): ReportProjectFile {
    return {
      kind: 'easy-genomics-report',
      version: 1,
      id: project.value?.id ?? crypto.randomUUID(),
      name: projectName.value.trim() || 'Report',
      description: project.value?.description ?? '',
      status,
      updatedAt: new Date().toISOString(),
      lineList: source.value ? lineListForProjectFile(source.value) : null,
      undoneKeys: [...undoneKeys.value],
      runs: savedRuns(),
      activeRunKey: activeRunKey.value,
      selectedRowKeys: [...selectedRowKeys.value],
    };
  }

  function backToSharedRuns() {
    void router.push(`/orgs/${orgId.value}/reports`);
  }

  function applyProject(file: ReportProjectFile) {
    applyingProject.value = true;
    project.value = file;
    projectName.value = file.name;
    openedLineList.value = file.lineList;
    lineListRestoreToken.value += 1;
    undoneKeys.value = [...file.undoneKeys];
    activeRunKey.value = file.activeRunKey;
    selectedRowKeys.value = [...file.selectedRowKeys];
    const keys = file.runs.map((run) => `${run.LaboratoryId}:${run.RunId}`);
    initialRunKeys.value = [];
    void nextTick(() => {
      initialRunKeys.value = keys;
      void nextTick(() => {
        applyingProject.value = false;
        document.getElementById('side-by-side-heading')?.scrollIntoView({ block: 'start' });
      });
    });
  }

  async function onOpenFile(event: Event) {
    const file = await reportProjects.readFile(event);
    if (!file) return;
    if (requestedProject.value && requestedProject.value.id !== file.id) {
      useToastStore().warning(`That file is ${file.name}, not the project you chose to open.`);
    }
    requestedProject.value = null;
    // The project list holds name, description and Exported changes made after the file was saved.
    const listed = reportProjects.list().find((item) => item.id === file.id && item.updatedAt > file.updatedAt);
    applyProject(
      listed ? { ...file, name: listed.name, description: listed.description, status: listed.status } : file,
    );
  }

  function saveProject() {
    const draft = buildFile('in-progress');
    const unchanged = project.value !== null && projectBody(draft) === projectBody(project.value);
    const file = { ...draft, status: unchanged ? project.value.status : 'in-progress' };
    if (reportProjects.save(file)) project.value = file;
  }

  function onExported() {
    if (!project.value) return;
    const file = buildFile('exported');
    project.value = file;
    reportProjects.updateDetails(file.id, { status: 'exported', updatedAt: file.updatedAt });
  }
</script>

<template>
  <EGPageHeader
    :title="pageTitle"
    description="Choose the shared runs and a case line list. The line list stays in this browser."
    :show-back="true"
    back-button-label="Shared by labs"
    :back-action="backToSharedRuns"
  />
  <template v-if="allowed">
    <div class="ph-no-capture mt-6 flex max-w-3xl flex-wrap items-end gap-3">
      <div class="w-64 max-w-full">
        <label :for="`${openInputId}-name`" class="mb-1 block text-sm font-medium">Report name</label>
        <UInput :id="`${openInputId}-name`" v-model="projectName" />
      </div>
      <button
        type="button"
        class="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50"
        :disabled="!sharedReady || applyingProject"
        @click="saveProject"
      >
        Save project
      </button>
      <div>
        <label :for="openInputId" class="mb-1 block text-sm font-medium">Open a project file</label>
        <input
          :id="openInputId"
          type="file"
          accept=".json,application/json"
          class="block text-sm"
          @change="onOpenFile"
        />
      </div>
    </div>
    <p class="mt-2 max-w-3xl text-sm text-gray-500">
      The file keeps the columns you kept. Not shown columns are not saved.
    </p>
    <p v-if="requestedProject" class="mt-2 max-w-3xl text-sm font-medium" role="status">
      To reopen {{ requestedProject.name || 'this project' }}, choose its file in Open a project file. The case data is
      only in that file.
    </p>

    <ul v-if="unavailableRuns.length" class="mt-4 max-w-3xl space-y-2">
      <li
        v-for="run in unavailableRuns"
        :key="`${run.LaboratoryId}:${run.RunId}`"
        class="text-alert-danger-dark text-sm"
      >
        {{ run.RunName }} {{ run.OrganizationId === orgId ? 'is no longer shared' : 'is from another organization' }}.
        Its tree and distance matrix were not loaded.
      </li>
    </ul>

    <EGReportRunPicker
      class="mt-6"
      :org-id="orgId"
      :initial-run-keys="initialRunKeys"
      @select="selectedRuns = $event"
      @loaded="
        sharedRuns = $event;
        sharedReady = true;
      "
    />
    <EGCaseLineList
      :saved="openedLineList"
      :restore-token="lineListRestoreToken"
      @change="lineList = $event"
      @source="source = $event"
    />
    <EGCaseMatches
      :runs="selectedRuns"
      :line-list="lineList"
      :undone-keys="undoneKeys"
      @review="review = $event"
      @undo="undoneKeys = $event"
    />
    <EGSideBySide
      :runs="selectedRuns"
      :line-list="lineList"
      :reviewed="review.reviewed"
      :results-by-run="review.resultsByRun"
      :loading="review.loading"
      :active-run-key="activeRunKey"
      :selected-row-keys="selectedRowKeys"
      @active="activeRunKey = $event"
      @selection="selectedRowKeys = $event"
      @exported="onExported"
    />
  </template>
</template>
