<script setup lang="ts">
  export type PageBreadcrumb =
    | string
    | {
        label: string;
        to?: string | Record<string, unknown>;
      };

  type NormalizedBreadcrumb = {
    label: string;
    to?: string | Record<string, unknown>;
  };

  const props = withDefaults(
    defineProps<{
      title: string;
      titleId?: string;
      description?: string;
      showBack: boolean;
      backButtonLabel?: string;
      backAction?: () => void;
      isLoading?: boolean;
      skeletonConfig?: {
        titleLines?: number;
        descriptionLines?: number;
      };
      showOrgBreadcrumb?: boolean;
      showLabBreadcrumb?: boolean;
      breadcrumbs?: PageBreadcrumb[];
    }>(),
    {
      backButtonLabel: 'Back',
      isLoading: false,
      backAction: () => {},
      description: '',
    },
  );

  const skeletonTitleLines = computed(() => props.skeletonConfig?.titleLines ?? 1);
  const skeletonDescriptionLines = computed(() => props.skeletonConfig?.descriptionLines ?? 1);

  const breadcrumbs = computed<NormalizedBreadcrumb[]>(() => {
    if (!props.breadcrumbs?.length) return [];

    return props.breadcrumbs
      .map((crumb): NormalizedBreadcrumb | null => {
        if (typeof crumb === 'string') {
          return crumb ? { label: crumb } : null;
        }
        return crumb.label ? { label: crumb.label, to: crumb.to } : null;
      })
      .filter((crumb): crumb is NormalizedBreadcrumb => crumb !== null);
  });

  function isCurrentCrumb(index: number): boolean {
    return index === breadcrumbs.value.length - 1;
  }

  function isClickableCrumb(crumb: NormalizedBreadcrumb, index: number): boolean {
    return Boolean(crumb.to) && !isCurrentCrumb(index);
  }

  const route = useRoute();
  const userStore = useUserStore();
  const hasBackOrBreadcrumbs = computed(
    () => props.showBack || props.showOrgBreadcrumb || props.showLabBreadcrumb || breadcrumbs.value.length > 0,
  );
  const hasTopChrome = computed(() => hasBackOrBreadcrumbs.value || userStore.isSuperuser);
  const orgsStore = useOrgsStore();
  const labsStore = useLabsStore();

  function routeParam(name: string): string | null {
    const value = route.params[name];
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  // System admins and Organization settings name the org in the URL; everyone else is in their working org.
  const breadcrumbOrgName = computed<string>(() => {
    const orgId = routeParam('orgId') ?? (userStore.isSuperuser ? null : userStore.currentOrgId);
    return orgId ? (orgsStore.orgs[orgId]?.Name ?? '') : '';
  });

  const breadcrumbLabName = computed<string>(() => {
    const labId = routeParam('labId');
    return labId ? (labsStore.labs[labId]?.Name ?? '') : '';
  });

  onBeforeMount(async () => {
    // Signing in straight to a deep lab URL can leave the lab out of the store.
    const labId = routeParam('labId');
    if (props.showLabBreadcrumb && labId && !labsStore.labs[labId]) {
      await labsStore.loadLab(labId);
    }
  });
</script>

<template>
  <div class="mb-6 flex flex-col justify-between">
    <div v-if="hasTopChrome" class="min-h-[40px]">
      <div v-if="hasBackOrBreadcrumbs" class="mb-4 flex flex-row items-center gap-3">
        <EGBack v-if="showBack" :label="backButtonLabel" :back-action="backAction" />
        <span
          v-if="showBack && (showOrgBreadcrumb || showLabBreadcrumb || breadcrumbs.length)"
          aria-hidden="true"
          class="text-muted"
          >·</span
        >

        <nav v-if="showOrgBreadcrumb || showLabBreadcrumb || breadcrumbs.length" aria-label="Breadcrumb">
          <ol class="font-schibsted text-body flex list-none flex-row flex-wrap items-center gap-4 p-0 text-sm">
            <li v-if="showOrgBreadcrumb">
              <slot name="orgBreadcrumb">
                <span>{{ breadcrumbOrgName }}</span>
              </slot>
            </li>

            <template v-if="showLabBreadcrumb">
              <li aria-hidden="true">/</li>
              <li>
                <span>{{ breadcrumbLabName }}</span>
              </li>
            </template>

            <template v-for="(crumb, crumbIndex) in breadcrumbs" :key="crumbIndex">
              <li v-if="crumbIndex > 0 || showOrgBreadcrumb || showLabBreadcrumb" aria-hidden="true">/</li>
              <li>
                <NuxtLink
                  v-if="isClickableCrumb(crumb, crumbIndex) && crumb.to"
                  :to="crumb.to"
                  class="focus-visible:ring-primary-500 text-gray-500 hover:text-gray-900 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-1"
                >
                  {{ crumb.label }}
                </NuxtLink>
                <span v-else :aria-current="isCurrentCrumb(crumbIndex) ? 'page' : undefined">{{ crumb.label }}</span>
              </li>
            </template>
          </ol>
        </nav>
      </div>

      <EGAdminAlert v-if="useUserStore().isSuperuser" class="mb-4" />
    </div>
    <div class="flex min-h-[52px] items-start justify-between">
      <div class="w-full">
        <template v-if="isLoading">
          <USkeleton v-for="line in skeletonTitleLines" class="mb-2 min-h-12 w-3/4 rounded" :key="line" />
          <USkeleton v-for="line in skeletonDescriptionLines" class="mt-4 min-h-5 w-[150px] rounded" :key="line" />
        </template>
        <template v-else>
          <div class="flex flex-wrap items-center gap-3">
            <EGText :id="titleId" tag="h1" class="mb-0">{{ title }}</EGText>
            <!-- Optional status/badge rendered inline with the title; renders nothing when unused. -->
            <slot name="titleSuffix" />
          </div>
          <EGText v-if="description" tag="p" class="text-muted mt-4 rounded">
            {{ description }}
          </EGText>
        </template>
      </div>
      <div class="relative flex flex-col items-end">
        <!-- Right-aligned content  -->
        <slot />
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
  .skeleton {
    background: #e0e0e0;
    height: 1em;
    margin-bottom: 0.5em;
    border-radius: 4px;
  }
</style>
