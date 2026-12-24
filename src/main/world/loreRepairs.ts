/**
 * Once-only repairs of `mob-lore.json`, run by `RealmLore` as it reads the
 * file (`fileRepairs.ts` has how a step runs once).
 */
import { OWN_RANK_LINE } from '../../shared/partyRank';
import { unnamedEffectSentence } from '../../shared/spell-messages';
import { t } from '../app/i18n';
import type { FileRepair } from './fileRepairs';

/**
 * Every `noEffects` entry, on every realm (todo 131). A file without this
 * id was last written by a build without the fix, so any entry in it may
 * name the wrong spell: the file keeps when a refusal was heard, not who
 * cast. No cutoff date: an old build still running (the web image) writes
 * misread entries after any date, and drops `repaired` when it saves, so
 * the step runs again. A real immunity costs one refused cast to learn
 * again. The world database cannot settle it: the file is read before any
 * is open, and a realm's immunity is what the database can be wrong about.
 */
const noEffectMisread: FileRepair = {
  id: 'no-effect-misread-2026-10',
  why: (count) =>
    count === 1
      ? t('notices.world.lore.noEffectMisread.one', { count })
      : t('notices.world.lore.noEffectMisread.many', { count }),
  apply(file) {
    const section = file['noEffects'];
    if (typeof section !== 'object' || section === null) return { file, removed: 0 };
    let removed = 0;
    for (const monsters of Object.values(section)) {
      if (typeof monsters !== 'object' || monsters === null) continue;
      for (const row of Object.values(monsters as Record<string, unknown>)) {
        if (typeof row === 'object' && row !== null) removed += Object.keys(row).length;
      }
    }
    return { file: { ...file, noEffects: {} }, removed };
  }
};

/**
 * The party rank line kept as a spell effect (the user, 2026-12-23). A build
 * without the fix read `You are in the front rank of your group.` off `st` as
 * an effect nothing could name, wrote it under `effects` and `spells`, and
 * suspected it of poisoning the character. No spell prints the line, so every
 * entry for it goes, on every realm.
 */
const rankLineAsEffect: FileRepair = {
  id: 'rank-line-as-effect-2026-12',
  why: (count) =>
    count === 1
      ? t('notices.world.lore.rankLineAsEffect.one', { count })
      : t('notices.world.lore.rankLineAsEffect.many', { count }),
  apply(file) {
    const effects = withoutKeys(file['effects'], (key) => OWN_RANK_LINE.test(key));
    const spells = withoutKeys(file['spells'], (key) =>
      OWN_RANK_LINE.test(unnamedEffectSentence(key) ?? '')
    );
    const removed = effects.removed + spells.removed;
    if (removed === 0) return { file, removed };
    return { file: { ...file, effects: effects.section, spells: spells.section }, removed };
  }
};

/** A section of the file, realm by realm, without the rows whose key is `unwanted`. */
function withoutKeys(
  section: unknown,
  unwanted: (key: string) => boolean
): { section: unknown; removed: number } {
  if (typeof section !== 'object' || section === null) return { section, removed: 0 };
  let removed = 0;
  const kept = Object.entries(section).map(([realm, rows]: [string, unknown]) => {
    if (typeof rows !== 'object' || rows === null) return [realm, rows];
    const all = Object.entries(rows);
    const wanted = all.filter(([key]) => !unwanted(key));
    removed += all.length - wanted.length;
    return [realm, Object.fromEntries(wanted)];
  });
  return { section: Object.fromEntries(kept), removed };
}

/** In the order they run. A new step goes at the end, with an id never used before. */
export const LORE_REPAIRS: readonly FileRepair[] = [noEffectMisread, rankLineAsEffect];
