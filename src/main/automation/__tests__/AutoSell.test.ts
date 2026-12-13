import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoSell } from '../AutoSell';
import { CommandQueue } from '../CommandQueue';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { BOUGHT_ROW, type SellRow, type SupplyItem } from '../../../shared/packConfig';
import { EMPTY_CHARACTER, type CarriedItem, type CharacterState } from '../../../shared/character';
import { wireItem } from '../../../shared/entities';
import type { SafetyDecision } from '../../../shared/automation';
import type { QuestKeep } from '../../../shared/questKeep';
import type { RoomId } from '../../../shared/world';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

function item(name: string, over: Partial<CarriedItem> = {}): CarriedItem {
  return { ...wireItem(name), ...over };
}

/** A character in the realm in room `1/<number>` carrying `items`; null is a room not settled. */
function carrying(items: CarriedItem[], number: number | null = 5): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, map: number === null ? null : 1, number },
    inventory: { ...base.inventory, items }
  };
}

const copies = (name: string, count: number): CarriedItem[] =>
  Array.from({ length: count }, () => item(name));

let sent: string[];
let queue: CommandQueue;
let wantedBy: QuestKeep['wantedBy'];
let notices: string[];
let decisions: SafetyDecision[];
let busy: boolean;
/** The supplies list, whose maximum a sale never goes under. */
let supplies: SupplyItem[];
/** The shop each room holds and the item names its shelf takes. */
let counters: Record<RoomId, { shop: string; takes: string[] }>;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  wantedBy = () => null;
  notices = [];
  decisions = [];
  busy = false;
  supplies = [];
  counters = { '1/5': { shop: 'the General Store', takes: ['rusty sword', 'torch'] } };
  queue = new CommandQueue(automation, { send: (command) => void sent.push(command) });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (items: SellRow[] = [{ name: 'rusty sword', keep: 0 }], enabled = true): AutoSell =>
  new AutoSell(
    { sell: { items }, supplies: { ...automation.supplies, items: supplies }, enabled },
    queue,
    {
      buying: (room, carried) => {
        const counter = counters[room];
        return counter?.takes.includes(carried.name) === true ? counter.shop : null;
      }
    },
    { wantedBy: (it) => wantedBy(it) },
    {
      notice: (message) => notices.push(message),
      decided: (decision) => decisions.push(decision),
      busy: () => busy
    }
  );
const drain = (): void => void vi.advanceTimersByTime(500);

describe('selling listed items at a counter', () => {
  it('sells a listed item in a room whose counter buys it', () => {
    const auto = make();
    auto.onCharacter(carrying([item('rusty sword')]));
    drain();
    expect(sent).toEqual(['sell rusty sword']);
  });

  it('sells nothing where no counter here buys it, or the room is not settled', () => {
    const auto = make();
    auto.onCharacter(carrying([item('rusty sword')], 6));
    auto.onCharacter(carrying([item('rusty sword')], null));
    drain();
    expect(sent).toEqual([]);
  });

  it('sells one copy a sell, the next once the pack shows one fewer, down to the kept count', () => {
    const auto = make([{ name: 'torch', keep: 1 }]);
    auto.onCharacter(carrying(copies('torch', 3)));
    auto.onCharacter(carrying(copies('torch', 3)));
    drain();
    expect(sent).toEqual(['sell torch']);
    auto.onCharacter(carrying(copies('torch', 2)));
    drain();
    expect(sent).toEqual(['sell torch', 'sell torch']);
    auto.onCharacter(carrying(copies('torch', 1)));
    drain();
    expect(sent).toEqual(['sell torch', 'sell torch']);
  });

  /* A supply on the sell list as well would be bought on one lap and sold back on the next. */
  it('never sells under the maximum the supplies list keeps', () => {
    supplies = [{ ...BOUGHT_ROW, name: 'torch', min: 1, max: 3, shop: '', at: null }];
    const auto = make([{ name: 'torch', keep: 0 }]);
    auto.onCharacter(carrying(copies('torch', 3)));
    drain();
    expect(sent).toEqual([]);
    auto.onCharacter(carrying(copies('torch', 4)));
    drain();
    expect(sent).toEqual(['sell torch']);
  });

  it('never counts or sells a worn copy', () => {
    const auto = make([{ name: 'rusty sword', keep: 0 }]);
    auto.onCharacter(carrying([item('rusty sword', { equipped: true, slot: 'Weapon' })]));
    drain();
    expect(sent).toEqual([]);
  });

  it('asks a refused sell once in a room, and again in the next room that buys it', () => {
    counters['1/7'] = { shop: 'the Weaponsmith', takes: ['rusty sword'] };
    const auto = make();
    auto.onCharacter(carrying([item('rusty sword')]));
    drain();
    auto.onCharacter(carrying([item('rusty sword')]));
    drain();
    expect(sent).toEqual(['sell rusty sword']);
    auto.onCharacter(carrying([item('rusty sword')], 7));
    drain();
    expect(sent).toEqual(['sell rusty sword', 'sell rusty sword']);
  });

  it('takes back a sell still queued when the character leaves the room', () => {
    const auto = make();
    // A half-typed line holds the queue without dropping what waits in it.
    queue.noteTyping(true);
    auto.onCharacter(carrying([item('rusty sword')]));
    expect(sent).toEqual([]);
    expect(auto.selling()).toBe(true);
    auto.onCharacter(carrying([item('rusty sword')], 6));
    expect(auto.selling()).toBe(false);
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });

  it('holds a walk while a sell is queued or unanswered, and lets it go after', () => {
    const auto = make();
    auto.onCharacter(carrying([item('rusty sword')]));
    expect(auto.selling()).toBe(true);
    drain();
    expect(sent).toEqual(['sell rusty sword']);
    expect(auto.selling()).toBe(true);
    // The pack answered: the copy is gone.
    auto.onCharacter(carrying([]));
    expect(auto.selling()).toBe(false);
  });

  it('lets a walk go once an unanswered sell has waited its answer window', () => {
    const auto = make();
    auto.onCharacter(carrying([item('rusty sword')]));
    drain();
    expect(auto.selling()).toBe(true);
    vi.advanceTimersByTime(tuning().sell.answerMs);
    expect(auto.selling()).toBe(false);
  });

  it('keeps an item a quest still needs, says so once and records the refusal', () => {
    wantedBy = () => 'the lost ring';
    const auto = make();
    auto.onCharacter(carrying([item('rusty sword')]));
    auto.onCharacter(carrying([item('rusty sword')]));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.sell.kept', {
        why: t('automation.quests.stillNeeds', { quest: 'the lost ring', item: 'rusty sword' })
      })
    ]);
    expect(decisions).toMatchObject([{ action: 'sell', acted: false }]);
  });

  it('sells nothing while a trip is under way, in a fight, or with automation off', () => {
    busy = true;
    make().onCharacter(carrying([item('rusty sword')]));
    busy = false;
    make().onCharacter({ ...carrying([item('rusty sword')]), inCombat: true });
    make(undefined, false).onCharacter(carrying([item('rusty sword')]));
    drain();
    expect(sent).toEqual([]);
  });

  it('sells nothing the list does not name', () => {
    const auto = make();
    auto.onCharacter(carrying([item('torch')]));
    drain();
    expect(sent).toEqual([]);
  });
});
