<script setup lang="ts">
  const route = useRoute();
  const router = useRouter();
  const userStore = useUserStore();
  const orgsStore = useOrgsStore();
  const { $api } = useNuxtApp();

  const orgId = computed(() => route.params.orgId as string);
  const allowed = ref(false);
  const orgName = computed(() => orgsStore.orgs[orgId.value]?.Name ?? 'Organization');

  onBeforeMount(async () => {
    if (!userStore.isEpidemiologistForOrg(orgId.value)) {
      await router.push('/');
      return;
    }

    try {
      await $api.orgs.readReports(orgId.value);
      allowed.value = true;
    } catch (error) {
      console.error(error);
      useToastStore().error('Reports is not available for your account.');
      await router.push('/');
    }
  });
</script>

<template>
  <EGPageHeader
    title="Reports"
    description="Put genomic results next to your case data, then share what you find."
    :show-back="false"
  />
  <p v-if="allowed" class="text-muted mt-6 max-w-xl text-sm">
    {{ orgName }} has Reports switched on. Shared runs and new reports are next.
  </p>
</template>
