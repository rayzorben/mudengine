import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { StopperWear, type StopperWearSources } from '../StopperWear';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { EMPTY_CHARACTER, type CarriedItem, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import type { Corridor, SpellHazard, WorldItem, WorldSpell } from '../../../shared/world';
import { noticeLog, type NoticeLog } from './noticeLog';
import { recordOffers, type Offered } from './offered';

/*
 * Desert spell 2 in shape (Paradigm, format 89): its teleport is stopped by
 * the sunstone wristband (1180), and its other effects by a log raft here so
 * one stopper is not worn.
 */
const DESERT_2: WorldSpell = { id: 684, name: 'desert spell 2' };
const HAZARD: SpellHazard = { relocates: true, avoidedBy: [1180, 77] };
const ITEMS: Record<number, WorldItem> = {
  1180: { id: 1180, name: 'sunstone wristband' },
  77: { id: 77, name: 'log raft' }
};

const state = (items: CarriedItem[], listed = true): CharacterState => {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    inventory: { ...base.inventory, items, listedAt: listed ? 1_000 : null }
  };
};

const wristband = (equipped = false): CarriedItem =>
  wireItem('sunstone wristband', { slot: equipped ? 'Wrist' : null, equipped });

let sent: string[];
let log: NoticeLog;
let queue: CommandQueue;
let offers: Offered;
let using: boolean;

const sources = (): StopperWearSources => ({
  hazardAt: (room) => (room === '12/985' ? { spell: DESERT_2, hazard: HAZARD } : null),
  item: (id) => ITEMS[id],
  slotOf: (name) => (name === 'sunstone wristband' ? 'Wrist' : null),
  using: () => using,
  passage: () => null
});

