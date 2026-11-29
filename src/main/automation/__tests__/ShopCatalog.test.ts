import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Intent } from '../CommandQueue';
import { ShopCatalog, type ShopCatalogPlanner } from '../ShopCatalog';
import type { RoomRoundOrder } from '../../../shared/roomRound';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { SafetyDecision } from '../../../shared/automation';
import type { RoomId, Route } from '../../../shared/world';
import { noticeLog, type NoticeLog } from './noticeLog';

/** A corridor 1/1 - 1/2 - 1/3 - 1/4, the character in 1/1, ganghouse shops in 1/2 and 1/4. */
const PLAN: RoomRoundOrder = { rooms: ['1/2', '1/4'], steps: 3, unreached: [] };

function routeTo(from: RoomId, to: RoomId): Route {
  const at = (room: RoomId): number => Number(room.split('/')[1]);
  const steps = [];
  for (let room = at(from); room !== at(to); room += Math.sign(at(to) - at(from))) {
    steps.push({ from: `1/${room}`, to: `1/${room + Math.sign(at(to) - at(from))}` });
  }
  return { steps, cost: steps.length, blocked: false } as unknown as Route;
}

let log: NoticeLog;
let decisions: SafetyDecision[];
let here: RoomId;
let walks: RoomId[];
let walking: boolean;
let fighting: boolean;
let sent: Intent[];
let listing: CharacterState['shopListing'];

const state = (): CharacterState => ({
  ...structuredClone(EMPTY_CHARACTER),
  phase: 'in-game',
  shopListing: listing
});

const planner = (over: Partial<ShopCatalogPlanner> = {}): ShopCatalogPlanner => ({
  here: () => here,
  routeTo: (room) => routeTo(here, room),
  walk: (route) => {
    walks.push(route.steps.at(-1)?.to ?? here);
    walking = true;
    return null;
  },
  current: state,
  switchedOnFor: (start) => start(),
  plan: () => PLAN,
  nameOf: (room) => `shop ${room}`,
  fightsBack: () => true,
  moveInFlight: () => false,
  walking: () => walking,
  looping: () => false,
  busy: () => false,
  escaping: () => false,
  fighting: () => fighting,
  ...over
});

/** A queue that writes each `list` at once, as an empty queue does. */
const queue = {
  enqueue: (intent: Intent): boolean => {
    sent.push(intent);
    intent.onSent?.();
    return true;
  }
};

const make = (over: Partial<ShopCatalogPlanner> = {}): ShopCatalog =>
  new ShopCatalog(true, queue, planner(over), {
    notice: log.notice,
    decided: (d) => decisions.push(d)
  });

const arrive = (catalog: ShopCatalog, room: RoomId): void => {
  here = room;
  walking = false;
  catalog.onWalkEnded(true, null);
};

/** The counter's answer: the tracker's listing, read on the next line. */
const answer = (catalog: ShopCatalog, items: number): void => {
  listing = {
    items: Array.from({ length: items }, (_, n) => ({
      name: `item ${n}`,
      quantity: 1,
      price: '10',
      note: null
    })),
    at: Date.now()
  };
  catalog.onCharacter(state());
};

