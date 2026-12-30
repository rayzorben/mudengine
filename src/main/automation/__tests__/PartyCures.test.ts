import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { PartyCures } from '../PartyCures';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG, type AutomationConfig, type SpellsConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyActivity,
  partyMember,
  type Afflictions,
  type CharacterState,
  type PartyMember
} from '../../../shared/character';
import type { SharedSheet } from '../../../shared/peers';
import { afflicted, sharedSheet } from '../../../shared/__tests__/sharedSheets';
import type { DecisionKind } from '../../../shared/decisionSettings';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};
const spells: SpellsConfig = {
  ...DEFAULT_CONFIG.automation.spells,
  minMana: 0,
  healParty: true,
  cures: { ...DEFAULT_CONFIG.automation.spells.cures, poison: 'cure poison' }
};

const member = (name: string, flag: string | null): PartyMember =>
  partyMember(name, {
    health: 1,
    rank: 'front',
    activity: flag === null ? null : partyActivity(flag)
  });

function state(...members: PartyMember[]): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    vitals: { ...base.vitals, mana: 50, manaMax: 50 },
    party: { ...base.party, members }
  };
}

/** No spells by number, and the party list's shipped word. */
const NO_REALM = { realm: () => null, settings: () => automation };

let sent: string[];
/** The setting each sent command's decision files under, in send order. */
let kinds: (DecisionKind | undefined)[];
let queue: CommandQueue;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  kinds = [];
  queue = new CommandQueue(automation, {
    send: (command, intent) => {
      sent.push(command);
      kinds.push(intent.decision);
    }
  });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (): PartyCures =>
  new PartyCures(spells, true, { queue, realmSpell: () => null, ...NO_REALM });

describe("curing a party member's poison (todo 80)", () => {
  it('casts the poison cure on a member the listing marks P, and on nobody else', () => {
    make().onCharacter(state(member('Soul', 'P'), member('Yang', null)));
    expect(sent).toEqual(['cure poison Soul']);
    expect(kinds).toEqual(['cure-party']);
  });

  it("leaves this character's own P to Cures (Rayzor, 2026-11-04: `cure Rayzor`, `You don't see`)", () => {
    const own = { ...state(member('Rayzor', 'P'), member('Brakkle', 'P')), name: 'Rayzor' };
    make().onCharacter(own);
    expect(sent).toEqual(['cure poison Brakkle']);
  });

  /*
   * Issue 22: the P was read on GreaterMUD only, so a MajorMUD party's Priest
   * never cured a member. MajorMUD prints it too: Yang on majorMUD
   * v1.01-MBBS10, 2026-12-14 19:07:18, `Yang Yin (Mystic) [K: 67%] [H: 60%]P`.
   */
  it('reads the P on any realm, before the server has said which', () => {
    make().onCharacter(state(member('Yang', 'P')));
    expect(sent).toEqual(['cure poison Yang']);
  });

  it('waits 15 s after a cure that left the letter, then doubles the wait', () => {
    const cures = make();
    const sick = state(member('Soul', 'P'));
    cures.onCharacter(sick);
    expect(sent).toHaveLength(1);
    const { partyCureRetryMs: first } = tuning().spells;
    vi.advanceTimersByTime(first - 1);
    cures.onCharacter(sick);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    cures.onCharacter(sick);
    expect(sent).toHaveLength(2);
    // The second wait is twice the first.
    vi.advanceTimersByTime(first * 2 - 1);
    cures.onCharacter(sick);
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(1);
    cures.onCharacter(sick);
    expect(sent).toHaveLength(3);
    // The letter gone, the next poisoning is cured at once.
    cures.onCharacter(state(member('Soul', null)));
    cures.onCharacter(sick);
    expect(sent).toHaveLength(4);
  });
});

/*
 * Todo 20261024-1900-01: a member's `@held` is freed with the freedom box's
 * spell, as MegaMUD's members do, while they stand here and until their `@ok`.
 */
