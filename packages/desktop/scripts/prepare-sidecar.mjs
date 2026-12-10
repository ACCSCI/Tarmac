import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const binariesDir = path.join(desktopDir, 'src-tauri', 'binaries');
const coreEntry = path.join(repoRoot, 'packages', 'core', 'src', 'server.ts');

function detectRustTriple() {
  const argIdx = process.argv.indexOf('--target');
  if (argIdx >= 0 && process.argv[argIdx + 1]) {
    return process.argv[argIdx + 1].trim();
  }
  if (process.env.TAURI_ENV_TARGET_TRIPLE) {
    return process.env.TAURI_ENV_TARGET_TRIPLE.trim();
  }
  const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  const match = out.match(/^host:\s*(.+)$/m);
  if (!match) {
    throw new Error(`Unable to determine Rust host target triple from rustc -vV:\n${out}`);
  }
  return match[1].trim();
}

const BUN_TARGETS = {
  'x86_64-pc-windows-msvc': 'bun-windows-x64',
  'x86_64-pc-windows-gnu': 'bun-windows-x64',
  'aarch64-apple-darwin': 'bun-darwin-arm64',
  'x86_64-apple-darwin': 'bun-darwin-x64',
  'x86_64-unknown-linux-gnu': 'bun-linux-x64',
  'aarch64-unknown-linux-gnu': 'bun-linux-arm64',
};

const triple = detectRustTriple();
const isWindows = triple.includes('windows');
const bunTarget = BUN_TARGETS[triple];
const outFile = path.join(binariesDir, `tarmac-core-${triple}${isWindows ? '.exe' : ''}`);

mkdirSync(binariesDir, { recursive: true });

const args = ['build', coreEntry, '--compile'];
if (bunTarget) {
  args.push(`--target=${bunTarget}`);
}
args.push('--outfile', outFile);

console.log(`[prepare-sidecar] Compiling ${outFile} (target: ${bunTarget ?? 'host'})...`);
execFileSync('bun', args, { stdio: 'inherit' });
console.log(`[prepare-sidecar] Ready: ${outFile}`);
