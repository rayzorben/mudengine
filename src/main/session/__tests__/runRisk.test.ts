import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type Adventurer, type CharacterState } from '../../../shared/character';
import type { Alignment } from '../../../shared/alignment';
import type { MobEntity } from '../../../shared/entities';
import type { Odds, Survival } from '../../../shared/survival';
import { roomId, type Route, type RouteStep, type WorldRoom } from '../../../shared/world';
import type { Traveller } from '../../world/Router';
import { WorldGraph } from '../../world/WorldGraph';
import { lairRunner, runRiskOf, type RunRiskParts } from '../../world/runRisk';
import { chancesOf, withChances } from '../routeChances';

const room = (id: string, lair?: string): WorldRoom =>
  ({
    id,
    map: 17,
    room: Number(id.split('/')[1]),
    name: id,
    ...(lair ? { lair } : {})
  }) as unknown as WorldRoom;

const ROOMS = new Map<string, WorldRoom>([
  ['17/3', room('17/3')],
  ['17/4', room('17/4', 'Max 3: 1,2')],
  ['17/5', { ...room('17/5'), wanderers: [6, 10] }]
]);

const step = (from: string, to: string, extra: Partial<RouteStep> = {}): RouteStep =>
  ({
    from,
    to,
    name: to,
    direction: 'n',
    command: 'n',
    requirement: null,
    dark: false,
    ...extra
  }) as RouteStep;

const ROUTE: Route = {
  steps: [step('17/3', '17/4', { lair: true, danger: 1.3 }), step('17/4', '17/5')],
  cost: 2,
  blocked: false
} as Route;

const run = (standing: number, survives = 0.5): Odds => ({
  kind: 'run',
  survival: {
    survives,
    horizons: [{ rounds: 1, standing, won: 0, lost: { least: 0, mean: 27, most: 223 } }]
  } as unknown as Survival
});

/** A lair monster that attacks on sight and follows on this often. */
const hostile = (follows?: number): MobEntity =>
  ({
    name: 'orc',
    disposition: 'hostile',
    ...(follows === undefined ? {} : { follows })
  }) as unknown as MobEntity;

/** An empty pack, weighed: GreaterMUD's 1100 ms step. */
const WEIGHED = { ...EMPTY_CHARACTER.inventory, encumbrance: 0, encumbranceMax: 1000 };

/** A world whose one lair holds these, and whose 17/5 group may put these in it. */
const world = (lair: MobEntity[], wanderers: MobEntity[] = []): RunRiskParts['world'] => ({
  byId: (id) => ROOMS.get(id),
  lairEntities: () => lair,
  wandererEntities: (at) => (at.room === 5 ? wanderers : [])
});

const parts = (
  over: Partial<RunRiskParts> = {},
  state: Partial<CharacterState> = {}
): RunRiskParts => ({
  state: { ...EMPTY_CHARACTER, inventory: WEIGHED, ...state },
  movement: { sneak: false },
  family: 'greatermud',
  world: world([hostile(0)]),
  lairOdds: () => run(0.9),
  passOdds: () => run(0.9),
  mobOdds: () => run(0.9),
  roundSeconds: 5,
  stepMs: 1250,
  ...over
});

/** A world whose one lair holds this monster. */
const holding = (mob: MobEntity): Partial<RunRiskParts> => ({ world: world([mob]) });

/** A world whose 17/5 group may put these in it as the character walks in. */
const wandering = (...mobs: MobEntity[]): Partial<RunRiskParts> => ({
  world: world([hostile(0)], mobs)
});

const named = (name: string, mob: MobEntity = hostile(0)): MobEntity => ({ ...mob, name });

/** A Temple Street guard: it attacks an Evil character on sight and leaves the rest alone. */
const guard = (name = 'guardsman'): MobEntity =>
  ({ ...hostile(0), name, disposition: 'hates-evil' }) as unknown as MobEntity;

