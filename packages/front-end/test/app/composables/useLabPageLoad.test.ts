// vue is provided by Nuxt, not declared in this package's package.json
// eslint-disable-next-line import/no-extraneous-dependencies
import { computed, effectScope, getCurrentScope, nextTick, onScopeDispose, reactive, toValue, watch } from 'vue';
import { useLabPageLoad } from '../../../src/app/composables/useLabPageLoad';

const LAB_ID = 'lab-1';
const labs = reactive<Record<string, { LaboratoryId: string; Version: number }>>({});
const pendingRequests = new Set<string>();
const mockLoadLab = jest.fn();

// useLabPageLoad relies on Nuxt auto-imports (no explicit import).
(global as any).computed = computed;
(global as any).getCurrentScope = getCurrentScope;
(global as any).onScopeDispose = onScopeDispose;
(global as any).toValue = toValue;
(global as any).watch = watch;
(global as any).useLabsStore = () => ({ labs, loadLab: mockLoadLab });
(global as any).useUiStore = () => ({
  setRequestPending: (name: string) => pendingRequests.add(name),
  setRequestComplete: (name: string) => pendingRequests.delete(name),
});

describe('useLabPageLoad', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    Object.keys(labs).forEach((id) => delete labs[id]);
    pendingRequests.clear();
  });

  it('hands the freshly loaded lab to the page once the load has finished', async () => {
    // Record rather than assert inside the mocks: loadLab catches errors thrown by the store load.
    let pendingDuringLoad: boolean | undefined;
    let pendingWhenHandedOver: boolean | undefined;
    mockLoadLab.mockImplementation(async () => {
      pendingDuringLoad = pendingRequests.has('loadLabData');
      labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 1 };
    });
    const onLabLoaded = jest.fn(() => {
      pendingWhenHandedOver = pendingRequests.has('loadLabData');
    });

    await useLabPageLoad(() => LAB_ID, onLabLoaded).loadLab();

    expect(mockLoadLab).toHaveBeenCalledWith(LAB_ID);
    expect(pendingDuringLoad).toBe(true);
    expect(pendingWhenHandedOver).toBe(false);
    expect(onLabLoaded).toHaveBeenCalledTimes(1);
    expect(onLabLoaded).toHaveBeenCalledWith(expect.objectContaining({ Version: 1 }));
  });

  it('hands over the latest lab once when another load of the same lab lands during this one', async () => {
    mockLoadLab.mockImplementation(async () => {
      labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 1 }; // another component's duplicate request lands first
      await Promise.resolve();
      labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 2 }; // then this page's own response
    });
    const onLabLoaded = jest.fn();

    await useLabPageLoad(() => LAB_ID, onLabLoaded).loadLab();

    expect(onLabLoaded).toHaveBeenCalledTimes(1);
    expect(onLabLoaded).toHaveBeenCalledWith(expect.objectContaining({ Version: 2 }));
  });

  it('hands over the cached lab when the lab request fails', async () => {
    labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 1 };
    mockLoadLab.mockResolvedValue(undefined); // the store's loadLab catches and toasts its own errors
    const onLabLoaded = jest.fn();

    await useLabPageLoad(() => LAB_ID, onLabLoaded).loadLab();

    expect(onLabLoaded).toHaveBeenCalledWith(expect.objectContaining({ Version: 1 }));
  });

  it('does not call the page when no copy of the lab exists', async () => {
    mockLoadLab.mockResolvedValue(undefined);
    const onLabLoaded = jest.fn();

    await useLabPageLoad(() => LAB_ID, onLabLoaded).loadLab();

    expect(onLabLoaded).not.toHaveBeenCalled();
    expect(pendingRequests.has('loadLabData')).toBe(false);
  });

  it('clears the pending flag and does not throw when the store load rejects', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockLoadLab.mockRejectedValue(new Error('network down'));

    await expect(useLabPageLoad(() => LAB_ID, jest.fn()).loadLab()).resolves.toBeUndefined();

    expect(pendingRequests.has('loadLabData')).toBe(false);
    expect(console.error).toHaveBeenCalledWith('Error retrieving Lab data', expect.any(Error));
  });

  it('does not hand over a lab once the page has gone', async () => {
    let finishLoad: () => void = () => {};
    mockLoadLab.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishLoad = () => {
            labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 1 };
            resolve();
          };
        }),
    );
    const onLabLoaded = jest.fn();
    const pageScope = effectScope();
    const { loadLab } = pageScope.run(() => useLabPageLoad(() => LAB_ID, onLabLoaded))!;

    const loading = loadLab();
    pageScope.stop();
    finishLoad();
    await loading;

    expect(onLabLoaded).not.toHaveBeenCalled();
    expect(pendingRequests.has('loadLabData')).toBe(false);
  });

  it('hands over the first copy of the lab that arrives after a failed load', async () => {
    mockLoadLab.mockResolvedValue(undefined); // the page's own load failed and nothing is cached
    const onLabLoaded = jest.fn();
    const pageScope = effectScope();
    const { loadLab } = pageScope.run(() => useLabPageLoad(() => LAB_ID, onLabLoaded))!;

    await loadLab();
    expect(onLabLoaded).not.toHaveBeenCalled();

    labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 1 }; // another part of the page loads the lab
    await nextTick();
    expect(onLabLoaded).toHaveBeenCalledTimes(1);
    expect(onLabLoaded).toHaveBeenCalledWith(expect.objectContaining({ Version: 1 }));

    labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 2 };
    await nextTick();
    expect(onLabLoaded).toHaveBeenCalledTimes(1);
    pageScope.stop();
  });

  it('stops waiting for a lab once the page has gone', async () => {
    mockLoadLab.mockResolvedValue(undefined);
    const onLabLoaded = jest.fn();
    const pageScope = effectScope();
    const { loadLab } = pageScope.run(() => useLabPageLoad(() => LAB_ID, onLabLoaded))!;

    await loadLab();
    pageScope.stop();
    labs[LAB_ID] = { LaboratoryId: LAB_ID, Version: 1 };
    await nextTick();

    expect(onLabLoaded).not.toHaveBeenCalled();
  });
});
