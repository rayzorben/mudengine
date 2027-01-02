import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { PartyRejoin } from '../PartyRejoin';
import { Remotes } from '../Remotes';
import { CharacterTracker } from '../../parse/CharacterTracker';
import { Classifier } from '../../parse/Classifier';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { asUnderway, type CarriedParty } from '../../../shared/underway';
import type { Block } from '../../../shared/blocks';
import type { StreamLine } from '../../../shared/types';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';

const MINUTES = DEFAULT_CONFIG.automation.party.reinviteMinutes;
const LEADER_GAP = DEFAULT_INTERNAL.tuning.remotes.leaderDroppedMs;
const AGAIN = DEFAULT_INTERNAL.tuning.remotes.inviteSeenAgainMs;

const config: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  // Nothing granted, Auto-Join and the remotes switch off: a rejoin needs none of them.
  remotes: {
    ...DEFAULT_CONFIG.automation.remotes,
    enabled: false,
    autoJoin: false,
    players: {},
    party: []
  },
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const block = (type: string, groups: Record<string, string>): Block =>
  ({
    type,
    domain: 'presence',
    raw: '',
    plain: '',
    text: '',
    groups,
    confidence: 1,
    at: 0,
    seq: 1
  }) as unknown as Block;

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

const row = (name: string) => partyMember(name, { health: 1 });

/** Rayzor in room `room` with `here`; `members` joined, or following `following`. */
function state(
  room: number,
  here: string[],
  { members = [], following = null }: { members?: string[]; following?: string | null } = {}
): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  const listed = following === null ? members : [following, ...members];
  return {
    ...base,
    phase: 'in-game',
    name: 'Rayzor',
    room: { ...base.room, map: 7, number: room, occupants: here.map(occupant) },
    party: {
      ...base.party,
      following,
      members: listed.length === 0 ? [] : [row('Rayzor'), ...listed.map(row)]
    }
  };
}

let sent: string[];
let notices: string[];
let queue: CommandQueue;
let remotes: Remotes;
let writes: number;
const drain = (): void => void vi.advanceTimersByTime(500);

