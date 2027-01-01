/**
 * Helpers for the CharacterTracker tests.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import type { FightSink } from '../../../shared/fights';
import { CharacterTracker } from '../CharacterTracker';
import { Classifier } from '../Classifier';
import { actsOf, applyAct, readLine } from '../lineActs';
import type { StreamLine } from '../../../shared/types';
import { learn, loreMaximum, NO_LORE, type MobLore, type MobLoreEntry } from '../../../shared/lore';
import type { RoomOccupant } from '../../../shared/character';
import type { ShippedSentences } from '../../../shared/sentences';
import { ActionBook, parseActionsCsv } from '../../../shared/actions';
import { DeathBook, parseDeathMessagesCsv } from '../../../shared/death-messages';
import { NO_MESSAGES } from '../../../shared/messages';
import type { RealmPlayers } from '../../../shared/players';
import { type SpellLore } from '../../../shared/spell-messages';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

export const TUNING = DEFAULT_INTERNAL.tuning;

/**
 * Feeds plain lines through the real classifier into the tracker.
 *
 * A string is a line the server sent; `{ send }` is a command the client sent,
 * which is how the tracker learns a direction was attempted. Both go through
 * the real classifier, because what a line *is* depends on the command before
 * it.
 */
/**
 * A line, a command this character typed, a bare Enter the session sent
 * (`observeReread`, as `SessionManager` files one), or a pause in the stream.
 */
export type Step = string | { send: string } | { reread: true } | { wait: number };

/**
 * The names off a room's occupant list.
 *
 * Most of these assertions are about *who is in the room*, which is still a
 * list of names; what each one turned out to be is asserted where the
 * classification itself is tested.
 */
export function names(occupants: readonly RoomOccupant[]): string[] {
  return occupants.map((who) => who.name);
}

/**
 * The server's own tables, three rows of each: the emote and the two death
 * sentences that were on the live wire on 2026-09-12, one of them shared by
 * two monsters (`death-messages.csv`).
 */
export function shipped(): ShippedSentences {
  return {
    actions: ActionBook.fromRows(
      parseActionsCsv(
        [
          'action,single_to_user,single_to_room,user_to_user,user_to_other_user,monster_to_room',
          'giggle,You giggle loudly!,%s giggles loudly!,You giggle at %s!,%s giggles loudly at you!,%s giggles loudly at %s!',
          'wink,You wink.,%s winks.,You wink at %s!,%s winks at you!,%s winks at %s!'
        ].join('\n')
      )
    ),
    deaths: DeathBook.fromRows(
      parseDeathMessagesCsv(
        [
          'mob_id,mob_name,death_msg_id,sentence',
          '6,orc rogue,39,The orc rogue collapses with a grunt.',
          '404,kobold,1515,The kobold falls to the ground with a shriek!',
          '17,wild dog,8352,"The dog yelps loudly, and dies."',
          '18,mangy dog,8352,"The dog yelps loudly, and dies."',
          '797,rogue,2738,"The thief spews up blood before dying, his cold eyes fixed on you."'
        ].join('\n')
      )
    ),
    messages: NO_MESSAGES
  };
}

export function play(
  steps: Step[],
  world?: WorldGraph,
  lore?: MobLore,
  fights?: FightSink,
  players?: RealmPlayers,
  spellLore?: SpellLore,
  sentences?: ShippedSentences
): CharacterTracker {
  const tracker = new CharacterTracker(
    world,
    lore,
    undefined,
    fights,
    players,
    spellLore,
    undefined,
    undefined,
    undefined,
    sentences === undefined ? undefined : { deaths: sentences.deaths, told: () => {} }
  );
  /*
   * Wired the way `SessionManager` wires it, and that matters here rather than
   * being ceremony: a combat line carries the monster's name inside a run of
   * realm-supplied words, and only the room and the realm's monster table can
   * say where it ends. A classifier built without them classifies the line and
   * names nothing, which is not what the client does.
   */
  const classifier = new Classifier(
    {
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: (name) => world?.mob(name)
    },
    spellLore ? (text) => spellLore.match(text) : undefined,
    // And how this realm's monsters die: the lore the tracker learns into
    // beside the shipped table, exactly as `SessionManager` joins them.
    (text) => {
      const learned = lore?.deathOf?.(text) ?? [];
      const shipped = sentences?.deaths.mobsOf(text) ?? [];
      return learned.length === 0 ? shipped : [...new Set([...learned, ...shipped])];
    },
    // And the realm's emotes, where a test ships them.
    sentences ? (text) => sentences.actions.match(text) : undefined
  );
  let seq = 0;
  // Lines are a millisecond apart unless a step says otherwise, so a test
  // about what happens *later* says how much later.
  let clock = 0;
  for (const step of steps) {
    if (typeof step !== 'string') {
      if ('wait' in step) {
        clock += step.wait;
        continue;
      }
      if ('reread' in step) {
        tracker.observeReread();
        continue;
      }
      // On the lines' own clock, so a `wait` ages a command as it ages a line.
      tracker.observeCommand(step.send, 1_700_000_000_000 + seq + clock);
      classifier.observeCommand(step.send);
      continue;
    }
    const plain = step;
    seq += 1;
    const line: StreamLine = {
      seq,
      at: 1_700_000_000_000 + seq + clock,
      text: plain,
      plain,
      terminator: 'newline'
    };
    // The client's own sequence: the line, its listing, its tails, `collecting`.
    for (const act of actsOf(readLine(classifier, line))) applyAct(tracker, act);
  }
  return tracker;
}

/*
 * These use the real realm data. Which room you are in is entirely a question
 * of how ambiguous real names are, and a hand-made world of three rooms cannot
 * express a city with four streets called "Guild Street".
 */
export const realmFile = path.resolve('resources/world/paradigm.jsonl.gz');
export const realm = fs.existsSync(realmFile) ? WorldGraph.load(realmFile) : null;

/** A hand-made world of these room rows, written to a throwaway file and loaded as the client loads one. */
export function worldOf(rows: readonly object[]): WorldGraph {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
  const file = path.join(dir, 'rooms.jsonl.gz');
  const header = JSON.stringify({ v: 1, source: 'test', rooms: rows.length, generatedAt: 'x' });
  fs.writeFileSync(
    file,
    zlib.gzipSync([header, ...rows.map((row) => JSON.stringify(row))].join('\n') + '\n')
  );
  const graph = WorldGraph.load(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return graph;
}

/**
 * A lore that answers from a table and records what it is told.
 *
 * The whole point of `MobLore` being an interface: the parse path asks a
 * question, and what answers it here is a `Map` rather than a realm file and a
 * write schedule. §1 dependency inversion, in the one place in this codebase
 * where reaching for a database handle would recreate the per-line query
 * docs/legacy-assessment.md §5 records as the CoffeeScript engine's worst
 * mistake.
 */
export function testLore(known: Record<string, number> = {}): MobLore & {
  entries: Map<string, MobLoreEntry>;
} {
  const entries = new Map<string, MobLoreEntry>();
  return {
    // The slot half is somebody else's test; this lore knows nothing about it.
    ...NO_LORE,
    entries,
    learnedFor: () => null,
    maximumFor: (name) => {
      const realm = known[name];
      if (realm !== undefined) return { max: realm, source: 'realm', span: null };
      const max = loreMaximum(entries.get(name));
      return max === null
        ? { max: null, source: null, span: null }
        : { max, source: 'learned', span: null };
    },
    observe: (name, outcome) => {
      entries.set(name, learn(entries.get(name), outcome));
    }
  };
}
