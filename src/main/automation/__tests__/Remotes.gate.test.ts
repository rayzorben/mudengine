/**
 * Remotes: who may ask and for what, the channel an answer goes back on, and coalescing.
 * Helpers and hooks: `Remotes.harness.ts`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { CommandQueue } from '../CommandQueue';
import { Remotes } from '../Remotes';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { coinReader } from '../../../shared/coins';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { formatVersion } from '../../../shared/remotes';
import { CLIENT_NAME, CLIENT_VERSION } from '../../app/version';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { wireItem } from '../../../shared/entities';
import type { AutomationConfig } from '../../../shared/config';
import type { Block } from '../../../shared/blocks';
import { NO_PLAYERS, recordOf } from '../../../shared/players';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import {
  commanded,
  config,
  drain,
  joins,
  notices,
  peers,
  queue,
  registry,
  said,
  sent,
  setRegistry,
  useRemotesHarness,
  who
} from './Remotes.harness';

useRemotesHarness();

/*
 * The answer goes back the way the question came.
 *
 * Measured live 2026-08-28: every one of these was answered by telepath, which
 * is right for exactly one of them. `.@health` in the room produced `/You
 * {HP=101/101,MA=5/5}` and the server answered `Cannot find user!`.
 */
describe('the channel an answer goes back on', () => {
  const hurt = (): CharacterState =>
    who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 101, hpMax: 101, mana: 5, manaMax: 5 } });

  it('answers a telepath by telepath', () => {
    peers.onBlock(said('conversation-telepath', 'Soul', '@health'), hurt());
    drain();
    expect(sent).toEqual(['/Soul {HP=101/101,MA=5/5}']);
  });

  it('answers a say in the room with a directed say, not a telepath', () => {
    peers.onBlock(said('conversation-local', 'Soul', '@health'), hurt());
    drain();
    expect(sent).toEqual(['>Soul {HP=101/101,MA=5/5}']);
  });

  /* `target` is required on this channel — see the third-party suite below. */
  it('answers a directed say directed', () => {
    const block = said('conversation-directed', 'Soul', '@health');
    (block.groups as Record<string, string>)['target'] = 'you';
    peers.onBlock(block, hurt());
    drain();
    expect(sent).toEqual(['>Soul {HP=101/101,MA=5/5}']);
  });

  /* `bg` is the realm's own verb (`Broadgang`), not a guessed punctuation prefix. */
  it('answers a gangpath on the gangpath, where the gang can see it', () => {
    peers.onBlock(said('conversation-gangpath', 'Soul', '@health'), hurt());
    drain();
    expect(sent).toEqual(['bg {HP=101/101,MA=5/5}']);
  });

  /*
   * Realm-wide channels are read and never answered in kind: one answer there
   * is this character's health in front of everybody logged in, once per asker.
   */
  for (const channel of ['conversation-gossip', 'conversation-broadcast', 'conversation-auction']) {
    it(`reads ${channel} and withholds the answer, saying so`, () => {
      peers.onBlock(said(channel, 'Soul', '@health'), hurt());
      drain();
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('automation.remotes.refusedRealmWide', { from: 'Soul', raw: 'health' })
      );
    });

    /*
     * The side effect, not merely the acknowledgement. Withholding only the
     * `{ok}` would leave one `broadcast @do who` running on every listening
     * character in the realm, with nobody told it happened.
     */
    it(`does not run @do arriving on ${channel}`, () => {
      peers.onBlock(said(channel, 'Soul', '@do who'), hurt());
      drain();
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('automation.remotes.refusedRealmWide', { from: 'Soul', raw: 'do' })
      );
    });

    it(`does not join a party from ${channel}`, () => {
      peers.onBlock(said(channel, 'Soul', '@join'), hurt());
      drain();
      expect(sent).toEqual([]);
    });

    /* A refusal is owed to somebody who asked; the realm at large did not. */
    it(`does not broadcast a refusal back at ${channel}`, () => {
      peers.onBlock(said(channel, 'Soul', '@kill Gambit'), hurt());
      drain();
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('automation.remotes.refusedRealmWide', { from: 'Soul', raw: 'kill' })
      );
    });
  }

  it('is not driven by a yell, which names a direction rather than a player', () => {
    peers.onBlock(said('conversation-yell', 'Soul', '@health'), hurt());
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * `--- Telepath Sent to Soul ---` is this character's own outbound half,
   * classified on the same channel with a player and no message.
   */
  it('ignores a send receipt, which carries no message', () => {
    const receipt = {
      type: 'conversation-telepath',
      domain: 'conversation',
      raw: '',
      plain: '',
      text: '',
      groups: { player: 'Soul' },
      confidence: 1,
      at: 0,
      seq: 1
    } as unknown as Block;
    peers.onBlock(receipt, hurt());
    drain();
    expect(sent).toEqual([]);
  });

  /* `Why are you telepathing to yourself?` — measured live, same session. */
  it('does not answer its own name', () => {
    peers.onBlock(said('conversation-local', 'Vaelor', '@health'), hurt());
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * `Name says (to Target) "..."` is one block type covering two facts: somebody
 * addressing this character, and somebody addressing a third party in front of
 * it. The pattern captures `target` and nothing read it until now.
 */
describe('a directed say aimed at somebody else', () => {
  const directed = (player: string, target: string, message: string): Block =>
    ({
      type: 'conversation-directed',
      domain: 'conversation',
      raw: '',
      plain: '',
      text: '',
      groups: { player, target, message },
      confidence: 1,
      at: 0,
      seq: 1
    }) as unknown as Block;

  const hurt = (): CharacterState =>
    who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 101, hpMax: 101, mana: 5, manaMax: 5 } });

  it('answers one addressed to this character', () => {
    peers.onBlock(directed('Vulcan', 'you', '@health'), hurt());
    drain();
    expect(sent).toEqual(['>Vulcan {HP=101/101,MA=5/5}']);
  });

  it("answers one addressed by this character's own name", () => {
    peers.onBlock(directed('Vulcan', 'Vaelor', '@health'), hurt());
    drain();
    expect(sent).toEqual(['>Vulcan {HP=101/101,MA=5/5}']);
  });

  /*
   * captures/059: `Milaq says (to Halifax) "..."` — overheard, not asked.
   * Answering names Milaq, who was talking to somebody else entirely.
   */
  it('does not answer one aimed at a third party', () => {
    peers.onBlock(directed('Milaq', 'Halifax', '@health'), hurt());
    drain();
    expect(sent).toEqual([]);
  });

  /* The dangerous half: the side effect, not the reply. */
  it("does not run a third party's @do", () => {
    peers.onBlock(directed('Milaq', 'Halifax', '@do who'), hurt());
    drain();
    expect(sent).toEqual([]);
  });

  it("does not obey a third party's @party", () => {
    peers.onBlock(directed('Milaq', 'Halifax', '@party stat'), hurt());
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * Two identical answers to the same asker are one answer — the same intent,
 * unlike two `@do`s, which are two decisions however alike they look.
 */
describe('coalescing an answer', () => {
  const hurt = (): CharacterState =>
    who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 101, hpMax: 101, mana: 5, manaMax: 5 } });

  /*
   * The queue pumps on enqueue, so answers only pile up while it is *held* —
   * a half-typed player line is the ordinary way that happens. Held is
   * therefore where coalescing is observable, and where it matters: without
   * a key, a room asking three times while somebody types produces three
   * identical `>Soul {HP=…}` lines the moment they press Enter.
   */
  it('answers a repeated question once when the queue is held', () => {
    queue.noteTyping(true);
    peers.onBlock(said('conversation-local', 'Soul', '@health'), hurt());
    peers.onBlock(said('conversation-local', 'Soul', '@health'), hurt());
    peers.onBlock(said('conversation-local', 'Soul', '@health'), hurt());
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual(['>Soul {HP=101/101,MA=5/5}']);
  });

  /* Two questions from one asker are two answers: neither is folded into the other. */
  it('answers two different questions from one asker', () => {
    queue.noteTyping(true);
    peers.onBlock(said('conversation-telepath', 'Soul', '@health'), hurt());
    peers.onBlock(said('conversation-telepath', 'Soul', '@version'), hurt());
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([
      '/Soul {HP=101/101,MA=5/5}',
      `/Soul ${formatVersion(CLIENT_NAME, CLIENT_VERSION)}`
    ]);
  });

  it('still answers two different askers', () => {
    queue.noteTyping(true);
    peers.onBlock(said('conversation-telepath', 'Soul', '@health'), hurt());
    peers.onBlock(said('conversation-telepath', 'Yang', '@health'), hurt());
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual(['/Soul {HP=101/101,MA=5/5}', '/Yang {HP=101/101,MA=5/5}']);
  });
});

describe('the gate: who may ask, and for what', () => {
  const grant = (
    players: Record<string, { allow: readonly string[]; deny?: readonly string[] }>,
    gang: readonly string[] = []
  ): AutomationConfig => ({
    ...config,
    remotes: {
      ...DEFAULT_CONFIG.automation.remotes,
      enabled: true,
      gangpath: true,
      autoJoin: false,
      gang: gang as never,
      party: [],
      players: Object.fromEntries(
        Object.entries(players).map(([name, entry]) => [
          name,
          {
            allow: [...entry.allow] as never,
            deny: [...(entry.deny ?? [])] as never,
            allowAll: false,
            autoInvite: false,
            ...NO_PEER_GRANT
          }
        ])
      )
    }
  });

  const live = (over: Partial<CharacterState> = {}): CharacterState =>
    who({
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 101, hpMax: 101, mana: 5, manaMax: 5 },
      ...over
    });

  it('answers a remote that player was granted by name', () => {
    peers.configure(grant({ yang: { allow: ['health'] } }));
    peers.onBlock(said('conversation-telepath', 'Yang', '@health'), live());
    drain();
    expect(sent).toEqual(['/Yang {HP=101/101,MA=5/5}']);
  });

  // The positive control is the telepath case below, on the same grant.
  it('sends no refusal on a channel it never answers on, to somebody it talks to', () => {
    peers.configure(grant({ yang: { allow: ['health'] } }));
    peers.onBlock(said('conversation-gossip', 'Yang', '@do who'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', { from: 'Yang', raw: 'do', unresolvedClause: '' })
    );
  });

  /*
   * The whole reason the grounds went. Under the old model, allowing somebody
   * by name allowed them `@do` along with `@health` and there was no way to say
   * otherwise; this is that sentence as a test.
   */
  it('refuses a remote that player was not granted, on the same settings', () => {
    peers.configure(grant({ yang: { allow: ['health'] } }));
    peers.onBlock(said('conversation-telepath', 'Yang', '@do who'), live());
    drain();
    expect(sent).toEqual(['/Yang {command invalid or not allowed}']);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', { from: 'Yang', raw: 'do', unresolvedClause: '' })
    );
  });

  /* The positive control is `hands @pick to the door path`: granted, the same line picks. */
  it('refuses @disarm from a member not granted it, and disarms nothing (todo 86)', () => {
    peers.configure(grant({ yang: { allow: ['health'] } }));
    peers.onBlock(
      said('conversation-telepath', 'Yang', '@disarm ne'),
      live({ progress: { ...EMPTY_CHARACTER.progress, traps: 90 } })
    );
    drain();
    expect(sent).toEqual(['/Yang {command invalid or not allowed}']);
  });

  it('ignores somebody granted nothing at all', () => {
    peers.configure(grant({ yang: { allow: ['health'] } }));
    peers.onBlock(said('conversation-telepath', 'Rend', '@health'), live());
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The refusal is said to the person running *this* client and to nobody else.
   * Replying would confirm to anybody who probes that a remotely-drivable
   * client is on this name, and would let a stranger spend the command queue.
   */
  it('says a refusal to its own player and sends nothing to the asker', () => {
    peers.configure(grant({}));
    peers.onBlock(said('conversation-telepath', 'Rend', '@exp'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'exp',
        unresolvedClause: ''
      })
    );
  });

  it('lets a deny beat what the gang grants, and says which', () => {
    peers.configure(grant({ spike: { allow: [], deny: ['health'] } }, ['health']));
    peers.onBlock(
      said('conversation-telepath', 'Spike', '@health'),
      live({ online: [listed('Vaelor', 'Old Guard'), listed('Spike', 'Old Guard')] })
    );
    drain();
    expect(sent).toEqual(['/Spike {command invalid or not allowed}']);
    expect(notices).toContain(
      t('automation.remotes.refusedDenied', { from: 'Spike', raw: 'health' })
    );
  });

  /*
   * The gate sits ahead of every acting command too, not only the answering
   * ones. `@do` never routes through `reply()`, so a gate that only withheld
   * answers would have left the side effect: a stranger's `@do` would run.
   */
  it('does not run @equip-all for somebody who was not granted it', () => {
    peers.configure(grant({}));
    const state = live({
      loadout: [{ slot: 'Head', item: 'padded helm', at: 1, locked: null }],
      inventory: { ...EMPTY_CHARACTER.inventory, items: [wireItem('padded helm')] }
    });
    peers.onBlock(said('conversation-telepath', 'Rend', '@equip-all'), state);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'equip-all',
        unresolvedClause: ''
      })
    );
  });

  it('does not run @do for somebody who was not granted it', () => {
    peers.configure(grant({}));
    peers.onBlock(said('conversation-telepath', 'Rend', '@do who'), live());
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The roster is what says who is in a gang: this character's own `who` row
   * and the asker's each name one behind the title, and a `look` at them
   * names it in parentheses. The gangpath itself proves nothing -- this
   * character's own `bg` comes back naming itself.
   */
  function listed(name: string, gang: string | null, provisional = false) {
    return { name, alignment: null, title: null, flags: null, gang, provisional };
  }
  const gangOnly = (): AutomationConfig => grant({}, ['health', 'exp']);

  it('answers somebody whose who row names the same gang as this character', () => {
    peers.configure(gangOnly());
    peers.onBlock(
      said('conversation-gangpath', 'Spike', '@health'),
      live({ online: [listed('Vaelor', 'Old Guard'), listed('Spike', 'old guard')] })
    );
    drain();
    expect(sent).toEqual(['bg {HP=101/101,MA=5/5}']);
  });

  it('refuses somebody a listing put in a different gang, and does not call it unresolved', () => {
    peers.configure(gangOnly());
    peers.onBlock(
      said('conversation-gangpath', 'Spike', '@exp'),
      live({ online: [listed('Vaelor', 'Old Guard'), listed('Spike', 'Rivals')] })
    );
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Spike',
        raw: 'exp',
        unresolvedClause: ''
      })
    );
  });

  it('refuses somebody a listing wrote with no gang at all', () => {
    peers.configure(gangOnly());
    peers.onBlock(
      said('conversation-gangpath', 'Spike', '@exp'),
      live({ online: [listed('Vaelor', 'Old Guard'), listed('Spike', null)] })
    );
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Spike',
        raw: 'exp',
        unresolvedClause: ''
      })
    );
  });

  it('cannot decide while the asker is only known from an arrival', () => {
    peers.configure(gangOnly());
    peers.onBlock(
      said('conversation-gangpath', 'Spike', '@health'),
      live({ online: [listed('Vaelor', 'Old Guard'), listed('Spike', null, true)] })
    );
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Spike',
        raw: 'health',
        unresolvedClause: t('automation.remotes.unresolvedGang')
      })
    );
  });

  it('names an unresolved gang so a configured one is not silently refused', () => {
    peers.configure(gangOnly());
    peers.onBlock(said('conversation-gangpath', 'Spike', '@health'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Spike',
        raw: 'health',
        unresolvedClause: t('automation.remotes.unresolvedGang')
      })
    );
  });

  /*
   * The party list, whose whole safety property is that it is read from the
   * *roster* rather than from an invitation: the objection that retired the
   * old `party` ground was that anybody could grant themselves one by typing
   * `invite`, and this is that objection as three tests.
   */
  const partyOnly = (...names: string[]): AutomationConfig => ({
    ...grant({}),
    remotes: { ...grant({}).remotes, party: names as never }
  });

  const member = (name: string, invited = false) => partyMember(name, { health: 1, invited });

  const withParty = (...members: ReturnType<typeof member>[]): Partial<CharacterState> => ({
    party: { ...EMPTY_CHARACTER.party, members }
  });

  it('answers somebody the party listing names', () => {
    peers.configure(partyOnly('health'));
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@health'),
      live(withParty(member('Vaelor'), member('Soul')))
    );
    drain();
    expect(sent).toEqual(['/Soul {HP=101/101,MA=5/5}']);
  });

  /* `@light` (the user, 2026-12-04): joining the party grants it (`PARTY_GRANTS`). */
  describe('@light', () => {
    const torch = { ...wireItem('torch'), kind: 'light' as const, abilities: [[54, 100]] };
    const carrying = (...members: ReturnType<typeof member>[]): CharacterState =>
      live({
        ...withParty(...members),
        inventory: { ...EMPTY_CHARACTER.inventory, items: [torch, torch], listedAt: 1 }
      } as Partial<CharacterState>);

    it('gives a joined member a spare light with nothing on the party list, and answers nothing', () => {
      peers.configure(partyOnly());
      peers.onBlock(
        said('conversation-telepath', 'Soul', '@light'),
        carrying(member('Vaelor'), member('Soul'))
      );
      drain();
      expect(sent).toEqual(['give torch to Soul']);
    });

    it('gives nothing to somebody who was only invited', () => {
      peers.configure(partyOnly());
      peers.onBlock(
        said('conversation-telepath', 'Rend', '@light'),
        carrying(member('Vaelor'), member('Rend', true))
      );
      drain();
      expect(sent).toEqual([]);
    });

    it('telepaths it from the dark to a member running this client, once the wait is over', () => {
      setRegistry({
        soul: { ...(recordOf(NO_PLAYERS, 'Soul') ?? {}), name: 'Soul', extendedRemotes: 'yes' }
      } as never);
      const state = live({
        ...withParty(member('Vaelor'), member('Soul'), member('Rand')),
        room: { ...EMPTY_CHARACTER.room, map: 1, number: 7, light: 'pitch black' }
      });
      peers.configure(partyOnly());
      peers.onCharacter(state);
      drain();
      expect(sent).toEqual([]);
      peers.onCharacter(state);
      drain();
      expect(sent).toEqual(['/Soul @light']);
    });
  });

  /* Ray, 2026-12-14: Yang's `@wait (HP's too low)` and `@ok` to Rayzor were refused as not granted. */
  describe("a follower's @wait and @ok", () => {
    let paced: string[];
    const leader = (): Remotes =>
      new Remotes(partyOnly(), queue, {
        notice: (m) => notices.push(m),
        pace: (from, ready) => paced.push(`${from}:${ready ? 'ok' : 'wait'}`),
        peer: (from) => recordOf(registry, from)
      });

    beforeEach(() => {
      paced = [];
    });

    it('stops for and walks on from a joined member with nothing on the party list', () => {
      const remotes = leader();
      const state = live(withParty(member('Vaelor'), member('Yang')));
      remotes.onBlock(said('conversation-telepath', 'Yang', "@wait (can't move)"), state);
      remotes.onBlock(said('conversation-telepath', 'Yang', '@ok'), state);
      expect(paced).toEqual(['Yang:wait', 'Yang:ok']);
    });

    it('stops for nobody who was only invited', () => {
      const remotes = leader();
      const state = live(withParty(member('Vaelor'), member('Rend', true)));
      remotes.onBlock(said('conversation-telepath', 'Rend', "@wait (can't move)"), state);
      expect(notices).toContain(
        t('automation.remotes.refusedNotGranted', {
          from: 'Rend',
          raw: 'wait',
          unresolvedClause: t('automation.remotes.notInParty')
        })
      );
      expect(paced).toEqual([]);
    });
  });

  /* `@update` and `@update-available` (Ray, 2026-12-09): joining the party grants both. */
  describe('the client update held for the leader', () => {
    let updated: string[];
    let waiting: string | null;
    let remotes: Remotes;
    const following = (leader: string): CharacterState =>
      live({
        party: {
          ...EMPTY_CHARACTER.party,
          members: [member('Vaelor'), member(leader)],
          following: leader
        }
      });

    beforeEach(() => {
      updated = [];
      waiting = '0.15.0 1a2b3c4d';
      remotes = new Remotes(partyOnly(), queue, {
        notice: (m) => notices.push(m),
        peer: (who) => recordOf(registry, who),
        partyUpdate: () => ({
          following: () => undefined,
          waiting: () => waiting,
          updateNow: (from) => (updated.push(from), null)
        })
      });
    });

    it("restarts on the followed leader's @update with nothing on the party list", () => {
      remotes.onBlock(said('conversation-telepath', 'Rayzor', '@update'), following('Rayzor'));
      expect(updated).toEqual(['Rayzor']);
    });

    it('is heard with automation off', () => {
      remotes.configure({ ...partyOnly(), enabled: false });
      remotes.onBlock(said('conversation-telepath', 'Rayzor', '@update'), following('Rayzor'));
      expect(updated).toEqual(['Rayzor']);
    });

    it('telepaths a leader running this client @update-available with the build', () => {
      remotes.onCharacter(following('Rayzor'));
      drain();
      expect(sent).toEqual([]);
      setRegistry({
        rayzor: {
          ...(recordOf(NO_PLAYERS, 'Rayzor') ?? {}),
          name: 'Rayzor',
          extendedRemotes: 'yes'
        }
      } as never);
      remotes.onCharacter(following('Rayzor'));
      drain();
      expect(sent).toEqual(['/Rayzor @update-available 0.15.0 1a2b3c4d']);
    });

    it("says a member's @update-available on the leader's screen", () => {
      remotes.onBlock(
        said('conversation-telepath', 'Yang', '@update-available 0.15.0 1a2b3c4d'),
        live(withParty(member('Vaelor'), member('Yang')))
      );
      drain();
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('automation.remotes.updateAvailableHeard', { from: 'Yang', build: '0.15.0 1a2b3c4d' })
      );
    });
  });

  it('refuses somebody who was only invited, and says what would settle it', () => {
    // An offer nobody accepted is not membership. If it were, `invite` would
    // be the gesture by which anybody handed themselves this list.
    peers.configure(partyOnly('health'));
    peers.onBlock(
      said('conversation-telepath', 'Rend', '@health'),
      live(withParty(member('Vaelor'), member('Rend', true)))
    );
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'health',
        unresolvedClause: t('automation.remotes.notInParty')
      })
    );
  });

  it('refuses somebody who is in no party with this character', () => {
    peers.configure(partyOnly('health'));
    peers.onBlock(said('conversation-telepath', 'Rend', '@health'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'health',
        unresolvedClause: t('automation.remotes.notInParty')
      })
    );
  });

  it('lets a deny by name beat what the party grants', () => {
    peers.configure({
      ...grant({ rend: { allow: [], deny: ['health'] } }),
      remotes: { ...grant({ rend: { allow: [], deny: ['health'] } }).remotes, party: ['health'] }
    });
    peers.onBlock(
      said('conversation-telepath', 'Rend', '@health'),
      live(withParty(member('Vaelor'), member('Rend')))
    );
    drain();
    expect(sent).toEqual(['/Rend {command invalid or not allowed}']);
    expect(notices).toContain(
      t('automation.remotes.refusedDenied', { from: 'Rend', raw: 'health' })
    );
  });

  it('grants only what the party list names, not the rest of the vocabulary', () => {
    peers.configure(partyOnly('health'));
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@do who'),
      live(withParty(member('Vaelor'), member('Soul')))
    );
    drain();
    expect(sent).toEqual(['/Soul {command invalid or not allowed}']);
  });

  /*
   * Nothing is said about a message that was never a command. A stranger
   * chatting is not somebody being refused, and a notice per line of other
   * people's conversation is a log nobody can read.
   */
  it('says nothing at all about a stranger who was not sending a command', () => {
    peers.configure(grant({}));
    peers.onBlock(said('conversation-local', 'Rend', 'hello there'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });
});

