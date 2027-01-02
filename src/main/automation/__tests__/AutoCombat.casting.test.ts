/**
 * AutoCombat: casting in a fight, the opening spell, heals and drains.
 * Helpers and hooks: `AutoCombat.harness.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutoCombat } from '../AutoCombat';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { ANY, notesOf, sentence } from '../../app/copyMatch';
import { DEFAULT_CONFIG, type CombatConfig, type SpellsConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import type { Block } from '../../../shared/blocks';
import type { MobEntity } from '../../../shared/entities';
import type { RealmFamily } from '../../../shared/realm';
import type { WorldSpell } from '../../../shared/world';
import { RealmLore } from '../../world/RealmLore';
import { CommandQueue } from '../CommandQueue';
import {
  PLAYED,
  automation,
  bite,
  block,
  combat,
  down,
  drain,
  fighter,
  kinds,
  make,
  mob,
  noticeKinds,
  notices,
  queue,
  refusals,
  sent,
  setDown,
  setNotices,
  setQueue,
  setSent,
  state,
  useAutoCombatHarness,
  walking
} from './AutoCombat.harness';

useAutoCombatHarness();

/*
 * The one spell that is not a rule.
 *
 * `automation.rules` covers "cast this when that" and covers it better; what a
 * guard cannot express is *when* — the mid-round tick, ~100 ms after the last
 * swing, which is what decides whether the spell lands inside the round or
 * after it. That window belongs to this module, so the attack spell does too.
 */
