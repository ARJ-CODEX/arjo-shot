/* Overflow + launch check: runs the real app in Electron (use Xvfb headless)
   at the minimum window size and larger sizes, failing if any element
   overflows its frame or the page scrolls horizontally.
   Usage: xvfb-run -a node tests/overflow-check.mjs [electron-binary] */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const candidates = [
  process.argv[2],
  path.join(root, 'node_modules', 'electron', 'dist', 'electron'),
  path.join(root, '..', 'cronforge', 'node_modules', 'electron', 'dist', 'electron'),
].filter(Boolean);
const electron = candidates.find((c) => fs.existsSync(c));
if (!electron) {
  console.error('No Electron binary found. Run npm install first.');
  process.exit(2);
}
const child = spawn(electron, ['--no-sandbox', path.join(root, 'tests', 'overflow-harness.cjs')],
  { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code == null ? 1 : code));
