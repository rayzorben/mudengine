/* Todo 20261209-1200-01: a drawn portrait becomes a film still, then an idle loop. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LivingKeeper } from '../LivingKeeper';
import { LoopCache, PictureCache, type Loop, type Picture } from '../pictureCache';
import type { LivingResult, LivingStage, PortraitFacts } from '../../../shared/portrait';

const FACTS = {
  race: 'Nekojin',
  class: 'Ninja',
  gender: 'androgynous',
  gear: []
} as unknown as PortraitFacts;
const HASH = '0123456789abcdef0123456789abcdef';
const FILM = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1]);
const LOOP = new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]);

describe('a living portrait', () => {
  let dir: string;
  let asked: LivingStage[];
  /** The name each stage was asked under. */
  let askers: (string | null)[];
  let answers: Record<LivingStage, LivingResult>;
  let films: Picture[];
  let loops: Loop[];
  let recorded: string[];
  let work: Promise<void>[];
  let enabled: boolean;
  /** Each answer waits on it: a test that stops mid-ask holds it. */
  let held: Promise<void>;

  const keeper = () =>
    new LivingKeeper(
      {
        source: {
          livingOf: async (_facts, stage, _gone, asker) => {
            asked.push(stage);
            askers.push(asker?.name ?? null);
            await held;
            return answers[stage];
          }
        },
        films: new PictureCache(path.join(dir, 'films'), () => 10),
        loops: new LoopCache(path.join(dir, 'loops'), () => 10),
        enabled: () => enabled,
        record: (text) => recorded.push(text),
        track: (one) => work.push(one)
      },
      { film: (picture) => films.push(picture), loop: (loop) => loops.push(loop) }
    );
  const settled = () => Promise.all(work);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'living-'));
    asked = [];
    askers = [];
    answers = {
      film: { kind: 'picture', bytes: FILM, type: 'image/webp' },
      idle: { kind: 'loop', bytes: LOOP, type: 'video/mp4' }
    };
    films = [];
    loops = [];
    recorded = [];
    work = [];
    enabled = true;
    held = Promise.resolve();
  });
  afterEach(async () => {
    await settled();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('shows the film still, then the loop, and keeps both', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film', 'idle']);
    expect(films.map((one) => one.bytes)).toEqual([FILM]);
    expect(loops.map((one) => one.bytes)).toEqual([LOOP]);
    expect(fs.existsSync(path.join(dir, 'films', `${HASH}.webp`))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'loops', `${HASH}.mp4`))).toBe(true);
  });

  it('asks both stages under the name it was handed', async () => {
    keeper().develop(FACTS, HASH, { name: 'Probe', realm: 'greatermud' });
    await settled();
    expect(askers).toEqual(['Probe', 'Probe']);
  });

  it('asks nothing for stages already on disk', async () => {
    keeper().develop(FACTS, HASH, null);
    await settled();
    asked = [];
    keeper().develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual([]);
    expect(loops).toHaveLength(2);
  });

  it('asks once for the same portrait', async () => {
    const one = keeper();
    one.develop(FACTS, HASH, null);
    one.develop(FACTS, HASH, null);
    await settled();
    expect(asked).toEqual(['film', 'idle']);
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
    expect(asked).toEqual(['film', 'idle', 'idle']);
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
});