describe('casting in a fight', () => {
  const fighting = () =>
    state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' }
    });

  /*
   * *Auto Choose Best Spell* (todo 09): the round spell is derived from the
   * book and the realm's figures. The reviewer's example — a lightning-
   * resisting monster — never sees the bolt.
   */
  it('derives the round spell from the book, skipping what the target resists, and says so once', () => {
    const realm = (name: string) =>
      (
        ({
          'lightning bolt': {
            id: 8,
            name: 'lightning bolt',
            short: 'lbol',
            level: 8,
            mana: 3,
            targets: 8,
            power: [40, 60],
            abilities: [[17, 0]],
            element: 'lightning'
          },
          'fire jet': {
            id: 9,
            name: 'fire jet',
            short: 'fjet',
            level: 6,
            mana: 5,
            targets: 8,
            power: [30, 55],
            abilities: [[17, 0]],
            element: 'fire'
          }
        }) as Record<string, WorldSpell>
      )[name] ?? null;
    const auto = new AutoCombat(
      combat({ engage: 'none' }),
      true,
      queue,
      {
        notice: (m) => notices.push(m),
        onTheGround: () => down,
        combatOn: () => true,
        moveOnly: () => false,
        weaponAwaited: () => null,
        owedBack: () => null,
        underway: () => false
      },
      { ...DEFAULT_CONFIG.automation.spells, autoChoose: true, minMana: 0 },
      realm
    );
    const target: MobEntity = {
      name: 'mutant',
      rawName: 'mutant',
      source: 'hybrid',
      charmed: false,
      disposition: 'hostile',
      uncertain: false,
      costly: 'never',
      hp: 100,
      abilities: [[66, 100]]
    };
    const fight = state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'mutant', targetEntity: target },
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
      progress: { ...EMPTY_CHARACTER.progress, level: 10 },
      spellbook: [
        { name: 'lightning bolt', short: 'lbol', level: 8, cost: 3 },
        { name: 'fire jet', short: 'fjet', level: 6, cost: 5 }
      ]
    });
    const choseFireJet = sentence('automation.spells.choseHardest', {
      spell: 'fire jet',
      min: ANY,
      max: ANY,
      expected: ANY,
      perRound: ANY,
      cost: ANY
    });
    auto.onCharacter(fight);
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['fjet mutant']);
    expect(kinds).toEqual(['auto-choose-spell']);
    expect(notices.filter((n) => choseFireJet.test(n))).toHaveLength(1);
    // Said once: the next round repeats the choice and not the sentence.
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(notices.filter((n) => choseFireJet.test(n))).toHaveLength(1);
  });

  /*
   * Todo 54: `TargetHealth.remaining` is a share of the bar. Handed to the
   * choice as hit points, every spell's least roll finished 0.8 of a point,
   * so the cheapest spell won every round of every fight with a known maximum.
   */
  it('chooses against the hit points left, not the share of the bar', () => {
    const realm = (name: string) =>
      (
        ({
          'magic missile': {
            id: 7,
            name: 'magic missile',
            short: 'mmis',
            level: 1,
            mana: 1,
            targets: 8,
            power: [5, 10],
            abilities: [[17, 0]]
          },
          'fire jet': {
            id: 9,
            name: 'fire jet',
            short: 'fjet',
            level: 6,
            mana: 5,
            targets: 8,
            power: [30, 55],
            abilities: [[17, 0]],
            element: 'fire'
          }
        }) as Record<string, WorldSpell>
      )[name] ?? null;
    const round = (remaining: number): string[] => {
      sent.length = 0;
      const auto = new AutoCombat(
        combat({ engage: 'none' }),
        true,
        queue,
        {
          notice: (m) => notices.push(m),
          onTheGround: () => down,
          combatOn: () => true,
          moveOnly: () => false,
          weaponAwaited: () => null,
          owedBack: () => null,
          underway: () => false
        },
        { ...DEFAULT_CONFIG.automation.spells, autoChoose: true, minMana: 0 },
        realm
      );
      auto.onCharacter(
        state({
          inCombat: true,
          combat: {
            ...EMPTY_CHARACTER.combat,
            engaged: true,
            target: 'mutant',
            health: {
              name: 'mutant',
              max: 100,
              source: 'realm',
              span: null,
              damage: { mine: 0, others: 0 },
              remaining,
              observed: null,
              sinceLook: null
            }
          },
          vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
          progress: { ...EMPTY_CHARACTER.progress, level: 10 },
          spellbook: [
            { name: 'magic missile', short: 'mmis', level: 1, cost: 1 },
            { name: 'fire jet', short: 'fjet', level: 6, cost: 5 }
          ]
        })
      );
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      return [...sent];
    };
    // 80 left: nothing kills it in one cast, so the hardest hitter.
    expect(round(0.8)).toEqual(['fjet mutant']);
    // 4 left: the cheapest spell whose least roll finishes it (the control).
    expect(round(0.04)).toEqual(['mmis mutant']);
  });

  it('asks for the book once when the choice has none to read', () => {
    let asked = 0;
    const auto = new AutoCombat(
      combat({ engage: 'none' }),
      true,
      queue,
      {
        notice: (m) => notices.push(m),
        needBook: () => (asked += 1),
        onTheGround: () => down,
        combatOn: () => true,
        moveOnly: () => false,
        weaponAwaited: () => null,
        owedBack: () => null,
        underway: () => false
      },
      { ...DEFAULT_CONFIG.automation.spells, autoChoose: true, minMana: 0 }
    );
    const fight = state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
      vitals: { ...EMPTY_CHARACTER.vitals, mana: 40, manaMax: 100, manaType: 'MA' },
      spellbook: null
    });
    auto.onCharacter(fight);
    auto.onBlock(block('user-hits'));
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
    expect(asked).toBe(1);
    expect(notices).toContain(t('automation.spells.noBookYet'));
  });

  it('casts the attack spell on the mid-round tick', () => {
    const auto = make(combat({ engage: 'none' }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.15,
      healMinMana: 0.15,
      healMinManaInCombat: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      armourSpells: true,
      armourMinMana: 0.3,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  /* The refused half of a round on the ground: the cast (`CastCommand`, todo 760). */
  it('casts nothing while the character is on the ground, and casts once up', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }), true, {
      ...DEFAULT_CONFIG.automation.spells,
      attack: 'ma',
      autoChoose: false,
      minMana: 0
    });
    auto.onCharacter(fighting());
    setDown(true);
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
    setDown(false);
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  it('names what it is casting at, so it cannot fall back to the last target', () => {
    const auto = make(combat({ engage: 'none' }), true, {
      attack: 'ice blade',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0,
      healMinMana: 0,
      healMinManaInCombat: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      armourSpells: true,
      armourMinMana: 0.3,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('mob-hits'));
    vi.advanceTimersByTime(200);
    drain();
    // The whole spell name, not a first word: the server matches on a prefix,
    // so `ice` would cast whatever begins with it.
    expect(sent).toEqual(['ice blade giant rat']);
  });

  it('casts nothing when the mana is not there', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.9,
      healMinMana: 0.9,
      healMinManaInCombat: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      armourSpells: true,
      armourMinMana: 0.3,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
  });

  /* Unknown is not empty. The same asymmetry every threshold here uses. */
  it('casts when no maximum has arrived to compare against', () => {
    const auto = make(combat({ engage: 'none' }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.9,
      healMinMana: 0.9,
      healMinManaInCombat: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      armourSpells: true,
      armourMinMana: 0.3,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4,
      autoChoose: false
    });
    auto.onCharacter(
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' }
      })
    );
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  /*
   * A caster that asks for no room re-read used to get no mid-round tick at
   * all — so the spell would never have been sent.
   */
  it('arms the round tick for a caster that re-reads no room', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }), true, {
      attack: 'ma',
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0,
      healMinMana: 0,
      healMinManaInCombat: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      armourSpells: true,
      armourMinMana: 0.3,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4,
      autoChoose: false
    });
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual(['ma giant rat']);
  });

  it('casts nothing when no spell is configured', () => {
    const auto = make(combat({ engage: 'none', refreshRounds: 0 }));
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The room spell — MegaMUD's MultAttack. Chosen over the single-target
   * spell when the fight is crowded enough, cast bare because that is how the
   * wire shows an area cast (`pclo` → `You cast poison cloud on the room!`,
   * captures/131), and holding its own mana floor above the ordinary one.
   */
  describe('the crowd spell', () => {
    const spells = (over: Partial<SpellsConfig> = {}): SpellsConfig => ({
      attack: 'ma',
      areaAttack: 'poison cloud',
      areaMinMobs: 3,
      areaMinMana: 0.35,
      areaPrecast: '',
      attackFallback: '',
      attackCasts: 0,
      attackMinMana: 0,
      fallbackCasts: 0,
      fallbackMinMana: 0,
      attackThird: '',
      thirdCasts: 0,
      thirdMinMana: 0,
      areaCasts: 0,
      drain: '',
      areaDrain: '',
      drainBelow: 0,
      drainTo: 0,
      heal: '',
      healPartyWith: '',
      healBelow: 0,
      healBelowInCombat: 0,
      healTo: 0,
      healParty: false,
      autoChooseHeal: false,
      invokeItems: false,
      invokeWith: [],
      minMana: 0.15,
      healMinMana: 0.15,
      healMinManaInCombat: 0,
      cures: { blindness: '', poison: '', disease: '', freedom: '' },
      blessings: [],
      notifyPartyOnWearOff: false,
      autoBless: true,
      autoChooseBlessings: false,
      killConfidence: 0.9,
      healUrgency: 2,
      armourSpells: true,
      armourMinMana: 0.3,
      blessMinGain: 0.02,
      blessHealReserve: 2,
      blessSwapCommandsPerHour: 120,
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4,
      autoChoose: false,
      ...over
    });
    const crowded = (mobCount: number, mana = 40) =>
      state({
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
        vitals: { ...EMPTY_CHARACTER.vitals, mana, manaMax: 100, manaType: 'MA' },
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: Array.from({ length: mobCount }, (_, i) =>
            mob(i === 0 ? 'giant rat' : `giant rat ${i}`, 'hostile')
          )
        }
      });

    it('casts the single-target spell when the room is not crowded', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /* MegaMUD's FailoverSpellAttacks: the server says the round spell has no
       effect on this target, so the fallback stands in for the rest of the
       fight rather than the same immune spell being paid for every round. */
    /* These run several rounds, so the room re-read `refreshRounds` sends on
       the third is switched off: what is under test is what a round *casts*. */
    const rounds = () => combat({ engage: 'none', refreshRounds: 0 });

    it('casts the fallback once the round spell is refused as having no effect', () => {
      const auto = make(rounds(), true, spells({ attackFallback: 'mmis' }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'mmis giant rat']);
      expect(notices).toContain(
        t('automation.combat.spellIneffective', { spell: 'ma', fallback: 'mmis' })
      );
    });

    /* The server goes on casting a spell with no effect for as long as it is
       the character's attack, so with no fallback the round changes to the
       attack verb — once, and said once. */
    it('hands the fight to the attack verb with no fallback, and says so once', () => {
      const auto = make(rounds(), true, spells());
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'a giant rat']);
      expect(
        notices.filter(
          (line) => line === t('automation.combat.spellIneffectiveNoFallback', { spell: 'ma' })
        )
      ).toHaveLength(1);
    });

    /* `Your spell has no effect on` ends the character's attack with no
       `*Combat Off*` (`BreakCombat(false)`), and the tracker ends the fight on
       it. The rat is still swinging, so it is hit back on the state that line
       makes: Rayzor stood a round at 6 hit points waiting for the next tick. */
    it('hits the monster back on the fight the no-effect line ended, not a round later', () => {
      const auto = make(rounds(), true, spells());
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onCharacter({ ...crowded(1), inCombat: false, combat: EMPTY_CHARACTER.combat });
      drain();
      expect(sent).toEqual(['ma giant rat', 'a giant rat']);
    });

    /* A spell the realm could not keep is ruled out by this fight's book
       alone, so the break must not empty it, or the rat is hit back with it. */
    it('keeps the book the no-effect line wrote when it hits back', () => {
      const auto = make(rounds(), true, spells({ attackFallback: 'mmis' }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
      auto.onCharacter({ ...crowded(1), inCombat: false, combat: EMPTY_CHARACTER.combat });
      drain();
      expect(sent).toEqual(['ma giant rat', 'mmis giant rat']);
    });

    /* MegaMUD's MaxCastCnt, counted on the server's own repeats: a fizzle is
       not a cast and needs nothing sent, since the server casts again next
       round by itself (todo 816); the cap spent, the round changes to `a`. */
    it('stops casting after the configured casts per target', () => {
      const auto = make(rounds(), true, spells({ attackCasts: 1 }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onBlock(block('spell-failed'));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'ma', target: 'giant rat' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'a giant rat']);
    });

    /* A heal confirmed in the same window is a different spell and spends
       nothing of the round spell's count. */
    it('counts only the spell it proposed', () => {
      const auto = make(rounds(), true, spells({ attackCasts: 1 }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'minor healing' }));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /* The fight over — an Off that answers no attack — the next monster's
       fight is its own, with the whole cap to spend. */
    it('starts the count again on a new target', () => {
      const auto = make(rounds(), true, spells({ attackCasts: 1 }));
      auto.onCharacter(crowded(1));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'ma', target: 'giant rat' }));
      auto.onBlock(block('combat-status', { status: 'Off' }), null);
      const next = crowded(1);
      auto.onCharacter({ ...next, combat: { ...next.combat, target: 'kobold thief' } });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat', 'ma kobold thief']);
    });

    it('casts the crowd spell bare at the threshold', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      auto.onCharacter(crowded(3));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['poison cloud']);
    });

    it('falls back to the single-target spell under the crowd floor', () => {
      // 20% mana: under the crowd floor (35%), above the ordinary one (15%).
      const auto = make(combat({ engage: 'none' }), true, spells());
      auto.onCharacter(crowded(3, 20));
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /* Unknown is not empty — the same asymmetry the single spell keeps. */
    it('casts the crowd spell when no maximum has arrived', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      const noMana = crowded(3);
      auto.onCharacter({
        ...noMana,
        vitals: { ...noMana.vitals, mana: null, manaMax: null }
      });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['poison cloud']);
    });

    /* A shopkeeper is not a reason to gas the room: the crowd is threats,
       never bare mobs. */
    it('does not count a passive bystander toward the crowd', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      const room = crowded(1);
      auto.onCharacter({
        ...room,
        room: {
          ...room.room,
          occupants: [
            ...room.room.occupants,
            mob('shopkeeper', 'passive'),
            mob('guard dog', 'passive')
          ]
        }
      });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });

    /*
     * Cretin at six green tortoises (the user, 2026-12-15): the realm says a
     * tortoise waits to be attacked, but his own row names them, so every one
     * is a monster this fight takes on and the room spell is cast for them.
     * `engage: all` takes them with no row; a row's *Not Hostile* is the
     * control, taken by nothing short of `engage: all`.
     */
    describe('counts the monsters the attack choice takes on', () => {
      // The printed name is the row's: `mob` carries no realm row to match `fat green tortoise` by.
      const tortoises = () => {
        const room = crowded(1);
        return {
          ...room,
          combat: { ...room.combat, target: 'green tortoise' },
          room: {
            ...room.room,
            occupants: Array.from({ length: 6 }, () => mob('green tortoise', 'passive'))
          }
        };
      };
      const fightsWith = (
        over: Partial<CombatConfig>,
        room: CharacterState = tortoises()
      ): string[] => {
        const auto = walking(combat({ refreshRounds: 0, ...over }), undefined, spells());
        auto.onCharacter(room);
        auto.onBlock(block('user-hits'));
        vi.advanceTimersByTime(200);
        drain();
        return sent;
      };

      it('casts the room spell at tortoises a row names', () => {
        expect(
          fightsWith({ engage: 'likely', mobRules: [{ mob: 'green tortoise', treat: 'high' }] })
        ).toEqual(['poison cloud']);
      });

      it('casts the room spell at engage all with no row', () => {
        expect(fightsWith({ engage: 'all' })).toEqual(['poison cloud']);
      });

      it('counts none a Not Hostile row keeps out of the fight (the control)', () => {
        expect(
          fightsWith({
            engage: 'likely',
            mobRules: [{ mob: 'green tortoise', treat: 'high', notHostile: true }]
          })
        ).toEqual(['ma green tortoise']);
      });

      // Opening-only gates: a fight once on is fought out below a row's wait and `minMobs`.
      it('keeps counting them below the row’s health wait once the fight is on', () => {
        const hurt = tortoises();
        expect(
          fightsWith(
            {
              engage: 'likely',
              mobRules: [{ mob: 'green tortoise', treat: 'high', waitHealth: 0.9 }]
            },
            { ...hurt, vitals: { ...hurt.vitals, hp: 50, hpMax: 100 } }
          )
        ).toEqual(['poison cloud']);
      });

      it('keeps counting the three left in a room under minMobs', () => {
        const three = tortoises();
        expect(
          fightsWith(
            { engage: 'all', minMobs: 4 },
            { ...three, room: { ...three.room, occupants: three.room.occupants.slice(0, 3) } }
          )
        ).toEqual(['poison cloud']);
      });
    });

    /*
     * The ten evil points are a cost to the character and no setting spends
     * them unasked — the refusal `choose` makes one monster at a time, made
     * for the whole room, because a room spell hits everything standing in it.
     */
    it('refuses the crowd spell while a good monster stands in the room', () => {
      const auto = make(combat({ engage: 'none' }), true, spells());
      const room = crowded(3);
      auto.onCharacter({
        ...room,
        room: {
          ...room.room,
          occupants: [...room.room.occupants, mob('white knight', 'passive', { costly: 'always' })]
        }
      });
      auto.onBlock(block('user-hits'));
      vi.advanceTimersByTime(200);
      drain();
      expect(sent).toEqual(['ma giant rat']);
    });
  });
});

/*
 * Todo 816: an attack spell opens the fight in place of `a`, and the server
 * casts it every round from then on — GreaterMUD wire, vaelor2 2026-09-01:
 * `harm k`, `*Combat Off*`, `*Combat Engaged*`, then `You cast harm at tall
 * kobold thief for 15 damage!` twice in the next round, nothing typed.
 */
