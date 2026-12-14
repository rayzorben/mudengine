import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { StandIn } from '../filmFacts';
import type { LivingShown } from '../LivingKeeper';
import { PortraitKeeper } from '../PortraitKeeper';
import { lastPortraitAt, PictureCache } from '../pictureCache';
import { askerOf, factsHash, portraitFactsOf } from '../portraitFacts';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type {
  PortraitAsker,
  PortraitChange,
  PortraitFacts,
  PortraitResult
} from '../../../shared/portrait';

const PICTURE = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9]);

/** Probe on orohost as `st`, `i` and the look read him (todo 20261019-0931-01). */
const PROBE: CharacterState = {
  ...structuredClone(EMPTY_CHARACTER),
  phase: 'in-game',
  name: 'Probe',
  race: 'Gnome',
  className: 'Priest',
  appearance: { gender: 'male', hair: { none: true }, eyes: 'black' },
  progress: {
    ...EMPTY_CHARACTER.progress,
    health: 60,
    strength: 62,
    agility: 55,
    charm: 34,
    intellect: 51,
    willpower: 74
  },
  inventory: {
    ...EMPTY_CHARACTER.inventory,
    listedAt: 1,
    items: [
      { name: 'quarterstaff', slot: 'Weapon Hand', equipped: true, charges: null, source: 'wire' },
      { name: 'torch', slot: 'Readied', equipped: true, charges: 40, source: 'wire' },
      { name: 'padded helm', slot: null, equipped: false, charges: null, source: 'wire' },
      {
        name: 'silver ring',
        slot: 'Finger',
        slotSource: 'realm',
        equipped: true,
        charges: null,
        source: 'wire'
      }
    ]
  }
} as CharacterState;

describe('what a portrait request says', () => {
  it('names the race, class, bands, looks and printed slots, and nothing else', () => {
    expect(portraitFactsOf(PROBE)).toEqual({
      race: 'Gnome',
      class: 'Priest',
      gender: 'male',
      hair: 'no',
      eyes: 'black',
      health: 'stout',
      strength: 'well built',
      agility: 'cautiously',
      charm: 'hostile and rather unappealing',
      intellect: 'intelligent',
      willpower: 'has a worldly air',
      stats: { health: 60, strength: 62, agility: 55, charm: 34, intellect: 51, willpower: 74 },
      gear: [{ slot: 'Weapon Hand', item: 'quarterstaff' }]
    });
  });

  it('sends the realm’s slot name for a two-handed weapon, which the gateway knows', () => {
    const facts = portraitFactsOf({
      ...PROBE,
      inventory: {
        ...PROBE.inventory,
        items: [
          {
            name: 'ebony greataxe',
            slot: 'Two handed',
            equipped: true,
            charges: null,
            source: 'wire'
          }
        ]
      }
    } as CharacterState);
    expect(facts?.gear).toEqual([{ slot: 'Weapon Hand', item: 'ebony greataxe' }]);
  });

  it('names the character beside the facts, never in them', () => {
    expect(askerOf({ ...PROBE, realm: 'greatermud' })).toEqual({
      name: 'Probe',
      realm: 'greatermud'
    });
    expect(askerOf({ ...PROBE, realm: null })).toEqual({ name: 'Probe', realm: null });
    expect(askerOf({ ...PROBE, name: null })).toBeNull();
    expect(askerOf({ ...PROBE, name: 'Probe2' })).toBeNull();
    expect(JSON.stringify(portraitFactsOf(PROBE))).not.toContain('Probe');
  });

  it('leaves out what the look did not say', () => {
    const facts = portraitFactsOf({
      ...PROBE,
      appearance: { gender: null, hair: null, eyes: null }
    });
    expect(facts).not.toHaveProperty('gender');
    expect(facts).not.toHaveProperty('hair');
    expect(facts).not.toHaveProperty('eyes');
  });

  it('is not complete before the look, the inventory or every stat', () => {
    expect(portraitFactsOf({ ...PROBE, appearance: null })).toBeNull();
    expect(
      portraitFactsOf({ ...PROBE, inventory: { ...PROBE.inventory, listedAt: null } })
    ).toBeNull();
    expect(portraitFactsOf({ ...PROBE, progress: { ...PROBE.progress, charm: null } })).toBeNull();
  });

  it('names a trained stat point as new facts, though its phrase is unchanged', () => {
    const a = portraitFactsOf(PROBE)!;
    const b = portraitFactsOf({ ...PROBE, progress: { ...PROBE.progress, strength: 63 } })!;
    expect(b.strength).toBe(a.strength);
    expect(factsHash(b)).not.toBe(factsHash(a));
  });

  it('names one set of facts one way, whatever order the gear came in', () => {
    const a = portraitFactsOf(PROBE)!;
    const b: PortraitFacts = { ...a, gear: [...a.gear].reverse() };
    expect(factsHash(a)).toBe(factsHash({ ...b, gear: [...b.gear].reverse() }));
    expect(factsHash(a)).not.toBe(factsHash({ ...a, eyes: 'hazel' }));
  });
});

