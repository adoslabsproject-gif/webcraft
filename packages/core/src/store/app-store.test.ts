import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('last opened folder', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('restores the saved folder and updates it when a folder is opened', async () => {
    const storage = {
      getItem: vi.fn(() => 'C:\\previous'),
      setItem: vi.fn(),
    };
    vi.stubGlobal('localStorage', storage);

    const { useAppStore } = await import('./app-store');

    expect(useAppStore.getState().lastOpenedFolder).toBe('C:\\previous');

    useAppStore.getState().setProjectRoot('C:\\workspace');

    expect(storage.setItem).toHaveBeenCalledWith(
      'webcraft:last-opened-folder',
      'C:\\workspace',
    );
    expect(useAppStore.getState().lastOpenedFolder).toBe('C:\\workspace');
  });

  it('keeps the last folder available when the current folder is closed', async () => {
    const storage = {
      getItem: vi.fn(() => 'C:\\previous'),
      setItem: vi.fn(),
    };
    vi.stubGlobal('localStorage', storage);

    const { useAppStore } = await import('./app-store');
    useAppStore.getState().setProjectRoot(null);

    expect(useAppStore.getState().projectRoot).toBeNull();
    expect(useAppStore.getState().lastOpenedFolder).toBe('C:\\previous');
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
