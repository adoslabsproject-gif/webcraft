import type { Child } from '@tauri-apps/plugin-shell';
import { create } from 'zustand';

// #region debug log
const SERVER_DEBUG_ENDPOINT = 'http://localhost:59371/ingest/c020c0';
function debugServerLog(
  hypothesisId: string,
  message: string,
  data: Record<string, unknown> = {},
) {
  void fetch(SERVER_DEBUG_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: 'c020c0',
      runId: 'html-server-1',
      hypothesisId,
      location: 'dev-server-store.ts',
      message,
      data,
      timestamp: Date.now(),
    }),
  }).catch(() => {});
}
// #endregion

/// Dev server orchestration — spawns project runtimes (Node/Static/PHP/
/// Python/Deno/Bun/Ruby/Go) via tauri-plugin-shell. Logs stream into the
/// store; the panel renders them live.

export type Runtime = 'node' | 'static' | 'php' | 'python' | 'deno' | 'bun' | 'ruby' | 'go';

export interface RunningServer {
  id: string;
  runtime: Runtime;
  command: string;
  cwd: string;
  port: number;
  previewHost: string;
  previewPath: string;
  logs: string[];
  status: 'starting' | 'running' | 'exited';
}

export const RUNTIME_DEFAULTS: Record<Runtime, { command: string; defaultPort: number }> = {
  node: { command: 'npm run dev', defaultPort: 3000 },
  static: { command: 'npx --yes sirv-cli --port ${PORT} --single .', defaultPort: 8080 },
  php: { command: 'php -S 0.0.0.0:${PORT}', defaultPort: 8000 },
  python: { command: 'python -m http.server ${PORT}', defaultPort: 8001 },
  deno: { command: 'deno run --allow-net --allow-read --watch main.ts', defaultPort: 8002 },
  bun: { command: 'bun run dev', defaultPort: 3001 },
  ruby: { command: 'ruby -run -e httpd . -p ${PORT}', defaultPort: 8003 },
  go: { command: 'go run .', defaultPort: 8004 },
};

interface StartServerInput {
  runtime: Runtime;
  command?: string;
  port?: number;
  cwd: string;
  openPreview?: boolean;
  previewHost?: string;
  previewPath?: string;
}

interface DevServerState {
  servers: RunningServer[];
  previewServerId: string | null;
  start: (input: StartServerInput) => Promise<void>;
  stop: (id: string) => Promise<void>;
}

const children = new Map<string, Child>();

export const useDevServerStore = create<DevServerState>((set, get) => ({
  servers: [],
  previewServerId: null,

  async start({
    runtime,
    command,
    port,
    cwd,
    openPreview = false,
    previewHost = 'localhost',
    previewPath = '/',
  }) {
    // #region debug log
    debugServerLog('H3', 'server start requested', {
      runtime,
      cwdEmpty: cwd.length === 0,
      commandProvided: Boolean(command),
    });
    // #endregion
    const defaults = RUNTIME_DEFAULTS[runtime];
    const resolvedPort = port ?? defaults.defaultPort;
    const resolvedCommand = (command ?? defaults.command).replace(
      /\$\{PORT\}/g,
      String(resolvedPort),
    );
    const id = `srv_${Date.now().toString(36)}`;
    const entry: RunningServer = {
      id,
      runtime,
      command: resolvedCommand,
      cwd,
      port: resolvedPort,
      previewHost,
      previewPath,
      logs: [`▶ ${resolvedCommand}\n`],
      status: 'starting',
    };
    set((s) => ({ servers: [...s.servers, entry] }));

    try {
      const { createPosix } = await import('../../lib/ipc/shell');
      const cmd = await createPosix(resolvedCommand, { cwd });
      cmd.stdout.on('data', (line) => {
        // #region debug log
        const ready = openPreview && line.includes('Your application is ready');
        const localPort = line.match(/Local:[^\r\n]*127\.0\.0\.1:(\d+)/i)?.[1];
        debugServerLog('H5', 'server stdout received', {
          length: line.length,
          ready,
          previewPort: localPort ? Number(localPort) : null,
        });
        // #endregion
        appendLog(id, line, set);
        if (openPreview && ready) {
          set((s) => ({ ...s, previewServerId: id }));
        }
        if (openPreview && localPort) {
          const previewPort = Number(localPort);
          set((s) => ({
            servers: s.servers.map((srv) => (srv.id === id ? { ...srv, port: previewPort } : srv)),
            previewServerId: id,
          }));
        }
      });
      cmd.stderr.on('data', (line) => {
        // #region debug log
        debugServerLog('H5', 'server stderr received', { length: line.length });
        // #endregion
        appendLog(id, line, set);
      });
      cmd.on('close', (data) => {
        // #region debug log
        debugServerLog('H5', 'server process closed', { exitCode: data.code });
        // #endregion
        set((s) => ({
          servers: s.servers.map((srv) =>
            srv.id === id
              ? {
                  ...srv,
                  status: 'exited' as const,
                  logs: [...srv.logs, `\n■ exit code ${data.code ?? '?'}\n`],
                }
              : srv,
          ),
        }));
        children.delete(id);
      });
      // #region debug log
      debugServerLog('H3', 'server process spawn started', {});
      // #endregion
      const child = await cmd.spawn();
      children.set(id, child);
      // #region debug log
      debugServerLog('H3', 'server process spawned', {});
      // #endregion
      set((s) => ({
        servers: s.servers.map((srv) => (srv.id === id ? { ...srv, status: 'running' } : srv)),
      }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // #region debug log
      debugServerLog('H3', 'server process spawn failed', {
        errorType: e instanceof Error ? e.name : typeof e,
        scopeDenied: /not allowed|scope/i.test(msg),
      });
      // #endregion
      set((s) => ({
        servers: s.servers.map((srv) =>
          srv.id === id ? { ...srv, status: 'exited', logs: [...srv.logs, `✗ ${msg}\n`] } : srv,
        ),
      }));
      window.dispatchEvent(
        new CustomEvent('webcraft:run:output', { detail: `\n[Dev Server] failed: ${msg}\n` }),
      );
    }
    void get();
  },

  async stop(id) {
    const child = children.get(id);
    if (child) {
      try {
        await child.kill();
      } catch {
        /* ignore */
      }
      children.delete(id);
    }
    set((s) => ({
      servers: s.servers.map((srv) => (srv.id === id ? { ...srv, status: 'exited' } : srv)),
    }));
  },
}));

function appendLog(
  id: string,
  line: string,
  set: (fn: (s: { servers: RunningServer[] }) => { servers: RunningServer[] }) => void,
) {
  set((s) => ({
    servers: s.servers.map((srv) =>
      srv.id === id ? { ...srv, logs: [...srv.logs, line + '\n'].slice(-500) } : srv,
    ),
  }));
}
