/*
 * Todo 20261209-1200-01: a drawn portrait becomes a film still, then an idle loop. Todo
 * 20261210-2329-01: the closest kept ones stand in while they are made. Todo 20261212-0111-01:
 * then its attack and cast clips.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { closestKept, FilmFacts } from '../filmFacts';
import { LivingKeeper } from '../LivingKeeper';
import { LoopCache, PictureCache, type Loop, type Picture } from '../pictureCache';
import type {
  ActionClip,
  LivingResult,
  LivingStage,
  PortraitFacts
} from '../../../shared/portrait';

const FACTS = {
  race: 'Nekojin',
  class: 'Ninja',
  gender: 'androgynous',
  gear: [
    { slot: 'Head', item: 'runed cowl' },
    { slot: 'Torso', item: 'runed robes' },
    { slot: 'Hands', item: 'silver gloves' }
  ]
} as unknown as PortraitFacts;
/** The same character in another hat. */
const MITRE = {
  ...FACTS,
  gear: [{ slot: 'Head', item: 'holy miter' }, ...FACTS.gear.slice(1)]
} as PortraitFacts;
const HASH = '0123456789abcdef0123456789abcdef';
const OTHER = `${HASH.slice(0, 31)}1`;
const FILM = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1]);
const LOOP = new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]);
const ATTACK = new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70, 1]);
const NO_SPELLS = 'this class casts no spells';