describe('when a portrait is asked for', () => {
  let dir: string;
  let asked: PortraitFacts[];
  /** Who each ask, and each portrait handed on to become living, was named as. */
  let askers: (PortraitAsker | null)[];
  let published: PortraitChange[];
  let said: string[];
  /** The activity log's lines. */
  let recorded: string[];
  let enabled: boolean;
  let answer: PortraitResult;
  /** The hour between new drawings, none unless a test is about it. */
  let everyMs: number;

  /** Every keeper a test made, so its folder goes only once their writes have landed. */
  let made: PortraitKeeper[];
  /** What the last keeper made handed its living portrait: each develop's hash, and `stop`. */
  let living: string[];
  /** Where that living portrait shows its stages. */
  let shown: LivingShown;
  /** What the living portrait offers to stand in for a drawn one. */
  let standIn: StandIn | null;
  /** Each develop's `playing`. */
  let playing: (boolean | undefined)[];

  /** Each keeper writes into its own test's lists. */
  const keeper = () => {
    const [ownAsked, ownPublished, ownSaid, ownRecorded] = [asked, published, said, recorded];
    const one = new PortraitKeeper({
      source: {
        portraitOf: async (facts, _cancelled, asker) => {
          ownAsked.push(facts);
          askers.push(asker);
          return answer;
        }
      },
      cache: new PictureCache(path.join(dir, 'portraits'), () => 10),
      last: lastPortraitAt(path.join(dir, 'portrait', 'probe.json')),
      enabled: () => enabled,
      everyMs: () => everyMs,
      publish: (view) => ownPublished.push(view),
      say: (message) => ownSaid.push(message),
      record: (text) => ownRecorded.push(text),
      standIn: async () => standIn,
      living: (into) => {
        shown = into;
        const ownLiving = living;
        return {
          develop: (_facts, hash, asker, isPlaying) => {
            ownLiving.push(hash);
            askers.push(asker);
            playing.push(isPlaying);
          },
          stop: () => void ownLiving.push('stop')
        };
      }
    });
    made.push(one);
    return one;
  };
  /**
   * Polls `done` and fails the test after four seconds, inside vitest's default five. One second
   * was too short for the disk under the full suite's load.
   */
  const until = async (done: () => boolean): Promise<void> => {
    const deadline = Date.now() + 4000;
    while (!done()) {
      if (Date.now() > deadline) throw new Error('waited four seconds for the keeper');
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  const drawn = (one: PortraitKeeper) => () => one.current().status.kind === 'drawn';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portrait-'));
    asked = [];
    askers = [];
    published = [];
    said = [];
    recorded = [];
    enabled = true;
    answer = { kind: 'picture', bytes: PICTURE, type: 'image/webp' };
    everyMs = 0;
    made = [];
    living = [];
    standIn = null;
    playing = [];
  });
  // A draw writes the last portrait after it shows; removing the folder before that
  // write landed failed with ENOTEMPTY (CI, 2026-11-03).
  afterEach(async () => {
    await Promise.all(made.map((one) => one.settled()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('asks once when the facts first complete, and not for the HP', async () => {
    const one = keeper();
    one.observe({ ...PROBE, appearance: null });
    expect(one.current().status).toEqual({ kind: 'incomplete' });
    one.observe(PROBE);
    one.observe({ ...PROBE, vitals: { ...PROBE.vitals, hp: 12 } });
    await until(drawn(one));
    expect(asked).toHaveLength(1);
    expect(one.current().picture).toMatch(/^data:image\/webp;base64,/);
    one.dispose();
  });

  it('names the character to the server and to its living portrait', async () => {
    const one = keeper();
    one.observe({ ...PROBE, realm: 'paradigm' });
    await until(() => living.length === 1);
    expect(askers).toEqual([
      { name: 'Probe', realm: 'paradigm' },
      { name: 'Probe', realm: 'paradigm' }
    ]);
    one.dispose();
  });

  it('hands each portrait shown on to become a living one', async () => {
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    const hash = factsHash(portraitFactsOf(PROBE)!);
    expect(living).toEqual([hash]);
    const changed = { ...PROBE, appearance: { ...PROBE.appearance!, eyes: 'crimson' as const } };
    one.observe(changed);
    await until(() => living.length === 2);
    expect(living).toEqual([hash, factsHash(portraitFactsOf(changed)!)]);
    one.dispose();
  });

  it('keeps the shown portrait becoming a living one while new facts are held', async () => {
    everyMs = 3_600_000;
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    one.observe({ ...PROBE, appearance: { ...PROBE.appearance!, eyes: 'crimson' } });
    // The positive control: the new facts were seen and held.
    await until(() => one.current().status.kind === 'held');
    expect(living).toEqual([factsHash(portraitFactsOf(PROBE)!)]);
    one.dispose();
  });

  it("puts the film still in the picture's place, then pushes the loop alone", async () => {
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    const film = new Uint8Array([0x52, 0x49, 0x46, 0x46, 7]);
    shown.film({ bytes: film, type: 'image/webp' });
    expect(one.current().picture).toBe(
      `data:image/webp;base64,${Buffer.from(film).toString('base64')}`
    );
    expect(one.picture()?.bytes).toEqual(film);
    const pushes = published.length;
    shown.loop({ bytes: new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]), type: 'video/mp4' });
    expect(one.current().loop).toMatch(/^data:video\/mp4;base64,/);
    expect(published.slice(pushes)).toEqual([
      { status: { kind: 'drawn' }, loop: one.current().loop }
    ]);
    one.dispose();
  });

  it('shows the closest living portrait in place of the drawn one, its loop playing', async () => {
    const film = new Uint8Array([0x52, 0x49, 0x46, 0x46, 7]);
    const loop = new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]);
    standIn = {
      film: { bytes: film, type: 'image/webp' },
      loop: { bytes: loop, type: 'video/mp4' },
      clips: { attack: { bytes: loop, type: 'video/mp4' }, cast: null }
    };
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    expect(one.current().picture).toBe(
      `data:image/webp;base64,${Buffer.from(film).toString('base64')}`
    );
    expect(one.current().loop).toBe(
      `data:video/mp4;base64,${Buffer.from(loop).toString('base64')}`
    );
    expect(playing).toEqual([true]);
    expect(one.current().attack).toBe(one.current().loop);
    expect(one.current().cast).toBeNull();
    // A save is of the drawn portrait, not the stand-in.
    expect(one.picture()?.bytes).toEqual(PICTURE);
    // The same film shown again keeps its loop; its own film still drops it.
    shown.film({ bytes: film, type: 'image/webp' });
    expect(one.current().loop).not.toBeNull();
    shown.film({ bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 8]), type: 'image/webp' });
    expect(one.current().loop).toBeNull();
    expect(one.current().attack).toBeNull();
    one.dispose();
  });

  /* Todo 20261212-0111-01. */
  it("tells the character's own action only while its clip is shown", async () => {
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    const pushes = published.length;
    one.acted('attack');
    expect(published.length).toBe(pushes);
    const clip = new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70, 2]);
    shown.clip('attack', { bytes: clip, type: 'video/mp4' });
    expect(published.at(-1)).toEqual({ status: { kind: 'drawn' }, attack: one.current().attack });
    one.acted('cast');
    one.acted('attack');
    one.acted('attack');
    expect(published.slice(-2)).toEqual([
      { status: { kind: 'drawn' }, action: { kind: 'attack', n: 1 } },
      { status: { kind: 'drawn' }, action: { kind: 'attack', n: 2 } }
    ]);
    one.dispose();
  });

  it('shows the drawn portrait when nothing stands in', async () => {
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    expect(one.current().picture).toBe(
      `data:image/webp;base64,${Buffer.from(PICTURE).toString('base64')}`
    );
    expect(playing).toEqual([false]);
    one.dispose();
  });

  it('asks nothing for a panel that opens', async () => {
    const first = keeper();
    first.observe(PROBE);
    await until(drawn(first));
    await until(() => fs.existsSync(path.join(dir, 'portrait', 'probe.json')));
    // A second launch's panel, open before any state: the kept portrait, and no ask.
    const opened = keeper();
    await until(() => opened.current().picture !== null);
    expect(asked).toHaveLength(1);
  });

  it('asks nothing after a restart with the same facts', async () => {
    const first = keeper();
    first.observe(PROBE);
    await until(drawn(first));
    const again = keeper();
    again.observe(PROBE);
    await until(drawn(again));
    expect(asked).toHaveLength(1);
  });

  it('asks again when what is worn changes', async () => {
    const one = keeper();
    one.observe(PROBE);
    await until(() => asked.length === 1 && drawn(one)());
    one.observe({
      ...PROBE,
      inventory: {
        ...PROBE.inventory,
        items: PROBE.inventory.items.map((item) =>
          item.name === 'padded helm' ? { ...item, slot: 'Head', equipped: true } : item
        )
      }
    });
    await until(() => asked.length === 2);
    expect(asked[1]!.gear).toContainEqual({ slot: 'Head', item: 'padded helm' });
    await until(drawn(one));
  });

  it('says a refusal once and does not ask again for the same facts', async () => {
    answer = { kind: 'refused', reason: 'race: not a value the game offers' };
    const one = keeper();
    one.observe(PROBE);
    await until(() => one.current().status.kind === 'refused');
    one.observe({ ...PROBE, progress: { ...PROBE.progress } });
    // The positive control: a change the keeper does ask for, after the one it must not.
    one.observe({ ...PROBE, appearance: { gender: 'male', hair: { none: true }, eyes: 'hazel' } });
    await until(() => asked.length === 2);
    expect(asked[1]!.eyes).toBe('hazel');
    expect(said[0]).toBe('race: not a value the game offers');
    await until(() => said.length === 2);
  });

  it('asks again on the next entry when the server did not answer, and not before', async () => {
    answer = { kind: 'unreachable', reason: 'the art server did not answer' };
    const one = keeper();
    one.observe(PROBE);
    await until(() => one.current().status.kind === 'unreachable');
    answer = { kind: 'picture', bytes: PICTURE, type: 'image/webp' };
    one.observe({ ...PROBE, progress: { ...PROBE.progress } });
    one.observe({ ...PROBE, phase: 'authenticating' });
    one.observe(PROBE);
    await until(drawn(one));
    expect(asked).toHaveLength(2);
  });

  it('pushes the picture once, and a status alone after', async () => {
    const one = keeper();
    one.observe(PROBE);
    await until(drawn(one));
    const pictures = published.filter((change) => change.picture !== undefined);
    expect(pictures).toHaveLength(1);
  });

  it('asks nothing while portraits are off', async () => {
    enabled = false;
    const one = keeper();
    one.observe(PROBE);
    // Nothing is decided before the character's record is read.
    await until(() => one.current().status.kind === 'off');
    enabled = true;
    one.observe({ ...PROBE });
    one.observe({ ...PROBE, progress: { ...PROBE.progress } });
    await until(drawn(one));
    expect(asked).toHaveLength(1);
  });

  const helmed: CharacterState = {
    ...PROBE,
    inventory: {
      ...PROBE.inventory,
      items: PROBE.inventory.items.map((item) =>
        item.name === 'padded helm' ? { ...item, slot: 'Head', equipped: true } : item
      )
    }
  };

  it('holds new facts inside the hour and asks for the newest when it ends', async () => {
    everyMs = 300;
    const one = keeper();
    one.observe(PROBE);
    await until(() => asked.length === 1 && drawn(one)());
    one.observe(helmed);
    await until(() => one.current().status.kind === 'held');
    expect(asked).toHaveLength(1);
    await until(() => asked.length === 2);
    expect(asked[1]!.gear).toContainEqual({ slot: 'Head', item: 'padded helm' });
    await until(drawn(one));
    one.dispose();
  });

  it('shows facts already drawn at once inside the hour', async () => {
    everyMs = 3_600_000;
    const one = keeper();
    one.observe(helmed);
    await until(() => asked.length === 1 && drawn(one)());
    one.observe(PROBE);
    await until(() => one.current().status.kind === 'held');
    one.observe(helmed);
    await until(drawn(one));
    expect(asked).toHaveLength(1);
    one.dispose();
  });

  it('holds the same facts once, and records the hold once', async () => {
    everyMs = 3_600_000;
    const one = keeper();
    one.observe(PROBE);
    await until(() => asked.length === 1 && drawn(one)());
    one.observe(helmed);
    await until(() => one.current().status.kind === 'held');
    // Quiet disk is the trigger: an ask that went round again would keep it busy.
    await one.settled();
    expect(recorded.filter((line) => line.includes('held until'))).toHaveLength(1);
    expect(asked).toHaveLength(1);
    one.dispose();
  });

  it('keeps the hour across a restart', async () => {
    everyMs = 3_600_000;
    const first = keeper();
    first.observe(PROBE);
    await until(() => asked.length === 1 && drawn(first)());
    await first.settled();
    first.dispose();
    const again = keeper();
    again.observe(helmed);
    await until(() => again.current().status.kind === 'held');
    expect(asked).toHaveLength(1);
    again.dispose();
  });

  it('starts no hour on an ask the server did not answer', async () => {
    everyMs = 3_600_000;
    answer = { kind: 'unreachable', reason: 'the art server did not answer' };
    const one = keeper();
    one.observe(PROBE);
    await until(() => one.current().status.kind === 'unreachable');
    answer = { kind: 'picture', bytes: PICTURE, type: 'image/webp' };
    one.observe(helmed);
    await until(() => asked.length === 2 && drawn(one)());
    one.dispose();
  });
});
