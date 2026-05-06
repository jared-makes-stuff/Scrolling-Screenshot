import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const ignoredFiles = new Set(['extension/lib/jspdf.umd.min.js']);
const ignoredDirs = new Set(['.git', 'node_modules']);
const files = collectJsFiles(root)
  .map((file) => relative(root, file).replaceAll('\\', '/'))
  .filter((file) => !ignoredFiles.has(file));

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], {
    cwd: root,
    stdio: 'inherit'
  });
  if (result.status !== 0) {
    failed = true;
  }
}

if (failed) {
  process.exitCode = 1;
}

function collectJsFiles(dir) {
  const output = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignoredDirs.has(entry.name)) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      output.push(...collectJsFiles(fullPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.js')) {
      output.push(fullPath);
    }
  }
  return output;
}
