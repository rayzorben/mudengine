/**
 * Remotes: talking to another of these clients, party pacing and held members.
 * Helpers and hooks: `Remotes.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { Remotes } from '../Remotes';
import { t } from '../../app/i18n';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import {
  EMPTY_CHARACTER,
  partyActivity,
  partyMember,
  type CharacterState,
  type PartyMember
} from '../../../shared/character';
import type { AutomationConfig } from '../../../shared/config';
import type { Block } from '../../../shared/blocks';
import { NO_PLAYERS, recordOf } from '../../../shared/players';
import {
  clients,
  comebacks,
  config,
  describing,
  drain,
  handed,
  heldComing,
  joins,
  notices,
  peers,
  placed,
  queue,
  registry,
  said,
  sent,
  setDescribed,
  setRegistry,
  setWalks,
  useRemotesHarness,
  who
} from './Remotes.harness';

useRemotesHarness();

/*
 * The extended vocabulary: two questions only another mudengine can answer,
 * and the handshake that decides whether to ask them.
 *
 * The whole of it turns on one fact — that a room *name* is ambiguous and a
 * room *address* is not — so the extended forms carry the address. Nothing is
 * ever sent in this wording to somebody who has not said they run this client,
 * and the moment one of them fails the plain wording goes instead.
 */
