<script setup lang="ts">
  import { formatLoadedAt } from '@FE/utils/report-pdf';
  import {
    listReportProjects,
    parseReportProject,
    reportStatusLabel,
    updateReportProjectDetails,
    writeReportProject,
    type ReportProjectSummary,
  } from '@FE/utils/report-project';

  const props = defineProps<{
    orgId: string;
  }>();

  const router = useRouter();
  const projects = ref<ReportProjectSummary[]>([]);
  const openInputId = useId();

  function refresh() {
    projects.value = listReportProjects(localStorage, props.orgId);
  }

  onMounted(refresh);

  function openProject(id: string) {
    void router.push(`/orgs/${props.orgId}/reports/new?project=${encodeURIComponent(id)}`);
  }

  function commit(project: ReportProjectSummary) {
    const updatedAt = new Date().toISOString();
    updateReportProjectDetails(localStorage, props.orgId, project.id, {
      name: project.name,
      description: project.description,
      updatedAt,
    });
    project.updatedAt = updatedAt;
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
    writeReportProject(localStorage, props.orgId, parsed);
    openProject(parsed.id);
  }
</script>

<template>
  <section aria-labelledby="report-projects-heading" class="ph-no-capture">
    <h2 id="report-projects-heading" class="text-base font-semibold">Projects in this browser</h2>
    <p class="mt-1 max-w-2xl text-sm text-gray-500">
      Saved here until this browser's site data is cleared. Signing out leaves the list in place. The project file is
      not sent to Easy Genomics.
    </p>

    <div class="mt-3">
      <label :for="openInputId" class="mb-1 block text-sm font-medium">Open a project file</label>
      <input :id="openInputId" type="file" accept=".json,application/json" class="block text-sm" @change="onOpenFile" />
    </div>

    <p v-if="projects.length === 0" class="mt-4 text-sm text-gray-600">No projects saved in this browser.</p>
    <ul v-else class="mt-4 max-w-3xl divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
      <li v-for="project in projects" :key="project.id" class="space-y-2 px-4 py-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <label class="min-w-0 flex-1 text-sm">
            <span class="mb-1 block text-xs text-gray-500">Name</span>
            <input v-model="project.name" class="w-full rounded border border-gray-300 px-2 py-1" @change="commit(project)" />
          </label>
          <button type="button" class="text-sm font-medium underline" @click="openProject(project.id)">Open</button>
        </div>
        <label class="block text-sm">
          <span class="mb-1 block text-xs text-gray-500">Description</span>
          <input
            v-model="project.description"
            class="w-full rounded border border-gray-300 px-2 py-1"
            @change="commit(project)"
          />
        </label>
        <p class="text-xs text-gray-500">
          {{ reportStatusLabel(project.status) }}. Last edited {{ formatLoadedAt(project.updatedAt) }}.
        </p>
      </li>
    </ul>
  </section>
</template>
