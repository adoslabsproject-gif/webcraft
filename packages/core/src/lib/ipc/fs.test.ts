import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { pickFolder } from './fs';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);

describe('pickFolder', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('shares an in-flight folder picker request', async () => {
    invokeMock.mockResolvedValueOnce('C:\\workspace');

    const first = pickFolder();
    const second = pickFolder();

    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('webcraft_pick_folder');
    expect(await Promise.all([first, second])).toEqual(['C:\\workspace', 'C:\\workspace']);
  });

  it('allows another request after the first one rejects', async () => {
    invokeMock.mockRejectedValueOnce(new Error('picker failed')).mockResolvedValueOnce(null);

    await expect(pickFolder()).rejects.toThrow('picker failed');
    await expect(pickFolder()).resolves.toBeNull();

    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});
