import { beforeEach, describe, expect, it } from 'vitest';

import { RejoinAsk } from '../RejoinAsk';
import { CONFIG } from '../walk/__tests__/walking';
import { t } from '../../app/i18n';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

/*
 * Yang on stock MajorMUD, OCI, 2026-12-02 19:28:59: back from a restart with
 * `Also here: Rayzor.`, it sent `/Rayzor @invite`, Rayzor left south the same
 * second, no invitation came, and Yang asked nothing more.
 */
const REPLY = DEFAULT_INTERNAL.tuning.remotes.replyMs;

const player = (name: string): RoomOccupant => ({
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

function room(here: string[] = [], following: string | null = null): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Yang',
    room: { ...base.room, name: 'Crypt, Stone Hallway', occupants: here.map(player) },
    party: { ...base.party, following }
  };
}

let now: number;
let leader: string | null;
let sent: string[];
let notices: string[];
let ask: RejoinAsk;

beforeEach(() => {
  now = 1_000_000;
  leader = 'Rayzor';
  sent = [];
  notices = [];
  ask = new RejoinAsk(
    CONFIG,
    {
      get owedLeader() {
        return leader;
      }
    },
    {
      notice: (message) => notices.push(message),
      ask: (to, name) => {
        sent.push(`/${to} @${name}`);
        return true;
      }
    },
    () => now
  );
});

describe('asking the leader back after this character’s own hangup', () => {
  it('asks @invite of a leader in the first room read, and @comeback of one who is not', () => {
    ask.onCharacter(room(['Rayzor']));
    expect(sent).toEqual(['/Rayzor @invite']);
    ask.reset();
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite', '/Rayzor @comeback']);
  });

  it('asks @comeback once when no invitation followed the @invite and the leader has left the room', () => {
    ask.onCharacter(room(['Rayzor']));
    now += REPLY - 1;
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite']);
    now += 1;
    ask.onCharacter(room());
    now += REPLY;
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite', '/Rayzor @comeback']);
    expect(notices).toContain(t('automation.party.askComebackLater', { leader: 'Rayzor' }));
  });

  it('says why no @comeback follows when automation was switched off meanwhile', () => {
    ask.onCharacter(room(['Rayzor']));
    ask.configure({ ...CONFIG, enabled: false });
    now += REPLY;
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite']);
    expect(notices).toContain(t('automation.party.askSwitchedOff', { leader: 'Rayzor' }));
  });

  // The positive control for each is the case two above.
  it('asks nothing more of a leader who invited, who still stands here, or who is no longer owed', () => {
    ask.onCharacter(room(['Rayzor']));
    ask.onCharacter(room(['Rayzor'], 'Rayzor'));
    now += REPLY;
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite']);

    ask.reset();
    ask.onCharacter(room(['Rayzor']));
    now += REPLY;
    ask.onCharacter(room(['Rayzor']));
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite', '/Rayzor @invite']);

    ask.reset();
    ask.onCharacter(room(['Rayzor']));
    leader = null;
    now += REPLY;
    ask.onCharacter(room());
    expect(sent).toEqual(['/Rayzor @invite', '/Rayzor @invite', '/Rayzor @invite']);
  });
});