describe('the gangpath is answered on only when it is switched on', () => {
  /*
   * A gangpath answer is spoken to the whole gang, where every other addressed
   * channel answers one person. That asymmetry is a switch rather than a
   * decision made on somebody's behalf.
   */
  const inGang = (gangpath: boolean): AutomationConfig => ({
    ...config,
    remotes: {
      ...DEFAULT_CONFIG.automation.remotes,
      ...{ enabled: true, gangpath, autoJoin: false, gang: ['health'], party: [], players: {} }
    }
  });

  const together = (): CharacterState =>
    who({
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 101, hpMax: 101, mana: 5, manaMax: 5 },
      online: [
        {
          name: 'Vaelor',
          alignment: null,
          title: null,
          flags: null,
          gang: 'Valor',
          provisional: false
        },
        {
          name: 'Spike',
          alignment: null,
          title: null,
          flags: null,
          gang: 'Valor',
          provisional: false
        }
      ]
    });

  it('answers on the gang’s own channel with it on', () => {
    peers.configure(inGang(true));
    peers.onBlock(said('conversation-gangpath', 'Spike', '@health'), together());
    drain();
    expect(sent).toEqual(['bg {HP=101/101,MA=5/5}']);
  });

  it('reads and never answers with it off, and says which switch', () => {
    peers.configure(inGang(false));
    peers.onBlock(said('conversation-gangpath', 'Spike', '@health'), together());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedGangpathOff', { from: 'Spike', raw: 'health' })
    );
  });

  /*
   * And the side effect is withheld with the answer, not merely the reply: one
   * `bg @do who` with the switch off must not run on this character quietly.
   */
  it('does not act on one with it off either', () => {
    peers.configure({
      ...inGang(false),
      remotes: {
        ...DEFAULT_CONFIG.automation.remotes,
        enabled: true,
        gangpath: false,
        autoJoin: false,
        gang: ['do'],
        party: [],
        players: {}
      }
    });
    peers.onBlock(said('conversation-gangpath', 'Spike', '@do who'), together());
    drain();
    expect(sent).toEqual([]);
  });
});

