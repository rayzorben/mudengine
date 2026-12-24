import { describe, expect, it } from 'vitest';

import { makeWorld, WINS } from '../../__tests__/WorldGraph.harness';
import type { WorldGraph } from '../../WorldGraph';
import { leg } from '../plan';
import { passageAt, passagesThrough } from '../passages';
import { planRealmOf } from '../realm';
import type { Route } from '../../../../shared/world';

/*
 * The Icy Lake in shape (Paradigm 6/1138): the way down casts `holding breath`
 * (512, three ticks here for 25), the only way out is back up, and the cave is
 * past the end of it. The fish-helm negates the whole chain and is the gnome's
 * for the asking; the amulet negates only the death, which leaves drowning.
 */
const SPELLS = [
  { id: 512, n: 'holding breath', dur: 3, ab: [[151, 513]] },
  {
    id: 513,
    n: 'drowning',
    dur: 5,
    pw: [5, 20],
    ab: [
      [1, 0],
      [151, 514]
    ]
  },
  { id: 514, n: 'drowned to death', ab: [[1, 0]], pw: [9999, 9999] },
  { id: 515, n: 'stop drowning', ab: [[153, 512]] },
  { id: 516, n: 'exit water', dur: 1, ab: [[151, 515]] }
];
const HELM = {
  id: 929,
  n: 'gnomish fish-helm',
  type: 0,
  worn: 2,
  arm: { kind: 1 },
  neg: [512, 513, 514],
  from: [{ k: 'npc', w: 'gnome inventor', at: '1/1', say: ['helmet'] }]
};
const AMULET = { id: 930, n: 'dry amulet', type: 0, worn: 5, arm: { kind: 0 }, neg: [514] };

const lake = (items: Array<Record<string, unknown>> = [HELM, AMULET]): WorldGraph =>
  makeWorld(
    [
      { m: 1, r: 1, n: 'Workshop', x: { e: { m: 1, r: 2 } } },
      {
        m: 1,
        r: 2,
        n: 'Icy Lake',
        x: { w: { m: 1, r: 1 }, d: { m: 1, r: 3, i: 'Cast: pre-512, post-0' } }
      },
      {
        m: 1,
        r: 3,
        n: 'Underwater Passage',
        x: { u: { m: 1, r: 2, i: 'Cast: pre-516, post-0' }, e: { m: 1, r: 4 } }
      },
      ...[4, 5, 6].map((r) => ({
        m: 1,
        r,
        n: 'Underwater Passage',
        x: { w: { m: 1, r: r - 1 }, e: { m: 1, r: r + 1 } }
      })),
      { m: 1, r: 7, n: 'Ice Jewel Cave', x: { w: { m: 1, r: 6 } } }
    ],
    {
      spells: SPELLS,
      items,
      classes: [
        { id: 1, n: 'Mage', arm: 1 },
        { id: 2, n: 'Monk', arm: 0 }
      ]
    },
    97
  );

const walk = (world: WorldGraph, to: string, traveller = {}): Route =>
  leg(planRealmOf(world), WINS, '1/2', to, traveller);

