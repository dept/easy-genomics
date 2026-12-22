<script setup lang="ts">
  const props = defineProps<{
    title: string;
    subtitle?: string;
    icon?: string;
    open: boolean;
  }>();

  const emit = defineEmits<{
    'update:open': [value: boolean];
  }>();

  const contentId = useId();

  function toggleOpen() {
    emit('update:open', !props.open);
  }
</script>

<template>
  <div>
    <div class="flex items-center gap-3 px-4 py-3">
      <button
        type="button"
        class="flex min-w-0 flex-1 appearance-none items-center gap-3 border-0 bg-transparent p-0 text-left"
        :aria-expanded="open"
        :aria-controls="contentId"
        @click="toggleOpen"
      >
        <span
          class="text-primary flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-gray-200 bg-neutral-50"
          aria-hidden="true"
        >
          <slot name="icon">
            <UIcon v-if="icon" :name="icon" class="h-4 w-4" />
          </slot>
        </span>
        <span class="min-w-0">
          <span class="block text-sm font-medium text-black">{{ title }}</span>
          <span v-if="subtitle" class="text-muted mt-0.5 block text-xs">{{ subtitle }}</span>
        </span>
      </button>
      <slot name="actions" />
      <button
        type="button"
        class="text-muted flex h-6 w-6 shrink-0 appearance-none items-center justify-center border-0 bg-transparent p-0"
        :aria-label="`${open ? 'Collapse' : 'Expand'} ${title}`"
        :aria-expanded="open"
        :aria-controls="contentId"
        @click="toggleOpen"
      >
        <UIcon
          name="i-heroicons-chevron-down"
          class="h-4 w-4 transition-transform"
          :class="{ 'rotate-180': open }"
          aria-hidden="true"
        />
      </button>
    </div>
    <div v-if="open" :id="contentId" class="pb-5 pl-14 pr-4">
      <slot />
    </div>
  </div>
</template>
