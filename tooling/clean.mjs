import { access, readdir, rm } from "node:fs/promises";

const roots = ["apps", "packages"];
const buildDirs = ["dist", ".next", "out", "coverage", ".turbo"];
const removed = [];

for (const root of roots) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    for (const dir of buildDirs) {
      const path = `${root}/${entry.name}/${dir}`;
      const exists = await access(path).then(
        () => true,
        () => false,
      );
      if (!exists) continue;
      await rm(path, { recursive: true, force: true });
      removed.push(path);
    }
  }
}

console.log(`Removed ${removed.length} build output directories. Sources and node_modules preserved.`);