describe('an attack spell opens the fight', () => {
  const caster = (over: Partial<SpellsConfig> = {}): SpellsConfig => ({
    ...DEFAULT_CONFIG.automation.spells,
    attack: 'harm',
    autoChoose: false,
    minMana: 0,
    ...over
  });
  const fights = (over: Partial<CombatConfig> = {}) => combat({ refreshRounds: 0, ...over });
  const room = { ...EMPTY_CHARACTER.room, occupants: [mob('tall kobold thief', 'hostile')] };
  const vitals = (mana: number) => ({
    ...EMPTY_CHARACTER.vitals,
    mana,
    manaMax: 100,
    manaType: 'MA' as const
  });
  const standing = (mana = 40) => state({ room, vitals: vitals(mana) });
  const fighting = (mana = 40) =>
    state({
      room,
      vitals: vitals(mana),
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'tall kobold thief' }
    });
  /** One of the server's own casts, as the wire prints it: a blow. */
  const repeat = (auto: AutoCombat, spell = 'harm') =>
    auto.onBlock(
      block('user-hits', {
        attacker: 'You',
        line: `cast ${spell} at tall kobold thief`,
        damage: '15'
      })
    );
  const round = () => {
    vi.advanceTimersByTime(200);
    drain();
  };
  /** The engagement the opener's cast is answered with, and the state it leaves. */
  const engaged = (auto: AutoCombat, mana = 40) => {
    auto.onBlock(block('combat-status', { status: 'Engaged' }));
    auto.onCharacter(fighting(mana));
  };

  it('casts at the monster instead of attacking it', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
  });

  /* `Your spell has no effect on` answers the opening cast before any
     engagement (`BreakCombat(false)`), so nothing is fighting, and the engage
     cooldown the cast armed held the attack back until the monster swung:
     five seconds a slime on paramud (Rayzor, 2026-10-06). The engagement
     that followed then cast the same spell again. */
  it('opens again with the attack verb on the no-effect line itself', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
    auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
    engaged(auto);
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
  });

  it('leaves the opening to the player when the cast that had no effect was theirs', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter({
      ...standing(),
      spellbook: [{ name: 'harm', short: 'harm', level: 1, cost: 1 }]
    });
    drain();
    auto.noteUserCommand('harm tall kobold thief');
    auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
  });

  it('sends nothing more while the server repeats the spell', () => {
    const auto = make(fights(), true, caster());
    auto.onCharacter(standing());
    drain();
    engaged(auto);
    for (let i = 0; i < 3; i += 1) {
      repeat(auto);
      round();
    }
    expect(sent).toEqual(['harm tall kobold thief']);
  });

  it("counts the server's repeats toward the cap, then changes to the attack verb once", () => {
    const auto = make(fights(), true, caster({ attackCasts: 2 }));
    auto.onCharacter(standing());
    drain();
    engaged(auto);
    repeat(auto);
    round();
    expect(sent).toEqual(['harm tall kobold thief']);
    repeat(auto);
    round();
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
  });

  /* A cast into a fight answers `*Combat Off*` and `*Combat Engaged*`: the
     Off is its own, so neither the count nor the engage cooldown goes. */
  it('keeps the count and the cooldown through its own re-engagement', () => {
    const auto = make(fights(), true, caster({ attackCasts: 2 }));
    auto.onCharacter(standing());
    drain();
    engaged(auto);
    repeat(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'harm tall kobold thief');
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['harm tall kobold thief']);
    engaged(auto);
    repeat(auto);
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
  });

  /* `DoMagicRound` casts nothing a round the pool cannot pay for, and the
     character would stand in the fight doing nothing. */
  it('changes to the attack verb when the mana floor is reached', () => {
    const auto = make(fights(), true, caster({ minMana: 0.3 }));
    auto.onCharacter(standing(60));
    drain();
    engaged(auto, 20);
    repeat(auto);
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'a tall kobold thief']);
    expect(kinds).toEqual(['spell-opener', 'round-change']);
  });

  it('opens with the class opener, and the round changes to the spell', () => {
    const auto = make(fights({ opener: 'bs' }), true, caster());
    auto.onCharacter(standing());
    drain();
    auto.onCharacter(fighting());
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual(['bs tall kobold thief', 'harm tall kobold thief']);
    expect(kinds).toEqual(['opener', 'attack-spell']);
  });

  it('does not backstab a monster its row says not to', () => {
    const rules = [{ mob: 'tall kobold thief', treat: 'default' as const, noBackstab: true }];
    const auto = make(fights({ opener: 'bs', mobRules: rules }));
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief']);
  });

  it('fights a monster with the spell its row names, at most as often as it says', () => {
    const rules = [
      { mob: 'tall kobold thief', treat: 'default' as const, cast: { spell: 'mmis', times: 1 } }
    ];
    const auto = make(fights({ mobRules: rules }), true, caster());
    auto.onCharacter(standing());
    drain();
    auto.onCharacter(fighting());
    repeat(auto, 'mmis');
    round();
    expect(sent).toEqual(['mmis tall kobold thief', 'harm tall kobold thief']);
  });

  it("puts a row's weapon in hand under the spell that opens, for the blows after it", () => {
    const wielded: string[] = [];
    const cast = { spell: 'mmis', times: 1 };
    const open = (wield?: string): string[] => {
      wielded.length = 0;
      sent.length = 0;
      const row = { mob: 'tall kobold thief', treat: 'default' as const, cast };
      const auto = make(
        fights({ mobRules: [wield === undefined ? row : { ...row, wield }] }),
        true,
        caster(),
        undefined,
        undefined,
        undefined,
        undefined,
        {
          reach: (_state, _target, _refused, wanted) => ({
            kind: 'swap',
            weapon: wanted ?? 'golden pike'
          }),
          wield: (_state, weapon, _target, why) => wielded.push(`${weapon} (${why})`)
        }
      );
      auto.onCharacter(standing());
      drain();
      expect(sent).toEqual(['mmis tall kobold thief']);
      return [...wielded];
    };
    expect(open('nexus spear')).toEqual(['nexus spear (row)']);
    // A spell needs no weapon that can hurt the monster.
    expect(open()).toEqual([]);
  });

  /* Issue 34: a boss's spell cast on under Melee Below Mana %, for that monster alone. */
  describe("a row's own mana floor", () => {
    const named = (minMana?: number, mob = 'tall kobold thief') =>
      fights({
        mobRules: [
          {
            mob,
            treat: 'default' as const,
            cast: { spell: 'mmis', times: 0, ...(minMana === undefined ? {} : { minMana }) }
          }
        ]
      });
    const opensAt = (mana: number, config: CombatConfig, spells = caster({ minMana: 0.15 })) => {
      sent.length = 0;
      const auto = make(config, true, spells);
      auto.onCharacter(standing(mana));
      drain();
      return { auto, sent: [...sent] };
    };

    it('waits on the usual floor where the row states none', () => {
      expect(opensAt(10, named()).sent).toEqual(['a tall kobold thief']);
      expect(opensAt(15, named()).sent).toEqual(['mmis tall kobold thief']);
    });

    it('casts under the usual floor down to its own', () => {
      expect(opensAt(10, named(0)).sent).toEqual(['mmis tall kobold thief']);
      expect(opensAt(10, named(0.05)).sent).toEqual(['mmis tall kobold thief']);
      expect(opensAt(4, named(0.05)).sent).toEqual(['a tall kobold thief']);
    });

    it('leaves a monster the row does not name to the usual floor', () => {
      expect(opensAt(10, named(0, 'orc chieftain')).sent).toEqual(['a tall kobold thief']);
    });

    it('gives the round back to the attack verb once mana is under its own floor', () => {
      const { auto } = opensAt(10, named(0.05));
      engaged(auto, 10);
      repeat(auto, 'mmis');
      round();
      expect(sent).toEqual(['mmis tall kobold thief']);
      auto.onCharacter(fighting(4));
      repeat(auto, 'mmis');
      round();
      expect(sent).toEqual(['mmis tall kobold thief', 'a tall kobold thief']);
    });

    it('is not cast by the usual attack spell under a floor above the usual one', () => {
      const same = caster({ attack: 'mmis', attackFallback: 'harm', minMana: 0.15 });
      expect(opensAt(40, named(0.5), same).sent).toEqual(['harm tall kobold thief']);
      expect(opensAt(60, named(0.5), same).sent).toEqual(['mmis tall kobold thief']);
    });
  });

  /* The room spell opens only a room crowded enough for it (the crowded case is Cretin's, below). */
  it('opens a room too small for the room spell with the attack', () => {
    const auto = make(
      fights(),
      true,
      caster({ attack: '', areaAttack: 'pclo', areaMinMobs: 2, areaMinMana: 0 })
    );
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief']);
  });

  /*
   * Cretin at the bats (OCI, 2026-11-30): flash, the precast, ended the
   * fight, the hit back was a sunbolt, and the fireball waited; then a fresh
   * fight at four bats opened on a sunbolt. A precast is off the round, so
   * the room spell goes right behind it, a crowded room opens on both, and a
   * fight a cast broke is hit back with the round's own spell.
   */
  describe('the room spell behind its precast, and after a break', () => {
    const bats = ['vampire bat', 'angry vampire bat', 'fat vampire bat'];
    const cave = (count: number) => ({
      ...EMPTY_CHARACTER.room,
      occupants: bats.slice(0, count).map((name) => mob(name, 'hostile'))
    });
    const mage = (areaPrecast: string) =>
      caster({ attack: 'sbol', areaAttack: 'fbal', areaPrecast, areaMinMobs: 3, areaMinMana: 0 });
    const inCave = (target: string | null, count = 3, inCombat = target !== null) =>
      state({
        room: cave(count),
        vitals: vitals(80),
        inCombat,
        combat: {
          ...EMPTY_CHARACTER.combat,
          engaged: inCombat,
          target,
          attackers: bats.slice(0, count)
        }
      });
    /** The fight opened on `count` bats: what went out. */
    const opened = (areaPrecast: string, count = 3): AutoCombat => {
      const auto = make(fights(), true, mage(areaPrecast));
      auto.onCharacter(state({ room: cave(count), vitals: vitals(80) }));
      drain();
      return auto;
    };
    /** Flash and fireball opened the fight, flash's Off and confirmation read, no engagement yet. */
    const flashed = (): AutoCombat => {
      const auto = opened('flas');
      auto.onBlock(block('combat-status', { status: 'Off' }), 'flas');
      auto.onBlock(block('spell-cast', { caster: 'You', spell: 'flas' }));
      auto.onCharacter(inCave(null));
      drain();
      expect(sent).toEqual(['flas', 'fbal']);
      return auto;
    };

    it('opens a crowded room on the precast, the room spell right behind it', () => {
      opened('flas');
      expect(sent).toEqual(['flas', 'fbal']);
    });

    // Cretin on OCI, 2026-12-12 06:00:54 UTC: `msto` went a prompt behind `flas`, after the bats' round.
    it('sends the room spell in the precast’s own write, with no prompt between', () => {
      queue.dispose();
      const pacing = { window: 1, minGapMs: 350, ackTimeoutMs: 1000 };
      setQueue(
        new CommandQueue({ ...automation, pacing }, { send: (command) => sent.push(command) })
      );
      const auto = make(fights(), true, mage('flas'));
      auto.onCharacter(state({ room: cave(3), vitals: vitals(80) }));
      // No timer run and no prompt read: both are on the wire, past a window of one.
      expect(sent).toEqual(['flas', 'fbal']);
    });

    it('opens on a lone monster with the single-target spell (the control)', () => {
      opened('flas', 1);
      expect(sent).toEqual(['sbol vampire bat']);
    });

    it('casts both the round a third monster comes in', () => {
      const auto = opened('flas', 2);
      expect(sent).toEqual(['sbol vampire bat']);
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onCharacter(inCave('vampire bat', 3));
      auto.onBlock(block('user-hits'));
      round();
      expect(sent).toEqual(['sbol vampire bat', 'flas', 'fbal']);
    });

    it('hits nothing back after the precast’s Off, since the room spell is on its way', () => {
      const auto = flashed();
      // The room spell's engagement names nobody; the fight goes on with it.
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal']);
    });

    it('hits the fight back once the room spell’s wait runs out unanswered', () => {
      const auto = flashed();
      vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
      auto.onCharacter(inCave(null));
      drain();
      expect(sent).toEqual(['flas', 'fbal', 'fbal']);
    });

    it('changes to the single-target spell once the crowd is too small for the room spell', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-hits'));
      round();
      // The control: three bats keep the fireball.
      expect(sent).toEqual(['flas', 'fbal']);
      auto.onCharacter(inCave(null, 2, true));
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal', 'sbol vampire bat']);
    });

    it('changes as a look lists fewer, without waiting for the next round', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal']);
      auto.onCharacter(inCave(null, 1, true));
      drain();
      expect(sent).toEqual(['flas', 'fbal', 'sbol vampire bat']);
    });

    /* Cretin, OCI 2026-12-19 02:33:20: spir after the second of eight cockatrices died to dancing blades. */
    it('chooses nothing again while death sentences shorten the list', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal']);
      auto.onBlock(block('mob-dies', { mob: 'vampire bat' }));
      auto.onCharacter(inCave(null, 1, true));
      drain();
      expect(sent).toEqual(['flas', 'fbal']);
      // The survivor's round chooses on what is left: the control.
      auto.onBlock(block('mob-hits'));
      round();
      expect(sent).toEqual(['flas', 'fbal', 'sbol vampire bat']);
    });

    it('casts the single-target spell at an attacker the room still lists', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      // The look lists one bat; the two dead ones still stand in `attackers`.
      const left = inCave(null, 3, true);
      auto.onCharacter({
        ...left,
        room: { ...left.room, occupants: [mob('fat vampire bat', 'hostile')] },
        combat: { ...left.combat, attackers: ['angry vampire bat', 'fat vampire bat'] }
      });
      drain();
      expect(sent).toEqual(['flas', 'fbal', 'sbol fat vampire bat']);
    });

    /*
     * Cretin on OCI, 2026-12-16 04:52:30: the crowd changed under the room
     * spell mid-burst, the round's `spir` was queued, and it went out after
     * `*Combat Off*` into a room the bare Enter then showed empty.
     */
    it('drops the round’s change when the fight is over before it goes', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      queue.noteTyping(true);
      auto.onCharacter(inCave(null, 1, true));
      auto.onCharacter(inCave(null, 0, false));
      queue.noteTyping(false);
      drain();
      expect(sent).toEqual(['flas', 'fbal']);
    });

    /*
     * Cretin on OCI, 2026-12-17 03:29:00: `flas` and `spir` were chosen with
     * three crabs listed, the deaths read in the same burst left the king crab
     * alone, and the room spell went at it; the `mete` chosen then was dropped
     * as joining the waiting one.
     */
    describe('a round command still waiting when the choice is made again', () => {
      const oneLeft = (): CharacterState => {
        const left = inCave(null, 3, true);
        return {
          ...left,
          room: { ...left.room, occupants: [mob('fat vampire bat', 'hostile')] },
          combat: { ...left.combat, attackers: ['angry vampire bat', 'fat vampire bat'] }
        };
      };
      const dropped = (why: string): string =>
        t('automation.combat.roundDropped', { command: 'sbol vampire bat', why });
      const held = (): AutoCombat => {
        const auto = flashed();
        auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
        auto.onCharacter(inCave(null, 3, true));
        queue.noteTyping(true);
        auto.onCharacter(inCave(null, 2, true));
        // The trigger: the change chosen at two bats is waiting.
        expect(queue.queued((intent) => intent.command === 'sbol vampire bat')).toBe(true);
        return auto;
      };

      it('sends the later choice in place of the earlier one', () => {
        const auto = held();
        auto.onCharacter(oneLeft());
        queue.noteTyping(false);
        drain();
        expect(sent).toEqual(['flas', 'fbal', 'sbol fat vampire bat']);
        const why = t('automation.combat.roundReplaced', { command: 'sbol fat vampire bat' });
        expect(notices).toContain(dropped(why));
      });

      it('drops the waiting change once the round needs none', () => {
        const auto = held();
        auto.onCharacter(inCave(null, 3, true));
        queue.noteTyping(false);
        drain();
        expect(sent).toEqual(['flas', 'fbal']);
        expect(notices).toContain(dropped(t('automation.combat.roundUnchanged')));
        // The control: the queue is open, and the next change goes.
        auto.onCharacter(oneLeft());
        drain();
        expect(sent).toEqual(['flas', 'fbal', 'sbol fat vampire bat']);
      });
    });

    it('waits on the look after deaths nobody could name, then opens on what it lists', () => {
      const auto = make(fights({ refreshRounds: 3 }), true, mage('flas'));
      auto.onCharacter(state({ room: cave(3), vitals: vitals(80) }));
      drain();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('mob-dies', { mobs: 'vampire bat|angry vampire bat' }));
      drain();
      expect(sent).toEqual(['flas', 'fbal', '']);
      // A group the sentences settled comes off mid-burst: the crowd changes under the room spell.
      auto.onCharacter(inCave(null, 2, true));
      drain();
      auto.onCharacter(inCave(null, 2, false));
      drain();
      // The change of spell and a fresh fight both wait for the look's answer.
      expect(sent).toEqual(['flas', 'fbal', '']);
      auto.onBlock(block('room-exits'));
      vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
      auto.onCharacter(state({ room: cave(2), vitals: vitals(80) }));
      drain();
      expect(sent).toEqual(['flas', 'fbal', '', 'sbol vampire bat']);
    });

    /*
     * Cretin on OCI, 2026-12-17 03:47:00: three green tortoises outlived a
     * spirit horde at 10 HP each. Passive in the realm, their misses named no
     * attacker, so the round had nothing to aim at and the horde went again.
     */
    it('changes the room spell’s round with nothing the room lists swinging', () => {
      const auto = flashed();
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      const quiet = (count: number): CharacterState => {
        const s = inCave(null, count, true);
        return { ...s, combat: { ...s.combat, attackers: [] } };
      };
      auto.onCharacter(quiet(3));
      round();
      // The control: three bats keep the fireball.
      expect(sent).toEqual(['flas', 'fbal']);
      auto.onCharacter(quiet(2));
      drain();
      expect(sent).toEqual(['flas', 'fbal', 'sbol vampire bat']);
    });

    // Cretin, OCI 2026-12-17: 726 finishing spells chosen during the deaths, every one dropped.
    describe('the look after deaths answered', () => {
      /** Deaths nobody could name, the sentences leaving one bat listed, nothing chosen until the look. */
      const settled = (): AutoCombat => {
        const auto = make(fights({ refreshRounds: 3 }), true, mage('flas'));
        auto.onCharacter(state({ room: cave(3), vitals: vitals(80) }));
        drain();
        auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
        auto.onCharacter(inCave(null, 3, true));
        auto.onBlock(block('mob-dies', { mobs: 'vampire bat|angry vampire bat' }));
        auto.onCharacter(inCave(null, 1, true));
        drain();
        expect(sent).toEqual(['flas', 'fbal', '']);
        expect(notices.filter((n) => n.startsWith('sbol'))).toEqual([]);
        // The exits line reaches the modules before the tracker commits the list it closes.
        auto.onBlock(block('room-exits'));
        drain();
        expect(sent).toEqual(['flas', 'fbal', '']);
        return auto;
      };

      it('makes the round’s choice again on the list the answer commits', () => {
        const auto = settled();
        auto.onCharacter(inCave(null, 1, true));
        drain();
        expect(sent).toEqual(['flas', 'fbal', '', 'sbol vampire bat']);
      });

      it('casts nothing when the answer lists nobody', () => {
        const auto = settled();
        const empty = inCave(null, 0, true);
        auto.onCharacter({ ...empty, combat: { ...empty.combat, attackers: ['vampire bat'] } });
        drain();
        expect(sent).toEqual(['flas', 'fbal', '']);
      });
    });

    it('casts the room spell at the next pack after one refused in a room already empty', () => {
      // Cretin, OCI 2026-12-12: no fight was engaged, so no Off closed the book.
      const auto = opened('');
      expect(sent).toEqual(['fbal']);
      auto.onBlock(block('spell-ineffective'), 'fbal');
      vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
      auto.onCharacter(inCave(null, 3, false));
      drain();
      // The control: refused, it stays out while the room lists the same monsters.
      expect(sent).toEqual(['fbal', 'sbol vampire bat']);
      auto.onCharacter(state({ room: cave(0), vitals: vitals(80) }));
      vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
      auto.onCharacter(state({ room: cave(3), vitals: vitals(80) }));
      drain();
      expect(sent).toEqual(['fbal', 'sbol vampire bat', 'fbal']);
    });

    it('and in another room, whatever the last one still listed', () => {
      const auto = opened('');
      auto.onBlock(block('spell-ineffective'), 'fbal');
      vi.advanceTimersByTime(tuning().combat.engageCooldownMs + 1);
      auto.onCharacter(state({ room: { ...cave(3), arrival: 7 }, vitals: vitals(80) }));
      drain();
      expect(sent).toEqual(['fbal', 'fbal']);
    });

    it('hits a fight a cast broke back with the room spell', () => {
      const auto = opened('');
      expect(sent).toEqual(['fbal']);
      auto.onBlock(block('combat-status', { status: 'Engaged' }), 'fbal');
      auto.onCharacter(inCave(null, 3, true));
      auto.onBlock(block('combat-status', { status: 'Off' }), 'blur');
      auto.onCharacter(inCave(null));
      drain();
      expect(sent).toEqual(['fbal', 'fbal']);
    });

    it('hits a lone monster back with the single-target spell (the control)', () => {
      const auto = opened('', 1);
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onCharacter(inCave('vampire bat', 1));
      auto.onBlock(block('combat-status', { status: 'Off' }), 'blur');
      auto.onCharacter(inCave(null, 1));
      drain();
      expect(sent).toEqual(['sbol vampire bat', 'sbol vampire bat']);
    });
  });

  /*
   * Todo 828: a MajorMUD server goes on casting the room spell into an empty
   * room, and MegaMUD breaks it there only. A change of attack waiting when
   * the last monster goes would be sent at nothing, so the break replaces it.
   */
  describe('the room spell once the room is empty', () => {
    const emptied = (family: RealmFamily): AutoCombat => {
      const auto = make(
        fights(),
        true,
        caster({ attack: '', areaAttack: 'pclo', areaMinMobs: 1, areaMinMana: 0 }),
        () => ({ combat: null, magery: null, crits: 0, family })
      );
      auto.onCharacter(standing());
      drain();
      engaged(auto);
      auto.onBlock(block('user-hits'));
      round();
      expect(sent).toEqual(['pclo']);
      // A round's change of attack, held behind a half-typed line.
      queue.noteTyping(true);
      queue.enqueue({
        command: 'a tall kobold thief',
        priority: 'combat',
        coalesceKey: 'round-attack',
        reason: 'waiting'
      });
      auto.onCharacter(state({ ...fighting(), room: { ...room, occupants: [] } }));
      queue.noteTyping(false);
      drain();
      return auto;
    };

    it('breaks it on a MajorMUD realm, in place of the waiting attack', () => {
      emptied('majormud');
      expect(sent).toEqual(['pclo', 'break']);
    });

    it('leaves it to a GreaterMUD server, which breaks it itself (the control)', () => {
      emptied('greatermud');
      expect(sent).toEqual(['pclo', 'a tall kobold thief']);
    });
  });

  /* The player's spell is theirs: with nothing configured, a round must not
     put the character back on melee (816 review). */
  it("leaves the player's own spell alone with none configured", () => {
    const auto = make(fights(), true, caster({ attack: '' }));
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    auto.onCharacter({ ...fighting(), spellbook: book });
    auto.noteUserCommand('harm tall');
    auto.onBlock(block('user-hits'));
    round();
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual([]);
  });

  /*
   * An instant spell breaks the fight it is cast into and engages nothing
   * (`Player.cs:6044-6049`), so its Off is no re-engagement: the monster is
   * owed its attack back at once (todo 03). A combat spell's Off is followed
   * by its engagement, which keeps the cooldown (the control).
   */
  describe('a cast whose Off the next line explains', () => {
    const book = [
      { name: 'hold person', short: 'hold', level: 1, cost: 1 },
      { name: 'harm', short: 'harm', level: 1, cost: 1 }
    ];
    const opened = (auto: AutoCombat) => {
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      auto.onCharacter({ ...fighting(), spellbook: book });
    };

    it('re-engages at once after an instant spell cast into the fight', () => {
      const auto = make(fights());
      opened(auto);
      auto.onBlock(block('combat-status', { status: 'Off' }), 'hold tall kobold thief');
      auto.onBlock(
        block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' })
      );
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      expect(sent).toEqual(['a tall kobold thief', 'a tall kobold thief']);
    });

    it('keeps the cooldown when the engagement follows', () => {
      const auto = make(fights());
      opened(auto);
      auto.onBlock(block('combat-status', { status: 'Off' }), 'harm tall kobold thief');
      auto.onBlock(block('status-line'));
      auto.onBlock(block('combat-status', { status: 'Engaged' }));
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      expect(sent).toEqual(['a tall kobold thief']);
    });
  });

  /* A cast answered by its own result before any engagement is instant: it
     no longer opens a fight, and is cast each round instead. */
  it('learns an instant attack spell from its answer, and stops opening with it', () => {
    const book = [{ name: 'hold person', short: 'hold', level: 1, cost: 1 }];
    const auto = make(fights(), true, caster({ attack: 'hold person' }));
    auto.onCharacter({ ...standing(), spellbook: book });
    drain();
    expect(sent).toEqual(['hold tall kobold thief']);
    auto.onBlock(
      block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' })
    );
    expect(notices).toContain(t('automation.combat.spellInstant', { spell: 'hold person' }));
    const rat = {
      ...EMPTY_CHARACTER.room,
      name: 'A Lane',
      occupants: [mob('small rat', 'hostile')]
    };
    auto.onCharacter(state({ room: rat, vitals: vitals(40), spellbook: book }));
    drain();
    expect(sent).toEqual(['hold tall kobold thief', 'a small rat']);
    const onRat = state({
      room: rat,
      vitals: vitals(40),
      spellbook: book,
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'small rat' }
    });
    auto.onCharacter(onRat);
    auto.onBlock(block('user-hits'));
    round();
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual([
      'hold tall kobold thief',
      'a small rat',
      'hold small rat',
      'hold small rat'
    ]);
  });

  it('keeps opening with a spell whose engagement answers it', () => {
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    const auto = make(fights(), true, caster());
    auto.onCharacter({ ...standing(), spellbook: book });
    drain();
    auto.onBlock(block('combat-status', { status: 'Engaged' }));
    repeat(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    const rat = {
      ...EMPTY_CHARACTER.room,
      name: 'A Lane',
      occupants: [mob('small rat', 'hostile')]
    };
    auto.onCharacter(state({ room: rat, vitals: vitals(40), spellbook: book }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief', 'harm small rat']);
    // No instant verdict of any kind, for any spell: the repeat answers nothing.
    expect(
      notesOf(
        notices,
        'automation.combat.spellInstant',
        'automation.combat.spellInstantUnkept',
        'automation.combat.spellInstantRemembered'
      )
    ).toEqual([]);
  });

  /*
   * The kill's `*Combat Off*` answers the bare prompt, and lands after the
   * next monster's cast went but before its echo (rayzor, paramud,
   * 2026-10-14). That cast is the next fight's: forgotten, it was sent again
   * and the server's own repeat read as its answer, marking it instant.
   */
  it('keeps a cast sent ahead of the last fight’s Off, and never sends it twice', () => {
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    const auto = make(fights(), true, caster());
    auto.onCharacter({ ...standing(), spellbook: book });
    drain();
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'harm tall kobold thief');
    repeat(auto);
    const rat = {
      ...EMPTY_CHARACTER.room,
      name: 'A Lane',
      occupants: [mob('small rat', 'hostile')]
    };
    auto.onCharacter(state({ room: rat, vitals: vitals(40), spellbook: book }));
    drain();
    expect(sent).toEqual(['harm tall kobold thief', 'harm small rat']);
    // A bare prompt answers nothing (`tailAfterPrompt`).
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onBlock(block('status-line'), null);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'harm small rat');
    auto.onCharacter(
      state({
        room: rat,
        vitals: vitals(40),
        spellbook: book,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'small rat' }
      })
    );
    auto.onBlock(block('user-hits', { attacker: 'You', line: 'cast harm at small rat' }));
    round();
    auto.onBlock(block('user-hits', { attacker: 'You', line: 'cast harm at small rat' }));
    round();
    expect(sent).toEqual(['harm tall kobold thief', 'harm small rat']);
    expect(
      notesOf(notices, 'automation.combat.spellInstant', 'automation.combat.spellInstantUnkept')
    ).toEqual([]);
  });

  /*
   * Todo 820: what the wire taught is the realm's, kept in `RealmLore` beside
   * the death sentences, so the one misjudged opening is paid once per realm
   * rather than once per connection. Each `launch` is a fresh store over the
   * same file, as the next start of the client is.
   */
  describe('an instant spell, remembered per realm', () => {
    const book = [
      { name: 'hold person', short: 'hold', level: 1, cost: 1 },
      { name: 'harm', short: 'harm', level: 1, cost: 1 }
    ];
    let dir: string;
    let file: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-instants-'));
      file = path.join(dir, 'mob-lore.json');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const launch = () => new RealmLore({ file, saveDelayMs: 0 });
    /** One connection: a fresh unit opening on the kobold, and what it sent. */
    const connect = (lore: RealmLore, attack: string): { auto: AutoCombat; opened: string[] } => {
      setSent([]);
      const auto = make(
        fights(),
        true,
        caster({ attack }),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...standing(), spellbook: book });
      drain();
      return { auto, opened: [...sent] };
    };
    /** The first connection pays the one opening and learns the spell instant. */
    const learnHold = (): void => {
      const lore = launch();
      const { auto, opened } = connect(lore, 'hold person');
      expect(opened).toEqual(['hold tall kobold thief']);
      auto.onBlock(
        block('spell-cast', { caster: 'You', spell: 'hold person', target: 'tall kobold thief' })
      );
      lore.flush();
    };

    it('opens the next connection with the melee verb, and says why once', () => {
      learnHold();
      setNotices([]);
      const { auto, opened } = connect(launch(), 'hold person');
      expect(opened).toEqual(['a tall kobold thief']);
      auto.onCharacter({ ...fighting(), spellbook: book });
      auto.onBlock(block('user-hits'));
      round();
      const said = notices.filter((line) => line.includes('hold person'));
      expect(said).toEqual([
        t('automation.combat.spellInstantRemembered', { spell: 'hold person' })
      ]);
    });

    it('still opens with a spell this realm never answered instantly (the control)', () => {
      learnHold();
      expect(connect(launch(), 'harm').opened).toEqual(['harm tall kobold thief']);
    });

    it('is forgotten with the realm lore, when the player deletes the file', () => {
      learnHold();
      expect(fs.existsSync(file)).toBe(true);
      fs.rmSync(file);
      expect(connect(launch(), 'hold person').opened).toEqual(['hold tall kobold thief']);
    });
  });

  /*
   * `Your spell has no effect on <monster>.` is kept for the realm, so the
   * round it costs is paid once per monster rather than once a fight (the
   * user, 2026-10-06, after Rayzor cast harm at every acid slime).
   */
  describe('a spell with no effect, remembered per realm', () => {
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    const rat = state({
      room: { ...EMPTY_CHARACTER.room, occupants: [mob('giant rat', 'hostile')] },
      vitals: vitals(40)
    });
    let dir: string;
    let file: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-no-effect-'));
      file = path.join(dir, 'mob-lore.json');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const launch = () => new RealmLore({ file, saveDelayMs: 0 });
    /** One connection, standing in `room`, and the unit that opened there. */
    const connect = (
      lore: RealmLore,
      room: CharacterState = standing(),
      spellbook = book
    ): AutoCombat => {
      setSent([]);
      const auto = make(
        fights(),
        true,
        caster(),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...room, spellbook });
      drain();
      return auto;
    };
    /** The first connection pays the round: harm, and the server's answer. */
    const learnHarm = (): void => {
      const lore = launch();
      const auto = connect(lore);
      expect(sent).toEqual(['harm tall kobold thief']);
      auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
      lore.flush();
    };

    it('says the first time that it is kept', () => {
      learnHarm();
      expect(notices).toContain(
        t('automation.combat.spellNoEffectKept', { spell: 'harm', target: 'tall kobold thief' })
      );
    });

    it('opens the next connection with the attack verb, and says why', () => {
      learnHarm();
      setNotices([]);
      connect(launch());
      expect(sent).toEqual(['a tall kobold thief']);
      expect(notices).toContain(
        t('automation.combat.spellNoEffectHeard', { spell: 'harm', target: 'tall kobold thief' })
      );
    });

    /* `Your spell has no effect against this monster!` is a guard that moved
       in to protect the target (`Player.cs:6195`): nothing about the target. */
    it('keeps nothing from the sentence that names no monster', () => {
      const lore = launch();
      const auto = connect(lore);
      auto.onCharacter({ ...fighting(), spellbook: book });
      auto.onBlock(block('spell-ineffective'));
      lore.flush();
      connect(launch());
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    it('still casts it at another monster (the control)', () => {
      learnHarm();
      connect(launch(), rat);
      expect(sent).toEqual(['harm giant rat']);
    });

    it("casts it again once the player's own cast lands, and says so", () => {
      learnHarm();
      const lore = launch();
      const auto = connect(lore);
      auto.noteUserCommand('harm tall kobold thief');
      auto.onBlock(
        block('user-hits', {
          attacker: 'You',
          line: 'cast harm at tall kobold thief',
          target: 'tall kobold thief',
          damage: '9'
        })
      );
      expect(notices).toContain(
        t('automation.combat.spellNoEffectForgotten', {
          spell: 'harm',
          target: 'tall kobold thief'
        })
      );
      lore.flush();
      connect(launch());
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    /*
     * Todo 131, capture 2026-10-14_20-41-09_rayzor t=634508-635572: the
     * player's `turn grave` typed a room early, the room listed the monster,
     * and the line that answered the turn was blamed on the client's harm.
     */
    const turnBook = [...book, { name: 'turn undead', short: 'turn', level: 1, cost: 2 }];
    const kept = (lore: RealmLore): boolean =>
      lore.forRealm('greatermud', undefined, PLAYED).hasNoEffect('harm', 'tall kobold thief');

    it("sends nothing over the player's cast typed a room early, and blames it on nothing of its own", () => {
      const lore = launch();
      setSent([]);
      const auto = make(
        fights(),
        true,
        caster(),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...state({ vitals: vitals(40) }), spellbook: turnBook });
      auto.noteUserCommand('turn tall');
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual([]);
      expect(refusals()).toContain(
        `tall kobold thief — ${t('automation.combat.refusedPlayerCast', { spell: 'turn' })}`
      );
      auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
      expect(kept(lore)).toBe(false);
      // Answered, the fight opens with harm, not the attack verb.
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    it("opens once the player's cast fizzles", () => {
      const lore = launch();
      setSent([]);
      const auto = make(
        fights(),
        true,
        caster(),
        undefined,
        undefined,
        lore.forRealm('greatermud', undefined, PLAYED)
      );
      auto.onCharacter({ ...state({ vitals: vitals(40) }), spellbook: turnBook });
      auto.noteUserCommand('turn tall');
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual([]);
      auto.onBlock(block('spell-failed', { spell: 'turn undead' }));
      auto.onCharacter({ ...standing(), spellbook: turnBook });
      drain();
      expect(sent).toEqual(['harm tall kobold thief']);
    });

    it('keeps neither spell when both were waiting for the answer, and says so', () => {
      const lore = launch();
      const auto = connect(lore, standing(), turnBook);
      expect(sent).toEqual(['harm tall kobold thief']);
      auto.noteUserCommand('turn tall');
      auto.onBlock(block('spell-ineffective', { target: 'tall kobold thief' }));
      expect(notices).toContain(
        t('automation.combat.spellNoEffectEither', { spells: 'harm and turn' })
      );
      expect(notices).not.toContain(
        t('automation.combat.spellNoEffectKept', { spell: 'harm', target: 'tall kobold thief' })
      );
      lore.flush();
      expect(kept(launch())).toBe(false);
      // Positive control: a lone harm answered the same way is kept (`learnHarm`).
      learnHarm();
      expect(kept(launch())).toBe(true);
    });

    it("forgets a kept refusal when any cast of the spell lands, the player's unrecorded", () => {
      learnHarm();
      const lore = launch();
      const auto = connect(lore);
      expect(sent).toEqual(['a tall kobold thief']);
      auto.onBlock(
        block('user-hits', {
          attacker: 'You',
          line: 'cast harm at tall kobold thief',
          target: 'tall kobold thief',
          damage: '21'
        })
      );
      expect(notices).toContain(
        t('automation.combat.spellNoEffectForgotten', {
          spell: 'harm',
          target: 'tall kobold thief'
        })
      );
      expect(kept(lore)).toBe(false);
    });
  });

  it('takes a spell the player cast as what the server repeats', () => {
    const auto = make(fights(), true, caster());
    const book = [{ name: 'harm', short: 'harm', level: 1, cost: 1 }];
    auto.onCharacter({ ...fighting(), spellbook: book });
    auto.noteUserCommand('harm tall');
    auto.onBlock(block('user-hits'));
    round();
    expect(sent).toEqual([]);
  });
});

/*
 * 816's review, taken in 818: a combat spell's Off and its Engaged can have a
 * guard's `moves to protect`, a prompt or any broadcast between them
 * (`Player.cs:6083-6188`); only the cast's own result, or the server moving on
 * to another command, says the fight broke.
 */
describe('what follows a cast’s Off', () => {
  const book = [
    { name: 'hold person', short: 'hold', level: 1, cost: 1 },
    { name: 'harm', short: 'harm', level: 1, cost: 1 }
  ];
  const kobold = { ...EMPTY_CHARACTER.room, occupants: [mob('tall kobold thief', 'hostile')] };
  const standing = () => state({ room: kobold, spellbook: book });
  const opened = (auto: AutoCombat) => {
    auto.onCharacter(standing());
    drain();
    auto.onCharacter(
      state({
        room: kobold,
        spellbook: book,
        inCombat: true,
        combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'tall kobold thief' }
      })
    );
  };
  const broadcast = () =>
    ({ ...block('player-arrives'), domain: 'room', text: 'Rend walks into the room.' }) as Block;

  it('keeps the fight through a broadcast before the engagement', () => {
    const auto = make(combat({ refreshRounds: 0 }));
    opened(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'harm tall kobold thief');
    auto.onBlock(broadcast(), null);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), null);
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief']);
  });

  it('reads the fight as broken when the server answers the next command with none', () => {
    const auto = make(combat({ refreshRounds: 0 }));
    opened(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'hold tall kobold thief');
    auto.onBlock(broadcast(), null);
    auto.onBlock(block('unknown'), 'l');
    auto.onCharacter(standing());
    drain();
    expect(sent).toEqual(['a tall kobold thief', 'a tall kobold thief']);
  });
});

