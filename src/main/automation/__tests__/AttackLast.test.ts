import { describe, expect, it } from 'vitest';

import { AttackLast } from '../AttackLast';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  type CharacterState,
  type PartyMember,
  type RoomOccupant
} from '../../../shared/character';
import type { Block } from '../../../shared/blocks';

const block = (type: string, groups: Record<string, string> = {}): Block =>
  ({ type, seq: 1, at: 0, domain: 'combat', groups }) as unknown as Block;

/** `Flint moves to attack massive ice dragon.` (captures/046). */
const attacks = (attacker: string, target: string): Block =>
  block('player-attacks', { attacker, target });

const member = (name: string, invited = false): PartyMember =>
  ({
    name,
    className: null,
    health: null,
    mana: null,
    rank: null,
    activity: null,
    invited
  }) as PartyMember;
const mob = (name: string): RoomOccupant => ({ name, kind: 'mob' }) as RoomOccupant;

function state({
  monsters = ['massive ice dragon'],
  arrival = 1,
  members = [member('Flint')],
  fighting = 'massive ice dragon' as string | null,
  flintOn = null as string | null
} = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Raistlin',
    inCombat: fighting !== null,
    combat: { ...base.combat, target: fighting },
    room: { ...base.room, name: 'Massive Frozen Cavern', arrival, occupants: monsters.map(mob) },
    party: {
      ...base.party,
      members,
      engaged: flintOn === null ? {} : { Flint: { kind: 'mob', target: flintOn, at: Date.now() } }
    }
  };
}

function helper(attackLast = true) {
  const notices: string[] = [];
  const last = new AttackLast(
    { ...DEFAULT_CONFIG.automation.party, attackLast },
    { notice: (m) => notices.push(m) }
  );
  return { last, notices };
}

const DRAGON = 'massive ice dragon';
const answered = (target: string, by = 'Flint'): { target: string; member: string } => ({
  target,
  member: by
});
const attacksLastToo = (name: string): string =>
  t('automation.party.attackLastToo', { member: name });