describe('talking to another one of these clients', () => {
  /** A registry entry saying what is known about somebody's client, held where `peer` reads. */
  const knowing = (
    name: string,
    extended: 'unknown' | 'yes' | 'no',
    askedAt: number | null = Date.now()
  ): void => {
    setRegistry({
      [name.toLowerCase()]: {
        name,
        alignment: null,
        title: null,
        flags: null,
        gang: null,
        level: null,
        race: null,
        className: null,
        gangRank: null,
        client: extended === 'unknown' ? null : 'mudengine 0.6.5',
        extendedRemotes: extended,
        clientAt: askedAt,
        equipment: null,
        equipmentAt: null,
        lookedAt: null,
        lastRoom: null,
        lastRoomName: null,
        lastRoomAt: null,
        lastSeen: 0,
        online: true,
        vitals: null,
        vitalsAt: null,
        inParty: false,
        commandsSent: 0,
        lastCommand: null,
        lastCommandAt: null
      }
    });
  };

  const inRoom = (map: number, number: number, name: string): Partial<CharacterState> => ({
    room: { ...structuredClone(EMPTY_CHARACTER.room), map, number, name }
  });
  /** Standing in a placed room, so `@comeback-room` has an address to carry. */
  const GATES = who(inRoom(1, 2150, 'Gates'));

  /* Todo 86: the leader's half. */
  it('sends @pick to a member on this client and @do pi to anyone else', () => {
    knowing('Soul', 'yes');
    peers.askHand('Soul', 'pick', 'ne');
    peers.askHand('Rand', 'pick', 'e');
    drain();
    expect(sent).toEqual(['/Soul @pick ne', '/Rand @do pi e']);
  });

  /*
   * An `@do` is answered on taking it, before the roll: a disarm taken as held
   * walks into the trap, where a lock that held only stops the move (the user,
   * 2026-11-05, asked for `@do bas`).
   */
  it('never sends a disarm through @do, sends a bash, and reads an @do {ok} as tried', () => {
    expect(peers.askHand('Rand', 'disarm', 'e')).toBe(false);
    peers.askHand('Rand', 'bash', 'e');
    drain();
    expect(sent).toEqual(['/Rand @do bas e']);
    peers.onBlock(said('conversation-telepath', 'Rand', '{ok}'), who());
    expect(handed).toEqual(['Rand:tried']);
  });

  // A member on this client who has not granted the hand refuses it (`refuse`): the next is asked.
  it('hands a member’s refusal back to the walk as failed', () => {
    knowing('Soul', 'yes');
    peers.askHand('Soul', 'pick', 'ne');
    drain();
    peers.onBlock(said('conversation-telepath', 'Soul', '{command invalid or not allowed}'), who());
    expect(handed).toEqual(['Soul:failed']);
  });

  it('hands a member’s {ok} or {failed} back to the walk, once', () => {
    knowing('Soul', 'yes');
    peers.askHand('Soul', 'bash', 'n');
    drain();
    peers.onBlock(said('conversation-telepath', 'Soul', '{failed}'), who());
    peers.onBlock(said('conversation-telepath', 'Soul', '{ok}'), who());
    expect(handed).toEqual(['Soul:failed']);
  });

  /* Todo 133: the positive control is the test above, where the same {ok} is handed back. */
  it('reads no {ok} as the job once the walk withdrew the ask', () => {
    knowing('Soul', 'yes');
    const ask = peers.askHand('Soul', 'bash', 'n');
    drain();
    expect(ask).not.toBe(false);
    if (ask !== false) ask.withdraw();
    peers.onBlock(said('conversation-telepath', 'Soul', '{ok}'), who());
    expect(handed).toEqual([]);
  });

  it('leaves a newer ask to the member when an older one is withdrawn', () => {
    knowing('Soul', 'yes');
    const first = peers.askHand('Soul', 'pick', 'n');
    peers.askHand('Soul', 'bash', 'n');
    drain();
    if (first !== false) first.withdraw();
    peers.onBlock(said('conversation-telepath', 'Soul', '{ok}'), who());
    expect(handed).toEqual(['Soul:held']);
  });

  it('asks the plain question of somebody nothing has said anything about', () => {
    peers.ask('Soul', 'comeback', GATES);
    drain();
    expect(sent).toEqual(['/Soul @comeback']);
  });

  it('asks the extended question only of somebody who said they run this client', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'comeback', GATES);
    drain();
    expect(sent).toEqual(['/Soul @comeback-room 1/2150']);
  });

  // The user, 2026-12-02: `@where-room` is gone, and `@where` is one word for every client.
  it('asks @where in the same words whatever client they run', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'where', who());
    drain();
    expect(sent).toEqual(['/Soul @where']);
  });

  it('records the client a @version answer named, and that it can be talked to', () => {
    peers.ask('Soul', 'version', who());
    drain();
    peers.onBlock(said('conversation-telepath', 'Soul', '{mudengine 0.6.5}'), who());
    expect(clients).toEqual(['Soul:mudengine 0.6.5:yes']);
  });

  it('records another client as one the extended wording does not reach', () => {
    peers.ask('Rand', 'version', who());
    drain();
    peers.onBlock(said('conversation-telepath', 'Rand', '{MegaMMUD 2.1}'), who());
    expect(clients).toEqual(['Rand:MegaMMUD 2.1:no']);
  });

  /*
   * A reply is read only against a question this client asked. Nobody can
   * volunteer one: every shape in this vocabulary is a brace-wrapped phrase,
   * and a room genuinely called `Level 3` is a `@version` answer to a reader
   * that goes by shape alone.
   */
  it('does not read a reply nobody asked for', () => {
    peers.onBlock(said('conversation-telepath', 'Soul', '{mudengine 0.6.5}'), who());
    expect(clients).toEqual([]);
  });

  // The positive control is `asks somebody joining the party for its numbers`.
  it('does not ask a joining member which client it runs once the registry has said', () => {
    knowing('Soul', 'yes');
    peers.onBlock(joins('player', 'Soul'), who());
    drain();
    // Their sheet is asked instead: only this client answers it (todo 86).
    expect(sent).toEqual(['/Soul @health', '/Soul @stats']);
  });

  it('does not ask again after a @version went unanswered', () => {
    knowing('Rand', 'no');
    setRegistry({ rand: { ...registry['rand']!, client: null } });
    peers.onBlock(joins('player', 'Rand'), who());
    drain();
    expect(sent).toEqual(['/Rand @health']);
  });

  // Brackle moved from MegaMUD to this client and was still taken for MegaMUD (Ray, 2026-12-25).
  it('asks a joining member again once their answer is a day old, or has no time on it', () => {
    const { versionAgainMs } = DEFAULT_INTERNAL.tuning.remotes;
    for (const askedAt of [Date.now() - versionAgainMs, null]) {
      sent.length = 0;
      knowing('Rand', 'no', askedAt);
      peers.onBlock(joins('player', 'Rand'), who());
      drain();
      expect(sent).toEqual(['/Rand @health', '/Rand @version']);
      peers.onBlock(said('conversation-telepath', 'Rand', '{mudengine 0.20.0}'), who());
      expect(clients.splice(0)).toEqual(['Rand:mudengine 0.20.0:yes']);
    }
  });

  it('does not ask again just inside the day', () => {
    knowing('Rand', 'no', Date.now() - DEFAULT_INTERNAL.tuning.remotes.versionAgainMs + 60_000);
    peers.onBlock(joins('player', 'Rand'), who());
    drain();
    expect(sent).toEqual(['/Rand @health']);
  });

  // The positive control is `asks somebody joining the party for its numbers`: a newcomer's answer asks it.
  it('asks the sheet of a member known to run this client once, not again behind the answer', () => {
    knowing('Soul', 'yes', null);
    const members = [partyMember('Soul', { health: 0.9 })];
    const party = who({ party: { engaged: {}, threatened: {}, following: null, members } });
    peers.onBlock(joins('player', 'Soul'), party);
    drain();
    peers.onBlock(said('conversation-telepath', 'Soul', '{mudengine 0.20.0}'), party);
    drain();
    expect(clients).toEqual(['Soul:mudengine 0.20.0:yes']);
    expect(sent).toEqual(['/Soul @health', '/Soul @version', '/Soul @stats']);
  });

  it('keeps a known client when the question asked again goes unanswered, and says so', () => {
    knowing('Soul', 'yes', null);
    peers.onBlock(joins('player', 'Soul'), who());
    drain();
    expect(sent).toContain('/Soul @version');
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(who());
    expect(notices).toContain(
      t('automation.remotes.heardNothing', { who: 'Soul', raw: 'version' })
    );
    expect(clients).toEqual([]);
  });

  it('reads where somebody asked said they are standing, by address', () => {
    peers.ask('Soul', 'where', who());
    drain();
    peers.onBlock(
      said('conversation-telepath', 'Soul', '{Town Gates (Exits: N,S) (1/2150)}'),
      who()
    );
    expect(placed).toEqual(['Soul:1/2150:Town Gates']);
  });

  // The positive control is the case above: the same answer from somebody who was asked.
  it('does not read a @where answer from somebody nobody asked', () => {
    peers.ask('Soul', 'where', who());
    drain();
    peers.onBlock(
      said('conversation-telepath', 'Rand', '{Town Gates (Exits: N,S) (1/2150)}'),
      who()
    );
    expect(placed).toEqual([]);
  });

  it('works an answer with no address out from the name and exits, and keeps one room', () => {
    setDescribed('1/2151');
    peers.ask('Rand', 'where', who());
    drain();
    peers.onBlock(said('conversation-telepath', 'Rand', '{Town Gates (Exits: N,S)}'), who());
    expect(describing).toEqual(['Rand:Town Gates:n,s']);
    expect(placed).toEqual(['Rand:1/2151:Town Gates']);
  });

  it('places nobody on an answer with no address that fits no one room', () => {
    peers.ask('Rand', 'where', who());
    drain();
    peers.onBlock(said('conversation-telepath', 'Rand', '{Town Gates (Exits: N,S)}'), who());
    expect(describing).toEqual(['Rand:Town Gates:n,s']);
    expect(placed).toEqual([]);
  });

  /*
   * `{command invalid or not allowed}` to an extended question is a MudEngine
   * peer that has not granted it (the user, 2026-11-02), or a peer that has
   * moved to MegaMUD, which answers an unknown word so. Neither is picked: the
   * plain wording goes once and the record stays. Silence falls back, below.
   */
  it('asks once in the plain wording after a refusal, and keeps the record', () => {
    knowing('Rand', 'yes');
    peers.ask('Rand', 'comeback', GATES);
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150']);

    peers.onBlock(said('conversation-telepath', 'Rand', '{command invalid or not allowed}'), who());
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150', '/Rand @comeback']);
    expect(clients).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.extendedRefused', {
        who: 'Rand',
        raw: 'comeback-room',
        name: 'comeback'
      })
    );
  });

  /*
   * A refusal of `@comeback-room`, and then of the plain `@comeback` behind it, is
   * not read as the answer to a typed `@path` (2026-11-02): a refusal does not
   * say which question it refuses. The path itself is still read after both.
   */
  it('reads neither refusal of an extended question as the answer to a typed one', () => {
    knowing('Rand', 'yes');
    peers.noteTyped('/r @path');
    peers.ask('Rand', 'comeback', GATES);
    drain();
    peers.onBlock(said('conversation-telepath', 'Rand', '{command invalid or not allowed}'), who());
    drain();
    expect(sent).toContain('/Rand @comeback');
    peers.onBlock(said('conversation-telepath', 'Rand', '{command invalid or not allowed}'), who());
    drain();
    expect(notices).not.toContain(
      t('automation.remotes.heardRefused', { who: 'Rand', raw: 'path' })
    );
    peers.onBlock(said('conversation-telepath', 'Rand', '{none}'), who());
    expect(notices).toContain(t('automation.remotes.heardNoPath', { who: 'Rand' }));
  });

  it('reads the refusal with automation off, and sends the plain wording to nobody', () => {
    knowing('Rand', 'yes');
    peers.ask('Rand', 'comeback', GATES);
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150']);
    peers.configure({ ...config, enabled: false });
    peers.onBlock(said('conversation-telepath', 'Rand', '{command invalid or not allowed}'), who());
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150']);
    expect(clients).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.followUpHeld', { who: 'Rand', name: 'comeback' })
    );
  });

  it('falls back when nothing comes back at all, and says so', () => {
    knowing('Rand', 'yes');
    peers.ask('Rand', 'comeback', GATES);
    drain();
    /*
     * The positive control: the sweep really runs on this side of the deadline
     * and writes nobody off. `drain` has already spent five of the thirty
     * seconds, so the clock is read from here rather than from the ask.
     */
    vi.advanceTimersByTime(20_000);
    peers.onCharacter(who());
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150']);

    vi.advanceTimersByTime(10_000);
    peers.onCharacter(who());
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150', '/Rand @comeback']);
    // Rand's `@version` named this client: the silence is a lost telepath (Yang and Rayzor, 2026-12-23).
    expect(clients).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.extendedLapsed', { who: 'Rand', name: 'comeback' })
    );
  });

  it('records a player who left @version unanswered as not running this client', () => {
    peers.onBlock(joins('player', 'Rand'), who());
    drain();
    expect(sent).toContain('/Rand @version');
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(who());
    expect(clients).toEqual(['Rand:-:no']);
  });

  // The positive control is the case above: a `@version` left unanswered is recorded.
  it('records nothing about the client of somebody who left @where unanswered', () => {
    knowing('Rand', 'yes');
    peers.ask('Rand', 'where', who());
    drain();
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(who());
    drain();
    expect(sent).toEqual(['/Rand @where']);
    expect(clients).toEqual([]);
  });

  /*
   * Every telepath here goes at `user`, so the queue does not hold it: the
   * module's own guard does. The plain wording waits. The fall-back case above
   * is the positive control with the switch on.
   */
  it('sends the plain wording to nobody with automation off, and says so', () => {
    knowing('Rand', 'yes');
    peers.ask('Rand', 'comeback', GATES);
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150']);
    peers.configure({ ...config, enabled: false });
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(who());
    drain();
    expect(sent).toEqual(['/Rand @comeback-room 1/2150']);
    expect(clients).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.followUpHeld', { who: 'Rand', name: 'comeback' })
    );
  });

  it('answers @where with the room’s name and the realm’s own address behind it', () => {
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@where'),
      who(inRoom(1, 2150, 'Town Gates'))
    );
    drain();
    expect(sent).toEqual(['/Soul {Town Gates (1/2150)}']);
  });

  it('answers @where with the name alone where the realm has not placed it', () => {
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@where'),
      who({ room: { ...structuredClone(EMPTY_CHARACTER.room), name: 'Town Gates' } })
    );
    drain();
    expect(sent).toEqual(['/Soul {Town Gates}']);
  });

  // The positive control is the placed room two cases up, which states its address.
  it('answers @where with no address for a room remembered from before the dial', () => {
    const kept = inRoom(1, 2150, 'Town Gates').room!;
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@where'),
      who({ room: { ...kept, resolvedBy: 'remembered' } })
    );
    drain();
    expect(sent).toEqual(['/Soul {Town Gates}']);
  });

  // MegaMUD 2.1 answers a word it has no entry for so (`captures/215`).
  it('answers @where-room as it answers any word that is not a remote', () => {
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@where-room'),
      who(inRoom(1, 2150, 'Town Gates'))
    );
    drain();
    expect(sent).toEqual(['/Soul {command invalid or not allowed}']);
  });

  it('carries this character’s own address out with @comeback-room', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'comeback', who(inRoom(1, 2150, 'Gates')));
    drain();
    expect(sent).toEqual(['/Soul @comeback-room 1/2150']);
  });

  /* Brakkle to Rayzor, 2026-11-03: `{ok}` at 19:37:49, a plain `@comeback` at 19:38:19. */
  it('takes the leader’s {ok} as the answer to @comeback-room and asks nothing after it', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'comeback', who(inRoom(1, 2150, 'Gates')));
    drain();
    peers.onBlock(said('conversation-telepath', 'Soul', '{ok}'), who());
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(who());
    drain();
    expect(sent).toEqual(['/Soul @comeback-room 1/2150']);
    expect(clients).toEqual([]);
  });

  // The positive control for the one above: silence still lapses into the plain wording.
  it('asks @comeback when @comeback-room gets no answer and the leader is still away', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'comeback', who(inRoom(1, 2150, 'Gates')));
    drain();
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(who());
    drain();
    expect(sent).toEqual(['/Soul @comeback-room 1/2150', '/Soul @comeback']);
  });

  it('asks nothing more of a leader it follows again before @comeback-room lapses', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'comeback', who(inRoom(1, 2150, 'Gates')));
    drain();
    vi.advanceTimersByTime(30_000);
    peers.onCharacter(
      who({ party: { engaged: {}, threatened: {}, following: 'Soul', members: [] } })
    );
    drain();
    expect(sent).toEqual(['/Soul @comeback-room 1/2150']);
  });

  it('sends no @comeback-room from a room the realm data has not placed', () => {
    knowing('Soul', 'yes');
    peers.ask('Soul', 'comeback', who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.comebackUnplaced', { who: 'Soul' }));
  });

  it('walks to the address somebody sends, and acknowledges only a walk that started', () => {
    peers.onBlock(said('conversation-telepath', 'Soul', '@comeback-room 1/2150'), who());
    drain();
    expect(comebacks).toEqual(['Soul:1/2150']);
    expect(sent).toEqual(['/Soul {ok}']);
  });

  it('acknowledges a leg held on a move once it starts, and not before', () => {
    setWalks('later');
    peers.onBlock(said('conversation-telepath', 'Soul', '@comeback-room 1/2150'), who());
    drain();
    expect(sent).toEqual([]);
    heldComing?.();
    drain();
    expect(sent).toEqual(['/Soul {ok}']);
  });

  it('does not acknowledge a route that was refused', () => {
    setWalks(false);
    peers.onBlock(said('conversation-telepath', 'Soul', '@comeback-room 1/2150'), who());
    drain();
    expect(comebacks).toEqual(['Soul:1/2150']);
    expect(sent).toEqual([]);
  });

  it('walks nowhere on an argument that is not an address', () => {
    peers.onBlock(said('conversation-telepath', 'Soul', '@comeback-room the gates'), who());
    drain();
    expect(comebacks).toEqual([]);
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.comebackUnreadable', { from: 'Soul' }));
  });
});