describe('a channel this client never answers on, from somebody with no grant', () => {
  /*
   * Gossip, broadcast and auction reach everybody logged in. A refusal notice
   * for one is one Alerts entry per listening character, per gossiped line,
   * from somebody addressing none of them — a stream a stranger can generate at
   * will. The "not addressed to this character" reading sits above the gate.
   */
  const ungranted = (): AutomationConfig => ({
    ...config,
    remotes: {
      ...DEFAULT_CONFIG.automation.remotes,
      ...{ enabled: true, gangpath: true, autoJoin: false, gang: [], party: [], players: {} }
    }
  });

  const live = (): CharacterState =>
    who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 101, hpMax: 101, mana: 5, manaMax: 5 } });

  it('says nothing and does nothing', () => {
    peers.configure(ungranted());
    peers.onBlock(said('conversation-gossip', 'Rend', '@health'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('does not count it against them either', () => {
    // `commanded` drives a state republish; one per gossip line is the same
    // stream in a different place.
    peers.configure(ungranted());
    peers.onBlock(said('conversation-broadcast', 'Rend', '@do who'), live());
    drain();
    expect(commanded).toEqual([]);
  });

  /*
   * But a sender this character *does* have a relationship with is still
   * reported once: that is a message it would have acted on and deliberately
   * did not, which is worth saying.
   */
  it('still reports one from somebody reachable', () => {
    peers.onBlock(said('conversation-gossip', 'Soul', '@health'), live());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedRealmWide', { from: 'Soul', raw: 'health' })
    );
  });

  it('still refuses an addressed channel out loud, so the refusal is visible', () => {
    peers.configure(ungranted());
    peers.onBlock(said('conversation-telepath', 'Rend', '@exp'), live());
    drain();
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'exp',
        unresolvedClause: ''
      })
    );
  });
});

