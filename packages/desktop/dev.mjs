import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const isWin = process.platform === 'win32';

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
    socket.setTimeout(300, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function waitForPort(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(port)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

let viteProc = null;

async function main() {
  const alreadyRunning = await isPortOpen(5173);
  if (!alreadyRunning) {
    console.log('[tarmac:desktop] starting Vite dev server on http://127.0.0.1:5173 ...');
    viteProc = spawn(
      isWin ? 'pnpm.cmd' : 'pnpm',
      ['--filter', '@tarmac/web', 'dev', '--host', '127.0.0.1', '--port', '5173'],
      { cwd: repoRoot, stdio: 'inherit', shell: isWin },
    );
    const ready = await waitForPort(5173);
    if (!ready) {
      console.error('[tarmac:desktop] Vite dev server did not start on port 5173 in time.');
      cleanup();
      process.exit(1);
    }
  }

  console.log('[tarmac:desktop] launching Tauri debug window ...');
  const cargoProc = spawn(
    isWin ? 'cargo.exe' : 'cargo',
    ['run', '--manifest-path', 'src-tauri/Cargo.toml'],
    { cwd: __dirname, stdio: 'inherit' },
  );

  cargoProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

function cleanup() {
  if (viteProc && !viteProc.killed) {
    if (isWin && viteProc.pid) {
      spawn('taskkill', ['/PID', String(viteProc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      viteProc.kill('SIGTERM');
    }
  }
}

process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
