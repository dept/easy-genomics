<script setup lang="ts">
  const $router = useRouter();
  const $route = useRoute();

  const userStore = useUserStore();

  const orgId = computed(() => $route.params.orgId as string);
  const canOpen = computed(() => userStore.canManageEpidemiologists(orgId.value));
  const epidemiologistsOnly = computed(() => !userStore.isOrgAdminForOrg(orgId.value));

  // Sync + v-if: prevents EGOrgView from mounting (and fetching members) before redirect
  if (!canOpen.value) {
    $router.push({ path: '/' });
  }
</script>

<template>
  <EGOrgView
    v-if="canOpen"
    :key="orgId"
    :org-id="orgId"
    :org-admin="userStore.isOrgAdminForOrg(orgId)"
    :epidemiologists-only="epidemiologistsOnly"
  />
</template>
