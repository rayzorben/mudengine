import { describe, expect, it, vi } from 'vitest';

import { t } from '../../../app/i18n';
import { partyMember, type CharacterState, type RoomOccupant } from '../../../../shared/character';
import { DEFAULT_CONFIG } from '../../../../shared/config';
import { classifyOccupant } from '../../../../shared/mobs';
import { at, CONFIG, moves, ROUTE, useRigs } from './walking';

const WAIT = DEFAULT_CONFIG.automation.party.sneakWaitMs;
const walkerOn = useRigs();

const brakkle = classifyOccupant('Brakkle', {
  players: new Set(['brakkle']),
  mob: () => undefined
});
const brigand = classifyOccupant('big brigand', {
  players: new Set<string>(),
  mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
});

/** Rayzor leading Brakkle in 1/1, with `occupants` and the arrival given. */
function leading(occupants: RoomOccupant[], arrival = 1): CharacterState {
  return at(1, 1, {
    name: 'Rayzor',
    room: { ...at(1, 1).room, occupants, arrival },
    party: {
      following: null,
      members: [partyMember('Rayzor'), partyMember('Brakkle', { className: 'Ninja' })],
      engaged: {},
      threatened: {}
    }
  });
}

/** The same, with `*Combat Engaged*` read. */
function fightIn(state: CharacterState): CharacterState {
  return { ...state, inCombat: true };
}

/*
 * Rayzor's log of 2026-12-07: the lap stepped out in the second of the kill,
 * and Brakkle opened the next fight with `moves to attack` 73 times in 77.
 */
describe('a leader stepping out of a room just cleared of a fight', () => {
  it('waits for a member who can sneak, then steps', () => {
    const fighting = fightIn(leading([brakkle, brigand]));
    const clear = leading([brakkle]);
    const { walker, sent, notices, kindOf } = walkerOn({
      sneakersHere: (state) => (state.room.occupants.includes(brakkle) ? ['Brakkle'] : []),
      stateNow: () => clear
    });
    walker.onCharacter(fighting);
    walker.onCharacter(clear);
    walker.start(ROUTE, clear, { asked: false, kind: 'lap' });
    expect(moves(sent)).toEqual([]);
    const said = t('automation.walk.sneakAfterFight', {
      ms: WAIT,
      names: 'Brakkle'
    });
    expect(notices).toContain(said);
    expect(kindOf(said)).toBe('walk-sneak-after-fight');
    vi.advanceTimersByTime(WAIT + 50);
    expect(moves(sent)).toEqual(['e']);
  });

  it('steps at once with no member who can sneak', () => {
    const clear = leading([brakkle]);
    const { walker, sent } = walkerOn({ sneakersHere: () => [], stateNow: () => clear });
    walker.onCharacter(fightIn(leading([brakkle, brigand])));
    walker.onCharacter(clear);
    walker.start(ROUTE, clear, { asked: false, kind: 'lap' });
    expect(moves(sent)).toEqual(['e']);
  });

  it('holds nothing in a room no fight was seen in, nor once the wait has passed', () => {
    const clear = leading([brakkle]);
    const quiet = walkerOn({ sneakersHere: () => ['Brakkle'], stateNow: () => clear });
    // A monster that stood here and left without a fight.
    quiet.walker.onCharacter(leading([brakkle, brigand]));
    quiet.walker.onCharacter(clear);
    quiet.walker.start(ROUTE, clear);
    expect(moves(quiet.sent)).toEqual(['e']);

    const late = walkerOn({ sneakersHere: () => ['Brakkle'], stateNow: () => clear });
    late.walker.onCharacter(fightIn(leading([brakkle, brigand])));
    late.walker.onCharacter(clear);
    vi.advanceTimersByTime(WAIT);
    late.walker.start(ROUTE, clear);
    expect(moves(late.sent)).toEqual(['e']);
  });

  it('holds nothing for a fight left in another room', () => {
    const elsewhere = leading([brakkle], 2);
    const { walker, sent } = walkerOn({
      sneakersHere: () => ['Brakkle'],
      stateNow: () => elsewhere
    });
    walker.onCharacter(fightIn(leading([brakkle, brigand], 1)));
    walker.onCharacter(leading([brakkle], 1));
    walker.onCharacter(elsewhere);
    walker.start(ROUTE, elsewhere);
    expect(moves(sent)).toEqual(['e']);
  });

  it('steps at once with Wait For Sneak at 0', () => {
    const clear = leading([brakkle]);
    const off = { ...CONFIG, party: { ...CONFIG.party, sneakWaitMs: 0 } };
    const { walker, sent } = walkerOn(
      { sneakersHere: () => ['Brakkle'], stateNow: () => clear },
      off
    );
    walker.onCharacter(fightIn(leading([brakkle, brigand])));
    walker.onCharacter(clear);
    walker.start(ROUTE, clear);
    expect(moves(sent)).toEqual(['e']);
  });

  it('holds nothing while running', () => {
    const clear = leading([brakkle]);
    const { walker, sent } = walkerOn({
      sneakersHere: () => ['Brakkle'],
      escaping: () => true,
      stateNow: () => clear
    });
    walker.onCharacter(fightIn(leading([brakkle, brigand])));
    walker.onCharacter(clear);
    walker.start(ROUTE, clear);
    expect(moves(sent)).toEqual(['e']);
  });
});
