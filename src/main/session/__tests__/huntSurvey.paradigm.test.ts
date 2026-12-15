import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { readHuntCharacter, readHuntGear } from '../../../shared/huntCharacter';
import { evaluate } from '../../../shared/huntLair';
import { isSpotKey } from '../../../shared/huntSpots';
import { NO_HUNT_EXTRA, huntDataOf } from '../../world/huntLoops';
import { huntTablesIn } from '../../world/huntTables';
import { WorldGraph } from '../../world/WorldGraph';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { NO_LORE } from '../../../shared/lore';
import { Errands, type ErrandsParts, type ErrandsSession } from '../Errands';
import type { HuntRating } from '../huntRater';

/*
 * The survey over the shipped Paradigm world, as a session asks it: the
 * simulator's rating of a saved character (`hunt-parity.json`) handed to a
 * session standing in Newhaven, and every spot it lists is one of the card's.
 */
const file = path.resolve('resources/world/paradigm.jsonl.gz');
const fixture = JSON.parse(
  fs.readFileSync(path.resolve('src/main/world/__tests__/hunt-parity.json'), 'utf8')
) as {
  cases: Array<{ id: string; rounds: number; members: Array<{ char: unknown; gear: unknown }> }>;
};

describe.skipIf(!fs.existsSync(file))('the hunting survey on the shipped Paradigm world', () => {
  it('lists the places the simulator rated that the character can walk to', () => {
    const saved = fixture.cases.find((one) => one.id === 'festus-solo');
    const member = saved?.members[0];
    const tables = huntTablesIn(file);
    if (saved === undefined || member === undefined || tables === null) {
      throw new Error('no festus-solo case, or no hunt tables in the shipped world');
    }
    const data = huntDataOf(tables, [], NO_HUNT_EXTRA);
    const rated = evaluate(data, readHuntCharacter(member.char), readHuntGear(member.gear), {
      rounds: saved.rounds
    });
    const rating: HuntRating = {
      kind: 'rated',
      data,
      evaluated: { lairs: rated.lairs, loops: [] },
      laps: [],
      rated: ['Festus'],
      unrated: []
    };
    const state: CharacterState = {
      ...EMPTY_CHARACTER,
      name: 'Festus',
      room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 },
      progress: { ...EMPTY_CHARACTER.progress, level: 55 },
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 853, hpMax: 853 }
    };
    const unrun = { kind: 'unrun' };
    const errands = new Errands(
      {
        world: WorldGraph.load(file),
        tracker: { current: state, pendingMoves: 0 },
        combatOn: () => true,
        wardsUsed: () => false,
        lore: NO_LORE
      } as unknown as ErrandsParts,
      {
        config: () => DEFAULT_CONFIG.automation,
        family: () => 'greatermud',
        rates: () => new Map(),
        rated: () => rating,
        odds: () => ({
          lair: () => unrun,
          lairKnown: () => unrun,
          pass: () => unrun,
          passKnown: () => unrun,
          mob: () => unrun,
          mobKnown: () => unrun,
          opened: 0,
          fightsRun: 0
        }),
        spent: () => [],
        notice: () => undefined
      } as unknown as ErrandsSession
    );
    const started = performance.now();
    const advice = errands.huntingGrounds(null);
    const first = performance.now() - started;
    const again = performance.now();
    errands.huntingGrounds(null);
    const second = performance.now() - again;
    if (process.env['HUNT_SURVEY_TIMING']) {
      console.log(`survey: first ${first.toFixed(0)} ms, again ${second.toFixed(0)} ms`, {
        swept: advice.swept,
        spots: advice.spots.length,
        rest: advice.unmeasured.length,
        excluded: advice.excluded
      });
    }

    expect(advice.refusal).toBeNull();
    expect(advice.spots.length).toBeGreaterThan(0);
    const listed = [...advice.spots, ...advice.unmeasured];
    expect(listed.every((spot) => isSpotKey(spot.key))).toBe(true);
    // The best spot has a rate, a room to start in and the monsters it is hunted for.
    const [best] = advice.spots;
    expect(best?.estimate.expPerHour).toBeGreaterThan(0);
    expect(best?.walk.length).toBeGreaterThan(0);
    expect(best?.mobs.length).toBeGreaterThan(0);
    // Each place's ring is no longer than the most rooms a loop walks.
    expect(advice.spots.every((spot) => spot.walk.length <= 8)).toBe(true);
  });
});
