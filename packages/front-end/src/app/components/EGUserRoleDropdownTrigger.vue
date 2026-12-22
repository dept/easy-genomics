<script setup lang="ts">
  /**
   * Focusable trigger for lab-role UDropdowns.
   * Uses a span (not button) to avoid nested interactive controls inside Headless UI's
   * MenuButton wrapper, with tabindex so keyboard users can still reach it.
   */
  const props = withDefaults(
    defineProps<{
      roleLabel: string;
      ariaLabel: string;
      disabled?: boolean;
    }>(),
    {
      disabled: false,
    },
  );

  /** Activate via synthetic click so Headless MenuButton's click handler opens the menu. */
  function onKeydown(e: KeyboardEvent): void {
    if (props.disabled) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).click();
  }
</script>

<template>
  <span
    :tabindex="props.disabled ? -1 : 0"
    class="focus-visible:ring-primary-500 inline-flex min-w-[11rem] items-center justify-between gap-3 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-left text-sm text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
    :class="{ 'opacity-50': props.disabled }"
    :aria-label="props.ariaLabel"
    :aria-disabled="props.disabled || undefined"
    @keydown="onKeydown"
  >
    {{ props.roleLabel }}
    <UIcon name="i-heroicons-chevron-down" class="h-4 w-4 shrink-0" aria-hidden="true" />
  </span>
</template>
