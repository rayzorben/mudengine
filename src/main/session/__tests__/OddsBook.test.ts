import { describe, expect, it, vi } from 'vitest';

import { OddsBook, type OddsBookParts, type OddsWorld } from '../OddsBook';
import { SlicedSimulator } from '../slicedSimulator';
import type { FightCharacter } from '../FightSetup';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { MobEntity } from '../../../shared/entities';
import type { WorldRoom } from '../../../shared/world';

/*
 * The odds book (todo 03): every monster and lair run in the background, one
 * fight a slice, started again when the character moves, what a reader asks
 * for first. The fight itself is `simulateFight`'s and tested there.
 */

const ogre = {
  name: 'ogre',
  source: 'mdb',
  hp: 30,
  profiles: [
    {
      attacks: [{ kind: 'melee' as const, chance: 1, accuracy: 50, min: 1, max: 2, energy: 1000 }],
      casts: []
    }
  ]
} as unknown as MobEntity;

/** A name the realm has no row for, as `WorldGraph.buildMobEntity` answers it: the wire's alone, health unknown. */
const wireOnly = (name: string): MobEntity => ({
  name,
  rawName: name,
  source: 'wire',
  charmed: false,
  disposition: null,
  uncertain: false,
  costly: 'never'
});

const lairRoom = {
  map: 1,
  room: 2,
  name: 'Den',
  exits: [],
  lair: '(Max 2): 7,'
} as unknown as WorldRoom;

function inGame(level: number): CharacterState {
  return {
    ...EMPTY_CHARACTER,
    phase: 'in-game',
    vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana: 0, manaMax: 0 },
    progress: { ...EMPTY_CHARACTER.progress, level }
  };
}

const CHARACTER: FightCharacter = {
  hp: 100,
  hpMax: 100,
  mana: 0,
  manaMax: 0,
  player: { armourClass: 10, damageResist: 0, magicRes: 50 },
  sheet: {
    level: 10,
    agility: 60,
    intellect: 50,
    charm: 55,
    willpower: 50,
    health: 60,
    strength: 55,
    spellcasting: 40,
    combatLevel: 4,
    mageryLevel: null,
    encumbrancePercent: 20
  },
  weapon: { min: 5, max: 12, speed: 20, strength: 30 },
  family: 'greatermud',
  weights: {
    held: 1,
    confused: 1,
    blinded: 1,
    slowed: 1,
    afraid: 1,
    summon: 1,
    teleported: 1,
    roomWide: 1,
    lastingTicks: 20,
    unitFloor: 10,
    deathOverRounds: 5
  },
  heal: null,
  regenPerRound: 0,
  recasts: [],
  retreat: null,
  levels: { safeAbove: 0.6, riskyAbove: 0.25 },
  trials: 20,
  roundCap: 50,
  horizons: [1, 3]
};

function book(
  character: OddsBookParts['setup']['character'] = () => CHARACTER,
  settingsKey: OddsBookParts['setup']['settingsKey'] = () => 'settings'
): {
  odds: OddsBook;
  tracker: { current: CharacterState };
  ran: () => void;
} {
  const tracker = { current: inGame(10) };
  const world: OddsWorld = {
    mobNames: () => ['ogre'],
    buildMobEntity: (name: string) => (name === 'ogre' ? ogre : wireOnly(name)),
    mobAsPrinted: (name: string) => (name === 'ogre' ? { name: 'ogre' } : undefined),
    everyRoom: function* () {
      yield lairRoom;
    },
    lairEntities: () => [ogre]
  } as unknown as OddsWorld;
  const parts: OddsBookParts = {
    tracker,
    world,
    errands: { fitness: (state) => `level ${state.progress.level}`, realmSpeed: 1 },
    setup: {
      character,
      readable: (state) => state.vitals.hpMax !== null && state.vitals.hpMax > 0,
      foes: (_state, _character, met) => ({
        foes: met.map(({ name, subject }) => ({ name, subject })),
        casting: met.map(() => null)
      }),
      settingsKey
    },
    simulator: new SlicedSimulator()
  };
  const ran = vi.fn();
  return { odds: new OddsBook(parts, { ran }), tracker, ran };
}