/** The character on the who list at this standing; null where it has not been listed. */
const standing = (alignment: Alignment | null): Partial<CharacterState> =>
  alignment === null
    ? { name: 'Rayzor' }
    : { name: 'Rayzor', online: [{ name: 'Rayzor', alignment } as Adventurer] };

describe('the risk of running a route', () => {
  it('prices a lair by the banked round a step in five seconds is caught for', () => {
    const risk = runRiskOf(ROUTE, parts());
    // 0.22 of a round, two rounds banked: 0.44 rounds of a fight that kills a tenth in one.
    expect(risk.lairs).toEqual([
      { room: '17/4', name: '17/4', rounds: expect.closeTo(0.44), death: expect.closeTo(0.044) }
    ]);
    expect(risk.death).toBeCloseTo(0.044);
  });

  it('prices a pack nobody has weighed as a full one', () => {
    const unread = parts({}, { inventory: EMPTY_CHARACTER.inventory });
    expect(runRiskOf(ROUTE, unread).lairs[0]!.rounds).toBeCloseTo(1.24);
  });

  it('counts the rooms a follower stays on, and an unread rate as following every move', () => {
    expect(runRiskOf(ROUTE, parts(holding(hostile(100)))).lairs[0]!.rounds).toBeCloseTo(1.76);
    expect(runRiskOf(ROUTE, parts(holding(hostile()))).lairs[0]!.rounds).toBeCloseTo(1.76);
  });

  it('takes a round each tick where the round is shorter than the step', () => {
    expect(runRiskOf(ROUTE, parts({ roundSeconds: 1 })).lairs[0]!.rounds).toBeCloseTo(2.1);
  });

  it('is unknown while the lair has not been run', () => {
    expect(runRiskOf(ROUTE, parts({ passOdds: () => ({ kind: 'pending' }) })).death).toBeNull();
  });

  it('reads a lair the route carries no price for by its own fight, unknown until run', () => {
    const unpriced: Route = { ...ROUTE, steps: [step('17/3', '17/4', { lair: true })] };
    expect(runRiskOf(unpriced, parts()).death).toBeCloseTo(0.044);
    expect(runRiskOf(unpriced, parts({ passOdds: () => ({ kind: 'unrun' }) })).death).toBeNull();
    expect(runRiskOf(unpriced, parts({ passOdds: () => run(1) })).death).toBe(0);
  });

  /*
   * Todo 31: Rayzor, Good, routed 41 steps round the Temple Street guards
   * (all `hates-evil`), priced off a hunt in which he strikes them and they
   * fight back. Walking past, nobody is struck.
   */
  it('runs past a lair whose monsters all wait to be struck for nothing', () => {
    const guards = { world: world([guard(), guard('templar')]) };
    const good = runRiskOf(ROUTE, parts(guards, standing('Good')));
    expect(good).toEqual({
      death: 0,
      lairs: [{ room: '17/4', name: '17/4', rounds: 0, death: 0 }]
    });
    // The same lair for a Villain, and for a character not yet listed, is priced.
    expect(runRiskOf(ROUTE, parts(guards, standing('Villain'))).death).toBeCloseTo(0.044);
    expect(runRiskOf(ROUTE, parts(guards, standing(null))).death).toBeCloseTo(0.044);
  });

  it('reads a lair where some wait off its pass', () => {
    const mixed = { world: world([guard(), hostile(0)]), lairOdds: () => run(0.1) };
    expect(runRiskOf(ROUTE, parts(mixed, standing('Good'))).death).toBeCloseTo(0.044);
  });

  it('sneaks past monsters that do not see hidden, and not past one that does', () => {
    const sheet = { progress: { ...EMPTY_CHARACTER.progress, stealthSkill: 100 } };
    const sneaking = parts({ movement: { sneak: true } }, sheet);
    expect(runRiskOf(ROUTE, sneaking).death).toBe(0);
    const seer = { ...hostile(0), abilities: [[57, 100]] } as unknown as MobEntity;
    const seen = parts({ movement: { sneak: true }, ...holding(seer) }, sheet);
    expect(runRiskOf(ROUTE, seen).death).toBeCloseTo(0.044);
    // And before its fight has run, for the router to take off the lair's pass share.
    const unrun = { passOdds: (): Odds => ({ kind: 'unrun' }) };
    const lair = ROOMS.get('17/4')!;
    const past = (from: RunRiskParts) => lairRunner({ ...from, ...unrun })(lair, '17/3');
    expect(past(sneaking)).toMatchObject({ unseen: 1 });
    expect(past(seen)).toMatchObject({ death: null, unseen: 0 });
  });

  /* A plan asks each room from every door into it, in every search (Festus, 2026-12-11). */
  it('reads a room’s fight once, whichever room it is entered from', () => {
    const odds = run(0.9) as Extract<Odds, { kind: 'run' }>;
    let reads = 0;
    const watched: Odds = {
      kind: 'run',
      survival: {
        survives: odds.survival.survives,
        get horizons() {
          reads += 1;
          return odds.survival.horizons;
        }
      } as unknown as Survival
    };
    const runner = lairRunner(parts({ passOdds: () => watched }));
    const lair = ROOMS.get('17/4')!;
    const first = runner(lair, '17/3');
    // Positive control: the fight is read, and it kills.
    expect(reads).toBe(1);
    expect(first?.death).toBeCloseTo(0.044);
    expect(runner(lair, '17/5')).toBe(first);
    expect(reads).toBe(1);
  });

  /* A pricer is kept from one search to the next while the odds are being run (2026-12-14). */
  it('reads a room again once a fight has come in, where a fight of its was pending', () => {
    let fightsRun = 0;
    let odds: Odds = { kind: 'pending' };
    let asked = 0;
    const runner = lairRunner(
      parts({
        fightsRun: () => fightsRun,
        passOdds: () => {
          asked += 1;
          return odds;
        }
      })
    );
    const lair = ROOMS.get('17/4')!;
    expect(runner(lair, '17/3')?.death).toBeNull();
    expect(runner(lair, '17/5')?.death).toBeNull();
    // Pending, and no fight has come in since: the room is not read again.
    expect(asked).toBe(1);
    // Another room's fight comes in: this one is asked after again, and is pending still.
    fightsRun = 1;
    expect(runner(lair, '17/3')?.death).toBeNull();
    expect(asked).toBe(2);
    // Its own comes in: read, priced, and kept from then on whatever else is run.
    odds = run(0.9);
    fightsRun = 2;
    expect(runner(lair, '17/3')?.death).toBeCloseTo(0.044);
    expect(asked).toBe(3);
    fightsRun = 3;
    expect(runner(lair, '17/5')?.death).toBeCloseTo(0.044);
    expect(asked).toBe(3);
  });

  it('keeps a sneak’s answer apart for each count of monsters in the room left', () => {
    const sheet = { progress: { ...EMPTY_CHARACTER.progress, stealthSkill: 100 } };
    const den = room('17/9', '(Max 3): 1,2');
    const realm = world([hostile(0)], [named('thug')]);
    const sneaking = parts(
      {
        movement: { sneak: true },
        world: { ...realm, byId: (id) => (id === '17/9' ? den : realm.byId(id)) }
      },
      sheet
    );
    const runner = lairRunner(sneaking);
    const camp = ROOMS.get('17/5')!;
    // Left from an empty room the sneak holds; left from a lair of three it fails 3% of moves.
    expect(runner(camp, '17/3')?.rounds).toBe(0);
    expect(runner(camp, '17/9')?.rounds).toBeGreaterThan(0);
    expect(runner(camp, '17/3')?.rounds).toBe(0);
  });
});

