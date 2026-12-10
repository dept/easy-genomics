<script setup lang="ts">
  export type DataCollectionsTab = 'collections' | 'samples' | 'files';

  defineProps<{
    activeTab: DataCollectionsTab;
    collectionCount: number;
    /** Null while samples are still loading, so the tab does not say 0. */
    sampleCount: number | null;
    /** Null until the lab bucket has been scanned in this session. */
    fileCount: number | null;
  }>();

  const emit = defineEmits<{ 'update:activeTab': [tab: DataCollectionsTab] }>();

  const tabs: { key: DataCollectionsTab; label: string }[] = [
    { key: 'samples', label: 'Samples' },
    { key: 'collections', label: 'Sequence Collections' },
    { key: 'files', label: 'Files' },
  ];
</script>

<template>
  <div class="mb-4 flex border-b border-gray-200">
    <button
      v-for="tab in tabs"
      :key="tab.key"
      type="button"
      class="-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors"
      :class="
        activeTab === tab.key ? 'border-primary text-primary-700' : 'text-muted border-transparent hover:text-gray-800'
      "
      @click="emit('update:activeTab', tab.key)"
    >
      {{ tab.label }}
      <USkeleton
        v-if="tab.key === 'samples' && sampleCount === null"
        class="ml-2 inline-block h-3 w-6 align-middle"
        aria-hidden="true"
      />
      <span v-else class="text-muted ml-1 font-normal">
        ·
        {{ tab.key === 'collections' ? collectionCount : tab.key === 'samples' ? sampleCount : (fileCount ?? '—') }}
      </span>
    </button>
  </div>
</template>