/*
 * festus, 2026-10-03 (todo 20; `2026-10-03_10-53-22_festus.mudcap.jsonl`
 * t=9688784): three monsters in Forest Trail, the zombie swung, `aa big
 * stitched zombie` went out and `mihe` behind it. The server answered the heal
 * `*Combat Off*` alone, the tracker emptied the fight, and the next `aa` was
 * weighed as opening a new fight at 190 of 319, refused on the odds, and went
 * out only at the zombie's next swing five seconds later.
 */
describe('a fight a heal broke', () => {
  const trail = {
    ...EMPTY_CHARACTER.room,
    name: 'Forest Trail',
    occupants: [
      fighter('big stitched zombie', 300, [bite(20, 80)]),
      fighter('big skeletal acid beast', 300, [bite(10, 40)]),
      fighter('small scythe skeleton', 120, [bite(5, 15)])
    ]
  };
  const at = (over: Partial<CharacterState> = {}): CharacterState =>
    state({
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 190, hpMax: 319 },
      room: trail,
      ...over
    });
  const fight = (target: string | null, attackers: string[]): CharacterState =>
    at({
      inCombat: target !== null,
      combat: { ...EMPTY_CHARACTER.combat, engaged: target !== null, target, attackers }
    });
  const all = ['big stitched zombie', 'big skeletal acid beast', 'small scythe skeleton'];
  /* Opening on nothing, so every `aa` here is the broken fight hit back. */
  const festus = (): AutoCombat => make(combat({ attack: 'aa', engage: 'none' }));
  const swungAt = (auto: AutoCombat): void => {
    auto.onCharacter(fight(null, ['big stitched zombie']));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
    auto.onCharacter(fight('big stitched zombie', all));
  };

  /*
   * Soul, themajorbbs, 2027-01-02 (`2027-01-02_03-06-01_soul.mudcap.jsonl`
   * t=5488372): an `aa` naming what the server would not match was answered
   * `Your command had no effect.`, the monster was taken out of the room, the
   * re-read listed it, and the same `aa` went again, 140 times in 14 seconds.
   */
  it('sends an attack that finds nothing once more, then waits', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    const attack = 'aa big stitched zombie';
    const refusedAndListed = (): void => {
      auto.onBlock(block('command-no-effect'), attack);
      auto.onCharacter(at({ room: { ...trail, occupants: [] } }));
      auto.onCharacter(fight(null, []));
      vi.advanceTimersByTime(100);
    };
    auto.onCharacter(fight(null, []));
    vi.advanceTimersByTime(100);
    expect(sent).toEqual([attack, attack]);
    refusedAndListed();
    expect(sent).toEqual([attack, attack, attack]);
    refusedAndListed();
    refusedAndListed();
    expect(sent).toEqual([attack, attack, attack]);
    expect(refusals().join()).toContain(
      t('automation.combat.refusedFoundNothing', { command: attack })
    );
    vi.advanceTimersByTime(tuning().combat.engageCooldownMs);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual([attack, attack, attack, attack]);
  });

  it('goes back at the monster at once after the heal', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  /*
   * Soul, MajorBBS, 2026-12-22 (`2026-12-22_04-26-02_soul.mudcap.jsonl`
   * t=1369939-1374612): `smash thin eradicator` and `mihe` went out together,
   * both were echoed, then `*Combat Engaged*` answered the smash, a bare
   * prompt was repainted, and the heal's `*Combat Off*` came after it. The
   * prompt cleared what the Off answered, nothing was owed back, and the
   * loop walked south with the eradicator still swinging.
   */
  const readAs = (command: string): string => t('automation.combat.offReadAs', { command });
  const prompt = (): Block => ({ ...block('status-line'), domain: 'session' }) as Block;

  it('goes back at the monster when the heal’s Off follows a bare prompt', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'mihe');
    auto.onBlock(prompt(), 'mihe');
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
    expect(notices).toContain(readAs('mihe'));
  });

  it('goes back after a heal behind an earlier kill', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('user-gain-experience'), null);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'mihe');
    auto.onBlock(prompt(), 'mihe');
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent.filter((c) => c.startsWith('aa'))).toEqual([
      'aa big stitched zombie',
      'aa big stitched zombie'
    ]);
  });

  it('owes nothing to a kill’s Off behind a bare prompt (the control)', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('user-gain-experience'), 'mihe');
    auto.onBlock(prompt(), 'mihe');
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onCharacter(fight(null, []));
    drain();
    // The kill's look went, so the Off was read as the kill's; no attack did.
    expect(sent).toEqual(['aa big stitched zombie', '']);
    expect(notices).not.toContain(readAs('mihe'));
  });

  it('reads an Off further from the echo than one prompt as answering nothing (the control)', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Engaged' }), 'mihe');
    auto.onBlock(prompt(), 'mihe');
    auto.onBlock(block('mob-hits'), null);
    auto.onBlock(prompt(), null);
    auto.onBlock(block('combat-status', { status: 'Off' }), null);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
    expect(notices).not.toContain(readAs('mihe'));
  });

  it('would not open the same room afresh (the control)', () => {
    const auto = festus();
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual([]);
    expect(refusals()).toHaveLength(1);
  });

  it('owes nothing once the fight is engaged again', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    auto.onCharacter(fight(null, []));
    auto.onCharacter(fight('big stitched zombie', []));
    drain();
    // The re-engaged fight ends on its own Off, answering the attack.
    auto.onBlock(block('combat-status', { status: 'Off' }), 'aa big stitched zombie');
    vi.advanceTimersByTime(tuning().combat.engageCooldownMs);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  it('owes nothing to a fight the player broke off', () => {
    const auto = festus();
    swungAt(auto);
    auto.noteUserCommand('break');
    auto.onBlock(block('combat-status', { status: 'Off' }), 'break');
    auto.onCharacter(fight(null, []));
    vi.advanceTimersByTime(tuning().combat.breakStandoffMs + 1);
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
    // The control: a blow after the stand-down is still hit back.
    auto.onCharacter(fight(null, ['big stitched zombie']));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  /* The teleport's `break` (`FleeGoto`, yang 2026-11-25): refused again, the fight is still here. */
  it('goes back at the monster after a break the client sent itself', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'break');
    auto.onCharacter(fight(null, []));
    drain();
    expect(sent).toEqual(['aa big stitched zombie', 'aa big stitched zombie']);
  });

  it('owes nothing in the next room', () => {
    const auto = festus();
    swungAt(auto);
    auto.onBlock(block('combat-status', { status: 'Off' }), 'mihe');
    auto.onCharacter(at({ room: { ...trail, arrival: 1 } }));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
  });
});