describe('a living portrait', () => {
  let dir: string;
  let asked: LivingStage[];
  /** The name each stage was asked under. */
  let askers: (string | null)[];
  let answers: Record<LivingStage, LivingResult>;
  let films: Picture[];
  let loops: Loop[];
  /** Each clip shown, as `kind`. */
  let clips: ActionClip[];
  let recorded: string[];
  let work: Promise<void>[];
  let enabled: boolean;
  /** Each answer waits on it: a test that stops mid-ask holds it. */
  let held: Promise<void>;
  /** Each ask and each stage shown, in order. */
  let events: string[];

  const keeper = () =>
    new LivingKeeper(
      {
        source: {
          livingOf: async (_facts, stage, _gone, asker) => {
            asked.push(stage);
            events.push(`ask ${stage}`);
            askers.push(asker?.name ?? null);
            await held;
            return answers[stage];
          }
        },
        films: new PictureCache(path.join(dir, 'films'), () => 10),
        loops: new LoopCache(path.join(dir, 'loops'), () => 10),
        clips: clipCaches(),
        filmFacts: new FilmFacts(path.join(dir, 'film-facts')),
        enabled: () => enabled,
        record: (text) => recorded.push(text),
        track: (one) => work.push(one)
      },
      {
        film: (picture) => {
          films.push(picture);
          events.push('film');
        },
        loop: (loop) => {
          loops.push(loop);
          events.push('loop');
        },
        clip: (kind) => {
          clips.push(kind);
          events.push(kind);
        }
      }
    );
  const clipCaches = () => ({
    attack: new LoopCache(path.join(dir, 'attacks'), () => 10),
    cast: new LoopCache(path.join(dir, 'casts'), () => 10)
  });
  const settled = () => Promise.all(work);
  /** The closest kept film for these facts, from the same folders the keepers keep in. */
  const standIn = (facts: PortraitFacts, hash: string) =>
    closestKept(
      {
        films: new PictureCache(path.join(dir, 'films'), () => 10),
        loops: new LoopCache(path.join(dir, 'loops'), () => 10),
        clips: clipCaches(),
        filmFacts: new FilmFacts(path.join(dir, 'film-facts')),
        record: (text) => recorded.push(text)
      },
      facts,
      hash
    );

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'living-'));
    asked = [];
    askers = [];
    answers = {
      film: { kind: 'picture', bytes: FILM, type: 'image/webp' },
      idle: { kind: 'loop', bytes: LOOP, type: 'video/mp4' },
      attack: { kind: 'loop', bytes: ATTACK, type: 'video/mp4' },
      // A Ninja casts nothing.
      cast: { kind: 'refused', reason: NO_SPELLS }
    };
    films = [];
    loops = [];
    clips = [];
    recorded = [];
    work = [];
    enabled = true;
    held = Promise.resolve();
    events = [];
  });
  afterEach(async () => {
    await settled();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('shows the film still, then the loop, and keeps both', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film', 'idle', 'attack', 'cast']);
    expect(films.map((one) => one.bytes)).toEqual([FILM]);
    expect(loops.map((one) => one.bytes)).toEqual([LOOP]);
    expect(fs.existsSync(path.join(dir, 'films', `${HASH}.webp`))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'loops', `${HASH}.mp4`))).toBe(true);
  });

  it('asks every stage under the name it was handed', async () => {
    keeper().develop(FACTS, HASH, { name: 'Probe', realm: 'greatermud' });
    await settled();
    expect(askers).toEqual(['Probe', 'Probe', 'Probe', 'Probe']);
  });

  it('asks nothing for stages already on disk', async () => {
    answers.cast = { kind: 'loop', bytes: ATTACK, type: 'video/mp4' };
    keeper().develop(FACTS, HASH, null);
    await settled();
    asked = [];
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual([]);
    expect(loops).toHaveLength(2);
    expect(clips).toEqual(['attack', 'cast', 'attack', 'cast']);
  });

  it('asks once for the same portrait', async () => {
    const one = keeper();
    one.develop(FACTS, HASH, null);
    one.develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film', 'idle', 'attack', 'cast']);
  });

  it('shows nothing for a portrait no longer wanted while it was asked for', async () => {
    let answer = (): void => undefined;
    held = new Promise((resolve) => (answer = resolve));
    const one = keeper();
    one.develop(FACTS, HASH, null);
    // The positive control: the film still was asked for before the stop.
    await vi.waitFor(() => expect(asked).toEqual(['film']));
    one.stop();
    answer();
    await settled();
    expect(films).toEqual([]);
    expect(asked).toEqual(['film']);
  });

  it('asks for no loop when the film still is refused, and records why', async () => {
    answers.film = { kind: 'refused', reason: 'living portraits are not available right now' };
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film']);
    expect(films).toEqual([]);
    expect(recorded).toContain(
      `film still ${HASH} not drawn: living portraits are not available right now`
    );
  });

  it('asks again for the same portrait after the server was not reached', async () => {
    answers.idle = { kind: 'unreachable', reason: 'no answer' };
    const one = keeper();
    one.develop(FACTS, HASH, null);
    await settled();
    answers.idle = { kind: 'loop', bytes: LOOP, type: 'video/mp4' };
    one.develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film', 'idle', 'idle', 'attack', 'cast']);
    expect(loops).toHaveLength(1);
  });

  it('asks nothing while portraits are off, but shows what is kept', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    enabled = false;
    asked = [];
    films = [];
    keeper().develop(FACTS, `${HASH.slice(0, 31)}0`, null);
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual([]);
    expect(films).toHaveLength(1);
  });

  it('stands in the closest film and loop kept for the same race, class and gender', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    const kept = await standIn(MITRE, OTHER);
    expect(kept?.film.bytes).toEqual(FILM);
    expect(kept?.loop?.bytes).toEqual(LOOP);
    expect(
      recorded.some((line) => line.startsWith(`living portrait ${OTHER}: ${HASH} stands in,`))
    ).toBe(true);
    expect(await standIn({ ...MITRE, class: 'Priest' } as PortraitFacts, OTHER)).toBeNull();
    expect(await standIn({ ...MITRE, gender: 'male' } as PortraitFacts, OTHER)).toBeNull();
  });

  it('stands in the film sharing the most gear', async () => {
    const far = { ...FACTS, gear: [{ slot: 'Head', item: 'holy miter' }] } as PortraitFacts;
    answers.film = { kind: 'picture', bytes: new Uint8Array([1]), type: 'image/webp' };
    keeper().develop(far, OTHER, null);
    await settled();
    answers.film = { kind: 'picture', bytes: FILM, type: 'image/webp' };
    keeper().develop(FACTS, HASH, null);
    await settled();
    const mitreHash = `${HASH.slice(0, 31)}2`;
    expect((await standIn(MITRE, mitreHash))?.film.bytes).toEqual(FILM);
  });

  it('drops the facts of a film no longer kept', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    // The positive control: the film's facts were noted.
    expect(fs.existsSync(path.join(dir, 'film-facts', `${HASH}.json`))).toBe(true);
    fs.rmSync(path.join(dir, 'films', `${HASH}.webp`));
    // Past the minute a fresh note is left for.
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(path.join(dir, 'film-facts', `${HASH}.json`), old, old);
    expect(await standIn(MITRE, OTHER)).toBeNull();
    expect(fs.existsSync(path.join(dir, 'film-facts', `${HASH}.json`))).toBe(false);
  });

  it('holds the new film still until its loop while a stand-in plays', async () => {
    keeper().develop(MITRE, OTHER, null, true);
    await settled();
    expect(events).toEqual([
      'ask film',
      'ask idle',
      'film',
      'loop',
      'ask attack',
      'attack',
      'ask cast'
    ]);
  });

  it('shows the film still at once with nothing playing', async () => {
    keeper().develop(MITRE, OTHER, null);
    await settled();
    expect(events).toEqual([
      'ask film',
      'film',
      'ask idle',
      'loop',
      'ask attack',
      'attack',
      'ask cast'
    ]);
  });

  it('shows the new film still alone when its loop is refused while a stand-in plays', async () => {
    answers.idle = { kind: 'refused', reason: 'the queue is full' };
    keeper().develop(MITRE, OTHER, null, true);
    await settled();
    expect(events).toEqual(['ask film', 'ask idle', 'film']);
  });

  it('stands in one with its loop over an equally close one without', async () => {
    const twin = `${HASH.slice(0, 31)}3`;
    keeper().develop(FACTS, HASH, null);
    await settled();
    // The one without its loop is the newer, so the loop alone puts the other first.
    answers.idle = { kind: 'refused', reason: 'the queue is full' };
    keeper().develop(FACTS, twin, null);
    await settled();
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(dir, 'film-facts', `${twin}.json`), later, later);
    // The positive control: only one of the two has its loop.
    expect(fs.existsSync(path.join(dir, 'loops', `${twin}.mp4`))).toBe(false);
    expect((await standIn(MITRE, OTHER))?.loop?.bytes).toEqual(LOOP);
  });

  it('plays the loop alone for a class that casts nothing, and asks no clip without a loop', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(clips).toEqual(['attack']);
    expect(recorded).toContain(`cast clip ${HASH} not drawn: ${NO_SPELLS}`);
    expect(fs.existsSync(path.join(dir, 'attacks', `${HASH}.mp4`))).toBe(true);
    asked = [];
    answers.idle = { kind: 'refused', reason: 'the queue is full' };
    keeper().develop(MITRE, OTHER, null);
    await settled();
    expect(asked).toEqual(['film', 'idle']);
  });

  it('asks for no cast clip when the attack clip was not reached', async () => {
    answers.attack = { kind: 'unreachable', reason: 'no answer' };
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film', 'idle', 'attack']);
  });

  it("stands in a kept film's clips with it", async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    const kept = await standIn(MITRE, OTHER);
    expect(kept?.clips.attack?.bytes).toEqual(ATTACK);
    expect(kept?.clips.cast).toBeNull();
  });
});
