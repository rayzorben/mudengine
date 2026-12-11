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

  it('leaves the plan to the kept-out cards, and still offers the way back to the most direct', () => {
    const choice = { words: ['vortex'], round: route(road(9)) };
    const cards = wayCards(route(road(5), { direct, keptOut: choice }));
    expect(cards.map((card) => card.way)).toEqual(['direct']);
  });
});
