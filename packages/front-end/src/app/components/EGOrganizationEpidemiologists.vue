<script setup lang="ts">
  import { z } from 'zod';
  import { OrganizationUserDetails } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user-details';
  import { VALIDATION_MESSAGES } from '@FE/constants/validation';
  import { extractApiErrorMessage } from '@FE/utils/api-utils';

  const props = defineProps<{
    orgId: string;
  }>();

  const { $api } = useNuxtApp();
  const users = ref<OrganizationUserDetails[]>([]);
  const isLoading = ref(true);
  const email = ref('');
  const emailInputId = useId();
  const formSchema = z.object({
    email: z.string().email(VALIDATION_MESSAGES.email),
  });
  const emailIsValid = computed(() => formSchema.safeParse({ email: email.value }).success);

  onBeforeMount(async () => {
    await loadUsers();
  });

  async function loadUsers() {
    isLoading.value = true;
    try {
      users.value = await $api.orgs.usersDetailsByOrgId(props.orgId);
    } catch (error) {
      console.error(error);
      useToastStore().error('Failed to load epidemiologists. Please refresh.');
    } finally {
      isLoading.value = false;
    }
  }

  function displayName(user: OrganizationUserDetails): string {
    return useUser().displayName({
      preferredName: user.PreferredName || null,
      firstName: user.FirstName || null,
      lastName: user.LastName || null,
      email: user.UserEmail || null,
    });
  }

  function isEpidemiologistOnly(user: OrganizationUserDetails): boolean {
    if (user.OrganizationAdmin) return false;
    const labs = user.OrganizationAccess?.[props.orgId]?.LaboratoryAccess;
    return !labs || Object.keys(labs).length === 0;
  }

  async function setEpidemiologist(user: OrganizationUserDetails, enabled: boolean) {
    try {
      useUiStore().setRequestPending('editEpidemiologist');
      await $api.orgs.editEpidemiologist(props.orgId, enabled, { userId: user.UserId });
      await loadUsers();
      const removed =
        !enabled &&
        user.OrganizationUserStatus === 'Active' &&
        isEpidemiologistOnly(user) &&
        useUserStore().isOrgAdminForOrg(props.orgId);
      useToastStore().success(
        enabled
          ? `${displayName(user)} can use Reports`
          : removed
            ? `${displayName(user)} was removed from the organization`
            : `${displayName(user)} no longer has Reports access`,
      );
    } catch (error) {
      console.error(error);
      useToastStore().error('Failed to update epidemiologist access. Please try again.');
    } finally {
      useUiStore().setRequestComplete('editEpidemiologist');
    }
  }

  async function addByEmail() {
    if (!emailIsValid.value) return;
    try {
      useUiStore().setRequestPending('editEpidemiologist');
      await $api.orgs.editEpidemiologist(props.orgId, true, { email: email.value.trim() });
      email.value = '';
      await loadUsers();
      useToastStore().success('Epidemiologist added');
    } catch (error) {
      console.error(error);
      useToastStore().error(
        extractApiErrorMessage(error) ?? 'Failed to add that person. They need an existing Easy Genomics account.',
      );
    } finally {
      useUiStore().setRequestComplete('editEpidemiologist');
    }
  }
</script>

<template>
  <section aria-labelledby="org-epidemiologists-heading">
    <h2 id="org-epidemiologists-heading" class="sr-only">Epidemiologists</h2>
    <p class="text-muted mb-6 max-w-2xl text-sm">
      Epidemiologists belong to the organization, not to a lab. This screen only grants Reports. It cannot make someone
      an organization admin or give them a lab role.
    </p>

    <EGCard v-if="useUserStore().isOrgAdminForOrg(orgId)" :padding="4" class="mb-6 max-w-xl">
      <form class="flex items-center gap-2" @submit.prevent="addByEmail">
        <div class="grow">
          <label :for="emailInputId" class="sr-only">Email address</label>
          <EGInput
            :id="emailInputId"
            v-model="email"
            name="epidemiologistEmail"
            type="email"
            autocomplete="email"
            placeholder="Existing user email"
            :clearable="true"
          />
        </div>
        <EGButton
          label="Add"
          u-button-type="submit"
          :disabled="!emailIsValid || useUiStore().isRequestPending('editEpidemiologist')"
          :loading="useUiStore().isRequestPending('editEpidemiologist')"
        />
      </form>
    </EGCard>

    <p v-if="isLoading" class="text-muted text-sm">Loading people…</p>
    <p v-else-if="users.length === 0" class="text-muted text-sm">No one in this organization yet.</p>

    <ul v-else class="max-w-3xl divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white">
      <li v-for="user in users" :key="user.UserId" class="flex items-center justify-between gap-4 px-4 py-3">
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ displayName(user) }}</p>
          <p class="text-muted truncate text-xs">{{ user.UserEmail }}</p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <label :id="`epi-${user.UserId}`" class="text-xs" :for="`epi-${user.UserId}-input`">Epidemiologist</label>
          <UToggle
            :id="`epi-${user.UserId}-input`"
            :model-value="user.Epidemiologist === true"
            :disabled="
              useUiStore().isRequestPending('editEpidemiologist') ||
              (user.OrganizationUserStatus !== 'Active' && user.Epidemiologist !== true)
            "
            :aria-labelledby="`epi-${user.UserId}`"
            @change="() => setEpidemiologist(user, user.Epidemiologist !== true)"
          />
        </div>
      </li>
    </ul>
  </section>
</template>