beforeEach(() => {
  vi.useFakeTimers();
  log = noticeLog();
  decisions = [];
  here = '1/1';
  walks = [];
  walking = false;
  fighting = false;
  sent = [];
  listing = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('listing every ganghouse shop', () => {
  it('walks to each shop in order, types list there and goes on once it is read', () => {
    const catalog = make();
    expect(catalog.start(state())).toBeNull();
    expect(walks).toEqual(['1/2']);
    expect(sent).toEqual([]);

    arrive(catalog, '1/2');
    expect(sent.map((intent) => intent.command)).toEqual(['list']);
    vi.advanceTimersByTime(10);
    answer(catalog, 3);
    expect(log.notices).toContain(
      t('automation.shopCatalog.listed', { shop: 'shop 1/2', items: 3, done: 1, shops: 2 })
    );
    expect(walks).toEqual(['1/2', '1/4']);

    arrive(catalog, '1/4');
    vi.advanceTimersByTime(10);
    answer(catalog, 1);
    expect(catalog.busy).toBe(false);
    expect(log.notices.at(-1)).toBe(
      t('automation.shopCatalog.done', { listed: 2, unread: 0, missed: 0 })
    );
    expect(decisions.at(-1)).toMatchObject({ action: 'list every ganghouse shop', acted: true });
    expect(log.kinds.every((kind) => kind === 'shop-catalog')).toBe(true);
  });

  it('does not take a listing from before its own list for the answer', () => {
    listing = { items: [], at: Date.now() };
    here = '1/2';
    const catalog = make({ plan: () => ({ ...PLAN, rooms: ['1/2'] }) });
    vi.advanceTimersByTime(10);
    catalog.start(state());
    expect(sent.map((intent) => intent.command)).toEqual(['list']);
    // The listing the character had before the trip is older than the send.
    catalog.onCharacter(state());
    expect(catalog.busy).toBe(true);
    answer(catalog, 2);
    expect(catalog.busy).toBe(false);
  });

  it('says a shop that gave no listing it could read and goes on to the next', () => {
    const catalog = make();
    catalog.start(state());
    arrive(catalog, '1/2');
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(tuning().shopCatalog.answerMs);
    expect(log.notices).toContain(t('automation.shopCatalog.unread', { shop: 'shop 1/2' }));
    expect(walks).toEqual(['1/2', '1/4']);
  });

  it('passes a shop over when its list never goes out', () => {
    const held = { enqueue: (intent: Intent): boolean => (sent.push(intent), true) };
    const catalog = new ShopCatalog(true, held, planner(), { notice: log.notice });
    catalog.start(state());
    arrive(catalog, '1/2');
    const { sendMs, answerMs } = tuning().shopCatalog;
    vi.advanceTimersByTime(sendMs + answerMs);
    expect(log.notices).toContain(
      t('automation.shopCatalog.missed', {
        shop: 'shop 1/2',
        why: t('automation.shopCatalog.whyNotSent')
      })
    );
    expect(walks).toEqual(['1/2', '1/4']);
  });

  it('asks the list again at the send whether it still stands in the shop out of a fight', () => {
    const catalog = make();
    catalog.start(state());
    arrive(catalog, '1/2');
    const wanted = sent[0]!.stillWanted!;
    expect(wanted()).toBe(true);
    fighting = true;
    expect(wanted()).toBe(false);
    fighting = false;
    here = '1/3';
    expect(wanted()).toBe(false);
  });

  it('takes back a list still in the queue when the player stops it', () => {
    const held = { enqueue: (intent: Intent): boolean => (sent.push(intent), true) };
    const catalog = new ShopCatalog(true, held, planner(), { notice: log.notice });
    catalog.start(state());
    arrive(catalog, '1/2');
    const waiting = sent[0]!;
    expect(waiting.stillWanted!()).toBe(true);
    catalog.stop('the player pressed Stop');
    expect(waiting.stillWanted!()).toBe(false);
    // Sent anyway, it starts no clock: nothing is said after the stop.
    const said = log.notices.length;
    waiting.onSent?.();
    vi.advanceTimersByTime(tuning().shopCatalog.answerMs);
    expect(log.notices).toHaveLength(said);
  });

  it('says the shops no way reaches when it starts', () => {
    const catalog = make({ plan: () => ({ ...PLAN, unreached: ['9/9'] }) });
    catalog.start(state());
    expect(log.notices).toContain(t('automation.shopCatalog.unreached', { shops: 'shop 9/9' }));
  });

  it('ends on the player stop, saying why, and lists nothing after', () => {
    const catalog = make();
    catalog.start(state());
    catalog.stop('the player pressed Stop');
    expect(catalog.busy).toBe(false);
    expect(log.notices.at(-1)).toBe(
      t('automation.shopCatalog.endedStopped', { why: 'the player pressed Stop' })
    );
    arrive(catalog, '1/2');
    expect(sent).toEqual([]);
  });

  it('refuses to start in a fight, said and traced', () => {
    fighting = true;
    const catalog = make();
    expect(catalog.start(state())).toBe(t('automation.shopCatalog.refusalFighting'));
    expect(catalog.busy).toBe(false);
    expect(decisions.at(-1)).toMatchObject({ acted: false });
  });
});
