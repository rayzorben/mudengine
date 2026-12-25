import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PartyRemoval } from '../PartyRemoval';
import { t } from '../../app/i18n';
import type { Offered } from '../../automation/CommandQueue';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { PartyRemoved } from '../../../shared/partyHold';

const UNDO_MS = DEFAULT_INTERNAL.tuning.remotes.undoRemovalMs;

/* Ray, 2026-12-25: one press removes a member from the party and forgets them. */
describe('the Party card’s remove button', () => {
  let did: string[];
  let shown: readonly PartyRemoved[];
  let state: CharacterState;
  let offered: Offered;
  let away: string[];
  let unsent: string | null;
  let refusals: string[];
  let removal: PartyRemoval;

  beforeEach(() => {
    vi.useFakeTimers();
    did = [];
    shown = [];
    offered = 'queued';
    away = [];
    unsent = null;
    refusals = [];
    state = {
      ...EMPTY_CHARACTER,
      name: 'Festus',
      party: {
        ...EMPTY_CHARACTER.party,
        members: [
          partyMember('Festus', { rank: 'front' }),
          partyMember('Zimmer', { rank: 'mid' }),
          partyMember('Cretin', { rank: 'back', invited: true })
        ]
      }
    };
    removal = new PartyRemoval({
      state: () => state,
      queue: {
        offer: (intent) => {
          did.push(intent.command);
          return offered;
        },
        // What is still waiting is what a test says is: `unsent`, by command.
        cancel: (match) => {
          const asked = ['invite Zimmer', 'uninvite Zimmer'].filter((command) => {
            const [verb, who] = command.split(' ') as [string, string];
            const kind = verb === 'invite' ? 'invite' : 'forget';
            const coalesceKey = `remote:${kind}:${who.toLowerCase()}`;
            return unsent === command && match({ command, priority: 'user', coalesceKey });
          });
          if (asked.length > 0) unsent = null;
          return asked.length;
        }
      },
      remotes: {
        get away() {
          return away;
        },
        outForGood: (who) => void did.push(`forget ${who}`),
        takeBack: (who, wasAway) => void did.push(`take back ${who} ${wasAway}`)
      },
      wait: {
        forgo: (who, walked) => void did.push(`forgo ${who} ${walked}`),
        pace: (who, ready, why) => void did.push(`pace ${who} ${ready} ${why}`)
      },
      comeBack: {
        forgo: (who) => {
          did.push(`come back ${who}`);
          return 3;
        }
      },
      aimedHold: { said: () => {} },
      report: { removed: (rows) => void (shown = rows) },
      notice: (message, decision) =>
        void (decision === 'party-removal-refused' ? refusals : did).push(message)
    });
  });
  afterEach(() => vi.useRealTimers());

  it('uninvites a member, then forgets them, and keeps their place on the card', () => {
    expect(removal.remove('zimmer')).toBeNull();
    expect(did).toEqual([
      'uninvite Zimmer',
      t('session.partyRemoval.removed', { who: 'Zimmer' }),
      'forget Zimmer',
      'come back Zimmer',
      'forgo Zimmer 3'
    ]);
    expect(shown).toEqual([
      { who: 'Zimmer', how: 'uninvited', rank: 'mid', invited: false, index: 1 }
    ]);
  });

  it('takes an invitation back the same way', () => {
    expect(removal.remove('Cretin')).toBeNull();
    expect(did[0]).toBe('uninvite Cretin');
  });

  it('only forgets one a hangup took out: there is nobody to uninvite', () => {
    away = ['Zooper'];
    expect(removal.remove('Zooper')).toBeNull();
    expect(did).toEqual([
      t('session.partyRemoval.forgotten', { who: 'Zooper' }),
      'forget Zooper',
      'come back Zooper',
      'forgo Zooper 3'
    ]);
    expect(shown[0]?.how).toBe('forgotten');
  });

  it('forgets nobody when the command could not go', () => {
    offered = 'offline';
    expect(removal.remove('Zimmer')).toBe(t('session.partyRemoval.notSent', { who: 'Zimmer' }));
    expect(did).toEqual(['uninvite Zimmer']);
    expect(shown).toEqual([]);
  });

  it('refuses itself, a stranger, and anybody while following', () => {
    expect(removal.remove('Festus')).toBe(t('session.partyRemoval.notInParty', { who: 'Festus' }));
    expect(removal.remove('Grogu')).toBe(t('session.partyRemoval.notInParty', { who: 'Grogu' }));
    state = { ...state, party: { ...state.party, following: 'Zimmer' } };
    expect(removal.remove('Cretin')).toBe(
      t('session.partyRemoval.notLeading', { who: 'Cretin', leader: 'Zimmer' })
    );
    expect(did).toEqual([]);
    // The window prints each; the activity log has them too.
    expect(refusals).toHaveLength(3);
  });

  it('invites a removed member back and waits for them to join', () => {
    removal.remove('Zimmer');
    did = [];
    expect(removal.undo('Zimmer')).toBeNull();
    expect(did).toEqual([
      'invite Zimmer',
      'take back Zimmer false',
      t('session.partyRemoval.invitedBack', { who: 'Zimmer' }),
      'pace Zimmer false invited'
    ]);
    expect(shown).toEqual([]);
    expect(removal.undo('Zimmer')).toBe(t('session.partyRemoval.nothingToUndo', { who: 'Zimmer' }));
  });

  it('owes a forgotten one their invite again, and sends nothing', () => {
    away = ['Zooper'];
    removal.remove('Zooper');
    did = [];
    expect(removal.undo('Zooper')).toBeNull();
    expect(did).toEqual([
      'take back Zooper true',
      t('session.partyRemoval.waitingAgain', { who: 'Zooper' })
    ]);
  });

  it('takes an uninvite still in the queue back instead of inviting', () => {
    removal.remove('Zimmer');
    did = [];
    unsent = 'uninvite Zimmer';
    expect(removal.undo('Zimmer')).toBeNull();
    expect(did).toEqual([
      'take back Zimmer false',
      t('session.partyRemoval.kept', { who: 'Zimmer' })
    ]);
  });

  it('drops the row once it can no longer be taken back', () => {
    removal.remove('Zimmer');
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(shown).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([]);
    expect(removal.undo('Zimmer')).toBe(t('session.partyRemoval.nothingToUndo', { who: 'Zimmer' }));
  });

  it('offers nothing back across a connection', () => {
    removal.remove('Zimmer');
    removal.forget();
    expect(shown).toEqual([]);
  });
});
