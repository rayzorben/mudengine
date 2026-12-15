/**
 * Only the newest few of a directory's files of one kind stay: the flight
 * recorder's profiles are named by when they began, so their names sort by
 * age.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

/** Removes all but the last `kept` files, by name, whose names end in `suffix`. */
export async function keepNewest(directory: string, suffix: string, kept: number): Promise<void> {
  const files = (await fs.readdir(directory)).filter((file) => file.endsWith(suffix)).sort();
  for (const file of files.slice(0, Math.max(0, files.length - kept))) {
    await fs.rm(path.join(directory, file), { force: true });
  }
}
