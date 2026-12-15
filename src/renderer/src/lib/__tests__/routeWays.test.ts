import { describe, expect, it } from 'vitest';

import { roundRefusal, wayCards } from '../routeWays';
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
    [step('Vortex', { keptOut: 'vortex', lair: true, danger: 0.3 }), step('Gate')],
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

  it('says what a way gets, what it crosses and what its lairs cost', () => {
    const [card] = wayCards(route(road(5), { direct }));
    expect(card).toMatchObject({
      way: 'direct',
      gets: 'log raft',
      uses: null,
      through: ['vortex']
    });
    expect(card!.facts).toMatchObject({ lairs: 1, worst: 0.3 });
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

  /* The user, 2026-12-11: the way through and the way round are cards, with no ask. */
  it('offers the way through what is kept out of and the way round it as cards', () => {
    const through = route([step('Hills'), step('Vortex', { keptOut: 'vortex' })]);
    const cards = wayCards({ ...through, keptOut: { words: ['vortex'], round: route(road(9)) } });
    expect(cards.map((card) => card.way)).toEqual(['plan', 'keptOut']);
    expect(cards[0]).toMatchObject({ through: ['vortex'], throughAt: ['Hills'] });
    expect(cards[1]!.through).toEqual([]);
  });

  it('offers the one way with why nothing goes round it', () => {
    const refused = route([], { blocked: true, reason: 'no way round' });
    const plan = route(road(5), { keptOut: { words: ['vortex'], round: refused } });
    expect(wayCards(plan).map((card) => card.way)).toEqual(['plan']);
    expect(roundRefusal(plan)).toEqual(['no way round']);
    expect(roundRefusal(route(road(5)))).toBeNull();
    expect(
      roundRefusal(route(road(5), { keptOut: { words: [], round: route(road(9)) } }))
    ).toBeNull();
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
});
