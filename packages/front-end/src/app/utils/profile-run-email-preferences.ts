import { User } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';

export type ProfileRunEmailPreferences = {
  notifyOnOwnRuns: boolean;
  eventFilter: 'all_terminal' | 'failures_only' | 'successes_only';
};

/** System admins don't launch runs and never see the run-email section, so their preferences aren't loaded. */
export async function profileRunEmailPreferences(
  isSystemAdmin: boolean,
  loadUser: () => Promise<Pick<User, 'NotifyOnOwnRuns' | 'NotificationEventFilter'>>,
): Promise<ProfileRunEmailPreferences | null> {
  if (isSystemAdmin) return null;

  const user = await loadUser();
  return {
    notifyOnOwnRuns: user.NotifyOnOwnRuns === true,
    eventFilter: user.NotificationEventFilter ?? 'all_terminal',
  };
}