describe('freeing a held party member', () => {
  const freeing: SpellsConfig = {
    ...spells,
    cures: { ...spells.cures, freedom: 'freedom' }
  };
  const standing = (members: PartyMember[], here: string[]): CharacterState => {
    const base = state(...members);
    return {
      ...base,
      room: {
        ...base.room,
        occupants: here.map((name) => ({ name, kind: 'player' }) as never)
      }
    };
  };
  const freer = (config: SpellsConfig = freeing): PartyCures =>
    new PartyCures(config, true, { queue, realmSpell: () => null, ...NO_REALM });

  it('casts freedom on a member who said @held and stands here', () => {
    const cures = freer();
    const room = standing([member('Killa', null), member('Yang', null)], ['Killa', 'Yang']);
    // Positive control: nothing before the word.
    cures.onCharacter(room);
    expect(sent).toEqual([]);
    cures.memberSaid('Killa', 'held', null);
    cures.onCharacter(room);
    expect(sent).toEqual(['freedom Killa']);
    expect(kinds).toEqual(['cure-party']);
  });

  it('frees nobody who is not in the room, or not in the party', () => {
    const cures = freer();
    cures.memberSaid('Killa', 'held', null);
    cures.memberSaid('Stranger', 'held', null);
    cures.onCharacter(standing([member('Killa', null)], ['Stranger']));
    expect(sent).toEqual([]);
    // Positive control: Killa walks in.
    cures.onCharacter(standing([member('Killa', null)], ['Stranger', 'Killa']));
    expect(sent).toEqual(['freedom Killa']);
  });

  it('stops at the member’s @ok, and a minute after the last @held', () => {
    const cures = freer();
    const room = standing([member('Killa', null)], ['Killa']);
    cures.memberSaid('Killa', 'held', null);
    cures.memberSaid('Killa', 'ok', null);
    cures.onCharacter(room);
    expect(sent).toEqual([]);
    cures.memberSaid('Killa', 'held', null);
    vi.advanceTimersByTime(tuning().spells.partyHeldMs + 1);
    cures.onCharacter(room);
    expect(sent).toEqual([]);
    // Positive control: said again, it is cast.
    cures.memberSaid('Killa', 'held', null);
    cures.onCharacter(room);
    expect(sent).toEqual(['freedom Killa']);
  });

  it('casts nothing with Heal Party off', () => {
    const cures = freer({ ...freeing, healParty: false });
    cures.memberSaid('Killa', 'held', null);
    cures.onCharacter(standing([member('Killa', null)], ['Killa']));
    expect(sent).toEqual([]);
    // Positive control: switched on, the same word is answered.
    cures.configure({ ...freeing, healParty: true }, true);
    cures.onCharacter(standing([member('Killa', null)], ['Killa']));
    expect(sent).toEqual(['freedom Killa']);
  });

  /*
   * Festus's log on Paradigm, 2026-12-01 03:17:39: Cretin telepathed
   * `@wait (poisoned)` out of a fight, no party listing was asked, so no `P`
   * was read and no cure went until the player typed `cure cret` 25 s later.
   */
  it('cures a member who said @wait (poisoned) and stands here, with no P listed', () => {
    const cures = freer();
    const room = standing([member('Cretin', null)], ['Cretin']);
    // Positive control: nothing before the word.
    cures.onCharacter(room);
    expect(sent).toEqual([]);
    cures.memberSaid('Cretin', 'wait', '(poisoned)');
    cures.onCharacter(room);
    expect(sent).toEqual(['cure poison Cretin']);
    // The member's @ok ends it: no second cast when the retry wait is over.
    cures.memberSaid('Cretin', 'ok', null);
    vi.advanceTimersByTime(tuning().spells.partyCureRetryMs);
    cures.onCharacter(room);
    expect(sent).toEqual(['cure poison Cretin']);
    // Positive control: said again, it is cast again.
    cures.memberSaid('Cretin', 'wait', '(poisoned)');
    cures.onCharacter(room);
    expect(sent).toEqual(['cure poison Cretin', 'cure poison Cretin']);
  });

  it('casts no cure at a member who said @wait (poisoned) from another room, and says so once', () => {
    const notices: string[] = [];
    const cures = new PartyCures(freeing, true, {
      queue,
      realmSpell: () => null,
      ...NO_REALM,
      notice: (message) => notices.push(message)
    });
    cures.memberSaid('Cretin', 'wait', '(poisoned)');
    cures.onCharacter(standing([member('Cretin', null)], []));
    cures.onCharacter(standing([member('Cretin', null)], []));
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.cure.partyAway', { member: 'Cretin', cure: 'poison' })]);
    // Positive control: Cretin walks in.
    cures.onCharacter(standing([member('Cretin', null)], ['Cretin']));
    expect(sent).toEqual(['cure poison Cretin']);
  });

  it('says when a word from another room lapsed uncast, and casts nothing on it', () => {
    const notices: string[] = [];
    const cures = new PartyCures(freeing, true, {
      queue,
      realmSpell: () => null,
      ...NO_REALM,
      notice: (message) => notices.push(message)
    });
    cures.memberSaid('Cretin', 'wait', '(poisoned)');
    cures.onCharacter(standing([member('Cretin', null)], []));
    vi.advanceTimersByTime(tuning().spells.partyHeldMs + 1);
    cures.onCharacter(standing([member('Cretin', null)], ['Cretin']));
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.cure.partyAway', { member: 'Cretin', cure: 'poison' }),
      t('automation.cure.partyLapsed', { member: 'Cretin', cure: 'poison' })
    ]);
  });

  /*
   * Issue 22: nothing says `@ok` after `@blind` or `@diseased`, so a word kept
   * to its lapse recast twice more on a member the first cast cured.
   */
  it('casts once a word, and again on the next word', () => {
    const cures = freer();
    const room = standing([member('Killa', null)], ['Killa']);
    cures.memberSaid('Killa', 'held', null);
    cures.onCharacter(room);
    vi.advanceTimersByTime(tuning().spells.partyCureRetryMs * 3);
    cures.onCharacter(room);
    expect(sent).toEqual(['freedom Killa']);
    // Positive control: said again, it is cast again at once.
    cures.memberSaid('Killa', 'held', null);
    cures.onCharacter(room);
    expect(sent).toEqual(['freedom Killa', 'freedom Killa']);
  });

  // A hold freedom cannot break: the member keeps asking, and the casts back off.
  it('doubles the wait for a member who keeps asking', () => {
    const cures = freer();
    const room = standing([member('Killa', null)], ['Killa']);
    const first = tuning().spells.partyCureRetryMs;
    const ask = (): void => {
      cures.memberSaid('Killa', 'held', null);
      cures.onCharacter(room);
    };
    ask();
    vi.advanceTimersByTime(first);
    ask();
    expect(sent).toHaveLength(2);
    // The second wait is twice the first: a word inside it waits it out.
    vi.advanceTimersByTime(first);
    ask();
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(first);
    cures.onCharacter(room);
    expect(sent).toHaveLength(3);
  });

  // A follower states one reason at a time, so its next reason ends the poisoning it said.
  it('stops curing poison when the member’s next @wait gives another reason', () => {
    const cures = freer();
    const room = standing([member('Cretin', null)], ['Cretin']);
    cures.memberSaid('Cretin', 'wait', '(poisoned)');
    cures.onCharacter(room);
    expect(sent).toEqual(['cure poison Cretin']);
    cures.memberSaid('Cretin', 'wait', "(HP's too low)");
    vi.advanceTimersByTime(tuning().spells.partyCureRetryMs);
    cures.onCharacter(room);
    expect(sent).toEqual(['cure poison Cretin']);
  });
});

