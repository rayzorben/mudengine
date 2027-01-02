import { beforeEach, describe, expect, it } from 'vitest';

import { MemberWhere } from '../MemberWhere';
import { WhereAsks } from '../WhereAsks';
import { CONFIG } from '../walk/__tests__/walking';
import { t } from '../../app/i18n';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { REREAD_ROOM } from '../../../shared/commands';
import type { Block } from '../../../shared/blocks';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { RoomId } from '../../../shared/world';

/*
 * Rayzor and Yang on stock MajorMUD, OCI, 2026-12-02 19:28:59: the client
 * restarted with Rayzor's `n` out, both came back in 1/1037 with both records
 * saying 1/1038, and Rayzor walked south to 1038 as Yang entered the realm.
 */
const HALLWAY = '1/1037' as RoomId;
const DEAD_END = '1/1038' as RoomId;
const { replyMs: REPLY, whereAgainMs: AGAIN } = DEFAULT_INTERNAL.tuning.remotes;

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

function at(room: RoomId, here: string[] = [], over: Partial<CharacterState> = {}): CharacterState {
  const [map = null, number = null] = room.split('/').map(Number);
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, map, number, occupants: here.map(player) },
    ...over
  };
}

const missing = (target: string): Block =>
  ({ type: 'target-missing', groups: { target } }) as unknown as Block;

let now: number;
let away: string[];
let awaySince: number;
let online: boolean;
let lastSeen: RoomId | null;
let taken: boolean;
let asked: string[];
let queued: string[];
let notices: string[];
let asks: WhereAsks;
let where: MemberWhere;

function build(config = CONFIG): void {
  asks = new WhereAsks();
  where = new MemberWhere(
    config,
    {
      enqueue: (intent) => {
        queued.push(intent.command);
        return true;
      }
    },
    {
      get away() {
        return away;
      },
      awaySince: () => awaySince
    },
    {
      // As `Remotes.send` records each `@where` that goes, on the same clock.
      outstanding: (who) => asks.outstanding(who, now)
    },
    {
      notice: (message) => notices.push(message),
      ask: (who) => {
        if (taken) {
          asked.push(who);
          asks.asked(who, now);
        }
        return taken;
      },
      online: () => online,
      lastSeen: () => lastSeen
    },
    () => now
  );
}

beforeEach(() => {
  now = 1_000_000;
  away = ['Yang'];
  awaySince = now;
  online = true;
  lastSeen = DEAD_END;
  taken = true;
  asked = [];
  queued = [];
  notices = [];
  build();
});

describe('asking a member the party is owed back where they are', () => {
  it('asks once they are in the realm and not in the room, and says so', () => {
    online = false;
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual([]);
    online = true;
    where.onCharacter(at(HALLWAY));
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
    expect(notices).toEqual([
      t('automation.party.askWhere', { member: 'Yang' }),
      t('automation.party.memberEntered', { member: 'Yang' })
    ]);
  });

  // Rayzor and Yang, OCI, 2026-12-11 03:19:35: both came back into 6/978 and the room listed nobody.
  it('prints the room again with the first question of a connection, and only then', () => {
    where.onCharacter(at(HALLWAY));
    expect(queued).toEqual([REREAD_ROOM]);
    // Found and gone again: asked afresh, and the room is not printed a second time.
    where.onCharacter(at(HALLWAY, ['Yang']));
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang', 'Yang']);
    expect(queued).toEqual([REREAD_ROOM]);
    where.reset();
    where.onCharacter(at(HALLWAY));
    expect(queued).toEqual([REREAD_ROOM, REREAD_ROOM]);
  });

  // The positive control for each is the case above, on the same rig.
  it('asks nobody in the room, nobody while following, and nobody before the realm', () => {
    where.onCharacter(at(HALLWAY, ['Yang']));
    where.onCharacter(at(HALLWAY, [], { party: { ...EMPTY_CHARACTER.party, following: 'Soul' } }));
    where.onCharacter(at(HALLWAY, [], { phase: 'authenticating' }));
    expect(asked).toEqual([]);
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
  });

  it('asks nothing with automation off or remote control off', () => {
    for (const config of [
      { ...CONFIG, enabled: false },
      { ...CONFIG, remotes: { ...CONFIG.remotes, enabled: false } }
    ]) {
      build(config);
      where.onCharacter(at(HALLWAY));
      expect(where.unsettled('Yang')).toBe(false);
    }
    expect(asked).toEqual([]);
    build();
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
  });

  it('asks again when a command naming them is answered that they are not here, once whereAgainMs has passed', () => {
    where.onCharacter(at(HALLWAY));
    where.onBlock(missing('yang'));
    now += AGAIN - 1;
    where.onCharacter(at(DEAD_END));
    expect(asked).toEqual(['Yang']);
    now += 1;
    where.onCharacter(at(DEAD_END));
    where.onCharacter(at(DEAD_END));
    expect(asked).toEqual(['Yang', 'Yang']);
  });

  it('asks again on reaching the room they were last seen in without finding them', () => {
    where.onCharacter(at(HALLWAY));
    now += AGAIN;
    // Standing still asks nothing more: the positive control is the arrival below.
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
    where.onCharacter(at(DEAD_END));
    where.onCharacter(at(DEAD_END));
    expect(asked).toEqual(['Yang', 'Yang']);
  });

  it('reads a refusal that names somebody else as nothing', () => {
    where.onCharacter(at(HALLWAY));
    where.onBlock(missing('zombie'));
    now += AGAIN;
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
  });

  it('asks afresh a member who was found and is gone again', () => {
    where.onCharacter(at(HALLWAY));
    where.onCharacter(at(HALLWAY, ['Yang']));
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang', 'Yang']);
  });

  it('keeps the question owed when the queue did not take it', () => {
    taken = false;
    where.onCharacter(at(HALLWAY));
    expect(notices).toEqual([]);
    taken = true;
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
  });
});