describe('AttackLast', () => {
  it('answers a party member attacking the monster this character fights', () => {
    const { last } = helper();
    expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).toEqual({
      target: DRAGON,
      member: 'Flint'
    });
  });

  // The user, 2026-10-25: "if brackle moves onto another mob, same thing".
  it('answers a member moving to another monster, and a member opening a fight', () => {
    const { last } = helper();
    const two = state({ monsters: [DRAGON, 'cave bear'] });
    expect(last.heard(attacks('Flint', 'cave bear.'), two)?.target).toBe('cave bear');
    const idle = state({ monsters: ['cave bear'], fighting: null });
    expect(last.heard(attacks('Flint', 'cave bear.'), idle)?.target).toBe('cave bear');
  });

  // Soul on MajorBBS, 2026-12-17: Rayzor's sunbolt and Yang's agony opened every fight unanswered.
  it('answers a member casting an attack spell upon a monster, and no cast upon a person', () => {
    const { last } = helper();
    const cast = (caster: string, target: string): Block =>
      block('spell-cast', { caster, announced: 'moves to cast', spell: 'sunbolt', target });
    expect(last.heard(cast('Flint', DRAGON), state())).toEqual({ target: DRAGON, member: 'Flint' });
    const withYang = state();
    const occupants = [
      ...withYang.room.occupants,
      { name: 'Yang', kind: 'player' } as RoomOccupant
    ];
    const healing = { ...withYang, room: { ...withYang.room, occupants } };
    expect(last.heard(cast('Flint', 'Yang'), healing)).toBeNull();
    // The landed cast (`Flint casts sunbolt on ...`) is the same block unannounced, and no new attack.
    expect(
      last.heard(block('spell-cast', { caster: 'Flint', target: DRAGON }), state())
    ).toBeNull();
  });

  it('answers nothing with the setting off', () => {
    const { last } = helper(false);
    expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).toBeNull();
  });

  it('answers nobody outside the party, and nobody only invited', () => {
    const { last } = helper();
    expect(last.heard(attacks('Cacophonix', `${DRAGON}.`), state())).toBeNull();
    const invited = state({ members: [member('Flint', true)] });
    expect(last.heard(attacks('Flint', `${DRAGON}.`), invited)).toBeNull();
    // Positive control: the same line from a joined member.
    expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).not.toBeNull();
  });

  it('answers an area attack at the monster this character fights', () => {
    const { last } = helper();
    expect(last.heard(attacks('Flint', 'everyone in the room.'), state())).toEqual({
      target: DRAGON,
      member: 'Flint'
    });
  });

  it('answers nothing aimed at this character or at a monster not here', () => {
    const { last } = helper();
    expect(last.heard(attacks('Flint', 'you!'), state())).toBeNull();
    expect(last.heard(attacks('Flint', 'cave bear.'), state())).toBeNull();
  });

  // Mutant: no count, so two members attacking last answer each other for ever.
  it('stops answering a member after its tries at one monster with no round between, said once', () => {
    const { last, notices } = helper();
    for (let tried = 0; tried < tuning().combat.attackLastTries; tried += 1) {
      expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).not.toBeNull();
      last.sent(answered(DRAGON));
    }
    expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).toBeNull();
    expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).toBeNull();
    expect(notices).toEqual([attacksLastToo('Flint')]);
  });

  // The user: "it should continue attacking last EVERY TIME they attack in case they buf, attack, heal, attack".
  it('answers every attack across rounds, however many', () => {
    const { last, notices } = helper();
    for (let round = 0; round < 10; round += 1) {
      expect(last.heard(attacks('Flint', `${DRAGON}.`), state())).not.toBeNull();
      last.sent(answered(DRAGON));
      last.roundFought();
    }
    expect(notices).toEqual([]);
  });

  /*
   * OCI, yang3's wire 2026-12-31 05:07:19 to :28 (session 04-38-26, t 1732966 to
   * 1741310): Yin and Yang both attack last. `Yin moves to attack large mummy.`
   * four times in 90 ms, then `Yin moves to attack mummy.` five times in the next
   * room. Kept per monster, the stop was found again on each one.
   */
  describe('a member who attacks last too', () => {
    const party = [member('Yin'), member('Brackle')];
    const tomb = (monster: string, arrival: number, members = party): CharacterState =>
      state({ monsters: [monster], arrival, members, fighting: monster });
    /** The first monster: every answer to Yin is answered by Yin. */
    const traded = (last: AttackLast): void => {
      for (let tried = 0; tried < tuning().combat.attackLastTries; tried += 1) {
        expect(last.heard(attacks('Yin', 'large mummy.'), tomb('large mummy', 1))).not.toBeNull();
        last.sent(answered('large mummy', 'Yin'));
      }
      expect(last.heard(attacks('Yin', 'large mummy.'), tomb('large mummy', 1))).toBeNull();
    };

    it('is not answered on the next monster, and a member who attacks first still is', () => {
      const { last, notices } = helper();
      traded(last);
      last.roundFought();
      const next = tomb('mummy', 2);
      last.observe(next);
      for (let line = 0; line < 5; line += 1) {
        expect(last.heard(attacks('Yin', 'mummy.'), next)).toBeNull();
      }
      expect(notices).toEqual([attacksLastToo('Yin')]);
      // Positive control: Brackle attacks first, once a round, and is answered each time.
      for (let round = 0; round < 5; round += 1) {
        expect(last.heard(attacks('Brackle', 'mummy.'), next)).toEqual(
          answered('mummy', 'Brackle')
        );
        last.sent(answered('mummy', 'Brackle'));
        last.roundFought();
      }
    });

    // One member's answers never count against another at the same monster.
    it('is found by its own answers, not by another member attacking the same monster', () => {
      const { last, notices } = helper();
      const here = tomb('large mummy', 1);
      for (let tried = 0; tried < tuning().combat.attackLastTries; tried += 1) {
        last.heard(attacks('Yin', 'large mummy.'), here);
        last.sent(answered('large mummy', 'Yin'));
      }
      expect(last.heard(attacks('Brackle', 'large mummy.'), here)).not.toBeNull();
      expect(notices).toEqual([]);
    });

    it('is answered again after leaving the party, the switch turned, or a new connection', () => {
      const { last, notices } = helper();
      const on = { ...DEFAULT_CONFIG.automation.party, attackLast: true };
      const next = tomb('mummy', 2);
      traded(last);
      last.roundFought();
      // Another setting changing is not the switch turned.
      last.configure({ ...on });
      expect(last.heard(attacks('Yin', 'mummy.'), next)).toBeNull();
      last.observe(tomb('mummy', 2, [member('Brackle')]));
      expect(notices.at(-1)).toBe(t('automation.party.attackLastLeft', { member: 'Yin' }));
      expect(last.heard(attacks('Yin', 'mummy.'), next)).not.toBeNull();
      traded(last);
      last.roundFought();
      last.configure({ ...on, attackLast: false });
      last.configure(on);
      expect(last.heard(attacks('Yin', 'mummy.'), next)).not.toBeNull();
      traded(last);
      last.roundFought();
      last.reset();
      expect(last.heard(attacks('Yin', 'mummy.'), next)).not.toBeNull();
    });
  });
});
