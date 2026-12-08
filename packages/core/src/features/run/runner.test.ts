import { beforeEach, describe, expect, it, vi } from 'vitest';

const { startServer, openDevServerTab, listDir, readFile } = vi.hoisted(() => ({
  startServer: vi.fn(),
  openDevServerTab: vi.fn(),
  listDir: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock('../../lib/ipc/fs', () => ({ listDir, readFile }));
vi.mock('../dev-server/dev-server-store', () => ({
  useDevServerStore: { getState: () => ({ start: startServer }) },
}));
vi.mock('../../store/app-store', () => ({
  useAppStore: { getState: () => ({ openDevServerTab }) },
}));

import { planActiveRun, planRun } from './runner';

describe('Windows file paths', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('recognizes a selected HTML file as inside its project root', async () => {
    const plan = await planActiveRun('C:\\work\\site\\index.html', 'C:\\work\\site');

    expect(plan.status).toBe('one');
    if (plan.status === 'one') expect(plan.source).toBe('index.html');
  });

  it('serves the project root and opens the selected HTML file', async () => {
    const [choice] = await planRun('C:\\work\\site\\pages\\index.html', 'C:\\work\\site');

    await choice?.runFn();

    expect(startServer).toHaveBeenCalledWith({
      runtime: 'static',
      cwd: 'C:/work/site',
      command: 'npx --yes sirv-cli --host 127.0.0.1 --port ${PORT} --single .',
      port: 8080,
      openPreview: true,
      previewPath: '/pages/index.html',
      previewHost: '127.0.0.1',
    });
    expect(openDevServerTab).toHaveBeenCalledOnce();
  });
});
