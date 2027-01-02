import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { PartyRegroup, type PartyRegroupEvents } from '../PartyRegroup';
import { PortalArrivals } from '../PortalArrivals';
import { partyListingIntent } from '../PartyListing';
import { Walker } from '../Walker';
import { CONFIG, routeOf, stepOf } from '../walk/__tests__/walking';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import type { Block } from '../../../shared/blocks';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { t } from '../../app/i18n';
import type { DecisionKind } from '../../../shared/decisionSettings';

const PAR = DEFAULT_CONFIG.automation.onPartyChange;
const TUNING = DEFAULT_INTERNAL.tuning;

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

/** Leading `members` in `room`, with `here` standing in it (every member, unless said). */
function state(
  room: string,
  members: string[],
  here: string[] = members,
  following: string | null = null
): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  const [map, number] = room.split('/').map(Number);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    room: { ...base.room, map: map!, number: number!, occupants: here.map(occupant) },
    party: {
      ...base.party,
      following,
      members: ['Vaelor', ...members].map((name) => partyMember(name, { health: 1 }))
    }
  };
}

/** The far side of the portal every case here goes through. */
const far = state('3/681', [], []);

const listing = {
  type: 'party-roster',
  seq: 1,
  at: 0,
  domain: 'status',
  groups: {}
} as unknown as Block;

