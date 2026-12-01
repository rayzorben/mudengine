/**
 * Writes the renderer's list of pictures beside `index.html`: each room and
 * item picture's path and the SHA-256 of its bytes (`Pictures`,
 * `src/shared/update.ts`). A downloaded build travels without its pictures,
 * so the list is how the client tells which of them the installed program
 * already has. Hashing the 9,797 pictures, 272 MB, measured 0.2 s (2026-12-01).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** `{ 'room-art/<key>.webp': '<sha256>' }` for every file under the folders, sorted by path. */
export function picturesUnder(publicDir, folders) {
  const pictures = {};
  for (const folder of folders) {
    const entries = readdirSync(path.join(publicDir, folder), {
      recursive: true,
      withFileTypes: true
    });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      const at = path.relative(publicDir, file).split(path.sep).join('/');
      pictures[at] = createHash('sha256').update(readFileSync(file)).digest('hex');
    }
  }
  return Object.fromEntries(Object.entries(pictures).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function picturesListPlugin(publicDir, folders, fileName) {
  return {
    name: 'mudengine-pictures-list',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName,
        source: `${JSON.stringify(picturesUnder(publicDir, folders))}\n`
      });
    }
  };
}