describe('the odds book', () => {
  it('waits for the character, says pending until a fight is run, then the run', async () => {
    const { odds, tracker } = book();
    expect(odds.mob('ogre')).toEqual({ kind: 'unread' });
    odds.refresh(tracker.current);
    expect(odds.mob('ogre')).toEqual({ kind: 'pending' });
    await vi.waitFor(() => expect(odds.mob('ogre').kind).toBe('run'));
    await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    odds.dispose();
  });

  it('peeks at a monster’s fight without asking for it, which the book still owes', async () => {
    const { odds, tracker, ran } = book();
    expect(odds.mobKnown('ogre')).toEqual({ kind: 'unread' });
    odds.refresh(tracker.current);
    expect(odds.mobKnown('ogre')).toEqual({ kind: 'pending' });
    await vi.waitFor(() => expect(odds.mobKnown('ogre').kind).toBe('run'));
    // Run in its turn, so nobody is told.
    expect(ran).not.toHaveBeenCalled();
    odds.dispose();
  });

  it('tells the reader a monster it asked for has been run', async () => {
    const { odds, tracker, ran } = book();
    odds.refresh(tracker.current);
    odds.mob('ogre');
    await vi.waitFor(() => expect(ran).toHaveBeenCalled());
    odds.dispose();
  });

  it('starts again when the character moves, and not when it does not', async () => {
    const { odds, tracker } = book();
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(odds.mob('ogre').kind).toBe('run'));
    odds.refresh(tracker.current);
    expect(odds.mob('ogre').kind).toBe('run');
    tracker.current = inGame(11);
    odds.refresh(tracker.current);
    expect(odds.mob('ogre')).toEqual({ kind: 'pending' });
    odds.dispose();
  });

  /* Todo 10, 2026-10-05: a blessing lapsing and cast again restarted every lair and monster, twice. */
  it('picks up the book it had when the figures move back, and forgets one past the kept few', async () => {
    const { odds, tracker } = book();
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    const first = odds.lair(lairRoom);
    for (const level of [11, 12, 13]) {
      tracker.current = inGame(level);
      odds.refresh(tracker.current);
      expect(odds.mob('ogre')).toEqual({ kind: 'pending' });
    }
    tracker.current = inGame(10);
    odds.refresh(tracker.current);
    // The same run, not one run again.
    expect(odds.lair(lairRoom)).toBe(first);
    // Four sets of figures away, the first is gone.
    for (const level of [11, 12, 13, 14]) {
      tracker.current = inGame(level);
      odds.refresh(tracker.current);
    }
    tracker.current = inGame(10);
    odds.refresh(tracker.current);
    expect(odds.lair(lairRoom)).toEqual({ kind: 'pending' });
    odds.dispose();
  });

  /* What a route's run pricer keeps its reads by (`Errands.runnerNow`, 2026-12-14). */
  it('numbers each book it opens, and counts the fights the open one holds', async () => {
    const { odds, tracker } = book();
    expect(odds.opened).toBe(0);
    expect(odds.fightsRun).toBe(0);
    odds.refresh(tracker.current);
    const first = odds.opened;
    expect(first).toBeGreaterThan(0);
    // The ogre alone and its lair: a fight in is counted, and the book is the same book.
    await vi.waitFor(() => expect(odds.fightsRun).toBe(2));
    expect(odds.opened).toBe(first);
    // Other figures are another book, and going back takes up the first with its fights.
    tracker.current = inGame(11);
    odds.refresh(tracker.current);
    expect(odds.opened).not.toBe(first);
    expect(odds.fightsRun).toBe(0);
    tracker.current = inGame(10);
    odds.refresh(tracker.current);
    expect(odds.opened).toBe(first);
    expect(odds.fightsRun).toBe(2);
    // Opened afresh for the same figures after a reset, it is another: its fights are run again.
    odds.reset();
    expect(odds.opened).toBe(0);
    odds.refresh(tracker.current);
    expect(odds.opened).not.toBe(first);
    expect(odds.opened).toBeGreaterThan(0);
    expect(odds.fightsRun).toBe(0);
    odds.dispose();
  });

  it('answers a room with no lair as not run, and a monster the realm lacks likewise', async () => {
    const { odds, tracker } = book();
    odds.refresh(tracker.current);
    expect(odds.lair({ ...lairRoom, lair: undefined } as WorldRoom)).toEqual({ kind: 'unrun' });
    odds.mob('stranger');
    await vi.waitFor(() => expect(odds.mob('stranger')).toEqual({ kind: 'unrun' }));
    odds.dispose();
  });

  it('runs nothing after it is put down', async () => {
    const { odds, tracker, ran } = book();
    // Positive control: a second book, asked the same, is told.
    const control = book();
    control.odds.refresh(control.tracker.current);
    control.odds.mob('ogre');
    odds.refresh(tracker.current);
    odds.mob('ogre');
    odds.dispose();
    await vi.waitFor(() => expect(control.ran).toHaveBeenCalled());
    expect(ran).not.toHaveBeenCalled();
    expect(odds.mob('ogre')).toEqual({ kind: 'unread' });
    control.odds.dispose();
  });

  /* 2026-10-02: a planner waiting on the simulator read the whole survey every 5 s for this. */
  it('counts the lairs it has still to run', async () => {
    const { odds, tracker } = book();
    expect(odds.lairsLeft).toBe(0);
    odds.refresh(tracker.current);
    expect(odds.lairsLeft).toBe(1);
    await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    expect(odds.lairsLeft).toBe(0);
    odds.dispose();
  });

  /* 2026-10-02: one lair's fight held main 250 to 800ms in one piece, past the slice. */
  it('carries a fight part way through its trials into the next slice', async () => {
    const { odds, tracker } = book();
    const slices = vi.spyOn(globalThis, 'setImmediate');
    // Each reading 5ms past the last, against an 8ms slice: one trial a slice.
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5));
    try {
      odds.refresh(tracker.current);
      await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    } finally {
      now.mockRestore();
    }
    expect(slices.mock.calls.length).toBeGreaterThan(CHARACTER.trials);
    slices.mockRestore();
    const run = odds.lair(lairRoom);
    expect(run.kind === 'run' && run.survival.trials).toBe(CHARACTER.trials);
    odds.dispose();
  });

  /* Caught on review: a slice that found the key moved stopped, and nothing started it again. */
  it('starts again for the character there now when it moves mid-run', async () => {
    const { odds, tracker } = book();
    odds.refresh(tracker.current);
    // Moved before the first slice, with nobody refreshing it.
    tracker.current = inGame(12);
    await vi.waitFor(() => expect(odds.mob('ogre').kind).toBe('run'));
    expect(odds.lair(lairRoom).kind).toBe('run');
    odds.dispose();
  });

  /*
   * 2026-10-05: a lair's passive monster swung from the first round. It waits
   * to be struck; one whose answer turns on a standing nobody has read swings.
   */
  it('marks the lair monsters that do not attack on sight as waiting to be struck', async () => {
    const met: Array<{ name: string; waits?: boolean }> = [];
    const passive = { ...ogre, name: 'gambler', disposition: 'passive' } as MobEntity;
    const hostile = { ...ogre, name: 'ogre', disposition: 'hostile' } as MobEntity;
    const guard = { ...ogre, name: 'guard', disposition: 'hates-evil' } as MobEntity;
    const tracker = { current: inGame(10) };
    const world = {
      mobNames: () => [],
      buildMobEntity: wireOnly,
      everyRoom: function* () {
        yield lairRoom;
      },
      lairEntities: () => [passive, hostile, guard]
    } as unknown as OddsWorld;
    const odds = new OddsBook(
      {
        tracker,
        world,
        errands: { fitness: () => 'fit', realmSpeed: 1 },
        setup: {
          character: () => CHARACTER,
          readable: () => true,
          foes: (_state, _character, foes) => {
            met.push(...foes.map(({ name, waits }) => ({ name, waits })));
            return {
              foes: foes.map(({ name, subject }) => ({ name, subject })),
              casting: foes.map(() => null)
            };
          },
          settingsKey: () => 'settings'
        },
        simulator: new SlicedSimulator()
      },
      { ran: vi.fn() }
    );
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    // The hunt's foes; the pass queued behind it sets up the same three.
    expect(met.slice(0, 3)).toEqual([
      { name: 'gambler', waits: true },
      { name: 'ogre', waits: false },
      { name: 'guard', waits: false }
    ]);
    odds.dispose();
  });

  /*
   * Todo 31: a lair run past is its own fight where some of it waits to be
   * struck, set up as a pass; where none waits it is the hunt's, run once.
   */
  it('runs a lair past as a pass where some of it waits, and as the hunt where none does', async () => {
    const passing: Array<boolean | undefined> = [];
    const passive = { ...ogre, name: 'gambler', disposition: 'passive' } as MobEntity;
    const hostile = { ...ogre, name: 'ogre', disposition: 'hostile' } as MobEntity;
    const plainRoom = { ...lairRoom, room: 3, lair: '(Max 1): 8,' } as unknown as WorldRoom;
    const tracker = { current: inGame(10) };
    const world = {
      mobNames: () => [],
      buildMobEntity: wireOnly,
      everyRoom: function* () {
        yield lairRoom;
        yield plainRoom;
      },
      lairEntities: (room: WorldRoom) => (room === lairRoom ? [passive, hostile] : [hostile])
    } as unknown as OddsWorld;
    const sliced = new SlicedSimulator();
    const odds = new OddsBook(
      {
        tracker,
        world,
        errands: { fitness: () => 'fit', realmSpeed: 1 },
        setup: {
          character: () => CHARACTER,
          readable: () => true,
          foes: (_state, _character, met) => ({
            foes: met.map(({ name, subject }) => ({ name, subject })),
            casting: met.map(() => null)
          }),
          settingsKey: () => 'settings'
        },
        simulator: {
          run: (input, done) => {
            passing.push(input.passing);
            return sliced.run(input, done);
          }
        }
      },
      { ran: vi.fn() }
    );
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(odds.passKnown(lairRoom).kind).toBe('run'));
    expect(odds.passKnown(plainRoom)).toBe(odds.lairKnown(plainRoom));
    expect(odds.passKnown(lairRoom)).not.toBe(odds.lairKnown(lairRoom));
    // Two hunts and one pass: the plain lair's pass was never run. The pass was
    // read while pending, so it ran first.
    expect(passing).toEqual([true, undefined, undefined]);
    odds.dispose();
  });

  /* 2026-11-02, the hosted client's profiles: the rested character was rebuilt for every job, 18.8 s of 734. */
  it('builds the rested character once per book, and once more for the next', async () => {
    const built: number[] = [];
    const { odds, tracker } = book((state, at) => {
      if (at === 'rested') built.push(state.progress.level ?? -1);
      return CHARACTER;
    });
    odds.refresh(tracker.current);
    // Two jobs, the lair and the monster, both run: the count is for the whole book.
    await vi.waitFor(() => expect(odds.mob('ogre').kind).toBe('run'));
    await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    expect(built).toEqual([10]);
    tracker.current = inGame(11);
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(odds.mob('ogre').kind).toBe('run'));
    await vi.waitFor(() => expect(odds.lair(lairRoom).kind).toBe('run'));
    expect(built).toEqual([10, 11]);
    odds.dispose();
  });

  it('opens another book when the settings move and the character does not', async () => {
    let heal = 'minor';
    const { odds, tracker } = book(undefined, () => heal);
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(odds.mob('ogre').kind).toBe('run'));
    heal = 'major';
    odds.refresh(tracker.current);
    // The same state, and the key read again only once the settings say so.
    expect(odds.mob('ogre').kind).toBe('run');
    odds.configure();
    odds.refresh(tracker.current);
    expect(odds.mob('ogre')).toEqual({ kind: 'pending' });
    odds.dispose();
  });

  it('tests the health to open a book, and puts it down when the health goes unread', async () => {
    const asked = vi.fn(() => CHARACTER);
    const { odds, tracker } = book(asked);
    odds.refresh(tracker.current);
    expect(asked).not.toHaveBeenCalled();
    expect(odds.mob('ogre')).toEqual({ kind: 'pending' });
    const unread = inGame(10);
    odds.refresh({ ...unread, vitals: { ...unread.vitals, hpMax: null } });
    expect(odds.mob('ogre')).toEqual({ kind: 'unread' });
    odds.dispose();
  });

  /* An extension's trip gear fights each kit with the attack it would lay, not the one in force (2026-10-03). */
  it('runs a what-if with the attack it is handed', () => {
    const asked: Array<string | undefined> = [];
    const { odds, tracker } = book((_state, _at, attack) => {
      asked.push(attack);
      return CHARACTER;
    });
    expect(odds.mobAs('ogre', tracker.current, 'kic').kind).toBe('run');
    expect(odds.mobAs('ogre', tracker.current).kind).toBe('run');
    expect(asked).toEqual(['kic', undefined]);
    odds.dispose();
  });
});

