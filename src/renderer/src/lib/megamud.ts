/**
 * From MegaMUD on a character just created: every setting the
 * chosen file would change is written into it (`app/megamud.ts`).
 */
import type { MegamudSource } from './characterForm';

/** Writes the file's settings into the character; the refusal, or null (also for no file). */
export async function adoptMegamud(
  id: string,
  source: MegamudSource | null
): Promise<string | null> {
  if (source === null) return null;
  const api = window.mudengine;
  const offer = await api.megamudSettings(id, source.file);
  if (!offer.ok) return offer.error;
  const paths = offer.changes.map((change) => change.path);
  return paths.length === 0 ? null : api.adoptMegamudSettings(id, source.file, paths);
}