/*
 * Cretin, Zombie Pen (OCI `2026-12-19_15-55-58_cretin.log`, 17:34:39): the
 * glacial blades killed one of three severed heads, the server printed
 * `*Combat Off*`, and the other two went on lunging. The tracker empties the
 * fight on the Off, so nothing was swinging and the two were weighed as a new
 * fight, refused under Min Monsters in Room 3 until their next round's blows.
 */
describe('the attackers a kill leaves', () => {
  const pen = (heads: number, also: RoomOccupant[] = []) => ({
    ...EMPTY_CHARACTER.room,
    name: 'Zombie Pen',
    occupants: [...also, ...Array.from({ length: heads }, () => mob('severed head', 'hostile'))]
  });
  const vitals = { ...EMPTY_CHARACTER.vitals, mana: 88, manaMax: 321, manaType: 'MA' as const };
  const glac: SpellsConfig = {
    ...DEFAULT_CONFIG.automation.spells,
    attack: 'glac',
    autoChoose: false,
    minMana: 0
  };
  const at = (
    room: CharacterState['room'],
    target: string | null = null,
    attackers: string[] = []
  ) =>
    state({
      room,
      vitals,
      inCombat: target !== null,
      combat: { ...EMPTY_CHARACTER.combat, engaged: target !== null, target, attackers }
    });

  it('hits the two heads left back at once, under Min Monsters in Room', () => {
    const auto = walking(combat({ refreshRounds: 0, minMobs: 3 }), undefined, glac);
    auto.onCharacter(at(pen(3)));
    drain();
    expect(sent).toEqual(['glac severed head']);
    auto.onBlock(block('combat-status', { status: 'Engaged' }));
    auto.onCharacter(at(pen(3), 'severed head', ['severed head']));
    // The death takes one head out; the target stays on a namesake until the Off.
    auto.onCharacter(at(pen(2), 'severed head', ['severed head']));
    auto.onBlock(block('combat-status', { status: 'Off' }), 'glac severed head');
    auto.onCharacter(at(pen(2)));
    drain();
    expect(sent).toEqual(['glac severed head', 'glac severed head']);
  });

  it('hits them back after a melee kill as well', () => {
    const auto = walking(combat({ attack: 'aa', minMobs: 3 }));
    auto.onCharacter(at(pen(3)));
    drain();
    expect(sent).toEqual(['aa severed head']);
    auto.onCharacter(at(pen(3), 'severed head', ['severed head']));
    auto.onCharacter(at(pen(2), 'severed head', ['severed head']));
    auto.onBlock(block('combat-status', { status: 'Off' }), 'aa severed head');
    auto.onCharacter(at(pen(2)));
    drain();
    expect(sent).toEqual(['aa severed head', 'aa severed head']);
  });

  /* A kill that pays nothing prints no Off on MajorMUD (`parse/unpaidKill.ts`). */
  it('hits the attacker left back, and looks at the room, after a kill that ended unsaid', () => {
    const auto = walking(combat({ attack: 'aa', minMobs: 3 }));
    const statue = mob('obsidian statue', 'hostile');
    auto.onCharacter(at(pen(1, [statue]), 'obsidian statue', ['severed head', 'obsidian statue']));
    auto.onBlock(block('mob-dies', { mob: 'obsidian statue' }));
    drain();
    sent.length = 0;
    const left = at(pen(1));
    auto.onCharacter({ ...left, combat: { ...left.combat, attackers: ['severed head'] } });
    drain();
    expect(sent).toEqual(['aa severed head', '']);
  });

  /* The floating key prints no death at all (Soul, MajorBBS, 2027-01-01). */
  it('looks at the room after a kill no line said', () => {
    const auto = walking(combat({ attack: 'aa' }));
    const key = mob('floating key', 'passive');
    auto.onCharacter(at(pen(0, [key]), 'floating key', []));
    auto.onBlock(block('user-hits', { target: 'floating key', damage: '99' }));
    drain();
    sent.length = 0;
    auto.onCharacter(at(pen(0)));
    drain();
    expect(sent).toEqual(['']);
  });

  /* One attacker entry to a name: the blows may all have been the dead one's. */
  it('leaves a namesake that does not attack on sight to the opening rules', () => {
    const calm = (n: number) => ({
      ...pen(0),
      occupants: Array.from({ length: n }, () => mob('severed head', 'passive'))
    });
    const auto = walking(combat({ attack: 'aa', engage: 'all', minMobs: 3 }));
    auto.onCharacter(at(calm(3)));
    drain();
    expect(sent).toEqual(['aa severed head']);
    auto.onCharacter(at(calm(3), 'severed head', ['severed head']));
    auto.onCharacter(at(calm(2), 'severed head', ['severed head']));
    auto.onBlock(block('combat-status', { status: 'Off' }), 'aa severed head');
    auto.onCharacter(at(calm(2)));
    drain();
    expect(sent).toEqual(['aa severed head']);
  });

  it('owes nothing to a monster that never swung (the control)', () => {
    const zombie = mob('big stitched zombie', 'hostile');
    const auto = walking(combat({ attack: 'aa', minMobs: 3 }));
    auto.onCharacter(at(pen(2, [zombie])));
    drain();
    auto.onCharacter(at(pen(2, [zombie]), 'big stitched zombie', []));
    auto.onBlock(block('combat-status', { status: 'Off' }), 'aa big stitched zombie');
    auto.onCharacter(at(pen(2)));
    drain();
    expect(sent).toEqual(['aa big stitched zombie']);
    expect(refusals()).toContain(
      `severed head — ${t('automation.combat.refusedMinMobs', { here: 2, min: 3 })}`
    );
  });
});