/* Todo 831: MegaMUD's party settings, on both ends of the party. */
describe('party pacing', () => {
  let paced: string[];
  const make = (party: Partial<AutomationConfig['party']>, health = {}): Remotes => {
    paced = [];
    return new Remotes(
      {
        ...config,
        party: { ...config.party, ...party },
        health: { ...config.health, ...health }
      },
      queue,
      {
        notice: (m) => notices.push(m),
        pace: (who, ready) => paced.push(`${who}:${ready ? 'ok' : 'wait'}`),
        peer: (who) => recordOf(registry, who)
      }
    );
  };
  const member = (name: string, health: number | null): PartyMember =>
    partyMember(name, { health });
  it('walks on through @wait under Ignore @wait If Leading, and says so', () => {
    make({ ignoreWait: true }).onBlock(said('conversation-telepath', 'Soul', '@wait'), who());
    expect(paced).toEqual([]);
    expect(notices).toContain(t('automation.remotes.ignoredWait', { from: 'Soul' }));
    make({}).onBlock(said('conversation-telepath', 'Soul', '@wait'), who());
    expect(paced).toEqual(['Soul:wait']);
  });

  /* The user, 2026-10-10: leading, health and mana are held to this character's own settings. */
  it('walks on through a health @wait under Manage Party Health, and stops for a condition', () => {
    const leading = (soul: ReturnType<typeof member>): CharacterState =>
      who({ party: { engaged: {}, threatened: {}, following: null, members: [soul] } });
    const wait = (argument: string, row = member('Soul', 0.6), party = {}): string[] => {
      const remotes = make(party);
      remotes.onBlock(said('conversation-telepath', 'Soul', `@wait${argument}`), leading(row));
      return paced;
    };
    expect(wait('')).toEqual([]);
    expect(notices).toContain(t('automation.remotes.managedWait', { from: 'Soul' }));
    expect(wait(" (HP's too low)")).toEqual([]);
    expect(wait(' (Mana/Kai too low)')).toEqual([]);
    expect(wait(" (can't move)")).toEqual(['Soul:wait']);
    expect(wait(' (blinded)')).toEqual(['Soul:wait']);
    expect(wait(' (poisoned)')).toEqual(['Soul:wait']);
    // No reading of the member, or a flag this client cannot read: the @wait stands.
    expect(wait('', member('Soul', null))).toEqual(['Soul:wait']);
    expect(wait('', { ...member('Soul', 0.6), activity: partyActivity('X') })).toEqual([
      'Soul:wait'
    ]);
    // A row the listing marks poisoned (`P`) is a condition, so the @wait stands.
    expect(wait('', { ...member('Soul', 0.6), activity: partyActivity('P') })).toEqual([
      'Soul:wait'
    ]);
    expect(wait('', member('Soul', 0.6), { manageParty: false })).toEqual(['Soul:wait']);
  });

  /* Festus leading Cretin over the Great Pyramid's first floor, 2026-12-12: `@wait (poisoned)` stopped the walk on the timer. */
  it('walks on through a @wait about health, mana or poison in a room kept moving through', () => {
    const wait = (argument: string, keepMoving = true): string[] => {
      const base = who({ party: { engaged: {}, threatened: {}, following: null, members: [] } });
      const state = keepMoving
        ? { ...base, room: { ...base.room, keepMoving: true as const } }
        : base;
      make({ manageParty: false }).onBlock(
        said('conversation-telepath', 'Soul', `@wait${argument}`),
        state
      );
      return paced;
    };
    expect(wait(' (poisoned)', false)).toEqual(['Soul:wait']);
    expect(wait(' (poisoned)')).toEqual([]);
    expect(notices).toContain(t('automation.remotes.keptMovingWait', { from: 'Soul' }));
    expect(wait('')).toEqual([]);
    expect(wait(" (HP's too low)")).toEqual([]);
    expect(wait(' (Mana/Kai too low)')).toEqual([]);
    // A member who cannot follow still stops the walk.
    expect(wait(" (can't move)")).toEqual(['Soul:wait']);
    expect(wait(' (blinded)')).toEqual(['Soul:wait']);
  });

  /* Todo 142: nine minutes down the Silver River on one listing, Brackle saying he was low. */
  it('asks for the party listing when it walks on through a @wait', () => {
    const leading = who({
      party: { engaged: {}, threatened: {}, following: null, members: [member('Soul', 1)] }
    });
    make({}).onBlock(said('conversation-telepath', 'Soul', "@wait (HP's too low)"), leading);
    drain();
    expect(sent).toEqual([config.onPartyChange || 'par']);
  });

  it('refuses @party under Ignore @party If Following, and says so', () => {
    const following = who({
      party: { engaged: {}, threatened: {}, following: 'Soul', members: [member('Soul', 1)] }
    });
    make({ ignoreParty: true }).onBlock(
      said('conversation-local', 'Soul', '@party stat'),
      following
    );
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.ignoredParty', { from: 'Soul' }));
  });

  it('asks a joining member for @health only under Request Party Health', () => {
    const party = who({
      party: { engaged: {}, threatened: {}, following: null, members: [member('Soul', 1)] }
    });
    make({ askHealth: false }).onBlock(joins('player', 'Soul'), party);
    drain();
    expect(sent).not.toContain('/Soul @health');
    make({ askHealth: true }).onBlock(joins('player', 'Soul'), party);
    drain();
    expect(sent).toContain('/Soul @health');
  });

  it("asks the leader to wait when this character's own walk would stand still, not while the leader rests", () => {
    const follower = (hp: number, leaderResting = false): CharacterState =>
      who({
        vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100 },
        party: {
          engaged: {},
          threatened: {},
          following: 'Soul',
          members: [
            {
              ...member('Soul', 1),
              activity: leaderResting ? ({ state: 'resting' } as never) : null
            }
          ]
        }
      });
    const remotes = make({}, { restBelow: 0.5, restTo: 0.8 });
    // The leader resting is its own rest; nothing asked.
    remotes.onCharacter(follower(30, true));
    drain();
    expect(sent).toEqual([]);
    // Up and walking, and this character under its floor: wait, then ok at the line.
    remotes.onCharacter(follower(30));
    remotes.onCharacter(follower(60));
    remotes.onCharacter(follower(85));
    drain();
    expect(sent).toEqual(["/Soul @wait (HP's too low)", '/Soul @ok']);
    // A wait already asked stands through the leader's rest: no @ok until this
    // character is past its target and the leader is up (Rayzor, 2026-11-02).
    sent.length = 0;
    remotes.onCharacter(follower(30));
    remotes.onCharacter(follower(30, true));
    remotes.onCharacter(follower(30));
    drain();
    expect(sent).toEqual(["/Soul @wait (HP's too low)"]);
    remotes.onCharacter(follower(85, true));
    drain();
    expect(sent).toEqual(["/Soul @wait (HP's too low)"]);
    remotes.onCharacter(follower(85));
    drain();
    expect(sent).toEqual(["/Soul @wait (HP's too low)", '/Soul @ok']);
  });

  /*
   * The user, 2026-10-10: Brakkle sat at 134/134 with the rest flag up and his
   * @ok went 21s later. The rest-up line is the @ok, whether or not the server
   * still has the character sitting.
   */
  it('says @ok at the rest-up line while still sitting, and gives a condition its own reason', () => {
    const follower = (hp: number, held = false): CharacterState =>
      who({
        vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100, resting: true },
        afflictions: { ...EMPTY_CHARACTER.afflictions, held: held ? 'yes' : 'no' },
        party: { engaged: {}, threatened: {}, following: 'Soul', members: [member('Soul', 1)] }
      });
    const remotes = make({}, { restBelow: 0.5, restTo: 0.8 });
    remotes.onCharacter(follower(30));
    remotes.onCharacter(follower(80));
    remotes.onCharacter(follower(100, true));
    remotes.onCharacter(follower(100));
    drain();
    // The first `@held` is the party's request for freedom (`AskForAid`, issue 22),
    // telepathed since nobody has placed the character; the second is the leader's.
    expect(sent).toEqual([
      "/Soul @wait (HP's too low)",
      '/Soul @ok',
      '/Soul @held',
      "/Soul @wait (can't move)",
      '/Soul @held',
      '/Soul @ok'
    ]);
  });

  /*
   * Todo 20261024-1900-02: Killa (MegaMUD 2.1) sent `@wait (can't move)`,
   * `@held`, then `@comeback` after the realm dropped it as Festus stepped off.
   */
  describe('dropped from the party while held', () => {
    const held = (yes: boolean, following: string | null = 'Soul'): CharacterState =>
      who({
        room: { ...EMPTY_CHARACTER.room, map: 1, number: 30 },
        vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100 },
        afflictions: { ...EMPTY_CHARACTER.afflictions, held: yes ? 'yes' : 'no' },
        party: { engaged: {}, threatened: {}, following, members: [member('Soul', 1)] }
      });
    const dropped = (leader: string): Block =>
      ({ type: 'party-left', domain: 'presence', groups: { leader } }) as unknown as Block;

    it('asks the leader @comeback once, and not when it was not held', () => {
      const remotes = make({});
      remotes.onCharacter(held(true));
      remotes.onBlock(dropped('Soul'), held(true, null));
      remotes.onBlock(dropped('Soul'), held(true, null));
      drain();
      // The first `@held` is the party's request for freedom (`AskForAid`, issue 22).
      expect(sent).toEqual([
        '/Soul @held',
        "/Soul @wait (can't move)",
        '/Soul @held',
        '/Soul @comeback'
      ]);
      // And a fresh follower dropped while free asks nothing.
      sent.length = 0;
      const free = make({});
      free.onCharacter(held(false));
      free.onBlock(dropped('Soul'), held(false, null));
      drain();
      expect(sent).toEqual([]);
    });

    it('asks a leader running this client to come to its room', () => {
      setRegistry({
        soul: { ...(recordOf(NO_PLAYERS, 'Soul') ?? {}), name: 'Soul', extendedRemotes: 'yes' }
      } as never);
      const remotes = make({});
      remotes.onCharacter(held(true));
      remotes.onBlock(dropped('Soul'), held(true, null));
      drain();
      expect(sent.at(-1)).toBe('/Soul @comeback-room 1/30');
    });
  });
});

