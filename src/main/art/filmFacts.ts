/**
 * The closest kept living portrait (todo 20261210-2329-01): when a character's
 * facts change, the film still and loop kept for the most alike facts of the
 * same race, class and gender stand in until its own are made, with its clips
 * (todo 20261212-0111-01). Each kept film's
 * facts are noted, one JSON file per portrait hash beside the films' folder; a
 * film kept before this is noted the next time it is shown, and a note whose
 * film was trimmed goes the next time the notes are read.
 */
import fs from 'node:fs';
import path from 'node:path';

import { LOOK_STATS } from '../../shared/lookBands';
import type { ActionClip, PortraitFacts } from '../../shared/portrait';
import { errorMessage, isRecord } from '../../shared/values';
import { writeWhole } from '../app/writeWhole';
import { HASH, type Loop, type LoopCache, type Picture, type PictureCache } from './pictureCache';

/** A kept film's facts, and when they were noted. */
export interface FilmNote {
  hash: string;
  facts: PortraitFacts;
  at: number;
}

/** How long a note is left though its film was not listed. */
const FRESH_MS = 60_000;

export class FilmFacts {
  constructor(private readonly dir: string) {}

  /** These facts drew the film kept under `hash`; written once. */
  async note(hash: string, facts: PortraitFacts): Promise<void> {
    const file = path.join(this.dir, `${hash}.json`);
    try {
      await fs.promises.access(file);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await writeWhole(file, JSON.stringify(facts));
  }

  /**
   * The notes for the films still `kept`. A note for a film no longer kept, or one that does not
   * read as facts, is removed; one written in the last minute stays, since its film may have
   * been put after `kept` was listed.
   */
  async notes(kept: Set<string>): Promise<FilmNote[]> {
    let names: string[];
    try {
      names = await fs.promises.readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(`the kept films' facts could not be listed: ${errorMessage(error)}`);
    }
    const notes = await Promise.all(
      names.map(async (name): Promise<FilmNote | null> => {
        const hash = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
        if (!HASH.test(hash)) return null;
        const file = path.join(this.dir, name);
        try {
          if (!kept.has(hash)) {
            const { mtimeMs } = await fs.promises.stat(file);
            if (Date.now() - mtimeMs > FRESH_MS) await fs.promises.rm(file, { force: true });
            return null;
          }
          const facts = parsed(await fs.promises.readFile(file, 'utf8'));
          if (facts === null) {
            await fs.promises.rm(file, { force: true });
            return null;
          }
          return { hash, facts, at: (await fs.promises.stat(file)).mtimeMs };
        } catch (error) {
          // Removed by another character's read since the listing.
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw new Error(`${file} could not be read: ${errorMessage(error)}`);
        }
      })
    );
    return notes.filter((one): one is FilmNote => one !== null);
  }
}

function parsed(text: string): PortraitFacts | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const facts = value as Partial<PortraitFacts>;
  const fine =
    isRecord(value) &&
    typeof facts.race === 'string' &&
    typeof facts.class === 'string' &&
    Array.isArray(facts.gear) &&
    facts.gear.every((one) => typeof one?.slot === 'string' && typeof one?.item === 'string');
  return fine ? (value as PortraitFacts) : null;
}

/**
 * How alike two characters look, 0 to 1: the share of gear (slot and item), hair, eyes and stat
 * words they have in common. Null unless both have the same race, class and a gender: a stand-in
 * never shows another of those.
 */
export function likeness(a: PortraitFacts, b: PortraitFacts): number | null {
  if (a.race !== b.race || a.class !== b.class) return null;
  if (a.gender === undefined || a.gender !== b.gender) return null;
  const [mine, theirs] = [traits(a), traits(b)];
  let shared = 0;
  let either = 0;
  for (const trait of new Set([...mine.keys(), ...theirs.keys()])) {
    const [x, y] = [mine.get(trait) ?? 0, theirs.get(trait) ?? 0];
    shared += Math.min(x, y);
    either += Math.max(x, y);
  }
  return either === 0 ? 1 : shared / either;
}

/** Each thing a portrait is drawn from that was read, counted: two of one ring count twice. */
function traits(facts: PortraitFacts): Map<string, number> {
  const all = [
    ...facts.gear.map(({ slot, item }) => `gear ${slot} ${item}`),
    ...(facts.hair === undefined ? [] : [`hair ${facts.hair}`]),
    ...(facts.eyes === undefined ? [] : [`eyes ${facts.eyes}`]),
    ...LOOK_STATS.flatMap((stat) => (facts[stat] === undefined ? [] : [`${stat} ${facts[stat]}`]))
  ];
  const counted = new Map<string, number>();
  for (const trait of all) counted.set(trait, (counted.get(trait) ?? 0) + 1);
  return counted;
}

/** A kept film still and its loop and clips, those kept, shown in place of a drawn portrait. */
export interface StandIn {
  film: Picture;
  loop: Loop | null;
  clips: Record<ActionClip, Loop | null>;
}

export interface KeptLiving {
  films: PictureCache;
  loops: LoopCache;
  clips: Record<ActionClip, LoopCache>;
  filmFacts: FilmFacts;
  /** A line in the session's activity log: what stood in, or why nothing could. */
  record(text: string): void;
}

/**
 * The film and loop to show for these facts while their own are made: theirs when kept, else
 * those of the closest facts kept, else null. Of equally close films, one with its loop wins,
 * then the newest.
 */
const NO_CLIPS: StandIn['clips'] = { attack: null, cast: null };

export async function closestKept(
  kept: KeptLiving,
  facts: PortraitFacts,
  hash: string
): Promise<StandIn | null> {
  const { films, loops, filmFacts, record } = kept;
  // A film's clips are made from it, so they go wherever it stands.
  const clipsOf = async (of: string): Promise<StandIn['clips']> => ({
    attack: await kept.clips.attack.get(of),
    cast: await kept.clips.cast.get(of)
  });
  try {
    const own = await films.get(hash);
    if (own !== null) return { film: own, loop: await loops.get(hash), clips: await clipsOf(hash) };
    const ranked = (await filmFacts.notes(await films.hashes()))
      .map((note) => ({ ...note, score: likeness(facts, note.facts) }))
      .filter((note): note is typeof note & { score: number } => note.score !== null)
      .sort((a, b) => b.score - a.score || b.at - a.at);
    let best: { hash: string; standIn: StandIn; score: number } | null = null;
    for (const note of ranked) {
      if (best !== null && note.score < best.score) break;
      // Trimmed since it was listed: the next read removes its note.
      const film = await films.get(note.hash);
      if (film === null) continue;
      const loop = await loops.get(note.hash);
      if (loop !== null) {
        best = { hash: note.hash, standIn: { film, loop, clips: NO_CLIPS }, score: note.score };
        break;
      }
      best ??= {
        hash: note.hash,
        standIn: { film, loop: null, clips: NO_CLIPS },
        score: note.score
      };
    }
    if (best === null) return null;
    const share = Math.round(best.score * 100);
    record(`living portrait ${hash}: ${best.hash} stands in, ${share}% alike`);
    return { ...best.standIn, clips: await clipsOf(best.hash) };
  } catch (error) {
    // The disk: the drawn portrait shows instead.
    record(`living portrait ${hash}: nothing stands in: ${errorMessage(error)}`);
    return null;
  }
}