/*
 * Drain when hurt (todo 841, from fatavatar `89e3584`): a necrolyte's
 * `vampiric assault` and `necromantic storm` hurt the monster and heal the
 * caster (`Spell.cs:1418`), and stand in for the attack spells below
 * `drainBelow` until health is back to `drainTo`.
 */
describe('draining when hurt', () => {
  const spells = (over: Partial<SpellsConfig> = {}): SpellsConfig => ({
    ...DEFAULT_CONFIG.automation.spells,
    attack: 'ma',
    drain: 'aslt',
    drainBelow: 0.5,
    drainTo: 0.7,
    minMana: 0,
    ...over
  });
  const fight = (hp: number, mobCount = 1): CharacterState =>
    state({
      inCombat: true,
      combat: { ...EMPTY_CHARACTER.combat, engaged: true, target: 'giant rat' },
      vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100, mana: 80, manaMax: 100, manaType: 'MA' },
      room: {
        ...EMPTY_CHARACTER.room,
        occupants: Array.from({ length: mobCount }, (_, i) =>
          mob(i === 0 ? 'giant rat' : `giant rat ${i}`, 'hostile')
        )
      }
    });
  const round = (auto: AutoCombat, at: CharacterState): void => {
    auto.onCharacter(at);
    auto.onBlock(block('user-hits'));
    vi.advanceTimersByTime(200);
    drain();
  };
  const rounds = (): CombatConfig => combat({ engage: 'none', refreshRounds: 0 });
  const starts = t('automation.spells.drainStarts', { below: 50, to: 70 });

  it('casts the attack spell over the line and the drain under it, and says so', () => {
    const auto = make(rounds(), true, spells());
    round(auto, fight(90));
    expect(notices).not.toContain(starts);
    round(auto, fight(40));
    expect(sent).toEqual(['ma giant rat', 'aslt giant rat']);
    expect(kinds).toEqual(['attack-spell', 'drain-standin']);
    expect(notices).toContain(starts);
    expect(noticeKinds.get(starts)).toBe('drain-standin');
  });

  // Every change of spell restarts the round, so a drain lifting health just
  // over the line must not flip the fight back.
  it('keeps draining until health is back to drainTo', () => {
    const auto = make(rounds(), true, spells());
    round(auto, fight(40));
    round(auto, fight(60));
    expect(sent).toEqual(['aslt giant rat']);
    round(auto, fight(75));
    expect(sent).toEqual(['aslt giant rat', 'ma giant rat']);
    expect(notices).toContain(t('automation.spells.drainEnds'));
  });

  it('goes back at drainBelow when drainTo is 0', () => {
    const auto = make(rounds(), true, spells({ drainTo: 0 }));
    round(auto, fight(40));
    round(auto, fight(55));
    expect(sent).toEqual(['aslt giant rat', 'ma giant rat']);
  });

  it('never drains on an unknown maximum, or with drainBelow at 0', () => {
    const unknown = make(rounds(), true, spells());
    round(unknown, { ...fight(10), vitals: { ...fight(10).vitals, hpMax: null } });
    const off = make(rounds(), true, spells({ drainBelow: 0 }));
    round(off, fight(10));
    expect(sent).toEqual(['ma giant rat', 'ma giant rat']);
    expect(notices).not.toContain(starts);
  });

  it('says nothing about draining when no drain is set', () => {
    const auto = make(rounds(), true, spells({ drain: '' }));
    round(auto, fight(40));
    expect(sent).toEqual(['ma giant rat']);
    expect(notices).not.toContain(starts);
  });

  it('casts the room drain instead of the room spell in a crowd', () => {
    const auto = make(
      rounds(),
      true,
      spells({ areaAttack: 'pclo', areaDrain: 'nsto', areaMinMana: 0 })
    );
    round(auto, fight(90, 3));
    round(auto, fight(40, 3));
    expect(sent).toEqual(['pclo', 'nsto']);
  });

  // No room drain: the single drain heals, the room spell does not.
  it('casts the single drain ahead of the room spell when no room drain is set', () => {
    const auto = make(rounds(), true, spells({ areaAttack: 'pclo', areaMinMana: 0 }));
    round(auto, fight(40, 3));
    expect(sent).toEqual(['aslt giant rat']);
  });

  // `vampiric assault` affects the living only; against the undead the server
  // says it has no effect, and the fight goes back to the ordinary choice.
  it('goes back to the attack spell once the drain has no effect on the target', () => {
    const auto = make(rounds(), true, spells());
    round(auto, fight(40));
    auto.onBlock(block('spell-ineffective', { target: 'giant rat' }));
    round(auto, fight(40));
    expect(sent).toEqual(['aslt giant rat', 'ma giant rat']);
    expect(notices).toContain(t('automation.combat.drainIneffective', { spell: 'aslt' }));
  });

  describe('with Auto Choose on and the drain field blank', () => {
    const rows: Record<string, WorldSpell> = {
      'vampiric assault': {
        id: 1438,
        name: 'vampiric assault',
        short: 'aslt',
        level: 35,
        mana: 10,
        targets: 8,
        power: [5, 5],
        abilities: [[8, 0]]
      } as WorldSpell,
      'fire jet': {
        id: 9,
        name: 'fire jet',
        short: 'fjet',
        level: 6,
        mana: 5,
        targets: 8,
        power: [30, 55],
        abilities: [[17, 0]]
      } as WorldSpell,
      // A hit that ends in a heal on the caster: a drain by its EndCast.
      'soul rend': {
        id: 20,
        name: 'soul rend',
        short: 'rend',
        level: 30,
        mana: 10,
        targets: 8,
        power: [5, 5],
        abilities: [
          [17, 0],
          [151, 21]
        ]
      } as WorldSpell,
      // The same, cast at the room: Auto Choose weighs single targets only.
      'necromantic storm': {
        id: 899,
        name: 'necromantic storm',
        short: 'nsto',
        level: 30,
        mana: 10,
        targets: 12,
        power: [5, 5],
        abilities: [[8, 0]]
      } as WorldSpell
    };
    const byId = (id: number): WorldSpell | null =>
      id === 21
        ? ({ id: 21, name: 'suck the life force', abilities: [[18, 0]] } as WorldSpell)
        : null;
    const choosing = (): AutoCombat =>
      new AutoCombat(
        rounds(),
        true,
        queue,
        {
          notice: (m) => notices.push(m),
          onTheGround: () => false,
          combatOn: () => true,
          moveOnly: () => false,
          weaponAwaited: () => null,
          owedBack: () => null,
          underway: () => false
        },
        spells({ attack: '', drain: '', autoChoose: true }),
        (name) => rows[name] ?? null,
        undefined,
        undefined,
        byId
      );
    const booked = (hp: number, book: string[]): CharacterState => ({
      ...fight(hp),
      progress: { ...EMPTY_CHARACTER.progress, level: 40 },
      spellbook: book.map((name) => ({
        name,
        short: rows[name]?.short ?? null,
        level: rows[name]?.level ?? 1,
        cost: rows[name]?.mana ?? 1
      })) as CharacterState['spellbook']
    });

    it('picks the drain from the spell list', () => {
      const auto = choosing();
      round(auto, booked(90, ['vampiric assault', 'fire jet']));
      round(auto, booked(40, ['vampiric assault', 'fire jet']));
      expect(sent).toEqual(['fjet giant rat', 'aslt giant rat']);
      expect(notices).toContain(starts);
    });

    it('picks a drain known by what it ends in', () => {
      const auto = choosing();
      round(auto, booked(40, ['soul rend', 'fire jet']));
      expect(sent).toEqual(['rend giant rat']);
      expect(notices).toContain(starts);
    });

    it('says nothing about draining when the spell list holds no drain it could pick', () => {
      const auto = choosing();
      round(auto, booked(40, ['fire jet']));
      round(auto, booked(40, ['fire jet', 'necromantic storm']));
      expect(sent).toEqual(['fjet giant rat']);
      expect(notices).not.toContain(starts);
    });
  });
});
