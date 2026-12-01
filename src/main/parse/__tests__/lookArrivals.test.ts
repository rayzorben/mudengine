import { describe, expect, it } from 'vitest';
import type { RoomOccupant } from '../../../shared/character';
import { classifyOccupant } from '../../../shared/mobs';
import type { Expectation } from '../expectations';
import { LookArrivals } from '../lookArrivals';

const mob = (name: string): RoomOccupant =>
  classifyOccupant(name, { players: new Set(), mob: () => undefined });

const look = (command: string): Expectation => ({ kind: 'peek', command });

const names = (occupants: readonly RoomOccupant[]): string[] => occupants.map((who) => who.name);

describe('LookArrivals', () => {
  it('leaves a held monster in the looked-at room that lists it', () => {
    const arrivals = new LookArrivals();
    const north = look('l n');
    arrivals.hold(mob('mummy'), north);
    expect(arrivals.answered(north, [mob('mummy')])).toEqual([]);
    expect(arrivals.unanswered(() => false)).toEqual([]);
  });

  it('returns a held monster the looked-at room does not list', () => {
    const arrivals = new LookArrivals();
    const north = look('l n');
    arrivals.hold(mob('mummy'), north);
    expect(names(arrivals.answered(north, [mob('zombie')]))).toEqual(['mummy']);
  });

  it('counts namesakes: one listed monster accounts for one arrival', () => {
    const arrivals = new LookArrivals();
    const north = look('l n');
    arrivals.hold(mob('mummy'), north);
    arrivals.hold(mob('mummy'), north);
    expect(names(arrivals.answered(north, [mob('mummy')]))).toEqual(['mummy']);
  });

  it('keeps what another look holds when one is answered', () => {
    const arrivals = new LookArrivals();
    const north = look('l n');
    const south = look('l s');
    arrivals.hold(mob('mummy'), north);
    arrivals.hold(mob('zombie'), south);
    expect(arrivals.answered(north, [mob('mummy')])).toEqual([]);
    expect(names(arrivals.answered(south, []))).toEqual(['zombie']);
  });

  it('holds nothing once forgotten', () => {
    const arrivals = new LookArrivals();
    const north = look('l n');
    arrivals.hold(mob('mummy'), north);
    expect(names(arrivals.unanswered(() => true))).toEqual([]);
    arrivals.forget();
    expect(arrivals.unanswered(() => false)).toEqual([]);
  });

  it('returns what a look no longer owed was holding, once, and keeps the rest', () => {
    const arrivals = new LookArrivals();
    const refused = look('l n');
    const waiting = look('l s');
    arrivals.hold(mob('mummy'), refused);
    arrivals.hold(mob('zombie'), waiting);
    const owes = (one: Expectation): boolean => one === waiting;
    expect(names(arrivals.unanswered(owes))).toEqual(['mummy']);
    expect(arrivals.unanswered(owes)).toEqual([]);
    expect(names(arrivals.answered(waiting, []))).toEqual(['zombie']);
  });
});
