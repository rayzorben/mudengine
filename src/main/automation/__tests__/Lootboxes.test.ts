import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { Lootboxes } from '../Lootboxes';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { Block, BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';

const automation = (enabled = true): AutomationConfig => ({
  ...DEFAULT_CONFIG.automation,
  enabled,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
});

const COLLECT = 'collect lootbox for gandalf';

let here: CharacterState;
let moving: boolean;
let sent: string[];
let notices: string[];
let queue: CommandQueue;

/** Gandalf in the room of his `arrival`th step, with these on its floor. */
const standing = (arrival: number, ...floor: string[]): void => {
  const fresh = structuredClone(EMPTY_CHARACTER);
  const items = floor.map((name) => wireItem(name));
  here = {
    ...fresh,
    phase: 'in-game',
    name: 'Gandalf',
    room: { ...fresh.room, arrival, items }
  };
};

const said = (type: BlockType, groups: Record<string, string> = {}): Block => ({
  seq: 1,
  at: 0,
  type,
  domain: 'items',
  groups,
  text: '',
  confidence: 1,
  terminator: 'newline'
});

beforeEach(() => {
  vi.useFakeTimers();
  standing(1);
  moving = false;
  sent = [];
  notices = [];
  queue = new CommandQueue(automation(), { send: (command) => sent.push(command) });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (realm = true, config = automation()): Lootboxes =>
  new Lootboxes(
    config,
    queue,
    () => here,
    () => realm,
    {
      notice: (m) => notices.push(m),
      moveInFlight: () => moving
    }
  );
const drain = (): void => void vi.advanceTimersByTime(500);
const prompt = said('status-line');

describe("a boss's lootbox", () => {
  it("collects this character's own box by its full name when it appears", () => {
    make().onBlock(said('lootbox-appears', { player: 'Gandalf' }));
    drain();
    expect(sent).toEqual([COLLECT]);
  });

  it('empties two boxes of its own one after the other', () => {
    const boxes = make();
    standing(1, 'lootbox for Gandalf', 'lootbox for Gandalf');
    boxes.onBlock(prompt);
    drain();
    boxes.onBlock(prompt);
    drain();
    expect(sent).toEqual([COLLECT]);
    boxes.onBlock(said('user-collects-lootbox', { player: 'Gandalf' }));
    standing(1, 'lootbox for Gandalf');
    boxes.onBlock(prompt);
    drain();
    expect(sent).toEqual([COLLECT, COLLECT]);
  });

  /* A box made after the character left, or by a boss it fought from outside, is never announced to it. */
  it('collects its own box from the floor of a room it comes to', () => {
    standing(4, 'short sword', 'lootbox for Brannoc', 'lootbox for Gandalf');
    make().onBlock(prompt);
    drain();
    expect(sent).toEqual([COLLECT]);
  });

  it("leaves another player's box alone", () => {
    const boxes = make();
    boxes.onBlock(said('lootbox-appears', { player: 'Brannoc' }));
    standing(1, 'lootbox for Brannoc');
    boxes.onBlock(prompt);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  /* With no box of the name in the room, the server tries the name as a password on somebody else's. */
  it('sends none with a move unanswered', () => {
    const boxes = make();
    standing(1, 'lootbox for Gandalf');
    moving = true;
    boxes.onBlock(prompt);
    drain();
    expect(sent).toEqual([]);
    moving = false;
    boxes.onBlock(prompt);
    drain();
    expect(sent).toEqual([COLLECT]);
  });

  it('says a box that kept part of its load, and asks again only on coming back', () => {
    const boxes = make();
    standing(1, 'lootbox for Gandalf');
    boxes.onBlock(prompt);
    drain();
    boxes.onBlock(said('user-collects-lootbox', { player: 'Gandalf', left: 'remains' }));
    boxes.onBlock(prompt);
    drain();
    expect(sent).toHaveLength(1);
    expect(notices).toEqual([t('automation.lootbox.remains')]);
    standing(9, 'lootbox for Gandalf');
    boxes.onBlock(prompt);
    drain();
    expect(sent).toHaveLength(2);
  });

  /* `You may not do that while you are mortally wounded!` answers a collect and names none. */
  it('asks again once up, and when a collect is never answered', () => {
    const boxes = make();
    standing(1, 'lootbox for Gandalf');
    boxes.onBlock(prompt);
    drain();
    here = { ...here, mortallyWounded: true };
    boxes.onBlock(prompt);
    drain();
    expect(sent).toHaveLength(1);
    here = { ...here, mortallyWounded: false };
    boxes.onBlock(prompt);
    drain();
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(tuning().parse.staleMoveMs);
    boxes.onBlock(prompt);
    drain();
    expect(sent).toHaveLength(3);
    expect(notices).toEqual([t('automation.lootbox.unanswered')]);
  });

  it('sends nothing on a realm not known to have lootboxes, and says why once', () => {
    const boxes = make(false);
    standing(1, 'lootbox for Gandalf');
    boxes.onBlock(prompt);
    boxes.onBlock(prompt);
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