function make(over: Partial<AutomationConfig['party']> = {}): Remotes {
  const made = new Remotes({ ...config, party: { ...config.party, ...over } }, queue, {
    notice: (m) => notices.push(m)
  });
  made.party.writeWith(() => writes++);
  return made;
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  writes = 0;
  queue = new CommandQueue(config, { send: (command) => sent.push(command) });
  remotes = make();
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

/* 2026-10-25: Rayzor led Brakkle, the client restarted, and nobody invited Brakkle back. */
describe('leading, after this character reconnects', () => {
  it('invites every member the record carried once they are in the room, said', () => {
    remotes.party.carry(
      {
        kind: 'leading',
        members: [{ name: 'Brakkle', droppedAt: null, quit: false }]
      },
      true
    );
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toEqual(['invite Brakkle']);
    expect(notices).toEqual([
      t('automation.party.reformLeading', { members: 'Brakkle', minutes: MINUTES })
    ]);
  });

  /*
   * The user, 2026-12-18: a party is formed again only for a loop or a route it
   * was on. 2027-01-02: Yang reconnected after a death, started the nanati loop,
   * and set off without Rayzor; a loop started invites them back, unwaited for.
   */
  it('invites nobody back with no lap or route carried, until one starts', () => {
    remotes.party.carry(
      { kind: 'leading', members: [{ name: 'Soul', droppedAt: null, quit: false }] },
      false
    );
    remotes.onCharacter(state(754, ['Soul']));
    drain();
    expect(sent).toEqual([]);
    expect(remotes.away).toEqual([]);
    expect(notices).toEqual([t('automation.party.reformNotUnderway', { members: 'Soul' })]);
    remotes.huntStarted();
    remotes.onCharacter(state(755, ['Soul']));
    drain();
    expect(sent).toEqual(['invite Soul']);
    expect(remotes.away).toEqual([]);
    expect(notices).toContain(
      t('automation.party.reformOnStart', { members: 'Soul', minutes: MINUTES })
    );
  });

  it('owes nobody after the player types disband, said', () => {
    remotes.party.carry(
      { kind: 'leading', members: [{ name: 'Soul', droppedAt: null, quit: false }] },
      true
    );
    // Positive control: the member is owed before the disband.
    expect(remotes.away).toEqual(['Soul']);
    remotes.noteTyped('disband party');
    expect(remotes.away).toEqual([]);
    expect(remotes.party.carried).toBeNull();
    expect(notices).toContain(t('automation.party.disbandForgets', { who: 'Soul' }));
    remotes.onCharacter(state(754, ['Soul']));
    drain();
    // Only the listing that says whether the party is gone; no invite.
    expect(sent).toEqual([config.onPartyChange]);
  });

  it('counts nobody the player disbanded as left behind by the leave lines that follow', () => {
    // A leave line is counted only with the remotes switch on.
    remotes = new Remotes({ ...config, remotes: { ...config.remotes, enabled: true } }, queue, {
      notice: (m) => notices.push(m)
    });
    // Positive control: a leave line alone counts the member as just left.
    remotes.onBlock(block('party-left', { player: 'Yang' }), state(754, []));
    expect(remotes.partyOf('Yang', state(754, []))).toBe(true);
    remotes.noteTyped('disband party');
    expect(remotes.partyOf('Yang', state(754, []))).toBe(false);
    remotes.onBlock(block('party-left', { player: 'Soul' }), state(754, []));
    expect(remotes.partyOf('Soul', state(754, []))).toBe(false);
  });

  /* Ray, 2026-12-25: removed on the Party card, or their own `@forget`; the server answers a moment later. */
  it('owes nothing to a member removed, though still listed and hanging up before the answer', () => {
    const together = state(754, ['Soul'], { members: ['Soul'] });
    const hangsUp = (): void => {
      remotes.onBlock(block('party-left', { player: 'Soul' }), state(754, []));
      remotes.onBlock(block('player-disconnects', { player: 'Soul' }), state(754, []));
    };
    remotes.onCharacter(together);
    remotes.outForGood('Soul');
    remotes.onCharacter(together);
    hangsUp();
    expect(remotes.away).toEqual([]);
    // They walk back in, marked Invite When Seen or not: nobody invites them.
    remotes.onCharacter(state(754, []));
    remotes.onCharacter(state(754, ['Soul']));
    drain();
    expect(sent).not.toContain('invite Soul');
    // Joined again, they are a member like any other: the same hangup owes them.
    remotes.onBlock(block('party-joined', { player: 'Soul' }), together);
    remotes.onCharacter(together);
    hangsUp();
    expect(remotes.away).toEqual(['Soul']);
    expect(remotes.hungUp('Soul')).toBe(true);
  });

  it('counts a member kept after all as left behind by a leave line, as before', () => {
    remotes = new Remotes({ ...config, remotes: { ...config.remotes, enabled: true } }, queue, {
      notice: (m) => notices.push(m)
    });
    remotes.outForGood('Zimmer');
    remotes.takeBack('Zimmer', false);
    remotes.onBlock(block('party-left', { player: 'Zimmer' }), state(754, []));
    expect(remotes.partyOf('Zimmer', state(754, []))).toBe(true);
  });

  it('owes nobody the player let go of', () => {
    remotes.party.carry(
      { kind: 'leading', members: [{ name: 'Soul', droppedAt: null, quit: false }] },
      true
    );
    expect(remotes.away).toEqual(['Soul']);
    remotes.letGo(['Soul']);
    expect(remotes.away).toEqual([]);
    expect(remotes.party.carried).toBeNull();
  });

  it('carries the party it leads, and stops owing a member once they join', () => {
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    expect(remotes.party.carried).toEqual({
      kind: 'leading',
      members: [{ name: 'Brakkle', droppedAt: null, quit: false }]
    });
    expect(writes).toBe(1);
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    expect(writes).toBe(1);
  });

  it('gives a member up after the window, said, and invites nobody', () => {
    remotes.party.carry(
      {
        kind: 'leading',
        members: [{ name: 'Brakkle', droppedAt: null, quit: false }]
      },
      true
    );
    vi.advanceTimersByTime(MINUTES * 60_000 + 1);
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toEqual([]);
    expect(remotes.party.carried).toBeNull();
    expect(notices).toContain(
      t('automation.party.memberGaveUp', { member: 'Brakkle', minutes: MINUTES })
    );
  });

  it('owes nobody with the window at 0', () => {
    const off = make({ reinviteMinutes: 0 });
    off.party.carry(
      {
        kind: 'leading',
        members: [{ name: 'Brakkle', droppedAt: null, quit: false }]
      },
      true
    );
    off.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });
});

describe('leading, when a member hangs up or quits', () => {
  it('invites back a member who disconnected, not one who left', () => {
    remotes.onCharacter(state(754, ['Brakkle', 'Soul'], { members: ['Brakkle', 'Soul'] }));
    remotes.onBlock(block('party-left', { player: 'Soul' }), state(754, ['Brakkle', 'Soul']));
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, ['Soul']));
    expect(notices).toEqual([
      t('automation.party.memberDropped', { member: 'Brakkle', minutes: MINUTES })
    ]);
    remotes.onCharacter(state(754, []));
    // Both come back into the room; only the one the link dropped is invited.
    remotes.onCharacter(state(754, ['Brakkle', 'Soul']));
    drain();
    expect(sent).toEqual([config.onPartyChange, 'invite Brakkle']);
  });

  /* 2026-10-28, the user's log: the leave line comes first, and Brakkle was never invited back. */
  it('owes a member whose hangup follows their leave line, until a party list prints them', () => {
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle']));
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, []));
    remotes.onBlock(block('party-alone', {}), state(754, []));
    // The listing's prompt: the `par` the leave asked for is answered.
    queue.notePrompt();
    remotes.onCharacter(state(754, []));
    expect(remotes.away).toEqual(['Brakkle']);
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toEqual([config.onPartyChange, 'invite Brakkle']);
    // The join line alone is not the party whole: the list is asked, once.
    remotes.onBlock(block('party-joined', { player: 'Brakkle' }), state(754, ['Brakkle']));
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    drain();
    expect(sent).toEqual([config.onPartyChange, 'invite Brakkle', config.onPartyChange]);
    expect(remotes.away).toEqual(['Brakkle']);
    remotes.onBlock(block('party-roster', {}), state(754, ['Brakkle']));
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    expect(remotes.away).toEqual([]);
  });

  /* 2026-10-28, the user's second log: the disconnect line twice, and the room shown mid-fight. */
  it('owes a member once whose disconnect is printed twice', () => {
    remotes.onBlock(block('party-roster', {}), state(754, ['Brakkle']));
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle']));
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, []));
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, []));
    remotes.onBlock(block('party-alone', {}), state(754, []));
    remotes.onCharacter(state(754, []));
    expect(remotes.away).toEqual(['Brakkle']);
    expect(notices).toEqual([
      t('automation.party.memberDropped', { member: 'Brakkle', minutes: MINUTES })
    ]);
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toEqual([config.onPartyChange, 'invite Brakkle']);
  });

  it('does not owe a member who left long before they disconnect', () => {
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle']));
    vi.advanceTimersByTime(LEADER_GAP + 1);
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, []));
    expect(remotes.away).toEqual([]);
    expect(remotes.party.carried).toBeNull();
  });

  it('forgets a member the party list no longer prints, and keeps one who hung up', () => {
    remotes.onCharacter(state(754, ['Brakkle', 'Soul'], { members: ['Brakkle', 'Soul'] }));
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, ['Soul']));
    remotes.onBlock(block('party-alone', {}), state(754, []));
    remotes.onCharacter(state(754, []));
    expect(remotes.party.carried).toEqual({
      kind: 'leading',
      members: [{ name: 'Brakkle', droppedAt: Date.now(), quit: false }]
    });
  });

  /* 2026-11-02, the user's log: Brakkle left the Realm to train, came back, and was not invited. */
  it('invites back a member who left the Realm and came back, without the lap waiting for them', () => {
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle']));
    // 01:48:23 to 01:48:27 in the log.
    vi.advanceTimersByTime(4_000);
    remotes.onBlock(
      block('party-left', { disbanded: 'Your party has been disbanded' }),
      state(754, ['Brakkle'])
    );
    remotes.onBlock(block('player-exits', { player: 'Brakkle' }), state(754, []));
    expect(notices).toEqual([
      t('automation.party.memberQuit', { member: 'Brakkle', minutes: MINUTES })
    ]);
    remotes.onBlock(block('party-alone', {}), state(754, []));
    remotes.onCharacter(state(754, []));
    // Not waited for (the user, 2026-11-02), as a hangup is (above); still invited below.
    expect(remotes.away).toEqual([]);
    // `Brakkle walks into the room from nowhere.`
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toEqual([config.onPartyChange, 'invite Brakkle']);
  });

  it('still does not wait for a member who quit after this character reconnects', () => {
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle']));
    remotes.onBlock(block('player-exits', { player: 'Brakkle' }), state(754, []));
    remotes.party.carry(remotes.party.carried, true);
    remotes.onCharacter(state(754, []));
    expect(remotes.away).toEqual([]);
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toContain('invite Brakkle');
  });

  it('stops waiting for a member owed for a hangup who then quits', () => {
    remotes.onCharacter(state(754, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle']));
    remotes.onBlock(block('player-disconnects', { player: 'Brakkle' }), state(754, []));
    remotes.onCharacter(state(754, []));
    // Positive control: the hangup is waited for.
    expect(remotes.away).toEqual(['Brakkle']);
    remotes.onBlock(block('player-exits', { player: 'Brakkle' }), state(754, []));
    expect(remotes.away).toEqual([]);
    remotes.onCharacter(state(754, ['Brakkle']));
    drain();
    expect(sent).toContain('invite Brakkle');
  });

  it('does not owe a member who left the party long before they left the Realm', () => {
    remotes.onCharacter(state(754, ['Brakkle', 'Soul'], { members: ['Brakkle', 'Soul'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(754, ['Brakkle', 'Soul']));
    vi.advanceTimersByTime(LEADER_GAP + 1);
    remotes.onBlock(block('player-exits', { player: 'Brakkle' }), state(754, ['Soul']));
    remotes.onCharacter(state(754, ['Soul'], { members: ['Soul'] }));
    // Positive control: Soul is still carried, so the record was written after the quit.
    expect(remotes.party.carried).toEqual({
      kind: 'leading',
      members: [{ name: 'Soul', droppedAt: null, quit: false }]
    });
    remotes.onCharacter(state(754, ['Brakkle', 'Soul'], { members: ['Soul'] }));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });
});

/*
 * Rayzor on OCI, 2026-11-04 07:47: Brakkle was webbed, dropped from the party
 * as Rayzor stepped off, and asked `@comeback`. The wait for his join gave up
 * after 2 min, and the lap walked through his room 24 times without an invite.
 */
describe('leading, when a member is left behind', () => {
  // Leave lines are read under the remotes switch, as `@comeback` is.
  beforeEach(() => {
    remotes = new Remotes({ ...config, remotes: { ...config.remotes, enabled: true } }, queue, {
      notice: (m) => notices.push(m)
    });
  });

  it('owes them as a hangup is: waited for, invited on meeting, until a party list prints them', () => {
    remotes.onCharacter(state(733, ['Brakkle'], { members: ['Brakkle'] }));
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(734, []));
    remotes.onCharacter(state(734, []));
    expect(remotes.away).toEqual([]);
    remotes.leftBehind('Brakkle', state(734, []), false);
    expect(remotes.away).toEqual(['Brakkle']);
    expect(notices).toEqual([
      t('automation.party.memberBehind', { member: 'Brakkle', minutes: MINUTES })
    ]);
    // Said once: a second ask for the same member owes nothing new.
    remotes.leftBehind('Brakkle', state(734, []), true);
    expect(notices).toHaveLength(1);
    remotes.onCharacter(state(733, ['Brakkle']));
    drain();
    expect(sent).toEqual(['invite Brakkle']);
    remotes.onBlock(block('party-roster', {}), state(733, ['Brakkle']));
    remotes.onCharacter(state(733, ['Brakkle'], { members: ['Brakkle'] }));
    expect(remotes.away).toEqual([]);
  });

  it('owes nobody while following, or with the window at 0', () => {
    remotes.onCharacter(state(733, ['Soul'], { following: 'Soul' }));
    remotes.leftBehind('Brakkle', state(733, ['Soul'], { following: 'Soul' }), true);
    expect(remotes.away).toEqual([]);
    const off = make({ reinviteMinutes: 0 });
    off.leftBehind('Brakkle', state(733, []), true);
    expect(off.away).toEqual([]);
    expect(notices).toEqual([]);
  });

  /* Rayzor was held, asked Soul back and was dropped with no leave line; only `party` said so (2027-01-01). */
  it('owes a member still joined who asked, once the party list leaves them out', () => {
    const both = { members: ['Brakkle', 'Soul'] };
    remotes.onCharacter(state(733, ['Brakkle', 'Soul'], both));
    remotes.leftBehind('Brakkle', state(734, ['Soul'], both), false);
    expect(remotes.away).toEqual([]);
    remotes.onBlock(block('party-roster', {}), state(734, ['Soul'], both));
    remotes.onCharacter(state(734, ['Soul'], { members: ['Soul'] }));
    expect(remotes.away).toEqual(['Brakkle']);
    // Left out of the list without asking, a member is owed nothing.
    remotes.onBlock(block('party-roster', {}), state(734, []));
    remotes.onCharacter(state(734, []));
    expect(remotes.away).toEqual(['Brakkle']);
  });

  it('owes nobody the realm did not drop: a stranger, or a member still joined', () => {
    // A player granted @comeback who was never in the party.
    remotes.leftBehind('Soul', state(733, []), false);
    // A member still in the party asking to be walked to.
    remotes.onCharacter(state(733, [], { members: ['Brakkle'] }));
    remotes.leftBehind('Brakkle', state(733, [], { members: ['Brakkle'] }), false);
    expect(remotes.away).toEqual([]);
    expect(notices).toEqual([]);
    // A drop just read owes them though the state still lists them joined.
    remotes.leftBehind('Brakkle', state(733, [], { members: ['Brakkle'] }), true);
    expect(remotes.away).toEqual(['Brakkle']);
    remotes.onBlock(block('party-roster', {}), state(733, ['Brakkle']));
    remotes.onCharacter(state(733, ['Brakkle'], { members: ['Brakkle'] }));
    expect(remotes.away).toEqual([]);
    // The positive control: the same member once the realm has dropped them.
    remotes.onBlock(block('party-left', { player: 'Brakkle' }), state(734, []));
    remotes.leftBehind('Brakkle', state(734, []), false);
    expect(remotes.away).toEqual(['Brakkle']);
  });
});

describe('following, when the leader hangs up or quits', () => {
  const leaderHangsUp = (): void => {
    remotes.onCharacter(state(754, ['Rand'], { following: 'Rand' }));
    remotes.onBlock(block('party-left', { leader: 'Rand' }), state(754, ['Rand']));
    remotes.onBlock(block('player-disconnects', { player: 'Rand' }), state(754, []));
  };

  it('joins them again when they invite, with Auto-Join off and nothing granted', () => {
    leaderHangsUp();
    expect(notices).toEqual([
      t('automation.party.leaderDropped', { leader: 'Rand', minutes: MINUTES })
    ]);
    remotes.onBlock(block('party-invited', { leader: 'Rand' }), state(754, ['Rand']));
    // Positive control for the switch: somebody else's invitation is still left alone.
    remotes.onBlock(block('party-invited', { leader: 'Soul' }), state(754, ['Rand']));
    drain();
    expect(sent).toEqual(['join Rand']);
  });

  it('does not join a leader denied @join by name', () => {
    const denied = new Remotes(
      {
        ...config,
        remotes: {
          ...config.remotes,
          players: {
            rand: {
              allow: [],
              deny: ['join'],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            }
          }
        }
      },
      queue,
      { notice: (m) => notices.push(m) }
    );
    remotes = denied;
    leaderHangsUp();
    denied.onBlock(block('party-invited', { leader: 'Rand' }), state(754, ['Rand']));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.autoJoinDenied', { from: 'Rand' }));
  });

  it('joins a leader again who left the Realm and came back', () => {
    remotes.onCharacter(state(754, ['Rand'], { following: 'Rand' }));
    remotes.onBlock(block('party-left', { leader: 'Rand' }), state(754, ['Rand']));
    vi.advanceTimersByTime(4_000);
    remotes.onBlock(block('player-exits', { player: 'Rand' }), state(754, []));
    expect(notices).toEqual([
      t('automation.party.leaderQuit', { leader: 'Rand', minutes: MINUTES })
    ]);
    remotes.onBlock(block('party-invited', { leader: 'Rand' }), state(754, ['Rand']));
    drain();
    expect(sent).toEqual(['join Rand']);
  });

  /* OmniverseBBS, 2026-12-18 02:41:16: Rayzor trained, and Soul read only `Rayzor just left the Realm.` */
  it('joins a leader again who left the Realm with no leave line', () => {
    remotes.onCharacter(state(754, ['Rand'], { following: 'Rand' }));
    remotes.onBlock(block('player-exits', { player: 'Rand' }), state(754, []));
    expect(notices).toEqual([
      t('automation.party.leaderQuit', { leader: 'Rand', minutes: MINUTES })
    ]);
    // Inviting the leader back makes this character the leader, and owes nothing more.
    remotes.onCharacter(state(754, ['Rand'], { members: ['Rand'] }));
    expect(remotes.party.carried).toEqual({
      kind: 'leading',
      members: [{ name: 'Rand', droppedAt: null, quit: false }]
    });
  });

  it('does not count a leader left long before they disconnect', () => {
    remotes.onCharacter(state(754, ['Rand'], { following: 'Rand' }));
    remotes.onBlock(block('party-left', { leader: 'Rand' }), state(754, ['Rand']));
    vi.advanceTimersByTime(LEADER_GAP + 1);
    remotes.onBlock(block('player-disconnects', { player: 'Rand' }), state(754, []));
    remotes.onBlock(block('party-invited', { leader: 'Rand' }), state(754, ['Rand']));
    drain();
    expect(sent).toEqual([]);
    expect(remotes.party.carried).toBeNull();
  });

  it('joins the leader the record carried after this character reconnects', () => {
    remotes.party.carry(
      {
        kind: 'following',
        leader: { name: 'Rand', droppedAt: null, quit: false }
      },
      true
    );
    expect(notices).toEqual([
      t('automation.party.reformFollowing', { leader: 'Rand', minutes: MINUTES })
    ]);
    remotes.onBlock(block('party-invited', { leader: 'Rand' }), state(754, ['Rand']));
    drain();
    expect(sent).toEqual(['join Rand']);
  });
});

/*
 * MajorBBS, 2026-12-11 08:57:22: Rayzor said `@panic!` and went `sys go sil`.
 * Yang read `Rayzor says "@panic!"` then `You are no longer following Rayzor.`;
 * Rayzor read no leave line, only `You are not in a party at the present time.`
 * Neither owed the other anything, and they stood apart until invited by hand.
 */
describe('when the leader teleports out on low health', () => {
  const panic = (from: string): Block =>
    ({
      ...block('conversation-local', { player: from, message: '@panic!' }),
      domain: 'conversation'
    }) as Block;
  // `@panic!` is read under the remotes switch, as `@comeback` is.
  beforeEach(() => {
    remotes = new Remotes({ ...config, remotes: { ...config.remotes, enabled: true } }, queue, {
      notice: (m) => notices.push(m)
    });
  });

  it('following, joins the leader again when they invite, refused or not', () => {
    const following = state(946, ['Rand'], { following: 'Rand' });
    remotes.onCharacter(following);
    remotes.onBlock(panic('Rand'), following);
    remotes.onBlock(block('party-left', { leader: 'Rand' }), state(946, []));
    remotes.onCharacter(state(946, []));
    expect(notices).toContain(
      t('automation.party.leaderTeleported', { leader: 'Rand', minutes: MINUTES })
    );
    remotes.onBlock(block('party-invited', { leader: 'Rand' }), state(946, ['Rand']));
    drain();
    expect(sent).toContain('join Rand');
  });

  it('following, owes nothing to a leader who left long after saying it, or to anyone else who said it', () => {
    const following = state(946, ['Rand', 'Soul'], { following: 'Rand' });
    remotes.onCharacter(following);
    remotes.onBlock(panic('Soul'), following);
    remotes.onBlock(panic('Rand'), following);
    vi.advanceTimersByTime(LEADER_GAP + 1);
    remotes.onBlock(block('party-left', { leader: 'Rand' }), state(946, []));
    remotes.onCharacter(state(946, []));
    remotes.onBlock(block('party-invited', { leader: 'Rand' }), state(946, ['Rand']));
    drain();
    expect(sent).not.toContain('join Rand');
    expect(remotes.party.carried).toBeNull();
  });

  it('leading, owes a member the teleport dropped with no leave line, and invites them on meeting', () => {
    remotes.onCharacter(state(946, ['Yang'], { members: ['Yang'] }));
    remotes.leftBehind('Yang', state(2189, [], { members: ['Yang'] }), true);
    expect(remotes.away).toEqual(['Yang']);
    expect(notices).toEqual([
      t('automation.party.memberBehind', { member: 'Yang', minutes: MINUTES })
    ]);
    remotes.onBlock(block('party-alone', {}), state(2189, []));
    remotes.onCharacter(state(2189, []));
    expect(remotes.away).toEqual(['Yang']);
    remotes.onCharacter(state(2189, ['Yang']));
    drain();
    expect(sent).toContain('invite Yang');
  });
});

/*
 * Rayzor, MajorBBS, 2027-01-01 20:16:34 UTC: `sys go sil` typed beside Yang, who
 * was sent the same. The party list dropped Yang with no leave line, and no
 * invite went for 11 minutes.
 */
describe('leading, when the player types a town teleport', () => {
  const joined = (room: number, here: string[]) => state(room, here, { members: ['Yang'] });

  it('asks for the party list behind it, and invites the member it leaves out', () => {
    remotes.onCharacter(joined(946, ['Yang']));
    remotes.noteTyped('sys go sil');
    drain();
    expect(sent).not.toContain('party');
    remotes.onCharacter(joined(2189, ['Yang']));
    drain();
    expect(sent).toContain('party');
    remotes.onBlock(block('party-alone', {}), state(2189, ['Yang']));
    remotes.onCharacter(state(2189, ['Yang']));
    drain();
    expect(sent).toContain('invite Yang');
  });
});

/* 2026-11-13: Yang came back in the Dragon Nest with Nito gone and stood until `/nito @comeback` was typed. */
describe('following, the first room after this character reconnects', () => {
  const read = (here: string[]): CharacterState => {
    const shown = state(754, here);
    return { ...shown, room: { ...shown.room, name: 'Magma River, Dragon Nest' } };
  };
  const carryRand = (): void =>
    remotes.party.carry(
      {
        kind: 'following',
        leader: { name: 'Rand', droppedAt: null, quit: false }
      },
      true
    );

  it('asks the leader to @invite when they are in the room, said', () => {
    carryRand();
    remotes.onCharacter(read(['Rand']));
    drain();
    expect(sent).toEqual(['/Rand @invite']);
    expect(notices).toContain(t('automation.party.askInvite', { leader: 'Rand' }));
  });

  it('asks the leader to @comeback when they are not, once a connection', () => {
    carryRand();
    remotes.onCharacter(read([]));
    remotes.onCharacter(read(['Soul']));
    drain();
    expect(sent).toEqual(['/Rand @comeback']);
    expect(notices).toContain(t('automation.party.askComeback', { leader: 'Rand' }));
    remotes.reset();
    remotes.onCharacter(read([]));
    drain();
    expect(sent).toEqual(['/Rand @comeback', '/Rand @comeback']);
  });

  it('waits for the room the server prints, not the one remembered from before the dial', () => {
    carryRand();
    remotes.onCharacter(state(754, []));
    const remembered = read([]);
    remotes.onCharacter({ ...remembered, room: { ...remembered.room, resolvedBy: 'remembered' } });
    drain();
    expect(sent).toEqual([]);
    remotes.onCharacter(read(['Rand']));
    drain();
    expect(sent).toEqual(['/Rand @invite']);
  });

  it('asks nothing once the leader has taken this character back', () => {
    carryRand();
    const following = read(['Rand']);
    remotes.onCharacter({ ...following, party: state(754, [], { following: 'Rand' }).party });
    drain();
    expect(sent).toEqual([]);
    // Positive control: out of the party on the next connection's first room, the ask goes.
    remotes.party.carry(
      {
        kind: 'following',
        leader: { name: 'Rand', droppedAt: null, quit: false }
      },
      true
    );
    remotes.reset();
    remotes.onCharacter(read(['Rand']));
    drain();
    expect(sent).toEqual(['/Rand @invite']);
  });

  it('asks nobody for a leader who hung up after the first room, or with the master switch off', () => {
    remotes.onCharacter(read(['Rand']));
    remotes.onCharacter({ ...read(['Rand']), party: state(754, [], { following: 'Rand' }).party });
    remotes.onBlock(block('party-left', { leader: 'Rand' }), read(['Rand']));
    remotes.onBlock(block('player-disconnects', { player: 'Rand' }), read([]));
    // Positive control: the leader is owed, and only the ask is withheld.
    expect(notices).toEqual([
      t('automation.party.leaderDropped', { leader: 'Rand', minutes: MINUTES })
    ]);
    remotes.onCharacter(read([]));
    const off = new Remotes({ ...config, enabled: false }, queue, {
      notice: (m) => notices.push(m)
    });
    off.party.carry(
      { kind: 'following', leader: { name: 'Rand', droppedAt: null, quit: false } },
      true
    );
    off.onCharacter(read([]));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.party.askSwitchedOff', { leader: 'Rand' }));
  });
});

/*
 * Rayzor and Yang on MajorBBS, 2026-12-28 03:48:26
 * (`2026-12-28_03-25-28_rayzormajor.mudcap.jsonl`, t 1371475 to 1382313):
 * both teleported out beside each other. The realm printed no leave line, the
 * temple listed Yang while the party state still held them, and the party
 * list that emptied it changed nobody in the room. No `invite Yang` went for
 * 19 minutes. The lines are the capture's, in its order, through the
 * classifier and the tracker as `SessionManager.publishLine` runs them.
 */
describe('leading, after a teleport out beside a member', () => {
  const PROMPT = '[HP=47/180,MA=177/220,Exp=12380744,Need=1588752,Wealth=1532212]:';
  const TEMPLE = ['Temple, Halls of the Dead', 'Also here: Yang.', 'Obvious exits: up', PROMPT];
  const invites = (): string[] => sent.filter((command) => command === 'invite Yang');

  function session(): { feed: (...lines: string[]) => void; typed: (command: string) => void } {
    const tracker = new CharacterTracker();
    const classifier = new Classifier({
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: () => undefined
    });
    let seq = 0;
    const one = (plain: string): void => {
      seq += 1;
      const terminator = plain === PROMPT ? 'flush' : 'newline';
      const line: StreamLine = { seq, at: Date.now(), text: plain, plain, terminator };
      const { block, batch } = classifier.classify(line);
      const lineChanged = tracker.apply(block);
      const batchChanged = batch ? tracker.apply(batch, batch.rows) : false;
      remotes.onBlock(block, tracker.current);
      if (batch) remotes.onBlock(batch, tracker.current);
      if (lineChanged || batchChanged) remotes.onCharacter(tracker.current);
    };
    return {
      feed: (...lines) => lines.forEach(one),
      typed: (command) => {
        tracker.observeCommand(command);
        classifier.observeCommand(command);
        one(command);
      }
    };
  }

  it('invites the member once the party list says the party is gone, and again only after the wait', () => {
    const { feed, typed } = session();
    // The who list is what says Yang is a player (t 105877).
    typed('who');
    feed(
      '         Current Adventurers',
      '         ===================',
      '',
      '    Good Rayzor Blade              -  Theurgist  of *TRU*  ',
      '    Good Yang Yin                  -  Parson  of *TRU*  ',
      '',
      PROMPT
    );
    feed(
      'The following people are in your travel party:',
      '  Yang Yin                       (Priest)     [M: 70%] [H: 89%]   - Backrank',
      '  Rayzor Blade                   (Mage)       [M: 84%] [H: 60%]   - Frontrank',
      PROMPT,
      'White Corridor',
      'Also here: nanati bladesman.',
      'Obvious exits: north, south, east, west',
      PROMPT,
      'Yang walks into the room from the north.',
      PROMPT
    );
    typed('.@panic!');
    typed('break');
    typed('sys go sil');
    feed('You say "@panic!"', PROMPT, '*Combat Off*', PROMPT);
    feed('Temple, Halls of the Dead', 'Obvious exits: up');
    // `Travel`'s call for the member its own teleport left, where the capture has the notice.
    remotes.leftBehind('Yang', state(2189, []), true);
    expect(notices).toContain(
      t('automation.party.memberBehind', { member: 'Yang', minutes: MINUTES })
    );
    feed(PROMPT);
    typed('/Yang @where');
    feed(...TEMPLE);
    typed('party');
    feed('--- Telepath Sent to Yang ---', PROMPT);
    drain();
    // Listed in the room while the party state still holds them: nothing to send yet.
    expect(invites()).toEqual([]);

    feed(
      'You are not in a party at the present time.',
      '  Rayzor Blade                   (Mage)       [M: 80%] [H: 26%]   - Midrank',
      PROMPT
    );
    feed(...TEMPLE, 'Yang telepaths: {Temple, Halls of the Dead (Exits: U) (1/2189)}', PROMPT);
    drain();
    expect(invites()).toEqual(['invite Yang']);

    // The invite unanswered and both resting: the room printed again sends none inside the wait.
    feed('You are now resting.', PROMPT, 'Yang stops to rest.', PROMPT, ...TEMPLE);
    drain();
    expect(invites()).toHaveLength(1);
    vi.advanceTimersByTime(AGAIN);
    feed('[HP=51/180,MA=196/220,Exp=12380744,Need=1588752,Wealth=1532212 (Resting) ]:');
    drain();
    expect(invites()).toHaveLength(2);
  });
});

describe('the carried party on disk', () => {
  it('reads back what was written, and nothing from a malformed record', () => {
    const party: CarriedParty = {
      kind: 'leading',
      members: [{ name: 'Brakkle', droppedAt: 5, quit: false }]
    };
    expect(asUnderway({ party }).party).toEqual(party);
    expect(
      asUnderway({ party: { kind: 'leading', members: [{ name: 'two words' }] } }).party
    ).toBeNull();
    expect(asUnderway({ party: { kind: 'following' } }).party).toBeNull();
    expect(asUnderway({}).party).toBeNull();
  });

  it('keeps a member the party had already lost on the clock it lost them', () => {
    const rejoin = new PartyRejoin(config, {}, () => 10 * 60_000);
    rejoin.carry(
      { kind: 'leading', members: [{ name: 'Brakkle', droppedAt: 1, quit: false }] },
      true
    );
    expect(rejoin.carried).toEqual({
      kind: 'leading',
      members: [{ name: 'Brakkle', droppedAt: 1, quit: false }]
    });
  });
});