const make = (): StopperWear => new StopperWear(queue, sources(), log.notice);

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  log = noticeLog();
  using = true;
  queue = new CommandQueue(
    {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
    },
    { send: (command) => sent.push(command) }
  );
  offers = recordOffers(queue);
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('wearing what stops the room ahead’s spell', () => {
  /* Paradigm's weapons that stop a room's spell include two-handers, refused over a worn shield. */
  it('takes the off-hand item off ahead of a two-handed weapon', () => {
    const wear = new StopperWear(queue, { ...sources(), slotOf: () => 'Weapon Hand' }, log.notice);
    const weapon: CarriedItem = {
      ...wristband(),
      realmSlot: 'Weapon Hand',
      weapon: { min: 1, max: 2, hands: 2 }
    };
    const shield = wireItem('round shield', { slot: 'Off-Hand', equipped: true });
    expect(wear.beforeStep('12/985', state([weapon, shield]))).toBe(true);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['remove round shield', 'wear sunstone wristband']);
  });

  /* Nobody asked for it by name, so it never costs the character the weapon in hand. */
  it('leaves an off-hand item off under a two-handed weapon, and says so once', () => {
    const wear = new StopperWear(queue, { ...sources(), slotOf: () => 'Off-Hand' }, log.notice);
    const ward: CarriedItem = { ...wristband(), realmSlot: 'Off-Hand' };
    const axe = wireItem('greataxe', { slot: 'Two handed', equipped: true });
    const carrying = state([ward, axe]);
    expect(wear.beforeStep('12/985', carrying)).toBe(false);
    expect(wear.beforeStep('12/985', carrying)).toBe(false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    const said = t('automation.gear.handsClash', {
      items: 'sunstone wristband',
      holds: 'greataxe'
    });
    expect(log.notices.filter((each) => each === said)).toHaveLength(1);
    expect(wear.owed('12/985', carrying)).toBe(false);

    // The one-hander back in hand: it goes on at the next step.
    const dagger = wireItem('dagger', { slot: 'Weapon Hand', equipped: true });
    expect(wear.beforeStep('12/985', state([ward, dagger]))).toBe(true);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['wear sunstone wristband']);
  });

  it('does not wait at a passage for an item a two-handed weapon keeps off', () => {
    const corridor = {
      name: 'underwater',
      stoppers: [{ id: 1180, name: 'sunstone wristband' }]
    } as unknown as Corridor;
    const passage = { ...sources(), slotOf: () => 'Off-Hand', passage: () => corridor };
    const wear = new StopperWear(queue, passage, log.notice);
    const ward: CarriedItem = { ...wristband(), realmSlot: 'Off-Hand' };
    const axe = wireItem('greataxe', { slot: 'Two handed', equipped: true });
    const item = 'sunstone wristband';
    expect(wear.standing('12/985', state([ward]))).toEqual({ kind: 'coming', item });
    expect(wear.standing('12/985', state([ward, axe]))).toEqual({ kind: 'left', item });
  });

  it('wears a carried, unworn stopper before the move in, in the move’s band', () => {
    const wear = make();
    const carrying = state([wristband()]);
    expect(wear.owed('12/985', carrying)).toBe(true);
    expect(wear.beforeStep('12/985', carrying, 'user')).toBe(true);
    expect(sent).toEqual(['wear sunstone wristband']);
    expect(offers.intents.map((intent) => intent.priority)).toEqual(['user']);
    expect(offers.decisionOf('wear sunstone wristband')).toBe('ward-use');
    const said = t('automation.wards.wearing', {
      item: 'sunstone wristband',
      hazard: 'desert spell 2'
    });
    expect(log.notices).toEqual([said]);
    expect(log.kindOf(said)).toBe('ward-use');
  });

  it('asks once, and again after a death or once the pack has shown it worn', () => {
    const wear = make();
    wear.beforeStep('12/985', state([wristband()]));
    // The server refused it, or the pack has not been listed since.
    expect(wear.beforeStep('12/985', state([wristband()]))).toBe(false);
    wear.died();
    expect(wear.beforeStep('12/985', state([wristband()]))).toBe(true);
    wear.beforeStep('12/985', state([wristband(true)]));
    expect(wear.beforeStep('12/985', state([wristband()]))).toBe(true);
    expect(sent).toEqual(Array(3).fill('wear sunstone wristband'));
  });

  it('says once that an item still unworn is not asked for again, after the retry floor', () => {
    const wear = make();
    const unworn = state([wristband()]);
    wear.beforeStep('12/985', unworn);
    const left = t('automation.wards.wearNotAgain', {
      item: 'sunstone wristband',
      hazard: 'desert spell 2'
    });
    // The pack may not have shown the answer yet.
    wear.beforeStep('12/985', unworn);
    expect(log.notices).not.toContain(left);
    vi.advanceTimersByTime(tuning().spells.blessRetryMs);
    expect(wear.owed('12/985', unworn)).toBe(false);
    wear.beforeStep('12/985', unworn);
    wear.beforeStep('12/985', unworn);
    expect(log.notices.filter((line) => line === left)).toHaveLength(1);
    expect(log.kindOf(left)).toBe('ward-use');
    expect(sent).toEqual(['wear sunstone wristband']);
  });

  it('leaves alone one already worn, one that is not worn anywhere, and a room that casts nothing', () => {
    const wear = make();
    // Positive control: the first test wears the same wristband for the same room.
    expect(wear.beforeStep('12/985', state([wristband(true)]))).toBe(false);
    expect(wear.beforeStep('12/985', state([wireItem('log raft')]))).toBe(false);
    expect(wear.beforeStep('12/986', state([wristband()]))).toBe(false);
    expect(sent).toEqual([]);
  });

  it('does nothing off an unlisted pack or with the realm’s item rules off', () => {
    const wear = make();
    expect(wear.owed('12/985', state([wristband()], false))).toBe(false);
    using = false;
    expect(wear.beforeStep('12/985', state([wristband()]))).toBe(false);
    expect(sent).toEqual([]);
  });
});