/*
 * On the hosted client the odds were started again 79 times in 96 minutes, each
 * time from the realm's first lair, so the fights along a route were rarely in
 * when a route was read (2026-12-14).
 */
describe('the order the odds book runs its fights in', () => {
  const REALM = ['ogre', 'troll', 'wyrm', 'bat'];

  /** A book over four monsters and no lair, and the order their fights reach the simulator in. */
  function ordered(): { odds: OddsBook; tracker: { current: CharacterState }; ran: string[] } {
    const tracker = { current: inGame(10) };
    const ran: string[] = [];
    const world = {
      mobNames: () => REALM,
      buildMobEntity: (name: string) => ({ ...ogre, name }),
      mobAsPrinted: (name: string) => (REALM.includes(name) ? { name } : undefined),
      everyRoom: function* () {},
      lairEntities: () => []
    } as unknown as OddsWorld;
    const parts: OddsBookParts = {
      tracker,
      world,
      errands: { fitness: (state) => `level ${state.progress.level}`, realmSpeed: 1 },
      setup: {
        character: () => CHARACTER,
        readable: () => true,
        foes: (_state, _character, met) => ({
          foes: met.map(({ name, subject }) => ({ name, subject })),
          casting: met.map(() => null)
        }),
        settingsKey: () => 'settings'
      },
      // As the worker pool: one fight at a time, answered a turn later. No fight is run here.
      simulator: {
        run: (input, done) => {
          ran.push(input.foes[0]!.name);
          const answer = setImmediate(() => done(null));
          return () => clearImmediate(answer);
        }
      }
    };
    return { odds: new OddsBook(parts, { ran: () => undefined }), tracker, ran };
  }

  it('runs the realm in its own order where nothing was read or asked for', async () => {
    const { odds, tracker, ran } = ordered();
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(ran).toHaveLength(4));
    expect(ran).toEqual(REALM);
    odds.dispose();
  });

  it('runs what a search read pending before the rest, the last read first, behind what a reader asked for', async () => {
    const { odds, tracker, ran } = ordered();
    odds.refresh(tracker.current);
    expect(odds.mobKnown('troll')).toEqual({ kind: 'pending' });
    expect(odds.mobKnown('wyrm')).toEqual({ kind: 'pending' });
    // Read again: still one fight, in the place it took.
    expect(odds.mobKnown('troll')).toEqual({ kind: 'pending' });
    expect(odds.mob('bat')).toEqual({ kind: 'pending' });
    await vi.waitFor(() => expect(ran).toHaveLength(4));
    expect(ran).toEqual(['bat', 'wyrm', 'troll', 'ogre']);
    odds.dispose();
  });

  it('runs what was read under one book first in the next', async () => {
    const { odds, tracker, ran } = ordered();
    odds.refresh(tracker.current);
    odds.mobKnown('wyrm');
    await vi.waitFor(() => expect(ran).toHaveLength(4));
    // Positive control: the first book ran the read fight first.
    expect(ran[0]).toBe('wyrm');
    ran.length = 0;
    tracker.current = inGame(11);
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(ran).toHaveLength(4));
    expect(ran).toEqual(['wyrm', 'ogre', 'troll', 'bat']);
    // And a reset forgets it with the books.
    ran.length = 0;
    odds.reset();
    odds.refresh(tracker.current);
    await vi.waitFor(() => expect(ran).toHaveLength(4));
    expect(ran).toEqual(REALM);
    odds.dispose();
  });

  /* A blessing lapses and is cast again: the book put down is taken up with what was read meanwhile. */
  it('runs what was read while a book was put down first when it is taken up', async () => {
    const { odds, tracker, ran } = ordered();
    const blessed = tracker.current;
    odds.refresh(blessed);
    tracker.current = inGame(11);
    odds.refresh(tracker.current);
    expect(odds.mobKnown('wyrm')).toEqual({ kind: 'pending' });
    tracker.current = blessed;
    odds.refresh(blessed);
    // No fight was handed over in between, so these four are the first book's.
    await vi.waitFor(() => expect(ran).toHaveLength(4));
    expect(ran).toEqual(['wyrm', 'ogre', 'troll', 'bat']);
    odds.dispose();
  });
});

describe('the prediction stamped on a fight at its opening (todo 26)', () => {
  it('gives the terms and the round for a realm monster, asking for its fight', async () => {
    const { odds, tracker } = book();
    odds.refresh(tracker.current);
    const predicted = odds.predict('ogre', tracker.current);
    // One 1,000-energy melee slot: one swing a round.
    expect(predicted).toMatchObject({ row: 'ogre', odds: { kind: 'pending' } });
    expect(predicted?.terms?.swings).toBe(1);
    expect(predicted?.roundMs).toBeGreaterThan(0);
    await vi.waitFor(() => expect(odds.predict('ogre', tracker.current)?.odds.kind).toBe('run'));
    odds.dispose();
  });

  it('names no row and weighs nothing for a monster only the wire has seen', () => {
    const { odds, tracker } = book();
    odds.refresh(tracker.current);
    expect(odds.predict('glowing wisp', tracker.current)).toMatchObject({
      row: null,
      terms: null,
      odds: { kind: 'unrun' }
    });
    odds.dispose();
  });

  it('predicts nothing without a character to predict against', () => {
    const { odds, tracker } = book(() => null);
    expect(odds.predict('ogre', tracker.current)).toBeNull();
    odds.dispose();
  });
});
