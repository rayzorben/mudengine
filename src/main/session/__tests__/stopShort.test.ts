/**
 * *Stop before entering* on the way to the Necromancer, from Rayzor's OCI log
 * (2026-12-28, `logs/2026-12-28_00-39-01_rayzor_cleric.activity.log` at
 * 00:48:07 and 00:57:19): the way out of Silvermere ends in `jump west` off
 * the Bridge, 1/178, which lands in the river at 1/2590–2594, and the walk
 * stopped on the Bridge as if the Amethyst Cave, 9/1431, were next.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { WorldGraph } from '../../world/WorldGraph';
import { stoppedAs, stoppedBefore, stopShort } from '../../../shared/stopShort';
import { asUnderway, carriedRoute, NOTHING_UNDERWAY } from '../../../shared/underway';
import type { RouteStep } from '../../../shared/world';

const REALM = path.resolve('resources/world/majormud.jsonl.gz');
const world = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;
const CAVE = '9/1431';

const step = (from: string, to: string): RouteStep =>
  ({
    from,
    to,
    direction: 'n',
    command: 'n',
    name: to,
    requirement: null,
    dark: false
  }) as RouteStep;
/** A jump off 1/178 on the way to `to`, landing in one of 1/2590–2594. */
const jump = (to: string): RouteStep => ({
  ...step('1/178', to),
  command: 'jump west',
  scatter: {
    landing: { spell: 923, name: 'bridge jump', map: 1, low: 2590, high: 2594 },
    rooms: 5,
    moves: 73
  }
});
const way = (...steps: RouteStep[]) => ({ steps, cost: steps.length, blocked: false });

describe.skipIf(world === null)('stopping before the Amethyst Cave from Silvermere', () => {
  it('jumps off the Bridge, and stops in the Catacombs once in the river', () => {
    const route = world!.route('1/217', CAVE);
    expect(route.blocked).toBe(false);
    expect(route.steps.at(-1)?.scatter?.landing.name).toBe('bridge jump');
    const short = stoppedBefore(route);
    expect(short.steps).toHaveLength(route.steps.length);
    expect(short.stopsBefore).toBe(CAVE);

    const onward = stoppedAs(world!.route('1/2592', CAVE), short.stopsBefore);
    expect(onward.steps.at(-1)?.to).toBe('9/1430');
  });
});

describe('a way cut in the room before its destination', () => {
  it('drops the step into the room, and a way already cut stays as it is', () => {
    const cut = stoppedBefore(way(step('1/1', '1/2'), step('1/2', '1/3')));
    expect(cut.steps.map((one) => one.to)).toEqual(['1/2']);
    expect(stopShort(cut, '1/3')).toEqual(cut);
  });

  it('keeps a random landing, however often it is cut', () => {
    const cut = stoppedBefore(way(step('1/177', '1/178'), jump(CAVE)));
    expect(cut.steps).toHaveLength(2);
    expect(stopShort(cut, CAVE)).toEqual(cut);
  });

  it('stops at the draw where it may land in the room itself', () => {
    const cut = stoppedBefore(way(step('1/177', '1/178'), jump('1/2592')));
    expect(cut.steps.map((one) => one.to)).toEqual(['1/178']);
  });
});

describe('a cut way carried over a restart', () => {
  it('keeps the room it stops before', () => {
    const route = carriedRoute(stoppedBefore(way(jump(CAVE))), false);
    expect(route).toMatchObject({ to: CAVE, stopsBefore: CAVE });
    const kept = asUnderway(JSON.parse(JSON.stringify({ ...NOTHING_UNDERWAY, route })));
    expect(kept.route).toEqual(route);
  });

  it('is not carried where that room cannot be read, since it would walk into it', () => {
    const route = { to: CAVE, name: 'Amethyst Cave', run: false, stopsBefore: 'x' };
    expect(asUnderway({ ...NOTHING_UNDERWAY, route }).route).toBeNull();
    expect(
      asUnderway({ ...NOTHING_UNDERWAY, route: { ...route, stopsBefore: undefined } }).route
    ).not.toBeNull();
  });
});
