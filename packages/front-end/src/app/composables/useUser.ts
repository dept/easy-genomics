import { CreateUserInvitationRequestSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/user-invitation';
import { CreateUserInvitationRequest } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/easy-genomics-api';
import { OrganizationUserDetails } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user-details';
import { OrganizationAccess } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
import { VALIDATION_MESSAGES } from '@FE/constants/validation';
import { useAnalyticsStore, useToastStore } from '@FE/stores';
import { decodeJwt } from '@FE/utils/jwt-utils';

export type NameOptions = {
  firstName: string | null;
  preferredName: string | null;
  lastName: string | null;
  email: string | null;
};

/**
 * Composables for any User related functionality
 */
export default function useUser() {
  /**
   * Returns the display name of a user
   */
  function displayName(nameOptions: NameOptions): string {
    const { firstName, preferredName, lastName, email } = nameOptions;
    const preferredOrFirstName = preferredName || firstName;

    if (preferredOrFirstName && lastName) return `${preferredOrFirstName} ${lastName}`;
    if (preferredOrFirstName) return preferredOrFirstName;
    if (lastName) return lastName;
    if (email) return email;
    return '???';
  }

  /** The name line already is the email, so a second email line would repeat it. */
  function emailRepeatsName(name: string | null | undefined, email: string | null | undefined): boolean {
    const shownName = name?.trim().toLowerCase();
    const shownEmail = email?.trim().toLowerCase();
    return !!shownName && !!shownEmail && shownName === shownEmail;
  }

  /**
   * Returns the display initials of a user
   */
  function initials(nameOptions: NameOptions, superuser: boolean = false): string {
    const { preferredName, firstName, lastName, email } = nameOptions;
    const preferredOrFirstName = preferredName || firstName;

    const firstInitial = preferredOrFirstName?.charAt(0);
    const lastInitial = lastName?.charAt(0);
    const emailInitial = email?.charAt(0);

    if (firstInitial && lastInitial) return firstInitial + lastInitial;
    if (firstInitial) return firstInitial;
    if (lastInitial) return lastInitial;
    if (superuser) return '#';
    if (emailInitial) return emailInitial;
    return '??';
  }

  async function handleInvite(reqBody: CreateUserInvitationRequest, action: 'resend' | 'send') {
    const { $api } = useNuxtApp();
    const result = CreateUserInvitationRequestSchema.safeParse(reqBody);
    if (!result.success) {
      console.error('Zod validation failed', result.error);
      return;
    }

    const { OrganizationId: orgId, Email: email, Epidemiologist: epidemiologist } = result.data;
    const toastSuccessMessage =
      action === 'send' ? `${email} has been sent an invite` : `${email} has been resent an invite`;
    const toastErrorMessage = VALIDATION_MESSAGES.network;

    try {
      await $api.users.invite(orgId, email, epidemiologist === true);
      useToastStore().success(toastSuccessMessage);
      // Analytics: user invited (no email; just role + count bucket).
      if (action === 'send') {
        useAnalytics().track('user_invited', {
          role: epidemiologist ? 'Epidemiologist' : 'OrganizationUser',
          count_bucket: '1',
        });
      }
    } catch (error) {
      useToastStore().error(toastErrorMessage);
      console.error(error);
    }
  }

  async function resendInvite(user: { OrganizationId: string; UserEmail: string }) {
    const { OrganizationId: orgId, UserEmail: email } = user;
    await handleInvite(
      {
        OrganizationId: orgId,
        Email: email,
      },
      'resend',
    );
  }

  async function invite(reqBody: CreateUserInvitationRequest) {
    await handleInvite(reqBody, 'send');
  }

  /**
   * Count the number of labs a user has access to; default to 0 if no access
   * @param user
   */
  function labsCount(user: OrganizationUserDetails) {
    const labsAccess = Object.values(user?.OrganizationAccess || {}).flatMap((orgAccess) =>
      Object.values(orgAccess?.LaboratoryAccess || {}),
    );
    return labsAccess.filter((labAccess) => labAccess.Status === 'Active').length;
  }

  /**
   * @description Obtains details about the current user from the auth JWT then sets them in the user store
   */
  async function setCurrentUserDataFromToken() {
    try {
      const userStore = useUserStore();

      // decode token
      const token = await useAuth().getToken();
      const decodedToken: any = decodeJwt(token);

      // Prefer the platform UserId claim (DynamoDB) when present; fall back to Cognito username.
      // Seeded Cognito users can have a different cognito:username than the DynamoDB UserId.
      userStore.currentUserDetails.id = decodedToken.UserId || decodedToken['cognito:username'];
      userStore.currentUserDetails.internalId = decodedToken.UserId || decodedToken['cognito:username'];
      userStore.currentUserDetails.email = decodedToken.email;

      // Sync the server-side analytics consent choice so it follows the user
      // across browsers. Revocation always wins: a server 'denied' is honored
      // on every device even if this browser previously granted consent, and we
      // tell the SDK to stop capturing immediately. A server 'granted' is only
      // adopted when this device has not yet made its own choice.
      const analyticsStore = useAnalyticsStore();
      const tokenConsent = decodedToken.AnalyticsConsent;
      if (tokenConsent === 'denied' && analyticsStore.consent !== 'denied') {
        analyticsStore.setConsent('denied');
        await useAnalytics().optOut();
      } else if (tokenConsent === 'granted' && analyticsStore.consent === 'unset') {
        analyticsStore.setConsent('granted');
        // The boot plugin only loads the SDK when consent is already granted on
        // this device. When consent is adopted from the JWT (e.g. a returning
        // user on a new browser), the SDK is still uninitialized, so load it now
        // and emit the deferred app_loaded — otherwise nothing is captured for
        // the rest of the session despite the user having consented.
        const analytics = useAnalytics();
        await analytics.load();
        analytics.track('app_loaded', { app_version: analytics.appVersion, env_type: analytics.envType });
      }

      // check and set superuser status
      userStore.currentUserPermissions.isSuperuser = decodedToken['cognito:groups']?.includes('SystemAdmin');

      // retrieve and set personal details
      userStore.currentUserDetails.firstName = decodedToken.FirstName;
      userStore.currentUserDetails.lastName = decodedToken.LastName;
      userStore.currentUserDetails.preferredName = decodedToken.PreferredName;

      // if superuser, quit now, as su accounts have no org details in their token
      if (userStore.currentUserPermissions.isSuperuser) {
        return;
      }

      // retrieve and set current org id and org access
      const parsedOrgAccess = JSON.parse(decodedToken.OrganizationAccess);

      userStore.currentUserPermissions.orgPermissions = parsedOrgAccess as OrganizationAccess;

      // set default org, or if no value use first org
      userStore.currentOrg.OrganizationId = decodedToken.DefaultOrganization
        ? decodedToken.DefaultOrganization
        : Object.keys(parsedOrgAccess)[0];

      // set most recent lab from default lab value
      // this function gets called on every page view so if there's already a value in the store, don't overwrite
      // if this is a fresh sign in, the store will always be empty anyway and it will use the incoming default value
      if (!userStore.mostRecentLab.LaboratoryId && !!decodedToken.DefaultLaboratory) {
        userStore.mostRecentLab.LaboratoryId = decodedToken.DefaultLaboratory;
      }

      userStore.currentUserDetails.sampleIdSplitPattern = decodedToken.SampleIdSplitPattern || null;
    } catch (error) {
      console.error('Error occurred setting the current organization.', error);
      throw error;
    }
  }

  async function updateDefaultLab(labId: string): Promise<void> {
    const { $api } = useNuxtApp();
    const userStore = useUserStore();

    userStore.mostRecentLab.LaboratoryId = labId;

    await $api.users.updateUserLastAccessInfo(
      userStore.currentUserDetails.id!,
      userStore.currentOrg.OrganizationId!,
      userStore.mostRecentLab.LaboratoryId,
    );
  }

  return {
    displayName,
    emailRepeatsName,
    initials,
    labsCount,
    invite,
    resendInvite,
    setCurrentUserDataFromToken,
    updateDefaultLab,
  };
}
