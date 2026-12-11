/**
 * From MegaMUD on a new character: the file chosen for it while it is being
 * filled in, and once it is created every setting the file would change is
 * written into it (`handlers/megamud.ts`).
 */
import { megamudPatch, type CharacterFields, type MegamudSource } from './characterForm';

/** The file chosen for a new character, and how a choice is made or cleared. */
export interface MegamudChoice {
  picked: MegamudSource | null;
  onPick(picked: MegamudSource | null): void;
}

/** The new character's choice: a pick is one edit of its form. */
export function megamudChoice(
  form: CharacterFields,
  patch: (change: Partial<CharacterFields>) => void
): MegamudChoice {
  return { picked: form.megamud, onPick: (megamud) => patch(megamudPatch(form, megamud)) };
}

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