/*
 * Todo 20261023-1950-01: Killa telepathed `@held`, was dropped from the party
 * as Festus stepped off, then telepathed `@comeback`.
 */
describe('a held member: @held and @comeback', () => {
  let paced: string[];
  let walkedBack: string[];
  let holds: string[];
  const make = (over: Partial<AutomationConfig> = {}): Remotes => {
    paced = [];
    walkedBack = [];
    holds = [];
    return new Remotes({ ...config, ...over }, queue, {
      notice: (m) => notices.push(m),
      pace: (who, ready, left) =>
        paced.push(`${who}:${ready ? 'ok' : 'wait'}${left ? ':left' : ''}`),
      memberWord: (who, word, argument) => holds.push(`${who}:${word}${argument ?? ''}`),
      walkBackFor: (who) => walkedBack.push(who)
    });
  };

  it('is a wait by telepath or said in the room, released by @ok', () => {
    const remotes = make();
    remotes.onBlock(said('conversation-telepath', 'Soul', '@held'), who());
    remotes.onBlock(said('conversation-local', 'Soul', '@held'), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@ok'), who());
    expect(paced).toEqual(['Soul:wait', 'Soul:wait', 'Soul:ok']);
    expect(notices).toContain(t('automation.remotes.followerHeld', { from: 'Soul' }));
  });

  // The user, 2026-10-26: the realm can drop a held member before their @wait lands.
  it('says a @wait came from a member who just left the party', () => {
    const remotes = make();
    remotes.onBlock(said('conversation-telepath', 'Soul', '@wait'), who());
    const left = { type: 'party-left', domain: 'presence', groups: { player: 'Soul' } };
    remotes.onBlock(left as unknown as Block, who());
    remotes.onBlock(said('conversation-telepath', 'Soul', "@wait (can't move)"), who());
    expect(paced).toEqual(['Soul:wait', 'Soul:wait:left']);
  });

  // Todo 20261024-1900-01: whoever can free the member is told, a plain @wait is no hold.
  it('tells whoever can free a member of @held and @ok, even under Ignore @wait', () => {
    const remotes = make({ party: { ...config.party, ignoreWait: true } });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@wait'), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@held'), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@ok'), who());
    expect(holds).toEqual(['Soul:wait', 'Soul:held', 'Soul:ok']);
  });

  // Festus's log, 2026-12-01 03:17:39: `Cretin telepaths: @wait (poisoned)`, and no cure went.
  it('hands whoever can cure a member the reason its @wait gave', () => {
    const remotes = make();
    remotes.onBlock(said('conversation-telepath', 'Soul', "@wait (HP's too low)"), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@wait (poisoned)'), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@ok'), who());
    expect(holds).toEqual(["Soul:wait(HP's too low)", 'Soul:wait(poisoned)', 'Soul:ok']);
    expect(paced).toEqual(['Soul:wait', 'Soul:wait', 'Soul:ok']);
  });

  it('is skipped under Ignore @wait If Leading, and never walked on under Manage Party', () => {
    const ignoring = make({ party: { ...config.party, ignoreWait: true } });
    ignoring.onBlock(said('conversation-telepath', 'Soul', '@held'), who());
    expect(paced).toEqual([]);
    const managing = make({ party: { ...config.party, manageParty: true } });
    const soul = partyMember('Soul', { health: 0.9 });
    const leading = who({
      party: { engaged: {}, threatened: {}, following: null, members: [soul] }
    });
    managing.onBlock(said('conversation-telepath', 'Soul', '@held'), leading);
    expect(paced).toEqual(['Soul:wait']);
  });

  it('takes @comeback from a member who left a moment ago, on the party grant', () => {
    const partyOnly: Partial<AutomationConfig> = {
      remotes: { ...config.remotes, players: {}, party: ['comeback'] }
    };
    const remotes = make(partyOnly);
    // A stranger first: the positive control for the refusal below.
    remotes.onBlock(said('conversation-telepath', 'Killa', '@comeback'), who());
    expect(walkedBack).toEqual([]);
    const left = {
      type: 'party-left',
      domain: 'presence',
      groups: { player: 'Killa' }
    } as unknown as Block;
    remotes.onBlock(left, who());
    remotes.onBlock(said('conversation-telepath', 'Killa', '@comeback'), who());
    expect(walkedBack).toEqual(['Killa']);
    // Past `leftPartyMs`, the party grant no longer covers them.
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.remotes.leftPartyMs + 1);
    remotes.onBlock(said('conversation-telepath', 'Killa', '@comeback'), who());
    expect(walkedBack).toEqual(['Killa']);
  });
});
