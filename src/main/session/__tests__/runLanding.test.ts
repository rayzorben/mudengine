import { describe, expect, it } from 'vitest';

import { RunLanding } from '../runLanding';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';

const occupant = (name: string, kind: RoomOccupant['kind']): RoomOccupant => ({
  name,
  kind,
  disposition: null,
  uncertain: false,
  costly: 'never',
  charmed: false,
  petrified: false,
  hidden: false,
  free: false
});

/** In room 6/`number` at `hp`, with `here` in it and `attackers` on the character. */
function at(
  number: number | null,
  hp: number | null,
  here: RoomOccupant[] = [],
  attackers: string[] = [],
  name: string | null = 'White Marble Corridor'
): CharacterState {
  return {
    ...EMPTY_CHARACTER,
    phase: 'in-game',
    room: {
      ...EMPTY_CHARACTER.room,
      name,
      map: number === null ? null : 6,
      number,
      occupants: here
    },
    vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 104 },
    combat: { ...EMPTY_CHARACTER.combat, attackers }
  };
}

const spirit = occupant('tortured spirit', 'mob');

describe('a run’s landing', () => {
  it('is clear while nothing attacks, no monster is here and health holds, with a player beside', () => {
    const landing = new RunLanding();
    expect(landing.read(at(946, 27), [])).toBe('none');
    landing.land(at(946, 27), []);
    expect(landing.read(at(946, 27, [occupant('Yang', 'player')]), [])).toBe('clear');
    expect(landing.read(at(946, 40), [])).toBe('clear');
  });

  it('is caught by a blow, lower health, an unknown health, or a monster that stood there', () => {
    const landing = new RunLanding();
    landing.land(at(946, 27), []);
    expect(landing.read(at(946, 27, [], ['tortured spirit']), [])).toBe('caught');
    expect(landing.read(at(946, 26), [])).toBe('caught');
    expect(landing.read(at(946, null), [])).toBe('caught');
    landing.land(at(946, 27, [spirit]), []);
    expect(landing.read(at(946, 27, [spirit]), [])).toBe('caught');
  });

  it('is followed by a monster that walks in afterwards', () => {
    const landing = new RunLanding();
    landing.land(at(946, 27), []);
    expect(landing.read(at(946, 27, [spirit]), [])).toBe('followed');
  });

  it('keeps the health of the landing before it where that was higher', () => {
    const landing = new RunLanding();
    landing.land(at(947, 20), [], 27);
    expect(landing.landing).toEqual({ hp: 27, beside: false, room: '6/947' });
    expect(landing.read(at(947, 20), [])).toBe('caught');
  });

  it('is no landing in another room, with an unknown health, or in a room with no address or name', () => {
    const moved = new RunLanding();
    moved.land(at(946, 27), []);
    expect(moved.read(at(947, 27), [])).toBe('none');
    // Dropped, not held for a way back: the first room reads as none too.
    expect(moved.read(at(946, 27), [])).toBe('none');

    const unknown = new RunLanding();
    unknown.land(at(946, null), []);
    expect(unknown.read(at(946, 27), [])).toBe('none');
    unknown.land(at(null, 27, [], [], null), []);
    expect(unknown.read(at(null, 27, [], [], null), [])).toBe('none');

    // Positive control: an unplaced room the realm named is a landing, by its name.
    unknown.land(at(null, 27), []);
    expect(unknown.read(at(null, 27), [])).toBe('clear');
    expect(unknown.read(at(null, 27, [], [], 'Marble Stairwell'), [])).toBe('none');
  });

  it('says what it has to say once a landing', () => {
    const landing = new RunLanding();
    landing.land(at(946, 27), []);
    expect(landing.sayOnce()).toBe(true);
    expect(landing.sayOnce()).toBe(false);
    landing.land(at(947, 27), []);
    expect(landing.sayOnce()).toBe(true);
  });
});
