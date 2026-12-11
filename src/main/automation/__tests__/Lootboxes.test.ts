import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BossFlags } from '../BossFlags';
import { CommandQueue } from '../CommandQueue';
import { Lootboxes } from '../Lootboxes';
import { t } from '../../app/i18n';
import type { Block, BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';

const automation = (enabled = true): AutomationConfig => ({
  ...DEFAULT_CONFIG.automation,
  enabled,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
});

const gandalf = (): CharacterState => ({
  ...structuredClone(EMPTY_CHARACTER),
  phase: 'in-game',
  name: 'Gandalf'
});

const said = (type: BlockType, groups: Record<string, string>): Block => ({
  seq: 1,
  at: 0,
  type,
  domain: 'items',
  groups,
  text: '',
  confidence: 1,
  terminator: 'newline'
});

let sent: string[];
let notices: string[];
let queue: CommandQueue;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  queue = new CommandQueue(automation(), { send: (command) => sent.push(command) });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (here = true, config = automation()): Lootboxes =>
  new Lootboxes(config, queue, gandalf, () => here, { notice: (m) => notices.push(m) });
const drain = (): void => void vi.advanceTimersByTime(500);

describe("a boss's lootbox", () => {
  it("collects this character's own box by its full name when it appears", () => {
    make().onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    expect(sent).toEqual(['collect lootbox for gandalf']);
  });

  it('sends one collect for each box of one kill', () => {
    const boxes = make();
    boxes.onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    boxes.onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    expect(sent).toEqual(['collect lootbox for gandalf', 'collect lootbox for gandalf']);
  });

  it("leaves another player's box alone", () => {
    make().onBlock(said('lootbox-appears', { player: 'Brannoc' }));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('says a box that kept part of its load, and does not ask again', () => {
    const boxes = make();
    boxes.onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    boxes.onBlock(said('user-collects-lootbox', { player: 'Gandalf', left: 'remains' }));
    drain();
    expect(sent).toHaveLength(1);
    expect(notices).toEqual([t('automation.lootbox.remains')]);
  });

  it('says nothing more when the box is emptied', () => {
    const boxes = make();
    boxes.onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    boxes.onBlock(said('user-collects-lootbox', { player: 'Gandalf' }));
    expect(notices).toEqual([]);
  });

  it('sends nothing on a realm not known to have lootboxes, and says why', () => {
    make(false).onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.lootbox.realmOff')]);
  });

  it('sends nothing with automation off, and says why', () => {
    make(true, automation(false)).onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.lootbox.switchedOff')]);
  });
});

describe('the bosses the server said are flagged', () => {
  it('holds a monster for the high end of the time stated, by its name however it is spelled', () => {
    const flags = new BossFlags();
    flags.heard('ancient dragon', { atLeast: 2520, under: 2580 }, 1000);
    expect(flags.flagged('Ancient Dragon', 1000)).toBe(true);
    expect(flags.flagged('ancient dragon', 1000 + 2579_000)).toBe(true);
    expect(flags.flagged('ancient dragon', 1000 + 2580_000)).toBe(false);
    expect(flags.flagged('orc guard', 1000)).toBe(false);
  });

  it('forgets every flag on reset', () => {
    const flags = new BossFlags();
    flags.heard('ancient dragon', { atLeast: 60, under: 120 }, 0);
    flags.reset();
    expect(flags.flagged('ancient dragon', 1)).toBe(false);
  });
});
