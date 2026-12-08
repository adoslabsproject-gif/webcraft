/// beforeBuildCommand step — stage the sidecar WITH its production
/// node_modules so the packaged app has real DB drivers (better-sqlite3,
/// duckdb, libsql, ioredis, mongodb are native/heavy and cannot be
/// esbuild-bundled into sidecar.mjs).
///
/// `pnpm deploy` produces a self-contained copy of @webcraft/server
/// (dist/ + prod node_modules with workspace deps resolved) into
/// src-tauri/sidecar-runtime, which tauri.conf ships as a resource.
/// Native modules are compiled per-platform on each CI runner.

import { randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';
import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = join(here, '..', '..', '..');
const target = join(here, '..', 'src-tauri', 'sidecar-runtime');
const isWindows = process.platform === 'win32';
const staging = isWindows ? join(tmpdir(), `webcraft-sidecar-${randomUUID()}`) : target;
const deployTarget = isWindows ? relative(workspaceRoot, staging) : target;
const childConcurrency = isWindows ? ' --child-concurrency=1' : '';

if (isWindows && isAbsolute(deployTarget)) {
  throw new Error('deploy-sidecar: the system temp directory must be on the workspace volume');
}

rmSync(target, { recursive: true, force: true });

// hoisted linker → REAL files, no symlinks: the Tauri resource copier
// silently drops pnpm's symlinked top-level entries, which broke module
// resolution inside the packaged app.
// Windows deploys need serial shim creation; the .bin directory is pruned below.
try {
  execSync(
    `pnpm --filter @webcraft/server --prod --config.node-linker=hoisted${childConcurrency} deploy ${JSON.stringify(deployTarget)}`,
    { cwd: workspaceRoot, stdio: 'inherit' },
  );
  if (isWindows) renameSync(staging, target);
} finally {
  if (isWindows) rmSync(staging, { recursive: true, force: true });
}

// Symlinks must not survive into the bundle: the macOS resource copier
// drops them silently and linuxdeploy fails HARD on dangling ones inside
// the AppDir. node_modules/.bin (all symlinks) is not needed at runtime.
rmSync(join(target, 'node_modules', '.bin'), { recursive: true, force: true });
let pruned = 0;
function pruneSymlinks(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isSymbolicLink()) {
      rmSync(full, { force: true });
      pruned++;
    } else if (e.isDirectory()) {
      pruneSymlinks(full);
    }
  }
}
pruneSymlinks(target);
if (pruned > 0) console.log(`deploy-sidecar: pruned ${pruned} symlinks`);

// Foreign-platform prebuilts (e.g. @libsql/linux-x64-musl on a gnu build,
// darwin dirs on Windows) must go: linuxdeploy runs ldd over every ELF in
// the AppDir and aborts on incompatible binaries — and they are dead
// weight on every platform anyway.
const triple = process.env.TAURI_ENV_TARGET_TRIPLE ?? '';
const os = triple.includes('darwin')
  ? 'darwin'
  : triple.includes('windows')
    ? 'win32'
    : triple.includes('linux')
      ? 'linux'
      : process.platform;
const cpu = triple.startsWith('aarch64') || (!triple && process.arch === 'arm64') ? 'arm64' : 'x64';
const OS_TOKENS = ['darwin', 'linux', 'win32', 'windows', 'android', 'freebsd', 'ios'];
const CPU_TOKENS = ['arm64', 'aarch64', 'x64', 'x86_64', 'ia32', 'armv7'];
function isForeignPlatformDir(name) {
  const lower = name.toLowerCase();
  const mentionsOs = OS_TOKENS.filter((t) => lower.includes(t));
  const mentionsCpu = CPU_TOKENS.filter((t) => lower.includes(t));
  if (mentionsOs.length === 0 && mentionsCpu.length === 0 && !lower.includes('musl')) return false;
  const osOk =
    mentionsOs.length === 0 || mentionsOs.some((t) => t === os || (os === 'win32' && t === 'windows'));
  const cpuOk =
    mentionsCpu.length === 0 ||
    mentionsCpu.some((t) => (cpu === 'arm64' ? t === 'arm64' || t === 'aarch64' : t === 'x64' || t === 'x86_64'));
  const libcOk = os !== 'linux' ? !lower.includes('musl') : !lower.includes('musl'); // we always build gnu
  return !(osOk && cpuOk && libcOk);
}
let prunedForeign = 0;
function pruneForeign(dir, depth) {
  if (depth > 4) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = join(dir, e.name);
    if (isForeignPlatformDir(e.name)) {
      rmSync(full, { recursive: true, force: true });
      prunedForeign++;
    } else {
      pruneForeign(full, depth + 1);
    }
  }
}
pruneForeign(join(target, 'node_modules'), 0);
console.log(`deploy-sidecar: pruned ${prunedForeign} foreign-platform dirs (target ${os}-${cpu})`);

const entry = join(target, 'dist', 'sidecar.mjs');
if (!existsSync(entry)) {
  console.error(`deploy-sidecar: ${entry} missing — run the server build first`);
  process.exit(1);
}
console.log(`deploy-sidecar: staged ${target}`);