describe('a passage an exit’s own cast opens', () => {
  it('is on the exit, and covers every room to the way out however deep', () => {
    const world = lake();
    const down = world.byId('1/2')?.exits.find((exit) => exit.direction === 'd');
    expect(down?.requirement?.corridor).toEqual({
      spell: 512,
      name: 'holding breath',
      rooms: 1,
      ends: true,
      ticks: 3,
      then: 'drowning',
      stoppers: [{ id: 929, name: 'gnomish fish-helm' }]
    });
    expect(['1/3', '1/5', '1/7'].map((room) => world.spellOver(room)?.spell)).toEqual([
      512, 512, 512
    ]);
    expect(world.spellOver('1/2')).toBeNull();
    // The lake over it has a way in, the workshop beside it none.
    expect(passageAt(world, '1/2')?.spell).toBe(512);
    expect(passageAt(world, '1/1')).toBeNull();
  });

  it('refuses the walk that outlasts it and fetches the helm first', () => {
    const route = walk(lake(), '1/7', { keys: [], packKnown: true });
    expect(route.blocked).toBe(true);
    expect(route.reason).toContain('gnomish fish-helm');
    expect(route.unlocks?.needs).toEqual([
      expect.objectContaining({ id: 929, name: 'gnomish fish-helm' })
    ]);
    expect(route.unlocks?.hazards).toContainEqual(
      expect.objectContaining({
        id: 512,
        rooms: 5,
        needs: [{ id: 929, name: 'gnomish fish-helm' }],
        corridor: expect.objectContaining({ outlasts: true })
      })
    );
  });

  it('fetches it for a plan that buys its own stoppers too, a quest’s', () => {
    const route = leg(
      planRealmOf(lake()),
      WINS,
      '1/2',
      '1/7',
      { keys: [], packKnown: true },
      {},
      { stoppers: false }
    );
    expect(route.unlocks?.needs?.map((item) => item.id)).toEqual([929]);
  });

  it('walks with the helm in the pack, and names no passage', () => {
    const route = walk(lake(), '1/7', { keys: [929], packKnown: true });
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.command)).toEqual(['d', 'e', 'e', 'e', 'e']);
    expect(route.hazards ?? []).toEqual([]);
  });

  it('counts a walk that stops inside there and back', () => {
    // A room past the landing and two moves out is inside three ticks; two and three is not.
    expect(walk(lake(), '1/4', { keys: [], packKnown: true }).blocked).toBe(false);
    expect(walk(lake(), '1/5', { keys: [], packKnown: true }).blocked).toBe(true);
  });

  it('judges a way in taken in two walks as one, and never refuses the way out', () => {
    const realm = planRealmOf(lake());
    const bare = { keys: [], packKnown: true };
    expect(leg(realm, WINS, '1/4', '1/7', bare).blocked).toBe(true);
    expect(leg(realm, WINS, '1/7', '1/2', bare).blocked).toBe(false);
  });

  it('knows how far in each room is, and how far out', () => {
    const world = lake();
    expect(world.spellOver('1/3')).toMatchObject({ in: 0, out: 1 });
    expect(world.spellOver('1/7')).toMatchObject({ in: 4, out: 5 });
  });

  it('refuses outright where nothing the character can wear stops it', () => {
    const nobody = walk(lake([AMULET]), '1/7', { keys: [930], packKnown: true });
    expect(nobody.blocked).toBe(true);
    expect(nobody.unlocks).toBeUndefined();
    // A class held to lighter armour than the helm; the mage above wears it.
    const monk = walk(lake(), '1/7', { keys: [929], packKnown: true, classId: 2 });
    expect(monk.blocked).toBe(true);
    expect(walk(lake(), '1/7', { keys: [929], packKnown: true, classId: 1 }).blocked).toBe(false);
  });

  it('wants one for a lap that goes round inside, however short, and not for one that comes out', () => {
    const world = lake();
    const over = (room: string) => world.spellOver(room);
    const lap = (...stops: string[]) =>
      passagesThrough('1/2', ['1/3', '1/4'], over, stops).map((passage) => passage.outlasts);
    expect(lap('1/3', '1/4')).toEqual([true]);
    // The same rooms walked once, and as a lap with a stop at the lake.
    expect(lap()).toEqual([false]);
    expect(lap('1/3', '1/2', '1/4')).toEqual([false]);
  });

  it('never holds a character already under it', () => {
    const world = lake();
    const over = (room: string) => world.spellOver(room);
    expect(passagesThrough('1/7', ['1/6', '1/5', '1/4', '1/3', '1/2'], over)).toEqual([]);
    expect(passagesThrough('1/2', ['1/3', '1/4', '1/5', '1/6'], over)).toEqual([
      expect.objectContaining({ at: 0, walked: 4, outlasts: true })
    ]);
  });
});

/* Cretin's walk of 2026-12-24 on the shipped worlds: 6/1138 to the Ice Jewel Cave, 6/1209. */
describe.each(['paradigm', 'majormud'])('the Ice Jewel Cave on %s', (name) => {
  it('wants the fish-helm, and walks 46 steps with it', async () => {
    const { WorldGraph } = await import('../../WorldGraph');
    const world = WorldGraph.load(`resources/world/${name}.jsonl.gz`);
    const to = (keys: number[]): Route =>
      leg(planRealmOf(world), WINS, '6/1138', '6/1209', { keys, packKnown: true, level: 39 });
    const without = to([]);
    expect(without.blocked).toBe(true);
    expect(without.reason).toContain('gnomish fish-helm');
    const held = to([929]);
    expect(held.blocked).toBe(false);
    expect(held.steps.length).toBe(46);
    // Where Cretin died, on the one way back to the corpse.
    expect(world.spellOver('6/1181')).toMatchObject({ spell: 512, in: 26, out: 27 });
    // And in two walks: a few rooms in is out again in time, on from there is not.
    const bare = { keys: [], packKnown: true, level: 39 };
    expect(leg(planRealmOf(world), WINS, '6/1138', '6/1149', bare).blocked).toBe(false);
    expect(leg(planRealmOf(world), WINS, '6/1149', '6/1209', bare).blocked).toBe(true);
  }, 60_000);
});
