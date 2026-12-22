import { profileRunEmailPreferences } from '@FE/utils/profile-run-email-preferences';

describe('profileRunEmailPreferences', () => {
  it('skips the load for system admins', async () => {
    const loadUser = jest.fn();

    await expect(profileRunEmailPreferences(true, loadUser)).resolves.toBeNull();
    expect(loadUser).not.toHaveBeenCalled();
  });

  it("reads a member's saved preferences", async () => {
    const loadUser = jest.fn().mockResolvedValue({ NotifyOnOwnRuns: true, NotificationEventFilter: 'failures_only' });

    await expect(profileRunEmailPreferences(false, loadUser)).resolves.toEqual({
      notifyOnOwnRuns: true,
      eventFilter: 'failures_only',
    });
    expect(loadUser).toHaveBeenCalledTimes(1);
  });

  it('defaults missing preferences', async () => {
    const loadUser = jest.fn().mockResolvedValue({});

    await expect(profileRunEmailPreferences(false, loadUser)).resolves.toEqual({
      notifyOnOwnRuns: false,
      eventFilter: 'all_terminal',
    });
  });

  it('passes a load failure through to the caller', async () => {
    const loadError = new Error('Request error: Unauthorized access');
    const loadUser = jest.fn().mockRejectedValue(loadError);

    await expect(profileRunEmailPreferences(false, loadUser)).rejects.toBe(loadError);
  });
});
