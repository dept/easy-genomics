<script setup lang="ts">
  const $router = useRouter();

  const userStore = useUserStore();

  onMounted(() => {
    const orgId = userStore.currentOrgId;
    if (userStore.isSuperuser) {
      $router.push('/orgs');
    } else if (orgId && userStore.isEpidemiologistOnlyForOrg(orgId)) {
      $router.push(`/orgs/${orgId}/reports`);
    } else {
      let dest = '/labs';

      if (userStore.mostRecentLabId !== null) {
        dest += `/${userStore.mostRecentLabId}?tab=Dashboard`;
      }

      $router.push(dest);
    }
  });
</script>

<template></template>
