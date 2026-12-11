<script setup lang="ts">
  import { LabDetailsFormModeEnum } from '@FE/types/labs';

  // Same width mode as Organizations and labs, so the page doesn't shift when you arrive from there.
  definePageMeta({ fullWidthContent: true });

  const router = useRouter();

  // only allow org admins to access this page
  if (!useUserStore().canCreateLab()) {
    router.push({ path: '/labs' });
  }

  usePageTitle('Create lab');
</script>

<template>
  <div class="mx-auto w-full max-w-[1120px]">
    <EGPageHeader
      title="Create a new lab"
      description="You can change any of this later in the lab's settings."
      :show-back="true"
      back-button-label="Back to organizations and labs"
      :back-action="() => router.push('/labs')"
      :breadcrumbs="[
        { label: 'Organizations and labs', to: '/labs' },
        { label: 'Create a new lab' },
      ]"
    />

    <EGFormLabDetails :form-mode="LabDetailsFormModeEnum.enum.Create" />
  </div>
</template>
