import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LightAsk } from '../LightAsk';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { wireItem } from '../../../shared/entities';
import { tuning } from '../../app/tuning';

const { expiresMs: askPartyAfterMs, askPartyAgainMs } = tuning().light;

const config = (over: Partial<AutomationConfig> = {}): AutomationConfig => ({
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  ...over
});

/** Vaelor in a room the server would not describe, with Soul and Rand joined. */
function dark(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    party: {
      ...base.party,
      members: [partyMember('Vaelor'), partyMember('Soul'), partyMember('Rand')]
    },
    room: { ...base.room, map: 1, number: 7, name: 'Sewer Tunnel', light: 'pitch black' },
    ...over
  };
}

/** The same party in another dark room. */
const inRoom = (number: number): CharacterState => {
  const state = dark();
  return { ...state, room: { ...state.room, number } };
};

const lit = (): CharacterState => {
  const state = dark();
  return { ...state, room: { ...state.room, light: null } };
};

let asked: string[];
let notices: string[];
let ours: string[];
let taken: boolean;

function make(with_: AutomationConfig = config()): LightAsk {
  return new LightAsk(with_, {
    ask: (who) => {
      if (taken) asked.push(who);
      return taken;
    },
    runsThisClient: (who) => ours.includes(who),
    notice: (message) => notices.push(message)
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  notices = [];
  ours = ['Soul', 'Rand'];
  taken = true;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('asking the party for a light', () => {
  it('waits for the character’s own light, then asks one member', () => {
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs - 1);
    ask.onCharacter(dark());
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(1);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul']);
    expect(notices).toEqual([t('automation.light.askedParty', { who: 'Soul' })]);
  });

  /* GitHub #16: a member's light lets nobody under a globe of darkness see. */
  it('asks nobody for a blind character', () => {
    const ask = make();
    const blind = dark({ afflictions: { ...dark().afflictions, blind: 'yes' } });
    ask.onCharacter(blind);
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(blind);
    expect(asked).toEqual([]);
  });

  it('asks the next member after the first has had time, each once, and says when none is left', () => {
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAgainMs - 1);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul']);
    vi.advanceTimersByTime(1);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul', 'Rand']);
    vi.advanceTimersByTime(askPartyAgainMs);
    ask.onCharacter(dark());
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul', 'Rand']);
    expect(notices.slice(2)).toEqual([
      t('automation.light.askPartyAllAsked', { who: 'Soul, Rand' })
    ]);
  });

  it('asks nobody who has not said they run this client, and says so once', () => {
    ours = [];
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    ask.onCharacter(dark());
    expect(asked).toEqual([]);
    expect(notices).toEqual([t('automation.light.askPartyNobody')]);
  });

  /* `You are now following Soul.` puts nobody on the party list; the leader is asked all the same. */
  it('asks the leader it follows before any party list has printed', () => {
    const following = dark({
      party: { ...EMPTY_CHARACTER.party, following: 'Soul', members: [] }
    });
    const ask = make();
    ask.onCharacter(following);
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(following);
    expect(asked).toEqual(['Soul']);
  });

  /* Yang behind Rayzor in the Tomb Vaults, 2026-12-12 03:49: sixteen dark rooms in 25 s and no ask. */
  it('asks while a leader walks it through dark rooms, a second in each', () => {
    const ask = make();
    const step = 1000;
    for (let room = 7; room * step < 7 * step + askPartyAfterMs; room++) {
      ask.onCharacter(inRoom(room));
      expect(asked).toEqual([]);
      vi.advanceTimersByTime(step);
    }
    ask.onCharacter(inRoom(99));
    expect(asked).toEqual(['Soul']);
  });

  it('asks everybody again in another dark room, and nobody twice in the same one', () => {
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAgainMs);
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAgainMs);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul', 'Rand']);
    ask.onCharacter(inRoom(8));
    expect(asked).toEqual(['Soul', 'Rand', 'Soul']);
    ask.onCharacter(inRoom(9));
    expect(asked).toEqual(['Soul', 'Rand', 'Soul']);
    vi.advanceTimersByTime(askPartyAgainMs);
    ask.onCharacter(inRoom(9));
    expect(asked).toEqual(['Soul', 'Rand', 'Soul', 'Rand']);
  });

  /* yangmajor, 2026-12-29 18:54:28: `/Rayzor @light` with `27 light ball` in the inventory. */
  it('asks nobody while a light it carries would light the room, and says so once', () => {
    const ball = { ...wireItem('light ball'), kind: 'light' as const };
    const carrying = dark({ inventory: { ...EMPTY_CHARACTER.inventory, items: [ball] } });
    const ask = make();
    ask.onCharacter(carrying);
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(carrying);
    ask.onCharacter(carrying);
    expect(asked).toEqual([]);
    expect(notices).toEqual([t('automation.light.askPartyOwnLight', { item: 'light ball' })]);
    // Positive control: the same dark rooms with nothing carried.
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul']);
  });

  /* `AutoLight` lights once a room and not after a refused `light`: a carried light never lit is no light. */
  it('asks the party after all once the carried light has had its time and it is still dark', () => {
    const ball = { ...wireItem('light ball'), kind: 'light' as const };
    const carrying = dark({ inventory: { ...EMPTY_CHARACTER.inventory, items: [ball] } });
    const ask = make();
    ask.onCharacter(carrying);
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(carrying);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(carrying);
    expect(asked).toEqual(['Soul']);
    expect(notices).toContain(t('automation.light.askPartyOwnUnlit', { item: 'light ball' }));
  });

  /* yang3 and yin, 2026-12-30 05:13:01 to 05:13:49: `/Yin @light` and `Yin
     telepaths: @light` in the same second, in each of four dark rooms. */
  it('does not ask a member back who asked for a light in the same dark rooms', () => {
    ours = ['Soul'];
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul']);
    ask.memberAsked('Soul');
    vi.advanceTimersByTime(askPartyAgainMs);
    ask.onCharacter(inRoom(8));
    ask.onCharacter(inRoom(9));
    expect(asked).toEqual(['Soul']);
    expect(notices.at(-1)).toBe(t('automation.light.askPartyDarkToo', { who: 'Soul' }));
    expect(notices).toHaveLength(2);
    // Positive control: asked again once a room has been described.
    ask.onCharacter(lit());
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul', 'Soul']);
  });

  it('starts over once the room has been read', () => {
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    ask.onCharacter(lit());
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul', 'Soul']);
  });

  it('asks again when the queue did not take the telepath', () => {
    taken = false;
    const ask = make();
    ask.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(dark());
    expect(notices).toEqual([]);
    taken = true;
    ask.onCharacter(dark());
    expect(asked).toEqual(['Soul']);
  });

  it.each([
    ['alone', dark({ party: { ...EMPTY_CHARACTER.party, members: [] } }), config()],
    ['with automation off', dark(), config({ enabled: false })],
    [
      'with Auto-Light off',
      dark(),
      config({ movement: { ...DEFAULT_CONFIG.automation.movement, provideLight: false } })
    ],
    ['in a room past lighting', dark({ room: { ...dark().room, lightLevel: -999 } }), config()],
    ['in a room that is only dim', dark({ room: { ...dark().room, light: 'dimly lit' } }), config()]
  ])('asks nobody %s', (_name, state, with_) => {
    const ask = make(with_);
    ask.onCharacter(state);
    vi.advanceTimersByTime(askPartyAfterMs);
    ask.onCharacter(state);
    expect(asked).toEqual([]);
    // Positive control: the same wait in the dark, in a party, asks.
    const control = make();
    control.onCharacter(dark());
    vi.advanceTimersByTime(askPartyAfterMs);
    control.onCharacter(dark());
    expect(asked).toEqual(['Soul']);
  });
});
