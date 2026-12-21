<script setup lang="ts">
  import { formatLoadedAt } from '@FE/utils/report-pdf';
  import { reportStatusLabel, type ReportProjectSummary } from '@FE/utils/report-project';

  const props = defineProps<{
    orgId: string;
  }>();

  const router = useRouter();
  const reportProjects = useReportProjects(() => props.orgId);
  const projects = ref<ReportProjectSummary[]>([]);

  function refresh() {
    projects.value = reportProjects.list();
  }

  onMounted(refresh);

  function openProject(id: string) {
    void router.push(`/orgs/${props.orgId}/reports/new?project=${encodeURIComponent(id)}`);
  }

  function commit(project: ReportProjectSummary) {
    const updatedAt = new Date().toISOString();
    const saved = reportProjects.updateDetails(project.id, {
      name: project.name,
      description: project.description,
      updatedAt,
    });
    if (saved) project.updatedAt = updatedAt;
  }

  function deleteProject(id: string) {
    if (reportProjects.remove(id)) refresh();
  }

  function runCountLabel(project: ReportProjectSummary): string {
    return project.runKeys.length === 1 ? '1 run' : `${project.runKeys.length} runs`;
  }
</script>

<template>
  <section aria-labelledby="report-projects-heading" class="ph-no-capture">
    <h2 id="report-projects-heading" class="text-base font-semibold">Projects in this browser</h2>
    <p class="mt-1 max-w-2xl text-sm text-gray-500">
      Only names, dates and runs are kept in this browser. The project file holds the case data. To open a file that is
      not listed, start a new report.
    </p>

    <p v-if="projects.length === 0" class="mt-4 text-sm text-gray-600">No projects saved in this browser.</p>
    <ul v-else class="mt-4 max-w-3xl divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
      <li v-for="project in projects" :key="project.id" class="space-y-2 px-4 py-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <label class="min-w-0 flex-1 text-sm">
            <span class="mb-1 block text-xs text-gray-500">Name</span>
            <input
              v-model="project.name"
              class="w-full rounded border border-gray-300 px-2 py-1"
              @change="commit(project)"
            />
          </label>
          <div class="flex gap-3">
            <button type="button" class="text-sm font-medium underline" @click="openProject(project.id)">Open</button>
            <button
              type="button"
              class="text-sm font-medium underline"
              :aria-label="`Delete ${project.name} from this browser`"
              @click="deleteProject(project.id)"
            >
              Delete
            </button>
          </div>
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
          {{ reportStatusLabel(project.status) }}. {{ runCountLabel(project) }}. Last edited
          {{ formatLoadedAt(project.updatedAt) }}.
        </p>
      </li>
    </ul>
  </section>
</template>