describe('the decision behind each line and command (todo 119)', () => {
  let lines: Array<[string, DecisionKind | undefined]>;
  let decided: Array<[string, DecisionKind | undefined]>;
  const remotesUnder = (settings: AutomationConfig): Remotes =>
    new Remotes(
      settings,
      new CommandQueue(settings, {
        send: (command, intent) => decided.push([command, intent.decision])
      }),
      {
        notice: (message, decision) => lines.push([message, decision]),
        realm: { family: 'majormud', coins: coinReader({}) }
      }
    );

  beforeEach(() => {
    lines = [];
    decided = [];
  });

  it('names @do on the command, its {ok} and its line', () => {
    remotesUnder(config).onBlock(said('conversation-telepath', 'Sesub', '@do a ooze'), who());
    drain();
    expect(decided).toEqual([
      ['a ooze', 'remote-do'],
      ['/Sesub {ok}', 'remote-do']
    ]);
    expect(lines).toEqual([
      [t('automation.remotes.ranDo', { from: 'Sesub', command: 'a ooze' }), 'remote-do']
    ]);
  });

  // `Syntax: GIVE {amount} {currency} TO {someone}`, to Yang's `.@do` (MajorBBS, 2026-12-31).
  it('gives as many items as an @do counts on MajorMUD, and coins as sent', () => {
    const remotes = remotesUnder(config);
    const asked = (line: string): void =>
      remotes.onBlock(said('conversation-telepath', 'Sesub', `@do ${line}`), who());
    asked('give 2 black diamond to yang');
    asked('give 50 runic to yang');
    drain();
    expect(decided.map(([command]) => command)).toEqual([
      'give black diamond to yang',
      'give black diamond to yang',
      '/Sesub {ok}',
      'give 50 runic to yang',
      '/Sesub {ok}'
    ]);
    decided = [];
    lines = [];
    const limit = tuning().session.macroCommands;
    asked(`give ${limit + 1} black diamond to yang`);
    drain();
    expect(lines).toEqual([
      [t('automation.remotes.tooMany', { from: 'Sesub', limit }), 'remote-do']
    ]);
    expect(decided).toEqual([]);
  });

  it('names an answer, a @party command and a refusal by their settings', () => {
    const remotes = remotesUnder({
      ...config,
      remotes: {
        ...config.remotes,
        players: {
          ...config.remotes.players,
          yang: {
            allow: ['health'],
            deny: [],
            allowAll: false,
            autoInvite: false,
            ...NO_PEER_GRANT
          }
        }
      }
    });
    const up = who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 600, hpMax: 600 } });
    remotes.onBlock(said('conversation-telepath', 'Sackhunter', '@health'), up);
    remotes.onBlock(said('conversation-local', 'Swampfox', '@party go rift'), up);
    remotes.onBlock(said('conversation-telepath', 'Yang', '@do who'), up);
    drain();
    expect(decided).toEqual([
      ['/Sackhunter {HP=600/600}', 'remote-answer'],
      ['go rift', 'remote-party-cmd'],
      ['>Swampfox {ok}', 'remote-party-cmd'],
      ['/Yang {command invalid or not allowed}', 'remote-grant']
    ]);
    expect(lines).toContainEqual([
      t('automation.remotes.refusedNotGranted', { from: 'Yang', raw: 'do', unresolvedClause: '' }),
      'remote-grant'
    ]);
  });

  it("names a join's @health and a follower's @wait by the party settings", () => {
    const remotes = remotesUnder(config);
    remotes.onBlock(joins('player', 'Soul'), who());
    drain();
    expect(decided[0]).toEqual(['/Soul @health', 'party-ask-health']);
    decided.length = 0;
    const floor = DEFAULT_CONFIG.automation.health.restBelow * 100;
    remotes.onCharacter(
      who({
        party: { engaged: {}, threatened: {}, following: 'Soul', members: [] },
        vitals: { ...EMPTY_CHARACTER.vitals, hp: floor - 1, hpMax: 100 }
      })
    );
    drain();
    expect(decided).toEqual([["/Soul @wait (HP's too low)", 'follower-wait']]);
  });
});