/* Todo 839: the leader says @party before a portal, and waits for the party on the far side. */
describe('leading the party through a portal', () => {
  let sent: string[];
  let queue: CommandQueue;
  const config = (party: Partial<AutomationConfig['party']> = {}): AutomationConfig => ({
    ...CONFIG,
    pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 },
    party: { ...DEFAULT_CONFIG.automation.party, ...party }
  });
  const drain = (): void => void vi.advanceTimersByTime(500);
  const regroup = (
    party: Partial<AutomationConfig['party']> = {},
    events: PartyRegroupEvents = {}
  ): PartyRegroup => new PartyRegroup(config(party), queue, events);

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    queue = new CommandQueue(config(), { send: (command) => sent.push(command) });
  });
  afterEach(() => {
    queue.dispose();
    vi.useRealTimers();
  });

  it('says @party before a portal, and nothing before a compass step', () => {
    const it = regroup();
    it.stepping('n', 'n', '3/26', state('3/25', ['Soul']));
    expect(it.regrouping(far)).toBe(false);
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    drain();
    expect(sent).toEqual(['.@party go vortex']);
    // Held from the step, not the landing (see the walker's order below), and
    // never in the room being left.
    expect(it.regrouping(far)).toBe(true);
    expect(it.regrouping(state('3/25', ['Soul']))).toBe(false);
    it.dispose();
  });

  /* Todo 67: a compass exit whose cast lands in one room takes the party over and out of it. */
  it('regroups behind an exit whose spell lands in one room, with no say', () => {
    const hall = { spell: 1257, name: 'marble room', map: 17, low: 3042, high: 3042 };
    const it = regroup();
    it.stepping('e', 'e', '17/3042', state('17/3082', ['Soul']), hall);
    drain();
    expect(it.regrouping(state('17/3042', [], []))).toBe(true);
    // The exit table's room comes first, read twice, and the cast moves the party on from it.
    it.onCharacter(state('17/3043', ['Soul']));
    it.onCharacter(state('17/3043', ['Soul']));
    expect(it.regrouping(state('17/3043', ['Soul']))).toBe(true);
    it.onCharacter(state('17/3042', [], ['Soul']));
    it.onBlock(listing);
    it.onCharacter(state('17/3042', [], ['Soul']));
    drain();
    expect(sent).toEqual([PAR, '', 'invite Soul']);
    it.onCharacter(state('17/3042', ['Soul']));
    expect(it.regrouping(state('17/3042', ['Soul']))).toBe(false);
  });

  it('stops waiting when such an exit ends somewhere past the one room it passes through', () => {
    const hall = { spell: 1257, name: 'marble room', map: 17, low: 3042, high: 3042 };
    const it = regroup();
    it.stepping('e', 'e', '17/3042', state('17/3082', ['Soul']), hall);
    it.onCharacter(state('17/3043', ['Soul']));
    expect(it.regrouping(state('17/3043', ['Soul']))).toBe(true);
    it.onCharacter(state('17/3044', ['Soul']));
    expect(it.regrouping(state('17/3044', ['Soul']))).toBe(false);
  });

  it('regroups behind such an exit with the @party say switched off', () => {
    const hall = { spell: 1257, name: 'marble room', map: 17, low: 3042, high: 3042 };
    const it = regroup({ relayPortals: false });
    it.stepping('e', 'e', '17/3042', state('17/3082', ['Soul']), hall);
    expect(it.regrouping(state('17/3042', [], []))).toBe(true);
    it.dispose();
  });

  it('holds nothing for a draw, where each member lands somewhere of their own, and says so once', () => {
    const draw = { spell: 599, name: 'asylum', map: 9, low: 1250, high: 1273 };
    const notices: string[] = [];
    const it = new PartyRegroup(config(), queue, { notice: (message) => notices.push(message) });
    it.stepping('w', 'w', '9/1281', state('9/1223', ['Soul']), draw);
    // The same step sent again after a fight recalled it.
    it.stepping('w', 'w', '9/1281', state('9/1223', ['Soul']), draw);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.party.apart', { members: 'Soul' })]);
    expect(it.regrouping(state('9/1260', [], []))).toBe(false);
    // Back at the exit on the next lap, it is said again.
    it.onCharacter(state('9/1260', [], []));
    it.stepping('w', 'w', '9/1281', state('9/1223', ['Soul']), draw);
    expect(notices).toHaveLength(2);
  });

  it('says nothing following, alone, or switched off', () => {
    regroup().stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul'], ['Soul'], 'Soul'));
    regroup().stepping('go vortex', 'portal', '3/681', state('3/25', []));
    regroup({ relayPortals: false }).stepping(
      'go vortex',
      'portal',
      '3/681',
      state('3/25', ['Soul'])
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('asks for the listing on landing, invites back a member here and out of the party, and waits', () => {
    const it = regroup();
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul', 'Yang']));
    it.onCharacter(state('3/681', [], []));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR, '']);
    expect(it.regrouping(far)).toBe(true);

    // Before the listing answers, the roster is the old room's: nothing is judged.
    it.onCharacter(state('3/681', [], ['Soul']));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR, '']);

    it.onBlock(listing);
    it.onCharacter(state('3/681', [], ['Soul']));
    it.onCharacter(state('3/681', [], ['Soul']));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR, '', 'invite Soul']);
    expect(it.regrouping(far)).toBe(true);

    it.onCharacter(state('3/681', ['Soul', 'Yang']));
    expect(it.regrouping(far)).toBe(false);
  });

  /*
   * Rayzor on OCI, 2026-10-31: the walk chose `go hole` on the room's prompt,
   * a line before `Brakkle walks into the room`. The server had moved Brakkle
   * with him; the room roster had not caught up, so nobody was told.
   */
  it('tells a member the room has not shown yet, since the server moved them with the leader', () => {
    const it = regroup();
    // Brakkle was seen one room back; his arrival here has not printed yet.
    it.onCharacter(state('3/24', ['Brakkle']));
    it.stepping('go hole', 'portal', '3/681', state('3/25', ['Brakkle'], []));
    drain();
    expect(sent).toEqual(['.@party go hole']);
    expect(it.regrouping(far)).toBe(true);
    it.onCharacter(state('3/681', [], []));
    drain();
    expect(sent).toEqual(['.@party go hole', PAR, '']);
    it.onBlock(listing);
    it.onCharacter(state('3/681', [], ['Brakkle']));
    drain();
    expect(sent).toEqual(['.@party go hole', PAR, '', 'invite Brakkle']);
    expect(it.regrouping(far)).toBe(true);
    it.onCharacter(state('3/681', ['Brakkle']));
    expect(it.regrouping(far)).toBe(false);
  });

  /*
   * Festus on OCI, 2026-11-27: Cretin sneaked from three rooms before the
   * hole, so no room after showed him, and `go hole` waited for nobody.
   */
  it('waits for a member seen since joining, though a sneaking follower shows in no room', () => {
    const notices: string[] = [];
    const it = new PartyRegroup(config(), queue, { notice: (message) => notices.push(message) });
    it.onCharacter(state('1/627', ['Cretin']));
    it.onCharacter(state('1/628', ['Cretin'], []));
    it.onCharacter(state('1/629', ['Cretin'], []));
    it.stepping('go hole', 'portal', '1/1617', state('1/630', ['Cretin'], []));
    drain();
    expect(sent).toEqual(['.@party go hole']);
    expect(notices).toEqual([t('automation.party.regroupingUntilBack', { members: 'Cretin' })]);
    expect(it.regrouping(state('1/1617', [], []))).toBe(true);
    it.onCharacter(state('1/1617', [], []));
    it.onBlock(listing);
    it.onCharacter(state('1/1617', [], ['Cretin']));
    drain();
    expect(sent).toEqual(['.@party go hole', PAR, '', 'invite Cretin']);
    it.onCharacter(state('1/1617', ['Cretin']));
    expect(it.regrouping(state('1/1617', ['Cretin']))).toBe(false);
  });

  it('forgets a member who left the party', () => {
    const it = regroup();
    it.onCharacter(state('3/24', ['Soul']));
    it.onCharacter(state('3/24', [], []));
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul'], []));
    drain();
    expect(sent).toEqual(['.@party go vortex']);
    expect(it.regrouping(far)).toBe(false);
  });

  /*
   * Rayzor on OCI, 2026-11-06: Brakkle followed the potion of levitation up
   * the waterfall in the room script's own words, which read as nothing, and
   * the wait did not see him for 36 seconds.
   */
  it("shows the room again once for a member's arrival it cannot read", () => {
    const it = regroup();
    it.stepping('use potion of levitation', 'portal', '3/681', state('3/25', ['Brakkle']));
    it.onCharacter(state('3/681', [], []));
    it.onBlock(listing);
    drain();
    expect(sent).toEqual(['.@party use potion of levitation', PAR, '']);
    const floats = (text: string): Block =>
      ({ type: 'unknown', seq: 2, at: 0, domain: 'unknown', groups: {}, text }) as unknown as Block;
    it.onBlock(floats('A cool breeze blows through the room.'));
    it.onBlock(floats('Brakkle floats up through the hole which the Silver river thunders into.'));
    it.onBlock(floats('Brakkle floats up through the hole which the Silver river thunders into.'));
    drain();
    expect(sent).toEqual(['.@party use potion of levitation', PAR, '', '']);
    it.onCharacter(state('3/681', [], ['Brakkle']));
    drain();
    expect(sent.at(-1)).toBe('invite Brakkle');
    it.dispose();
  });

  /* On review: a `party` asked before the move answers for the old room, so the landing asks its own. */
  it('asks its own listing on landing past one sent before the move and still unanswered', () => {
    const it = regroup();
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    queue.offer(partyListingIntent(config(), 'party-change'));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR]);
    it.onCharacter(state('3/681', [], []));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR, PAR, '']);
    // And one asked after the landing is shared.
    queue.offer(partyListingIntent(config(), 'party-change'));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR, PAR, '']);
    it.dispose();
  });

  it('tells a member no room has shown lately, and does not wait for them', () => {
    const it = regroup();
    it.onCharacter(state('3/24', ['Soul', 'Yang'], ['Soul']));
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul', 'Yang'], []));
    drain();
    expect(sent).toEqual(['.@party go vortex']);
    it.onCharacter(state('3/681', [], []));
    it.onBlock(listing);
    it.onCharacter(state('3/681', ['Soul'], ['Soul']));
    // Back together with Soul alone: Yang was nowhere near.
    expect(it.regrouping(far)).toBe(false);
  });

  it('asks for the party listing again when the landing could not', () => {
    const it = regroup();
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    drain();
    queue.hold('a screen that is not a prompt');
    it.onCharacter(state('3/681', [], []));
    queue.release();
    drain();
    expect(sent).toEqual(['.@party go vortex']);
    it.onCharacter(state('3/681', [], []));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR]);
    it.dispose();
  });

  it('gives the wait up after regroupMinutes, and at 0 waits until the party is back', () => {
    const it = regroup({ regroupMinutes: 1 });
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    it.onCharacter(state('3/681', [], []));
    expect(it.regrouping(far)).toBe(true);
    vi.advanceTimersByTime(59_999);
    expect(it.regrouping(far)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(it.regrouping(far)).toBe(false);

    const unbounded = regroup({ regroupMinutes: 0 });
    unbounded.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    unbounded.onCharacter(state('3/681', [], []));
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(unbounded.regrouping(far)).toBe(true);
    unbounded.onBlock(listing);
    unbounded.onCharacter(state('3/681', ['Soul']));
    expect(unbounded.regrouping(far)).toBe(false);
  });

  /* Yang, MajorBBS, 2027-01-02 08:21:54 UTC: a room short of the portal, and waited for until 15:13. */
  it('hands over whoever is still missing after fetchMinutes, once the room is read again, and nobody who came', () => {
    const goBack = vi.fn<NonNullable<PartyRegroupEvents['goBack']>>();
    const it = regroup({}, { goBack });
    it.stepping('ask dhelvanen ready', 'portal', '3/681', state('3/25', ['Yang', 'Soul']));
    const landed = Date.now();
    it.onCharacter(far);
    it.onBlock(listing);
    const soulHere = state('3/681', ['Soul']);
    const fetchMs = DEFAULT_CONFIG.automation.party.fetchMinutes * 60_000;
    vi.advanceTimersByTime(fetchMs - 1);
    it.onCharacter(soulHere);
    expect(goBack).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    drain();
    // A state before the room is printed decides nothing.
    it.onCharacter(soulHere);
    expect(goBack).not.toHaveBeenCalled();
    it.onBlock({ ...listing, type: 'room-exits' } as unknown as Block);
    it.onCharacter(soulHere);
    expect(goBack.mock.calls).toEqual([[['Yang'], soulHere, landed]]);
    expect(it.regrouping(far)).toBe(false);
    it.dispose();
  });

  /* The walk back takes `sys go` and portals, and Yang, left standing, is still in the party list. */
  it('neither tells nor waits for a listed member who is being walked back for', () => {
    const away = { now: true };
    const it = regroup({}, { away: () => away.now });
    it.stepping('sys go sil', 'portal', '3/681', state('3/25', ['Yang']));
    drain();
    expect(sent).toEqual([]);
    expect(it.regrouping(far)).toBe(false);
    // Positive control: back in the party, they are told and waited for.
    away.now = false;
    it.stepping('sys go sil', 'portal', '3/681', state('3/25', ['Yang']));
    drain();
    expect(sent).toEqual(['.@party sys go sil']);
    expect(it.regrouping(far)).toBe(true);
    it.dispose();
  });

  it('stops waiting when the character is somewhere the portal does not lead', () => {
    const it = regroup();
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    it.onCharacter(state('3/681', [], []));
    it.onCharacter(state('3/682', [], []));
    expect(it.regrouping(far)).toBe(false);

    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    it.onCharacter(state('3/999', [], []));
    expect(it.regrouping(far)).toBe(false);
  });

  /* A fight recalls the queued step: sent again, the party is not told twice once it heard. */
  it('says @party once for a step sent again, and again only if the say never went', () => {
    const it = regroup();
    const near = state('3/25', ['Soul']);
    it.stepping('go vortex', 'portal', '3/681', near);
    drain();
    it.stepping('go vortex', 'portal', '3/681', near);
    drain();
    expect(sent).toEqual(['.@party go vortex']);

    const other = regroup();
    other.stepping('go vortex', 'portal', '3/681', near);
    // Taken back before it reached the wire, as `Walker.cancelQueued` does.
    queue.cancel((intent) => intent.priority === 'movement');
    other.stepping('go vortex', 'portal', '3/681', near);
    drain();
    expect(sent).toEqual(['.@party go vortex', '.@party go vortex']);
    it.dispose();
    other.dispose();
  });

  /*
   * `SessionManager` hands each state to the walker before `Remotes`, so the
   * step out of the landing is decided before the regroup hears of the
   * landing. The hold has to be in place from the portal step (review).
   */
  it('holds the step out of the landing, in the session order', () => {
    const it = regroup();
    let now = state('1/1', ['Soul']);
    const walk = new Walker(config(), queue, {
      stateNow: () => now,
      stepping: (command, direction, to) => it.stepping(command, direction, to, now),
      regrouping: (at) => it.regrouping(at)
    });
    const route = routeOf(
      stepOf(1, 2, 'e', { direction: 'portal', command: 'go vortex' }),
      stepOf(2, 3, 'e')
    );
    walk.start(route, now);
    drain();
    expect(sent).toEqual(['.@party go vortex', 'go vortex']);

    now = state('1/2', [], []);
    walk.onCharacter(now);
    it.onCharacter(now);
    vi.advanceTimersByTime(TUNING.walk.holdMs * 2);
    expect(sent).toEqual(['.@party go vortex', 'go vortex', PAR, '']);
    expect(walk.progress.hold).toBe('party');

    it.onBlock(listing);
    now = state('1/2', ['Soul']);
    walk.onCharacter(now);
    it.onCharacter(now);
    vi.advanceTimersByTime(TUNING.walk.holdMs + 50);
    expect(sent).toEqual(['.@party go vortex', 'go vortex', PAR, '', 'e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
    it.dispose();
  });

  /*
   * Rayzor, MajorBBS, 2027-01-02 08:21:54 UTC: `ask Dhelvanen ready` went in the
   * second he came in, with Yang still a room behind.
   */
  it('holds the portal step until a follower still coming in is here, and no longer than portalArrivalMs', () => {
    const arrivals = new PortalArrivals(config(), queue);
    let now = state('1/1', ['Yang']);
    const walk = new Walker(config(), queue, {
      stateNow: () => now,
      regrouping: (at, next) => arrivals.waits(next, at)
    });
    const publish = (next: CharacterState): void => {
      now = next;
      walk.onCharacter(now);
      arrivals.onCharacter(now);
    };
    const route = (): Parameters<Walker['start']>[0] =>
      routeOf(
        stepOf(1, 2, 'e'),
        stepOf(2, 3, 'e', { direction: 'portal', command: 'ask dhelvanen ready' })
      );
    arrivals.onCharacter(now);
    walk.start(route(), now);
    drain();
    publish(state('1/2', ['Yang'], []));
    vi.advanceTimersByTime(TUNING.walk.holdMs + 50);
    expect(sent).toEqual(['e', '']);
    expect(walk.progress.hold).toBe('party');
    publish(state('1/2', ['Yang']));
    vi.advanceTimersByTime(TUNING.walk.holdMs + 50);
    expect(sent).toEqual(['e', '', 'ask dhelvanen ready']);

    // Never in the room: the step goes once the time is up.
    sent.length = 0;
    walk.stop('again');
    const before = state('1/1', ['Yang']);
    publish({ ...before, room: { ...before.room, arrival: 1 } });
    walk.start(route(), now);
    drain();
    const alone = state('1/2', ['Yang'], []);
    publish({ ...alone, room: { ...alone.room, arrival: 2 } });
    vi.advanceTimersByTime(TUNING.remotes.portalArrivalMs - 100);
    expect(sent).not.toContain('ask dhelvanen ready');
    vi.advanceTimersByTime(TUNING.walk.holdMs + 200);
    expect(sent).toContain('ask dhelvanen ready');
    walk.dispose();
  });

  /*
   * Brakkle, OCI, 2026-12-28 01:39:38 UTC: `dive pool` lands each diver alone
   * under *holding breath*, Rayzor swam on in the same second, and Brakkle
   * drowned in the first room with no invite sent.
   */
  describe('landing under a timed spell', () => {
    const dive = (standMs: number | null) => {
      const said: string[] = [];
      const it = regroup({}, { notice: (line) => said.push(line), standMs: () => standMs });
      let now = state('1/73', ['Brakkle']);
      const walk = new Walker(config(), queue, {
        stateNow: () => now,
        moveOnly: (at) => at.room.number !== 73,
        stepping: (command, direction, to) => it.stepping(command, direction, to, now),
        regrouping: (at) => it.regrouping(at),
        regroupingUnderSpell: (at) => it.regroupingUnderSpell(at)
      });
      const see = (next: CharacterState): void => {
        now = next;
        walk.onCharacter(now);
        it.onCharacter(now);
      };
      const pool = { direction: 'portal', command: 'dive pool' } as const;
      walk.start(routeOf(stepOf(73, 121, 'd', pool), stepOf(121, 122, 'd')), now);
      drain();
      expect(sent).toEqual(['.@party dive pool', 'dive pool']);
      see(state('1/121', [], []));
      const done = (): void => {
        walk.dispose();
        it.dispose();
      };
      return { said, walk, see, it, done };
    };

    it('holds the landing until the member is invited back and joined, then goes on', () => {
      const { said, walk, see, it, done } = dive(21_000);
      vi.advanceTimersByTime(TUNING.walk.holdMs * 2);
      expect(walk.progress.hold).toBe('party');
      expect(said).toContain(
        t('automation.party.regroupUnderSpell', { members: 'Brakkle', seconds: 21 })
      );
      it.onBlock(listing);
      see(state('1/121', [], ['Brakkle']));
      drain();
      expect(sent).toEqual(['.@party dive pool', 'dive pool', PAR, '', 'invite Brakkle']);
      see(state('1/121', ['Brakkle']));
      vi.advanceTimersByTime(TUNING.walk.holdMs + 50);
      expect(sent.at(-1)).toBe('d');
      expect(walk.progress.hold).toBeNull();
      done();
    });

    it('goes on, said, when the time the spell leaves runs out', () => {
      const { said, walk, done } = dive(21_000);
      vi.advanceTimersByTime(20_000);
      expect(walk.progress.hold).toBe('party');
      expect(sent).not.toContain('d');
      vi.advanceTimersByTime(1_000 + TUNING.walk.holdMs);
      expect(sent.at(-1)).toBe('d');
      expect(said.at(-1)).toBe(
        t('automation.party.regroupSpellOut', { members: 'Brakkle', seconds: 21 })
      );
      done();
    });

    it('walks out of a fight rather than stand in it', () => {
      const { walk, see, done } = dive(21_000);
      vi.advanceTimersByTime(TUNING.walk.holdMs * 2);
      expect(walk.progress.hold).toBe('party');
      expect(sent).not.toContain('d');
      see({ ...state('1/121', [], []), inCombat: true });
      // On the hold's next beat, well inside a round.
      vi.advanceTimersByTime(TUNING.walk.holdMs);
      expect(sent.at(-1)).toBe('d');
      done();
    });

    it('does not stand where the spell leaves no time, and asks for nothing', () => {
      const { said, done } = dive(0);
      vi.advanceTimersByTime(TUNING.walk.holdMs * 2);
      expect(sent).toEqual(['.@party dive pool', 'dive pool', 'd']);
      expect(said.at(-1)).toBe(t('automation.party.regroupNoTime', { members: 'Brakkle' }));
      done();
    });
  });

  /* Todo 849: a member who is not coming; the player walks on without waiting out the clock. */
  it('walks on when the player releases the wait, said, and only while waiting', () => {
    const said: string[] = [];
    const it = new PartyRegroup(config(), queue, { notice: (line) => said.push(line) });
    expect(it.release()).toBe(false);
    let now = state('1/1', ['Soul']);
    const walk = new Walker(config(), queue, {
      stateNow: () => now,
      stepping: (command, direction, to) => it.stepping(command, direction, to, now),
      regrouping: (at) => it.regrouping(at)
    });
    walk.start(
      routeOf(stepOf(1, 2, 'e', { direction: 'portal', command: 'go vortex' }), stepOf(2, 3, 'e')),
      now
    );
    drain();
    now = state('1/2', [], []);
    walk.onCharacter(now);
    it.onCharacter(now);
    vi.advanceTimersByTime(TUNING.walk.holdMs * 2);
    expect(walk.progress.hold).toBe('party');
    expect(sent).toEqual(['.@party go vortex', 'go vortex', PAR, '']);

    expect(it.release()).toBe(true);
    expect(said.at(-1)).toBe(t('automation.party.regroupReleased'));
    vi.advanceTimersByTime(TUNING.walk.holdMs + 50);
    expect(sent).toEqual(['.@party go vortex', 'go vortex', PAR, '', 'e']);
    expect(walk.progress.hold).toBeNull();
    expect(it.release()).toBe(false);
    walk.dispose();
    it.dispose();
  });

  const left = (groups: Record<string, string>): Block =>
    ({ type: 'party-left', seq: 2, at: 0, domain: 'presence', groups }) as unknown as Block;

  /* Rayzor, 2026-11-30: Yang sent @forget behind `sys go sil` and the walk stood for him. */
  it('walks on once every member waited for has sent @forget or been uninvited, said', () => {
    const said: string[] = [];
    const it = new PartyRegroup(config(), queue, { notice: (line) => said.push(line) });
    let now = state('1/1', ['Soul', 'Yang']);
    const walk = new Walker(config(), queue, {
      stateNow: () => now,
      stepping: (command, direction, to) => it.stepping(command, direction, to, now),
      regrouping: (at) => it.regrouping(at)
    });
    walk.start(
      routeOf(stepOf(1, 2, 'e', { direction: 'portal', command: 'go vortex' }), stepOf(2, 3, 'e')),
      now
    );
    drain();
    now = state('1/2', [], []);
    walk.onCharacter(now);
    it.onCharacter(now);
    it.onBlock(listing);
    vi.advanceTimersByTime(TUNING.walk.holdMs * 2);
    expect(walk.progress.hold).toBe('party');

    it.forgo('yang');
    expect(said.at(-1)).toBe(
      t('automation.party.regroupDropped', { who: 'Yang', members: 'Soul' })
    );
    // The uninvite's answer behind the @forget finds Yang already gone.
    const told = said.length;
    it.onBlock(left({ player: 'Yang', removed: 'has been removed' }));
    expect(said).toHaveLength(told);
    expect(it.regrouping(now)).toBe(true);

    it.onBlock(left({ player: 'Soul', removed: 'has been removed' }));
    expect(said.at(-1)).toBe(t('automation.party.regroupNobodyLeft', { who: 'Soul' }));
    expect(it.regrouping(now)).toBe(false);
    vi.advanceTimersByTime(TUNING.walk.holdMs + 50);
    expect(sent.at(-1)).toBe('e');
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
    it.dispose();
  });

  /* Yang, OCI, 2026-12-20 05:10:46: `invite Hog` went a second after the player's disband. */
  it('stops waiting and invites nobody back once the player disbands, said', () => {
    const said: string[] = [];
    const it = new PartyRegroup(config(), queue, { notice: (line) => said.push(line) });
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Hog']));
    drain();
    // Positive control: the wait stands, and the member's arrival out of the party is read.
    expect(it.regrouping(far)).toBe(true);
    it.onCharacter(state('3/681', [], []));
    it.onBlock(listing);
    it.disbanded();
    expect(said.at(-1)).toBe(t('automation.party.regroupDisbanded'));
    expect(it.regrouping(far)).toBe(false);
    it.onCharacter(state('3/681', [], ['Hog']));
    drain();
    expect(sent).toEqual(['.@party go vortex', PAR, '']);
    it.dispose();
  });

  it('keeps waiting through the leave and disband lines the portal itself prints', () => {
    const it = regroup();
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    drain();
    it.onBlock(left({ player: 'Soul' }));
    it.onBlock(left({ disbanded: 'Your party has been disbanded' }));
    expect(it.regrouping(far)).toBe(true);
    it.forgo('Soul');
    expect(it.regrouping(far)).toBe(false);
    it.dispose();
  });

  /* Rayzor, 2026-12-01: Stop and a second sale stood in the Halls of the Dead behind the wait for Yang. */
  it('ends the wait when the walk it held is stopped, said, and only while waiting', () => {
    const said: string[] = [];
    const it = new PartyRegroup(config(), queue, { notice: (line) => said.push(line) });
    it.stopped('you pressed Stop');
    expect(said).toEqual([]);
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul']));
    drain();
    expect(it.regrouping(far)).toBe(true);
    it.stopped('you pressed Stop');
    expect(said.at(-1)).toBe(t('automation.party.regroupStopped', { reason: 'you pressed Stop' }));
    expect(it.regrouping(far)).toBe(false);
    it.dispose();
  });
});

describe('the decision behind the say, the wait and the invitation (todo 119)', () => {
  it('names the @party say by its switch and the regroup by its time', () => {
    vi.useFakeTimers();
    const decided: Array<[string, DecisionKind | undefined]> = [];
    const lines: Array<DecisionKind | undefined> = [];
    const settings: AutomationConfig = {
      ...CONFIG,
      pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
    };
    const queue = new CommandQueue(settings, {
      send: (command, intent) => decided.push([command, intent.decision])
    });
    const it = new PartyRegroup(settings, queue, {
      notice: (_message, decision) => lines.push(decision)
    });
    it.stepping('go vortex', 'portal', '3/681', state('3/25', ['Soul', 'Yang']));
    it.onCharacter(state('3/681', [], []));
    it.onBlock(listing);
    it.onCharacter(state('3/681', [], ['Soul']));
    vi.advanceTimersByTime(500);
    expect(decided).toEqual([
      ['.@party go vortex', 'party-relay-portal'],
      [PAR, 'party-regroup'],
      ['', 'party-regroup'],
      ['invite Soul', 'party-regroup']
    ]);
    expect(lines.length).toBeGreaterThan(0);
    expect(new Set(lines)).toEqual(new Set(['party-regroup']));
    it.dispose();
    queue.dispose();
    vi.useRealTimers();
  });
});