describe('holding the walk to the room they were last seen in', () => {
  it('holds from entering the realm until replyMs has passed with nobody asked', () => {
    online = false;
    where.onCharacter(at(HALLWAY));
    expect(where.unsettled('Yang')).toBe(true);
    now += REPLY - 1;
    expect(where.unsettled('Yang')).toBe(true);
    now += 1;
    expect(where.unsettled('Yang')).toBe(false);
  });

  it('holds while their @where is out, and lets go at the answer or at replyMs', () => {
    where.onCharacter(at(HALLWAY));
    expect(where.unsettled('Yang')).toBe(true);
    asks.heard('Yang');
    expect(where.unsettled('Yang')).toBe(false);

    now += AGAIN;
    where.onBlock(missing('Yang'));
    where.onCharacter(at(HALLWAY));
    expect(where.unsettled('Yang')).toBe(true);
    now += REPLY;
    expect(where.unsettled('Yang')).toBe(false);
  });
});

describe('a member still away after Go Back For Member After', () => {
  const FETCH = CONFIG.party.fetchMinutes * 60_000;

  it('is asked again each time it runs, and only an answer from then on is fetched from any distance', () => {
    where.onCharacter(at(HALLWAY));
    where.answered('Yang', DEAD_END, at(HALLWAY));
    now += FETCH - 1;
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang']);
    expect(where.located('Yang')).toBeNull();
    now += 1;
    where.onCharacter(at(HALLWAY));
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang', 'Yang']);
    expect(where.located('Yang')).toBeNull();
    where.answered('Yang', DEAD_END, at(HALLWAY));
    expect(where.located('Yang')).toBe(now);
    now += FETCH;
    where.onCharacter(at(HALLWAY));
    expect(asked).toEqual(['Yang', 'Yang', 'Yang']);
    expect(where.located('Yang')).toBeNull();
  });
});

describe('a member who answers that they are in this room', () => {
  it('prints the room again when Also here: does not list them', () => {
    where.answered('Yang', HALLWAY, at(HALLWAY));
    expect(queued).toEqual([REREAD_ROOM]);
    expect(notices).toEqual([t('automation.party.memberSaysHere', { member: 'Yang' })]);
  });

  it('says why the room is not printed again with automation off', () => {
    build({ ...CONFIG, enabled: false });
    where.answered('Yang', HALLWAY, at(HALLWAY));
    expect(queued).toEqual([]);
    expect(notices).toEqual([t('automation.party.memberSaysHereOff', { member: 'Yang' })]);
  });

  // The positive control is the first case here.
  it('prints nothing for another room, a member already listed, or somebody not owed', () => {
    where.answered('Yang', DEAD_END, at(HALLWAY));
    where.answered('Yang', HALLWAY, at(HALLWAY, ['Yang']));
    where.answered('Soul', HALLWAY, at(HALLWAY));
    expect(queued).toEqual([]);
  });
});