describe('the risk of running past a room’s wanderers', () => {
  // One pass is 0.44 rounds (see above); a wanderer's fight kills a tenth in one round.
  const lair = 0.044;

  it('prices each of the group’s rows at its share of the one draw a pass', () => {
    const risk = runRiskOf(ROUTE, parts(wandering(named('thug'), named('orc rogue'))));
    expect(risk.lairs[1]).toEqual({
      room: '17/5',
      name: '17/5',
      rounds: expect.closeTo(0.044),
      death: expect.closeTo(0.1 * lair)
    });
    expect(risk.death).toBeCloseTo(1 - (1 - lair) * (1 - 0.1 * lair));
  });

  it('counts the rooms a wanderer follows on', () => {
    const follower = runRiskOf(ROUTE, parts(wandering(named('thug', hostile(100)))));
    expect(follower.lairs[1]!.rounds).toBeCloseTo(0.176);
  });

  /* Kept per room, a search across Paradigm read each list for every room sharing it (2026-12-14). */
  it('reads a list of wanderers once for every room of its group', () => {
    const group = [named('thug'), named('orc rogue')];
    const other = [named('thug')];
    let asked = 0;
    const runner = lairRunner(
      parts({
        // As `Catalogue.wandererEntities`: one array for each list the realm holds.
        world: {
          byId: (id) => ROOMS.get(id),
          lairEntities: () => [],
          wandererEntities: (at) => (at.room === 9 ? other : at.room === 3 ? [] : group)
        },
        mobOdds: () => {
          asked += 1;
          return run(0.9);
        }
      })
    );
    const first = runner(room('17/5'), '17/3');
    expect(first?.death).toBeCloseTo(0.1 * lair);
    // Positive control: the two wanderers' fights were asked for.
    expect(asked).toBe(2);
    expect(runner(room('17/6'), '17/5')).toBe(first);
    expect(runner(room('17/7'), '17/6')).toBe(first);
    expect(asked).toBe(2);
    // Another list is its own reading, and a room with none has nothing to run past.
    expect(runner(room('17/9'), '17/7')?.death).toBeCloseTo(0.1 * lair);
    expect(asked).toBe(3);
    expect(runner(room('17/3'), '17/9')).toBeNull();
  });

  it('prices a wanderer that waits to be struck at nothing', () => {
    const polite = { name: 'trader', disposition: 'passive' } as unknown as MobEntity;
    expect(runRiskOf(ROUTE, parts(wandering(polite))).lairs[1]).toMatchObject({
      rounds: 0,
      death: 0
    });
  });

  it('is unknown while a wanderer’s fight has not run', () => {
    const pending = parts({ ...wandering(named('thug')), mobOdds: () => ({ kind: 'pending' }) });
    expect(runRiskOf(ROUTE, pending).death).toBeNull();
  });

  /*
   * With auto-combat on the walk opens on what it meets, so a wanderer is the
   * chance of losing that fight (`lostFight`), not of being run past. Soul,
   * 2026-11-03, fought a bugbear berserker he could neither kill nor outrun.
   */
  it('prices a wanderer auto-combat would fight by losing the fight', () => {
    const fought = runRiskOf(ROUTE, parts({ ...wandering(named('thug')), fights: true }));
    expect(fought.lairs[1]!.death).toBeCloseTo(0.1 * 0.5);
  });

  it('prices a wanderer whose fight has not run off the realm’s numbers', () => {
    const pending = (): Odds => ({ kind: 'pending' });
    const guessed = { ...wandering(named('thug')), mobOdds: pending, guess: () => 0.8 };
    expect(runRiskOf(ROUTE, parts(guessed)).lairs[1]!.death).toBeCloseTo(0.1 * 0.8);
    expect(runRiskOf(ROUTE, parts({ ...guessed, fights: true })).lairs[1]!.death).toBeCloseTo(
      0.1 * 0.8
    );
    // And where the realm's numbers cannot say either, it stays unknown.
    const unsaid = parts({ ...guessed, guess: () => null, fights: true });
    expect(runRiskOf(ROUTE, unsaid).death).toBeNull();
  });

  it('guesses each wandering row on its own when two rows share a name', () => {
    const pending = (): Odds => ({ kind: 'pending' });
    const asked: number[] = [];
    // As `Catalogue.rowEntity`: each row carries every row of its name as `ids`, and its own as `row`.
    const row = (id: number): MobEntity =>
      named('thug', { ...hostile(0), ids: [1, 2], row: { id } } as unknown as MobEntity);
    const risk = runRiskOf(
      ROUTE,
      parts({
        ...wandering(row(1), row(2)),
        mobOdds: pending,
        guess: (mob) => {
          asked.push(mob.row!.id);
          return mob.row!.id === 1 ? 0.1 : 0.9;
        }
      })
    );
    expect(asked).toEqual([1, 2]);
    // Each at half the one draw a pass: the weak row's guess is not the strong row's.
    expect(risk.lairs[1]!.death).toBeCloseTo(0.1 * (0.1 + 0.9) * 0.5);
  });

  it('leaves a room whose rows the realm file lacks unpriced, never safe', () => {
    expect(runRiskOf(ROUTE, parts()).lairs).toHaveLength(1);
  });
});

