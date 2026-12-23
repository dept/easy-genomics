import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';

/**
 * Loads a lab for the lab page and hands the result to the page once the load has finished.
 * Other components can load the same lab at the same time; only this page's own load ends in a
 * hand-over, and it hands over whichever copy of the lab the store holds by then. A failed load
 * still hands over a cached copy when there is one, or else the first copy another part of the
 * page loads.
 */
export function useLabPageLoad(
  labId: MaybeRefOrGetter<string>,
  onLabLoaded: (lab: Laboratory) => void | Promise<void>,
) {
  const labsStore = useLabsStore();
  const uiStore = useUiStore();

  const lab = computed<Laboratory | null>(() => labsStore.labs[toValue(labId)] ?? null);

  // Set after a load that ended with no copy of the lab; stops the wait for one to arrive.
  let stopWaitingForLab: (() => void) | undefined;

  function stopWaiting(): void {
    stopWaitingForLab?.();
    stopWaitingForLab = undefined;
  }

  // A page left while its load is in flight must not fetch lists, prompt or redirect for it.
  let isScopeDisposed = false;
  if (getCurrentScope()) {
    onScopeDispose(() => {
      isScopeDisposed = true;
      stopWaiting();
    });
  }

  function handOver(loadedLab: Laboratory): void {
    // Not awaited: callers of loadLab only wait for the lab itself, not for the lists it feeds.
    Promise.resolve(onLabLoaded(loadedLab)).catch((error) => console.error('Error loading lab lists', error));
  }

  async function loadLab(): Promise<void> {
    stopWaiting();
    uiStore.setRequestPending('loadLabData');
    try {
      await labsStore.loadLab(toValue(labId));
    } catch (error) {
      console.error('Error retrieving Lab data', error);
    } finally {
      uiStore.setRequestComplete('loadLabData');
    }

    if (isScopeDisposed) {
      return;
    }
    if (lab.value) {
      handOver(lab.value);
      return;
    }

    // Created after an await, so this watch isn't bound to the page's scope; scope disposal stops it instead.
    stopWaitingForLab = watch(lab, (arrivedLab) => {
      if (!arrivedLab || isScopeDisposed) {
        return;
      }
      stopWaiting();
      handOver(arrivedLab);
    });
  }

  return { lab, loadLab };
}
