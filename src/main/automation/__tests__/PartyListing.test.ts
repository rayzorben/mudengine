import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { PartyListing, roundsUntilPar } from '../PartyListing';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';

/* The party-change ask's own word, so the two coalesce as one listing. */
const PAR = DEFAULT_CONFIG.automation.onPartyChange;

/* Todo 831: MegaMUD's Par Frequency and Send PAR After Combat Round. */
describe('the party listing on a clock', () => {
  let sent: string[];
  let queue: CommandQueue;
  let at: number;
  const config = (party: Partial<AutomationConfig['party']>): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 },
    party: { ...DEFAULT_CONFIG.automation.party, ...party }
  });
  const state = (fighting = false, members = ['Vaelor', 'Soul']): CharacterState => {
    const base = structuredClone(EMPTY_CHARACTER);
    return {
      ...base,
      phase: 'in-game',
      name: 'Vaelor',
      inCombat: fighting,
      combat: { ...base.combat, target: fighting ? 'orc' : null },
      party: {
        ...base.party,
        members: members.map((name) => partyMember(name, { health: 1 }))
      }
    };
  };
  const listing = (party: Partial<AutomationConfig['party']>): PartyListing =>
    new PartyListing(
      queue,
      () => config(party),
      () => at
    );
  /** Half a second on, each send answered with its prompt, as the server does. */
  const drain = (): void => {
    vi.advanceTimersByTime(500);
    for (const _ of sent) queue.notePrompt();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    at = 0;
    queue = new CommandQueue(config({}), { send: (command) => sent.push(command) });
  });
  afterEach(() => {
    queue.dispose();
    vi.useRealTimers();
  });

  it('asks every period in a fight and twice that out of one', () => {
    const par = listing({ parSeconds: 15, parWhenCleared: false });
    par.onCharacter(state(true));
    drain();
    at = 14_999;
    par.onCharacter(state(true));
    drain();
    expect(sent).toEqual([PAR]);
    at = 15_000;
    par.onCharacter(state(true));
    drain();
    at = 15_000 + 29_999;
    par.onCharacter(state(false));
    drain();
    expect(sent).toEqual([PAR, PAR]);
    at = 45_000;
    par.onCharacter(state(false));
    drain();
    expect(sent).toEqual([PAR, PAR, PAR]);
  });

  /* The user, 2026-12-01: par after all mobs have been cleared. */
  const room = (fighting: boolean, monsters: string[], exp = 100): CharacterState => {
    const base = state(fighting);
    const occupants = monsters.map((name) => ({ name, kind: 'monster' }) as never);
    return { ...base, progress: { ...base.progress, exp }, room: { ...base.room, occupants } };
  };

  it('asks when a fight has left no monster in the room, once', () => {
    const par = listing({});
    par.onCharacter(room(true, ['orc', 'bat']));
    // A cast prints *Combat Off* with both still here, and then one dies.
    par.onCharacter(room(false, ['orc', 'bat']));
    par.onCharacter(room(true, ['bat'], 120));
    par.onCharacter(room(false, ['bat'], 120));
    drain();
    expect(sent).toEqual([]);
    par.onCharacter(room(false, [], 140));
    drain();
    expect(sent).toEqual([PAR]);
    // Standing in the cleared room asks nothing more.
    par.onCharacter(room(false, [], 140));
    drain();
    expect(sent).toEqual([PAR]);
  });

  it('asks for a member who struck no blow, on the experience the kill paid', () => {
    const par = listing({});
    par.onCharacter(room(false, ['orc']));
    par.onCharacter(room(false, [], 120));
    drain();
    expect(sent).toEqual([PAR]);
  });

  // The two cases above ask with the switch on, a fight and a party: the positive control.
  it('asks nothing in a clear room with no fight, with the switch off, or alone', () => {
    const quiet = listing({});
    quiet.onCharacter(room(false, ['orc']));
    quiet.onCharacter(room(false, []));
    const off = listing({ parWhenCleared: false });
    off.onCharacter(room(true, ['orc']));
    off.onCharacter(room(false, [], 120));
    const alone = listing({});
    const nobody = state(false, ['Vaelor']).party;
    alone.onCharacter({ ...room(true, ['orc']), party: nobody });
    alone.onCharacter({ ...room(false, [], 120), party: nobody });
    drain();
    expect(sent).toEqual([]);
  });

  it('never reads a room too dark to list its monsters as clear', () => {
    const dark = (fighting: boolean): CharacterState => {
      const base = room(fighting, []);
      return { ...base, room: { ...base.room, light: 'pitch black' } };
    };
    const par = listing({});
    par.onCharacter(dark(true));
    // A cast's *Combat Off* with nothing listed.
    par.onCharacter(dark(false));
    drain();
    expect(sent).toEqual([]);
    // The same two states in a lit room ask: the positive control.
    par.onCharacter(room(true, []));
    par.onCharacter(room(false, []));
    drain();
    expect(sent).toEqual([PAR]);
  });

  it('asks nothing for a fight walked out of', () => {
    const next = (monsters: string[]): CharacterState => {
      const base = room(false, monsters);
      return { ...base, room: { ...base.room, arrival: base.room.arrival + 1 } };
    };
    const par = listing({});
    par.onCharacter(room(true, ['orc']));
    par.onCharacter(next([]));
    drain();
    expect(sent).toEqual([]);
  });

  it('asks after a round only when told to, and never alone or at 0', () => {
    listing({ parAfterRound: true }).afterRound(state(true));
    drain();
    expect(sent).toEqual([PAR]);
    listing({ parAfterRound: false }).afterRound(state(true));
    listing({ parSeconds: 0 }).onCharacter(state(true));
    listing({ parSeconds: 15, parAfterRound: true }).onCharacter(state(true, ['Vaelor']));
    drain();
    expect(sent).toEqual([PAR]);
  });

  /* The user, 2026-10-10: par every few rounds, sooner the more the party is hurt. */
  const hurt = (health: number): CharacterState => {
    const base = state(true);
    const members = base.party.members.map((member) =>
      member.name === 'Soul' ? { ...member, health } : member
    );
    return { ...base, party: { ...base.party, members } };
  };
  const rounds = (par: PartyListing, ...states: CharacterState[]): number[] =>
    states.flatMap((each, round) => {
      const before = sent.length;
      par.afterRound(each);
      drain();
      return sent.length > before ? [round + 1] : [];
    });

  it('asks every parEveryRounds rounds while nobody is hurt', () => {
    const par = listing({ parEveryRounds: 5 });
    expect(rounds(par, ...Array.from({ length: 10 }, () => state(true)))).toEqual([5, 10]);
  });

  it('asks sooner the more health a member has lost since the last ask', () => {
    const par = listing({ parEveryRounds: 5 });
    // An ask to measure from, then a member losing a tenth: three rounds, not five.
    const fresh = Array.from({ length: 5 }, () => state(true));
    expect(rounds(par, ...fresh)).toEqual([5]);
    expect(rounds(par, hurt(0.95), hurt(0.9), hurt(0.9))).toEqual([3]);
    // A quarter of the bar at once: the very next round.
    expect(rounds(par, hurt(0.6))).toEqual([1]);
  });

  // The case above asks on round 3 at the shipped share: the positive control.
  it('waits the whole count where the share set is far over what a member lost', () => {
    const par = listing({ parEveryRounds: 5, parAtLoss: 1 });
    expect(rounds(par, ...Array.from({ length: 5 }, () => state(true)))).toEqual([5]);
    expect(rounds(par, hurt(0.95), hurt(0.9), hurt(0.9), hurt(0.9), hurt(0.9))).toEqual([5]);
  });

  it('spaces the asks by the share lost', () => {
    expect(roundsUntilPar(5, 0, 0.25)).toBe(5);
    expect(roundsUntilPar(5, 0.05, 0.25)).toBe(4);
    expect(roundsUntilPar(5, 0.1, 0.25)).toBe(3);
    expect(roundsUntilPar(5, 0.25, 0.25)).toBe(1);
    expect(roundsUntilPar(5, 0.9, 0.25)).toBe(1);
  });

  it('asks nothing by the round at 0', () => {
    const seven = (): CharacterState[] => [
      state(true),
      ...Array.from({ length: 6 }, () => hurt(0.5))
    ];
    // The same rounds ask at 5 rounds apart, sooner for the hurt member.
    expect(rounds(listing({ parEveryRounds: 5 }), ...seven())).not.toEqual([]);
    expect(rounds(listing({ parEveryRounds: 0 }), ...seven())).toEqual([]);
  });
});
