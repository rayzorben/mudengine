import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { Remotes } from '../Remotes';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import type { Block } from '../../../shared/blocks';

/*
 * Rayzor and Yang on MajorBBS, 2026-12-31 18:48:19: Yang joined in the Halls of
 * the Dead (1/2189), Rayzor went `u`, and the realm left Yang there with no
 * leave line, listing him in the party for the 101 steps that followed.
 */
const TEMPLE = 2189;
const HEALER = 527;
const HALL = 520;
const FOYER = 519;
const MINUTES = DEFAULT_CONFIG.automation.party.reinviteMinutes;

const config: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const occupant = (name: string): RoomOccupant => ({
  name,
  kind: 'player',
  disposition: null,
  uncertain: false,
  costly: 'never',
  charmed: false,
  petrified: false,
  hidden: false,
  free: false
});

const block = (type: string, groups: Record<string, string> = {}): Block =>
  ({
    type,
    domain: 'presence',
    raw: '',
    plain: '',
    text: '',
    groups,
    at: 0,
    seq: 1
  }) as unknown as Block;

/** Rayzor in room 1/`room` with `here`, Yang a joined member as the realm lists him. */
function state(room: number, here: string[] = []): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Rayzor',
    room: { ...base.room, map: 1, number: room, occupants: here.map(occupant) },
    party: { ...base.party, members: ['Rayzor', 'Yang'].map((name) => partyMember(name, {})) }
  };
}

let sent: string[];
let notices: string[];
let queue: CommandQueue;
let remotes: Remotes;

/** Steps into `room`, Yang's arrival printing behind the room when he `comes`. */
function step(room: number, comes: boolean): void {
  remotes.onCharacter(state(room));
  if (comes) remotes.onCharacter(state(room, ['Yang']));
  queue.notePrompt();
  vi.advanceTimersByTime(500);
}

/** Yang's answer to `@where` from 1/`room`, then the party list, which still prints him. */
function answers(room: number, standing: CharacterState): void {
  const message = `{Somewhere (Exits: U) (1/${room})}`;
  remotes.onBlock(block('conversation-telepath', { player: 'Yang', message }), standing);
  remotes.onBlock(block('party-roster'), standing);
  remotes.onCharacter(standing);
}

const asks = (): number => sent.filter((command) => command === '/Yang @where').length;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  queue = new CommandQueue(config, { send: (command) => sent.push(command) });
  remotes = new Remotes(config, queue, { notice: (message) => notices.push(message) });
  remotes.onCharacter(state(TEMPLE, ['Yang']));
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('a member the realm leaves standing and still lists', () => {
  it('is waited for as one left behind, and invited again where he stands though still listed', () => {
    step(HEALER, false);
    expect(asks()).toBe(0);
    step(HALL, false);
    expect(asks()).toBe(1);
    expect(sent).toContain(config.onPartyChange);
    answers(TEMPLE, state(HALL));
    expect(remotes.away).toEqual(['Yang']);
    expect(notices).toContain(
      t('automation.party.memberStranded', {
        member: 'Yang',
        address: `1/${TEMPLE}`,
        minutes: MINUTES
      })
    );
    // Another list that prints him is no sign he is back.
    remotes.onBlock(block('party-roster'), state(HALL));
    remotes.onCharacter(state(HALL));
    expect(remotes.away).toEqual(['Yang']);

    step(TEMPLE, true);
    expect(sent).toContain('invite Yang');
    // 19:45:17: the invite is answered, and no join line prints for one still listed.
    remotes.onBlock(block('party-invited', { player: 'Yang' }), state(TEMPLE, ['Yang']));
    remotes.onCharacter(state(TEMPLE, ['Yang']));
    expect(remotes.away).toEqual([]);
    step(HEALER, true);
    step(HALL, true);
    expect(asks()).toBe(1);
  });

  /* Brakkle behind Rayzor, Paradigm, 2026-12-28: thousands of steps and no arrival line. */
  it('is not one who follows unseen, who is asked once and not again until seen', () => {
    step(HEALER, false);
    step(HALL, false);
    expect(asks()).toBe(1);
    answers(HALL, state(HALL));
    step(FOYER, false);
    step(HALL, false);
    expect(remotes.away).toEqual([]);
    expect(asks()).toBe(1);
    step(HEALER, true);
    step(HALL, false);
    step(FOYER, false);
    expect(asks()).toBe(2);
  });

  it('is not one who answers from a room this character could not place', () => {
    step(HEALER, false);
    step(HALL, false);
    const unplaced = state(HALL);
    remotes.onCharacter({ ...unplaced, room: { ...unplaced.room, map: null, number: null } });
    answers(TEMPLE, state(FOYER));
    expect(remotes.away).toEqual([]);
    // Still not seen, he is asked again, and that answer counts.
    step(HALL, false);
    step(FOYER, false);
    expect(asks()).toBe(2);
    answers(TEMPLE, state(FOYER));
    expect(remotes.away).toEqual(['Yang']);
  });

  it('is waited for until a party list prints him, once he has hung up since', () => {
    step(HEALER, false);
    step(HALL, false);
    answers(TEMPLE, state(HALL));
    remotes.onBlock(block('player-disconnects', { player: 'Yang' }), state(HALL));
    // Back, and only invited: the answer to the invite is not him joining.
    remotes.onBlock(block('party-invited', { player: 'Yang' }), state(HALL));
    expect(remotes.away).toEqual(['Yang']);
  });
});
