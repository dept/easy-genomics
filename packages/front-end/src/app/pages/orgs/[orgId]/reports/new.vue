<script setup lang="ts">
  import {
    SharedLaboratoryRun,
    SharedLaboratoryRunResults,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
  import { KeptCaseColumns } from '@FE/utils/case-line-list';
  import { ReviewedIsolate } from '@FE/utils/case-match';
  import {
    parseReportProject,
    readReportProject,
    reportProjectFilename,
    SavedLineList,
    SavedReportRun,
    serializeReportProject,
    writeReportProject,
    type ReportProjectFile,
  } from '@FE/utils/report-project';

  const route = useRoute();
  const router = useRouter();
  const userStore = useUserStore();
  const { $api } = useNuxtApp();

  const orgId = computed(() => route.params.orgId as string);
  const allowed = ref(false);
  const selectedRuns = ref<SharedLaboratoryRun[]>([]);
  const sharedRuns = ref<SharedLaboratoryRun[]>([]);
  const sharedReady = ref(false);
  const lineList = ref<KeptCaseColumns | null>(null);
  const source = ref<SavedLineList | null>(null);
  const openedLineList = ref<SavedLineList | null>(null);
  const undoneKeys = ref<string[]>([]);
  const activeRunKey = ref('');
  const selectedRowKeys = ref<string[]>([]);
  const initialRunKeys = ref<string[]>([]);
  const project = ref<ReportProjectFile | null>(null);
  const projectName = ref('Report');
  const applyingProject = ref(false);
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
      if (typeof id === 'string') openStored(id);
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

  function projectBody(file: Pick<ReportProjectFile, 'lineList' | 'undoneKeys' | 'runs' | 'activeRunKey' | 'selectedRowKeys'>): string {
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
      lineList: source.value,
      undoneKeys: [...undoneKeys.value],
      runs: savedRuns(),
      activeRunKey: activeRunKey.value,
      selectedRowKeys: [...selectedRowKeys.value],
    };
  }

  function backToSharedRuns() {
    void router.push(`/orgs/${orgId.value}/reports`);
  }

  function openStored(id: string) {
    const stored = readReportProject(localStorage, orgId.value, id);
    if (!stored) {
      useToastStore().error('That project is not saved in this browser. Open the project file.');
      return;
    }
    applyProject(stored);
  }

  function applyProject(file: ReportProjectFile) {
    applyingProject.value = true;
    project.value = file;
    projectName.value = file.name;
    openedLineList.value = file.lineList;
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
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const parsed = parseReportProject(await file.text());
    if ('error' in parsed) {
      useToastStore().error(parsed.error);
      return;
    }
    writeReportProject(localStorage, orgId.value, parsed);
    applyProject(parsed);
  }

  function saveProject() {
    const draft = buildFile('in-progress');
    const unchanged = project.value !== null && projectBody(draft) === projectBody(project.value);
    const file = { ...draft, status: unchanged ? project.value.status : 'in-progress' };
    project.value = file;
    writeReportProject(localStorage, orgId.value, file);
    downloadProject(file);
  }

  function downloadProject(file: ReportProjectFile) {
    const blob = new Blob([serializeReportProject(file)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = reportProjectFilename(file.name);
    link.click();
    URL.revokeObjectURL(url);
  }

  function onExported() {
    const file = buildFile('exported');
    project.value = file;
    writeReportProject(localStorage, orgId.value, file);
  }
</script>

<template>
  <EGPageHeader
    title="New report"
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
        <input :id="openInputId" type="file" accept=".json,application/json" class="block text-sm" @change="onOpenFile" />
      </div>
    </div>

    <ul v-if="unavailableRuns.length" class="mt-4 max-w-3xl space-y-2">
      <li v-for="run in unavailableRuns" :key="`${run.LaboratoryId}:${run.RunId}`" class="text-alert-danger-dark text-sm">
        {{ run.RunName }} is no longer shared. Its tree and distance matrix were not loaded.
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
    <EGCaseLineList :saved="openedLineList" @change="lineList = $event" @source="source = $event" />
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