/*
 * Issue 22: MegaMUD's members say `@blind` and `@diseased` in the room
 * (`Saladin says "@blind"`, captures/120; `idh_remotecontrol.htm`), and any
 * member who can cast the cure answers, leader or not.
 */
describe("answering a member's @blind and @diseased", () => {
  const curing: SpellsConfig = {
    ...spells,
    cures: { ...spells.cures, blindness: 'cure blindness', disease: 'cure disease' }
  };
  const room = (): CharacterState => {
    const base = state(member('Entreri', null), member('Drizzt', null));
    return {
      ...base,
      party: { ...base.party, following: 'Drizzt' },
      room: {
        ...base.room,
        occupants: ['Entreri', 'Drizzt'].map((name) => ({ name, kind: 'player' }) as never)
      }
    };
  };
  const healer = (): PartyCures =>
    new PartyCures(curing, true, { queue, realmSpell: () => null, ...NO_REALM });

  it('cures blindness on @blind and disease on @diseased, as a follower', () => {
    const cures = healer();
    // Positive control: nothing before the word.
    cures.onCharacter(room());
    expect(sent).toEqual([]);
    cures.memberSaid('Entreri', 'blind', null);
    cures.onCharacter(room());
    expect(sent).toEqual(['cure blindness Entreri']);
    cures.memberSaid('Entreri', 'diseased', null);
    cures.onCharacter(room());
    expect(sent).toEqual(['cure blindness Entreri', 'cure disease Entreri']);
    expect(kinds).toEqual(['cure-party', 'cure-party']);
  });

  it('cures blindness on @wait (blinded)', () => {
    const cures = healer();
    cures.memberSaid('Entreri', 'wait', '(blinded)');
    cures.onCharacter(room());
    expect(sent).toEqual(['cure blindness Entreri']);
  });

  it('stops at the member’s @ok', () => {
    const cures = healer();
    cures.memberSaid('Entreri', 'blind', null);
    cures.memberSaid('Entreri', 'ok', null);
    cures.onCharacter(room());
    expect(sent).toEqual([]);
    // Positive control: said again, it is cast.
    cures.memberSaid('Entreri', 'blind', null);
    cures.onCharacter(room());
    expect(sent).toEqual(['cure blindness Entreri']);
  });
});

