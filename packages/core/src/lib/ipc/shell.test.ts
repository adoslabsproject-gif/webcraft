import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createCommand, fileExists } = vi.hoisted(() => ({
  createCommand: vi.fn(() => ({ execute: vi.fn(), spawn: vi.fn() })),
  fileExists: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-shell', () => ({ Command: { create: createCommand } }));
vi.mock('./fs', () => ({ fileExists }));

import { createPosix } from './shell';

describe('createPosix on Windows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { userAgent: 'Windows' });
    fileExists.mockResolvedValue(true);
  });

  it('uses Git Bash for npm scripts to avoid spawning visible CMD windows', async () => {
    await createPosix('npx --yes sirv-cli', {
      cwd: 'C:/work/site',
      env: { EXAMPLE: 'preserved' },
    });

    expect(createCommand).toHaveBeenCalledWith(
      'git-bash',
      ['-c', 'npx --yes sirv-cli'],
      expect.objectContaining({
        cwd: 'C:/work/site',
        env: {
          EXAMPLE: 'preserved',
          npm_config_script_shell: 'C:\\Program Files\\Git\\bin\\bash.exe',
        },
      }),
    );
  });
});
