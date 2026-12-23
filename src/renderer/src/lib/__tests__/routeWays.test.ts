import { describe, expect, it } from 'vitest';

import { wayCards } from '../routeWays';
import type { Route, RouteStep } from '@shared/world';

let room = 0;
const step = (name: string, over: Partial<RouteStep> = {}): RouteStep => {
  room += 1;
  return {
    from: `1/${room}`,
    to: `1/${room + 1}`,
    direction: 'e',
    command: 'e',
    name,
    requirement: null,
    dark: false,
    ...over
  };
};
const route = (steps: RouteStep[], over: Partial<Route> = {}): Route => ({
  steps,
  cost: steps.length,
  blocked: false,
  ...over
});
const road = (count: number): RouteStep[] => Array.from({ length: count }, () => step('Road'));

/* The user, 2026-12-10, from the route planner mockups: each way is a card. */
describe('the cards the ways are offered on', () => {
  const direct = route(
    [step('Vortex', { lair: true, danger: 0.3 }), step('Gate')],
    // A room spell on it that a log raft stops, which the way gets first.
    { fewest: true, hazards: [{ needs: [{ id: 690, name: 'log raft' }] }] as Route['hazards'] }
  );
  const another = route(road(7));

  it('puts the way the panel opens on first, and counts each against the fewest steps', () => {
    const cards = wayCards(route(road(5), { another, direct }));
    expect(cards.map((card) => [card.way, card.more])).toEqual([
      ['direct', 0],
      ['plan', 3],
      ['another', 5]
    ]);
  });

  it('says what a way gets and what its lairs cost', () => {
    const [card] = wayCards(route(road(5), { direct }));
    expect(card).toMatchObject({ way: 'direct', gets: 'log raft', uses: null });
    expect(card!.facts).toMatchObject({ lairs: 1, worst: 0.3 });
  });

  /* Issue 26: the way by the vortex is told from the way round it on its card. */
  it('names the room portals a way says, and no town', () => {
    const vortex = route([
      step('Black Wasteland', { direction: 'portal', command: 'go vortex' }),
      step('Silvermere', { direction: 'portal', command: 'sys go sil' })
    ]);
    const [byVortex, round] = wayCards(route(vortex.steps, { another: route(road(9)) }));
    expect(byVortex).toMatchObject({ way: 'plan', portals: 'go vortex', asks: false });
    expect(round).toMatchObject({ way: 'another', portals: null, asks: false });
  });

  /* Issue 29: a way main laid a portal question on is marked as asking. */
  it('marks a way with a portal the character asks about', () => {
    const asked = { room: '7/5', say: 'go vortex', lands: 'Black Wasteland', step: 0 };
    const vortex = route([step('Black Wasteland', { direction: 'portal', command: 'go vortex' })], {
      portalsToAsk: [asked],
      another: route(road(9))
    });
    expect(wayCards(vortex).map((card) => card.asks)).toEqual([true, false]);
  });

  it('leaves out a way that is refused or has no steps', () => {
    const refused = route([], { blocked: true });
    const cards = wayCards(route(road(5), { another, otherWay: refused, direct: route([]) }));
    expect(cards.map((card) => card.way)).toEqual(['plan', 'another']);
  });

  it('is empty where there is one way and nothing to choose', () => {
    expect(wayCards(route(road(5)))).toEqual([]);
    expect(wayCards(route([], { blocked: true, unlocks: route(road(2)) }))).toEqual([]);
  });

  it('reads a way by its chance of coming through, deadly where a room on it kills', () => {
    const chances = { run: 1, walk: 0.9, level: 'safe' as const };
    const deadly = route([step('Pit', { lair: true, danger: 1, deadly: true })], { chances });
    const cards = wayCards(route(road(5), { chances, another: route(road(7)), direct: deadly }));
    expect(cards.map((card) => [card.way, card.level, card.survives])).toEqual([
      ['direct', 'deadly', 0.9],
      ['plan', 'safe', 0.9],
      // A way whose fights have not run is unknown, never safe.
      ['another', null, null]
    ]);
  });

  /* Ray, 2026-12-14: 219 steps to Blackwood Forest, never the 8 the level 70 portal keeps Festus off. */
  it('offers the shorter way a gate keeps the character off as the last card, saying what it needs', () => {
    const blocks: Route['blocks'] = [
      {
        kind: 'level',
        at: '8/1292',
        to: '17/9506',
        name: 'Blackwood Forest',
        level: 62,
        minLevel: 70
      }
    ];
    const closed = route(road(8), { blocked: true, blocks });
    const cards = wayCards(route(road(219), { closed }));
    expect(cards.map((card) => [card.way, card.more, card.closedBy])).toEqual([
      ['plan', 0, null],
      ['closed', 0, ['Blackwood Forest needs level 70, at level 62']]
    ]);
  });

  /* Ray, 2026-12-16: the most direct way and the way through after fetching the king crab claw, both 165 steps. */
  describe('each way once', () => {
    const claw = { needs: [{ id: 51, name: 'king crab claw' }] };
    const keyed = (steps: RouteStep[]) => route(steps, { hazards: [claw] as Route['hazards'] });
    const shared = road(20);

    it('leaves out a way that walks the same rooms as one before it', () => {
      const cards = wayCards(
        route(road(30), { direct: keyed(shared), viaItem: keyed([...shared]) })
      );
      expect(cards.map((card) => card.way)).toEqual(['direct', 'plan']);
    });

    it('leaves out a way a few rooms apart that gets the same items and reads as safe', () => {
      const bend = [...shared.slice(0, 10), step('Alley'), step('Alley'), ...shared.slice(11)];
      const cards = wayCards(route(road(30), { direct: keyed(shared), viaItem: keyed(bend) }));
      expect(cards.map((card) => card.way)).toEqual(['direct', 'plan']);
    });

    it('keeps a way a few rooms apart that gets other items or reads as deadlier', () => {
      const bend = [...shared.slice(0, 10), step('Pit', { lair: true, deadly: true })];
      const cards = wayCards(
        route(road(30), {
          direct: keyed(shared),
          viaItem: route([...shared]),
          another: keyed([...bend, ...shared.slice(11)])
        })
      );
      expect(cards.map((card) => card.way)).toEqual(['direct', 'plan', 'another', 'viaItem']);
    });

    it('keeps a way a few rooms round a lair the other walks through', () => {
      const lair = [...shared.slice(0, 10), step('Den', { lair: true, danger: 0.2 })];
      const cards = wayCards(
        route(road(30), { direct: keyed([...lair, ...shared.slice(11)]), viaItem: keyed(shared) })
      );
      expect(cards.map((card) => card.way)).toEqual(['direct', 'plan', 'viaItem']);
    });

    it('keeps two short ways that share hardly a room', () => {
      const cards = wayCards(route(road(30), { direct: keyed(road(2)), viaItem: keyed(road(2)) }));
      expect(cards.map((card) => card.way)).toEqual(['direct', 'plan', 'viaItem']);
    });

    it('keeps a way more rooms apart than the setting', () => {
      const detour = [...shared.slice(0, 10), ...road(6), ...shared.slice(10)];
      const cards = wayCards(route(road(30), { direct: keyed(shared), viaItem: keyed(detour) }));
      expect(cards.map((card) => card.way)).toEqual(['direct', 'plan', 'viaItem']);
    });
  });
});