/*
 * Todo 20261031-1156-01: a member's shared sheet joins the listing's `P`, and
 * a sharer outside the party is cured while the room's own list shows them.
 */
describe('curing from a shared sheet', () => {
  const curing: SpellsConfig = {
    ...spells,
    cures: { ...spells.cures, disease: 'cure disease' }
  };
  let sheets: SharedSheet[];
  beforeEach(() => {
    sheets = [];
  });
  const carer = (config: SpellsConfig = curing): PartyCures =>
    new PartyCures(config, true, {
      queue,
      realmSpell: () => null,
      ...NO_REALM,
      sheets: () => sheets
    });
  const sick = (name: string, ...names: (keyof Afflictions)[]): PartyMember =>
    partyMember(name, { health: 1, afflictions: afflicted(...names) });
  const inRoom = (s: CharacterState, ...here: string[]): CharacterState => ({
    ...s,
    room: { ...s.room, occupants: here.map((name) => ({ name, kind: 'player' }) as never) }
  });

  it('cures a member its sheet says is poisoned, with no P listed', () => {
    const cures = carer();
    // Positive control for the absence: the sheet saying nothing, the member is left alone.
    cures.onCharacter(state(member('Soul', null)));
    expect(sent).toEqual([]);
    cures.onCharacter(state(sick('Soul', 'poisoned')));
    expect(sent).toEqual(['cure poison Soul']);
  });

  it("keeps the listing's P where the sheet says the member is not poisoned", () => {
    carer().onCharacter(
      state(partyMember('Soul', { activity: partyActivity('P'), afflictions: afflicted() }))
    );
    expect(sent).toEqual(['cure poison Soul']);
  });

  it('cures disease where the sheet says it', () => {
    carer().onCharacter(state(sick('Soul', 'diseased')));
    expect(sent).toEqual(['cure disease Soul']);
  });

  it('cures blindness where the sheet says it', () => {
    carer({ ...curing, cures: { ...curing.cures, blindness: 'cure blindness' } }).onCharacter(
      state(sick('Soul', 'blind'))
    );
    expect(sent).toEqual(['cure blindness Soul']);
  });

  it('cures a sharer outside the party only while the room lists them here', () => {
    const cures = carer();
    // The sheet's own room is this one; the room's list does not show Brakkle.
    sheets = [
      sharedSheet('Brakkle', {
        afflictions: afflicted('poisoned'),
        room: { map: 1, number: 1, name: 'Town Square', candidates: [] }
      })
    ];
    cures.onCharacter(inRoom(state(), 'Yang'));
    expect(sent).toEqual([]);
    // Positive control: the room lists Brakkle, and the same sheet is cured.
    cures.onCharacter(inRoom(state(), 'Yang', 'Brakkle'));
    expect(sent).toEqual(['cure poison Brakkle']);
    expect(kinds).toEqual(['cure-party']);
  });

  it('cures nobody outside the party with Heal Party off', () => {
    sheets = [sharedSheet('Brakkle', { afflictions: afflicted('poisoned') })];
    const cures = carer({ ...curing, healParty: false });
    cures.onCharacter(inRoom(state(), 'Brakkle'));
    expect(sent).toEqual([]);
    // Positive control: switched on, the same sharer is cured.
    cures.configure(curing, true);
    cures.onCharacter(inRoom(state(), 'Brakkle'));
    expect(sent).toEqual(['cure poison Brakkle']);
  });
});