const LEVELS = { safeAbove: 0.6, riskyAbove: 0.25 };

describe('a route’s chances, run and walked', () => {
  it('runs past and fights through every lair that attacks on sight', () => {
    expect(chancesOf(ROUTE, parts(), LEVELS)).toEqual({
      run: expect.closeTo(0.956),
      walk: 0.5,
      level: 'risky'
    });
  });

  it('walks past a lair whose monsters do not attack on sight', () => {
    const polite = { name: 'trader', disposition: 'passive' } as unknown as MobEntity;
    expect(chancesOf(ROUTE, parts(holding(polite)), LEVELS).walk).toBe(1);
  });

  it('fights a wanderer at its chance', () => {
    const walk = chancesOf(
      ROUTE,
      parts({ ...wandering(named('thug')), mobOdds: () => run(0.9) }),
      LEVELS
    );
    expect(walk.walk).toBeCloseTo(0.5 * (1 - 0.1 * 0.5));
  });

  it('is unread while a fight has not run', () => {
    const pending = (): Odds => ({ kind: 'pending' });
    expect(chancesOf(ROUTE, parts({ lairOdds: pending, passOdds: pending }), LEVELS)).toEqual({
      run: null,
      walk: null,
      level: null
    });
  });

  it('lays each way the panel can show with its own', () => {
    const bare: Route = { steps: [step('17/3', '17/5')], cost: 1, blocked: false } as Route;
    const laid = withChances({ ...ROUTE, otherWay: bare }, parts(), LEVELS);
    expect(laid.chances?.walk).toBe(0.5);
    expect(laid.otherWay?.chances).toEqual({ run: 1, walk: 1, level: 'safe' });
  });
});

const REALM = path.resolve('resources/world/paradigm.jsonl.gz');
const paradigm = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;

/*
 * Todo 31, on the shipped realm: Rayzor at the Bank of Godfrey asked for the
 * Temple Spell Store, n, 6w, s past the Temple Street guards, and was routed
 * 41 steps round them. Every lair's pass here is one fight, so only which of
 * its monsters attack on sight decides the way.
 */
describe.skipIf(paradigm === null)('the way past the Temple Street guards', () => {
  const routeAs = (alignment: Alignment): Route => {
    const runner = lairRunner(
      parts({ world: paradigm!, passOdds: () => run(0.7) }, standing(alignment))
    );
    const traveller: Traveller = {
      keys: [],
      packKnown: true,
      runDeath: (room, from) => runner(room, from)?.death ?? null
    };
    return paradigm!.route(roomId(1, 297), roomId(1, 522), traveller);
  };

  it('walks a Good character the plain eight steps', () => {
    expect(routeAs('Good').steps.map((each) => each.direction)).toEqual([
      'n',
      'w',
      'w',
      'w',
      'w',
      'w',
      'w',
      's'
    ]);
  });

  it('takes a Villain round them', () => {
    expect(routeAs('Villain').steps.length).toBeGreaterThan(8);
  });
});
