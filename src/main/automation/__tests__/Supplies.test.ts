import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecisionKind } from '../../../shared/decisionSettings';

import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { personStop } from '../personStop';
import { Supplies, type SupplyPlanner } from '../Supplies';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { DEFAULT_SUPPLIES, type SuppliesConfig } from '../../../shared/packConfig';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { wireItem } from '../../../shared/entities';
import type { SafetyDecision } from '../../../shared/automation';
import type { CashPlace, Route } from '../../../shared/world';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

const TUNING = DEFAULT_INTERNAL.tuning;

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const TORCHES: SuppliesConfig = {
  ...DEFAULT_SUPPLIES,
  enabled: true,
  items: [
    {
      name: 'torch',
      min: 3,
      max: 5,
      shop: 'General Store',
      at: { map: 1, room: 2147 },
      buy: true,
      doneOnFound: false
    }
  ]
};

const ROUTE: Route = {
  cost: 2,
  blocked: false,
  steps: [
    {
      from: '1/1',
      to: '1/2',
      direction: 'e',
      command: 'e',
      name: 'Main St',
      requirement: null,
      dark: false
    },
    {
      from: '1/2',
      to: '1/2147',
      direction: 'e',
      command: 'e',
      name: 'General Store',
      requirement: null,
      dark: false
    }
  ]
};

let seq = 0;
function block(type: BlockType, groups: Record<string, string> = {}): Block {
  seq += 1;
  return {
    seq,
    at: 1_700_000_000_000 + seq,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

/** A character in the realm carrying `torches`, standing in `here`. */
function character(torches: number, over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, map: 1, number: 1, name: 'Town Gates' },
    inventory: {
      ...base.inventory,
      items: Array.from({ length: torches }, () => wireItem('torch')),
      wealth: 5_000,
      listedAt: 1
    },
    ...over
  };
}

let sent: string[];
/** The decision each sent command was offered as, in send order. */
let kinds: Array<DecisionKind | undefined>;
let notices: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  kinds = [];
  notices = [];
  decisions = [];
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

/** A planner that records what was asked of it and answers as told. */
function planner(over: Partial<SupplyPlanner> = {}) {
  const log: string[] = [];
  let here = '1/1';
  const base: SupplyPlanner = {
    here: () => here,
    shopRoom: () => ({ kind: 'counter', room: '1/2147', name: 'General Store', moves: null }),
    routeTo: (room) => {
      log.push(`route:${room}`);
      return ROUTE;
    },
    priceAt: () => null,
    weightAt: () => null,
    cashFrom: () => [],
    walk: () => {
      log.push('walk');
      return null;
    },
    moveInFlight: () => false,
    walkingTo: () => null,
    busy: () => false,
    /*
     * A lap is running unless a test says otherwise: an errand only ever
     * starts itself from one, and these tests are about what it does once it
     * has. The gate itself is asserted below.
     */
    looping: () => true,
    hold: () => log.push('hold'),
    release: () => log.push('release'),
    ...over
  };
  return {
    planner: base,
    log,
    arrive: () => void (here = '1/2147'),
    goTo: (room: string) => void (here = room)
  };
}

const make = (p: SupplyPlanner, config = TORCHES, enabled = true): Supplies =>
  new Supplies(config, enabled, queue, p, {
    notice: (m) => notices.push(m),
    decided: (d) => decisions.push(d)
  });
const drain = (): void => void vi.advanceTimersByTime(100);

/** The counter's answer to `list`, as the tracker would have kept it. */
function listed(state: CharacterState, price = '2 gold crowns'): CharacterState {
  return {
    ...state,
    shopListing: {
      at: Date.now() + 1,
      items: [{ name: 'torch', quantity: null, price, note: null }]
    }
  };
}

describe('noticing the pack is short', () => {
  it('holds the loop and walks to the shop, and says so', () => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    expect(log).toEqual(['hold', 'route:1/2147', 'walk']);
    expect(notices[0]).toBe(
      t('automation.supplies.going', {
        item: 'torch',
        have: 2,
        min: 3,
        shop: 'General Store',
        steps: ROUTE.steps.length
      })
    );
    expect(decisions[0]).toMatchObject({ action: 'supplies', acted: true });
    expect(auto.current?.stage).toBe('walking');
  });

  it('does nothing while enough is carried', () => {
    const { planner: p, log } = planner();
    make(p).onCharacter(character(3));
    expect(log).toEqual([]);
  });

  it('does nothing until the pack has been read', () => {
    const { planner: p, log } = planner();
    const unread = character(0);
    // The status line states the purse before `i` answers (Rayzor, 2026-10-07).
    make(p).onCharacter({ ...unread, inventory: { ...unread.inventory, listedAt: null } });
    expect(log).toEqual([]);
  });

  it('yields to a fight, a rest, an unanswered move, another walk and an escape', () => {
    const short = character(1);
    expect(
      (() => {
        const { planner: p, log } = planner();
        make(p).onCharacter({ ...short, inCombat: true });
        return log;
      })()
    ).toEqual([]);
    expect(
      (() => {
        const { planner: p, log } = planner();
        make(p).onCharacter({ ...short, vitals: { ...short.vitals, resting: true } });
        return log;
      })()
    ).toEqual([]);
    expect(
      (() => {
        const { planner: p, log } = planner({ moveInFlight: () => true });
        make(p).onCharacter(short);
        return log;
      })()
    ).toEqual([]);
    expect(
      (() => {
        const { planner: p, log } = planner({ walkingTo: () => '1/9' });
        make(p).onCharacter(short);
        return log;
      })()
    ).toEqual([]);
    expect(
      (() => {
        const { planner: p, log } = planner({ busy: () => true });
        make(p).onCharacter(short);
        return log;
      })()
    ).toEqual([]);
  });

  it('refuses out loud when the shop cannot be settled, and leaves the item alone for a while', () => {
    const { planner: p, log } = planner({
      shopRoom: () => ({ kind: 'refused', why: 'six rooms are called General Store' })
    });
    const auto = make(p);
    auto.onCharacter(character(1));
    auto.onCharacter(character(1));
    expect(log).toEqual([]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ acted: false });
    expect(decisions[0]?.refused).toBe(
      t('automation.supplies.refusalNoShop', {
        item: 'torch',
        why: 'six rooms are called General Store'
      })
    );
    vi.advanceTimersByTime(TUNING.supplies.retryMs + 1);
    auto.onCharacter(character(1));
    expect(decisions).toHaveLength(2);
  });

  it('is a setting, and off it does nothing', () => {
    const { planner: p, log } = planner();
    make(p, { ...TORCHES, enabled: false }).onCharacter(character(1));
    make(p, TORCHES, false).onCharacter(character(1));
    expect(log).toEqual([]);
  });
});

describe('at the counter', () => {
  it('asks the counter, buys one at a time on each confirmation, and lets the loop go', () => {
    const { planner: p, log, arrive } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    drain();
    expect(sent).toEqual(['list']);
    expect(auto.current?.stage).toBe('listing');

    auto.onCharacter(listed(character(2)));
    drain();
    expect(sent).toEqual(['list', 'buy torch']);
    expect(kinds).toEqual(['supplies-buy', 'supplies-buy']);

    auto.onBlock(block('user-buys', { item: 'torch', price: '400' }), character(3));
    drain();
    expect(sent).toEqual(['list', 'buy torch', 'buy torch']);
    auto.onBlock(block('user-buys', { item: 'torch', price: '400' }), character(4));
    drain();
    expect(sent).toEqual(['list', 'buy torch', 'buy torch', 'buy torch']);

    auto.onBlock(block('user-buys', { item: 'torch', price: '400' }), character(5));
    drain();
    expect(sent).toHaveLength(4);
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
    expect(notices.at(-1)).toBe(
      t('automation.supplies.bought', { count: 3, item: 'torch', shop: 'General Store', have: 5 })
    );
  });

  it('buys straight away when already standing in the shop', () => {
    const { planner: p, log, arrive } = planner();
    arrive();
    const auto = make(p);
    auto.onCharacter(character(2));
    drain();
    expect(log).toEqual(['hold']);
    expect(sent).toEqual(['list']);
  });

  it('buys the shortfall the recount at the counter finds', () => {
    const { planner: p, arrive } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(4));
    auto.onCharacter(listed(character(4)));
    drain();
    expect(sent).toEqual(['list', 'buy torch']);
    // Max 5 with 4 carried: one, where the start's count was three.
    expect(auto.current?.wanted).toBe(1);
  });

  /*
   * Todo 80: `BuyCommand` refuses a buy that brings the pack to its maximum.
   * The grade AutoLoot stops at is no limit: Rayzor, Medium at 761 of 2112,
   * walked to the General Store for torches and bought none (2026-10-12).
   */
  it('buys past Medium and Heavy, up to the maximum the server takes', () => {
    const loaded = (torches: number, encumbrance: number): CharacterState => {
      const base = character(torches);
      return { ...base, inventory: { ...base.inventory, encumbrance, encumbranceMax: 2112 } };
    };
    const { planner: p, arrive } = planner({ weightAt: () => 7 });
    const auto = make(p);
    auto.onCharacter(loaded(2, 1500));
    arrive();
    auto.onWalkEnded(true, null, loaded(2, 1500));
    auto.onCharacter(listed(loaded(2, 1500)));
    drain();
    expect(sent).toEqual(['list', 'buy torch']);
    expect(auto.current?.wanted).toBe(3);
  });

  it('buys no more than the pack takes, and says when it cuts the count', () => {
    const loaded = (torches: number, encumbrance: number): CharacterState => {
      const base = character(torches);
      return { ...base, inventory: { ...base.inventory, encumbrance, encumbranceMax: 1000 } };
    };
    const { planner: p, arrive } = planner({ weightAt: () => 100 });
    const auto = make(p);
    auto.onCharacter(loaded(2, 750));
    arrive();
    auto.onWalkEnded(true, null, loaded(2, 750));
    auto.onCharacter(listed(loaded(2, 750)));
    drain();
    // The server refuses a buy that reaches 1000: two torches of 100 fit on 750, not three.
    expect(auto.current?.wanted).toBe(2);
    expect(notices).toContain(
      t('automation.supplies.cutByWeight', { item: 'torch', count: 2, short: 3 })
    );
  });

  it('buys nothing when not one more fits, and says so', () => {
    const { planner: p, arrive } = planner({ weightAt: () => 100 });
    const base = character(2);
    const full = {
      ...base,
      inventory: { ...base.inventory, encumbrance: 950, encumbranceMax: 1000 }
    };
    const auto = make(p);
    auto.onCharacter(full);
    arrive();
    auto.onWalkEnded(true, null, full);
    auto.onCharacter(listed(full));
    drain();
    expect(sent).toEqual(['list']);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalHeavy', { item: 'torch' })
    );
  });

  it('buys nothing at the counter when the pack holds enough by then', () => {
    const { planner: p, arrive } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    const full = 5;
    auto.onWalkEnded(true, null, character(full));
    auto.onCharacter(listed(character(full)));
    drain();
    expect(sent).toEqual(['list']);
    expect(auto.current).toBeNull();
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalCarried', { have: full, max: 5 })
    );
  });

  it('refuses when the counter does not list the item', () => {
    const { planner: p, log, arrive } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    const state = character(2);
    auto.onCharacter({
      ...state,
      shopListing: {
        at: Date.now() + 1,
        items: [{ name: 'lantern', quantity: null, price: '2 gold crowns', note: null }]
      }
    });
    drain();
    expect(sent).toEqual(['list']);
    expect(log.at(-1)).toBe('release');
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNotSold', { item: 'torch', shop: 'General Store' })
    );
  });

  it('refuses when the quote is more than the purse holds and no bank holds the rest', () => {
    const { planner: p, arrive } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter(listed(character(2), '90 gold crowns'));
    drain();
    expect(sent).toEqual(['list']);
    // Three at 9,000 each, charm unread and so priced at its floor: ten percent on.
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNoBank', {
        item: 'torch',
        owed: (29_700).toLocaleString(),
        wealth: (5_000).toLocaleString(),
        short: (24_700).toLocaleString()
      })
    );
  });

  it('takes a buy the counter never confirms as refused, and says so', () => {
    const { planner: p, log, arrive } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter(listed(character(2)));
    drain();
    expect(sent).toEqual(['list', 'buy torch']);
    vi.advanceTimersByTime(TUNING.supplies.buyTimeoutMs + 1);
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalUnconfirmed', { item: 'torch' })
    );
  });
});

describe('on the way', () => {
  it('waits out a fight that stopped the walk and plans again after it', () => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    auto.onWalkEnded(false, 'a fight started', character(2, { inCombat: true }));
    expect(auto.current?.stage).toBe('waiting');
    auto.onCharacter(character(2, { inCombat: true }));
    expect(log.filter((entry) => entry === 'walk')).toHaveLength(1);
    auto.onCharacter(character(2));
    expect(log.filter((entry) => entry === 'walk')).toHaveLength(2);
    expect(auto.current?.stage).toBe('walking');
  });

  it('gives up after enough legs, out loud', () => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    for (let leg = 0; leg < TUNING.supplies.maxLegs; leg += 1) {
      auto.onWalkEnded(false, 'a shut door', character(2));
    }
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalUnreachable', { shop: 'General Store', why: 'a shut door' })
    );
  });

  it('is abandoned by a death, and the loop let go', () => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    auto.abandon('the character died');
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
  });
});

describe('yielding to the person at the keyboard', () => {
  /*
   * Found by review. `Walker.stop` raises `ended` for a typed direction
   * exactly as it does for a shut door, so the errand booked it as a failed
   * leg, replanned from wherever the player had just walked to, and marched
   * them back — four times over before it gave up.
   */
  it('gives the errand up when the player moves the character', () => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    expect(auto.current).not.toBeNull();

    auto.notePlayerMoved();
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');

    // And it does not quietly start again on the next status line.
    auto.onCharacter(character(2));
    expect(auto.current).toBeNull();
  });

  it.each([null, 'Brackle'])('gives it up when a person stops it (sender %s)', (by) => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    auto.onWalkEnded(false, personStop(by), character(2));
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
  });

  /* An escape outranks shopping on a replanned leg, not only on a fresh one. */
  it('does not replan a leg while an escape is in flight', () => {
    let escaping = false;
    const { planner: p, log } = planner({ busy: () => escaping });
    const auto = make(p);
    auto.onCharacter(character(2));
    escaping = true;
    auto.onWalkEnded(false, 'a shut door', character(2));
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
  });

  /*
   * `Walker.start` raises no ending when it *replaces* a running walk, so an
   * errand whose leg is superseded has nothing to wake it. The deadline is
   * what stops it holding the lap for the rest of the session.
   */
  it('gives the lap back when the errand has hung', () => {
    const { planner: p, log } = planner();
    const auto = make(p);
    auto.onCharacter(character(2));
    expect(auto.current).not.toBeNull();
    vi.advanceTimersByTime(TUNING.supplies.errandTimeoutMs + 1000);
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
  });

  /*
   * Festus, 2026-10-02: a lantern from a General Store 90 rooms off, through
   * fights, was given up at the deadline with the leg still walking.
   */
  it('keeps a long walk to the shop going past the deadline', () => {
    let to: string | null = null;
    const { planner: p, log } = planner({
      walkingTo: () => to,
      walk: () => {
        to = '1/2147';
        log.push('walk');
        return null;
      }
    });
    const auto = make(p);
    auto.onCharacter(character(2));
    vi.advanceTimersByTime(3 * TUNING.supplies.errandTimeoutMs);
    expect(auto.current).not.toBeNull();
    to = '1/9';
    vi.advanceTimersByTime(TUNING.supplies.errandTimeoutMs + 1000);
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
  });

  it('does not cut the errand short at the counter', () => {
    let to: string | null = null;
    const { planner: p, arrive } = planner({
      walkingTo: () => to,
      walk: () => {
        to = '1/2147';
        return null;
      }
    });
    const auto = make(p);
    auto.onCharacter(character(2));
    vi.advanceTimersByTime(TUNING.supplies.errandTimeoutMs - 1000);
    arrive();
    to = null;
    auto.onWalkEnded(true, null, character(2));
    expect(auto.current?.stage).toBe('listing');
    // The deadline lapses with the list asked: the counter's own clock answers for it.
    vi.advanceTimersByTime(2000);
    expect(auto.current?.stage).toBe('listing');
  });
});

/*
 * The bug todo 03 was reported for: killed and sent to the temple, the pack
 * emptied onto the corpse, the client walked the character straight back out to
 * the General Store. Standing still is not a reason to go shopping.
 */
/*
 * The other end of the list (todo 05). A list states how many of a thing to
 * carry, so it has to answer for the number being *exceeded* as well as for it
 * being short — `max 2` meaning *at least 2* is a key nobody wanted a third of
 * riding along for ever.
 */
describe('what the pack holds over the maximum', () => {
  /** A pack of `torches`, `equipped` of which are in a slot. */
  const holding = (torches: number, equipped = 0): CharacterState => {
    const base = character(torches);
    return {
      ...base,
      inventory: {
        ...base.inventory,
        items: base.inventory.items.map((item, at) =>
          at < equipped ? { ...item, equipped: true } : item
        )
      }
    };
  };

  it('puts one spare down, and says why', () => {
    const { planner: p } = planner();
    make(p).onCharacter(holding(6));
    drain();
    expect(sent).toEqual(['drop torch']);
    expect(notices).toContain(
      t('automation.supplies.surplusDropped', { item: 'torch', have: 6, max: 5 })
    );
    // A decision somebody will ask about, so it is on the safety trace as an
    // action rather than only in the queue's reason.
    expect(decisions.some((d) => d.action === 'supplies' && d.acted)).toBe(true);
  });

  it('puts nothing down at the maximum, or under it', () => {
    const { planner: p } = planner();
    make(p).onCharacter(holding(5));
    drain();
    expect(sent).toEqual([]);
  });

  it('one at a time: nothing more until the pack has answered', () => {
    const { planner: p } = planner();
    const supplies = make(p);
    // A status line arrives every few hundred milliseconds and the pack
    // listing that says the surplus is gone arrives seconds later. Without a
    // declared postcondition the character puts its whole stock on the floor
    // in between.
    for (let i = 0; i < 6; i += 1) {
      supplies.onCharacter(holding(7));
      drain();
    }
    expect(sent).toEqual(['drop torch']);
  });

  it('and proposes again once the deadline passes with the pack unchanged', () => {
    const { planner: p } = planner();
    const supplies = make(p);
    supplies.onCharacter(holding(7));
    drain();
    vi.advanceTimersByTime(TUNING.supplies.buyTimeoutMs + 1);
    supplies.onCharacter(holding(7));
    drain();
    expect(sent).toEqual(['drop torch', 'drop torch']);
  });

  /*
   * The refusal that is the point rather than caution: dropping a lit torch in
   * a dark room is the client putting a character somewhere it cannot see.
   */
  it('never puts down one that is in use, and says every one is', () => {
    const { planner: p } = planner();
    make(p).onCharacter(holding(6, 6));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.supplies.surplusAllWorn', { item: 'torch', have: 6, max: 5 })
    );
  });

  it('takes the spare rather than the one in use', () => {
    const { planner: p } = planner();
    make(p).onCharacter(holding(6, 5));
    drain();
    expect(sent).toEqual(['drop torch']);
  });

  it('stands aside for anything else that has the character', () => {
    for (const over of [
      { walkingTo: () => '1/9' },
      { busy: () => true },
      { moveInFlight: () => true }
    ]) {
      sent = [];
      const { planner: p } = planner(over);
      make(p).onCharacter(holding(6));
      drain();
      expect(sent).toEqual([]);
    }
  });

  it('needs no lap: a ceiling is not a shopping trip', () => {
    const { planner: p } = planner({ looping: () => false });
    make(p).onCharacter(holding(6));
    drain();
    expect(sent).toEqual(['drop torch']);
  });
});

describe('a row that names no shop', () => {
  const TORCH_ANYWHERE: SuppliesConfig = {
    ...DEFAULT_SUPPLIES,
    enabled: true,
    items: [{ name: 'torch', min: 3, max: 5, shop: '', at: null, buy: true, doneOnFound: false }]
  };
  const KEYS: SuppliesConfig = {
    ...DEFAULT_SUPPLIES,
    enabled: true,
    items: [
      { name: 'black star key', min: 2, max: 2, shop: '', at: null, buy: true, doneOnFound: false }
    ]
  };

  it('is never walked to a shop when no counter sells it, and never refused for that', () => {
    const { planner: p, log } = planner({ shopRoom: () => ({ kind: 'found' }) });
    make(p, KEYS).onCharacter(character(1));
    drain();
    // Found rather than bought (`AutoLoot.stockingUp`), so a status line does
    // not say *nowhere to buy* about a row that is working correctly.
    expect(sent).toEqual([]);
    expect(log).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('is walked to the counter the planner derives when one sells it (todo 49)', () => {
    const asked: string[] = [];
    const { planner: p, log } = planner({
      shopRoom: (row, passOver) => {
        asked.push(`${row.shop}|${[...passOver].join(',')}`);
        return { kind: 'counter', room: '1/2147', name: 'General Store', moves: null };
      }
    });
    const auto = make(p, TORCH_ANYWHERE);
    auto.onCharacter(character(1));
    expect(asked).toEqual(['|']);
    expect(log).toEqual(['hold', 'route:1/2147', 'walk']);
  });

  // Todo 20261024-1810-01: a row collected only where it is found is never bought.
  it('walks nowhere for a row with buy off, though a counter sells it', () => {
    const asked: string[] = [];
    const { planner: p, log } = planner({
      shopRoom: () => {
        asked.push('asked');
        return { kind: 'counter', room: '1/2147', name: 'General Store', moves: null };
      }
    });
    const collected: SuppliesConfig = {
      ...TORCH_ANYWHERE,
      items: [{ ...TORCH_ANYWHERE.items[0]!, buy: false }]
    };
    make(p, collected).onCharacter(character(1));
    expect(log).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('says once that nothing sells or drops it, and walks nowhere', () => {
    const { planner: p, log } = planner({
      shopRoom: () => ({ kind: 'nowhere', why: 'no shop sells it and no monster drops it' })
    });
    const auto = make(p, KEYS);
    auto.onCharacter(character(1));
    auto.onCharacter(character(1));
    expect(log).toEqual([]);
    expect(notices).toEqual([
      t('automation.supplies.refused', {
        item: 'black star key',
        why: 'no shop sells it and no monster drops it'
      })
    ]);
  });

  it('goes on to the next nearest counter when the derived one does not list it', () => {
    const passed: string[][] = [];
    const { planner: p, arrive } = planner({
      shopRoom: (_row, passOver) => {
        passed.push([...passOver]);
        return { kind: 'counter', room: '1/2147', name: 'General Store', moves: null };
      }
    });
    const auto = make(p, TORCH_ANYWHERE);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter({
      ...character(2),
      shopListing: {
        at: Date.now() + 1,
        items: [{ name: 'lantern', quantity: null, price: '2 gold crowns', note: null }]
      }
    });
    // The positive control: the counter refused, so the next ask follows it.
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNotSold', { item: 'torch', shop: 'General Store' })
    );
    auto.onCharacter(character(2));
    expect(passed).toEqual([[], ['1/2147']]);
    // And once the shelf has had the item's retry to refill, it is a candidate again.
    auto.abandon('test');
    vi.advanceTimersByTime(TUNING.supplies.retryMs + 1);
    auto.onCharacter(character(2));
    expect(passed.at(-1)).toEqual([]);
  });

  it('waits the retry once countersPerTrip counters did not list it', () => {
    const passed: string[][] = [];
    const rooms = ['1/2147', '1/3000', '1/4000'];
    let here = '1/1';
    let chosen = '1/1';
    const { planner: p } = planner({
      here: () => here,
      shopRoom: (_row, passOver) => {
        passed.push([...passOver]);
        chosen = rooms.find((each) => !passOver.has(each)) ?? '1/9999';
        return { kind: 'counter', room: chosen, name: 'General Store', moves: 3 };
      }
    });
    const auto = make(p, TORCH_ANYWHERE);
    const empty = (): void => {
      auto.onCharacter(character(2));
      here = chosen;
      auto.onWalkEnded(true, null, character(2));
      auto.onCharacter({
        ...character(2),
        shopListing: {
          at: Date.now() + 1,
          items: [{ name: 'lantern', quantity: null, price: '2 gold crowns', note: null }]
        }
      });
    };
    for (let trip = 0; trip < TUNING.supplies.countersPerTrip; trip++) empty();
    // The positive control: each counter refused it in turn.
    expect(passed).toEqual([[], ['1/2147']]);
    expect(decisions.filter((each) => each.refused !== undefined)).toHaveLength(2);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNotSold', { item: 'torch', shop: 'General Store' })
    );
    auto.onCharacter(character(2));
    expect(passed).toHaveLength(TUNING.supplies.countersPerTrip);
  });

  it("answers each row's counter for the Supplies face, passing over an empty one", () => {
    const { planner: p } = planner({
      shopRoom: (row, passOver) =>
        row.name === 'torch'
          ? { kind: 'counter', room: '1/2147', name: 'General Store', moves: passOver.size + 4 }
          : { kind: 'found' }
    });
    const auto = make(p, { ...TORCH_ANYWHERE, items: [...TORCH_ANYWHERE.items, ...KEYS.items] });
    expect(auto.counters()).toEqual({
      torch: { kind: 'counter', room: '1/2147', name: 'General Store', moves: 4 },
      'black star key': { kind: 'found' }
    });
  });

  it('still has its ceiling kept', () => {
    const { planner: p } = planner();
    const base = character(0);
    make(p, KEYS).onCharacter({
      ...base,
      inventory: {
        ...base.inventory,
        items: [wireItem('black star key'), wireItem('black star key'), wireItem('black star key')]
      }
    });
    drain();
    expect(sent).toEqual(['drop black star key']);
  });
  /* `i` lists keys on their own line, so the ring is where a key row is held
     (todo 00, festus carrying six black star keys against a max of one). */
  it('counts the key ring, and drops a spare off it', () => {
    const { planner: p } = planner();
    const base = character(1);
    make(p, KEYS).onCharacter({
      ...base,
      inventory: {
        ...base.inventory,
        keys: ['golden idol', 'black star key', 'black star key', 'black star key']
      }
    });
    drain();
    expect(sent).toEqual(['drop black star key']);
  });
});

describe('when an errand may start at all', () => {
  it('starts nothing from an idle character with no lap running', () => {
    const { planner: p, log } = planner({ looping: () => false });
    const auto = make(p);
    auto.onCharacter(character(0));
    expect(auto.current).toBeNull();
    expect(log).toEqual([]);
  });

  it('starts one while a lap is running', () => {
    const { planner: p } = planner({ looping: () => true });
    const auto = make(p);
    auto.onCharacter(character(0));
    expect(auto.current).not.toBeNull();
  });

  /* The second moment: the player asked to walk somewhere. */
  it('starts one when a route is asked for, lap or no lap', () => {
    const { planner: p } = planner({ looping: () => false });
    const auto = make(p);
    const errand = auto.considerBeforeWalk(character(0));
    expect(errand?.item.name).toBe('torch');
    expect(auto.current).toBe(errand);
  });

  /* The lap hears its leg end first, sends the errand off, and the same end then comes here. */
  it('does not read the end of the leg before it as its own', () => {
    let bound: string | null = null;
    const { planner: p, log } = planner({
      walkingTo: () => bound,
      walk: () => {
        log.push('walk');
        bound = '1/2147';
        return null;
      }
    });
    const auto = make(p);
    expect(auto.considerBeforeWalk(character(0))).not.toBeNull();
    auto.onWalkEnded(true, null, character(0));
    expect(log.filter((each) => each === 'walk')).toHaveLength(1);
  });

  /* Loop pressed a second time on the way to the shop, a step unanswered. */
  it('goes again for the same item after a loop started over the trip', () => {
    let moving = false;
    const { planner: p } = planner({ moveInFlight: () => moving });
    const auto = make(p);
    auto.onCharacter(character(0));
    expect(auto.current).not.toBeNull();
    moving = true;
    auto.replaced('a loop started');
    auto.onWalkEnded(false, 'a loop started', character(0));
    expect(auto.considerBeforeWalk(character(0))).toBeNull();
    moving = false;
    expect(auto.considerBeforeWalk(character(0))?.item.name).toBe('torch');
  });

  it('starts nothing for a route while one is already running', () => {
    const { planner: p } = planner({ looping: () => true });
    const auto = make(p);
    auto.onCharacter(character(0));
    expect(auto.considerBeforeWalk(character(0))).toBeNull();
  });

  it('starts nothing for a route with the pack already stocked', () => {
    const { planner: p } = planner({ looping: () => false });
    const auto = make(p);
    expect(auto.considerBeforeWalk(character(9))).toBeNull();
  });
});

describe('a purse short of the price', () => {
  const GODFREY: CashPlace = {
    shop: 8,
    name: 'Bank of Godfrey',
    map: 1,
    room: 2170,
    roomName: 'Bank of Godfrey',
    copper: 9_000_000,
    detour: 4,
    moves: 6
  };
  const SILVERMERE: CashPlace = { ...GODFREY, shop: 9, name: 'Silvermere Bank', room: 3000 };
  const broke = (torches = 2): CharacterState => {
    const state = character(torches);
    return { ...state, inventory: { ...state.inventory, wealth: 0 } };
  };
  const stated = (state: CharacterState, copper: number, shop = 8): CharacterState => ({
    ...state,
    banks: [
      { shop, name: shop === 8 ? 'Bank of Godfrey' : 'Silvermere Bank', copper, at: Date.now() + 1 }
    ]
  });

  // The case below withdraws the shipped buffer over the same shortfall: the positive control.
  it('withdraws exactly the shortfall with the supplies buffer at 0', () => {
    const { planner: p, goTo } = planner({ priceAt: () => 500, cashFrom: () => [GODFREY] });
    const auto = make(p, { ...TORCHES, cashBuffer: 0 });
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    drain();
    auto.onCharacter(stated(broke(), 9_000_000));
    drain();
    expect(sent).toEqual(['bank', 'withdraw 1650']);
  });

  it('goes to the bank the record says holds it, withdraws, and walks on to the counter', () => {
    const asked: number[] = [];
    const {
      planner: p,
      log,
      goTo,
      arrive
    } = planner({
      priceAt: () => 500,
      cashFrom: (need) => {
        asked.push(need);
        return [GODFREY];
      }
    });
    const auto = make(p);
    auto.onCharacter(broke());
    // Three torches at 500, charm unread: 550 each.
    expect(asked).toEqual([1650]);
    expect(log).toEqual(['hold', 'route:1/2170', 'walk']);
    expect(notices[0]).toBe(
      t('automation.supplies.toBank', {
        item: 'torch',
        owed: (1_650).toLocaleString(),
        wealth: (0).toLocaleString(),
        bank: 'Bank of Godfrey',
        held: (9_000_000).toLocaleString()
      })
    );
    expect(decisions[0]).toMatchObject({ action: 'supplies', acted: true });

    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    drain();
    expect(sent).toEqual(['bank']);
    expect(auto.current?.stage).toBe('balance');

    auto.onCharacter(stated(broke(), 9_000_000));
    drain();
    expect(sent).toEqual(['bank', `withdraw ${1650 + TORCHES.cashBuffer}`]);

    auto.onBlock(block('user-withdraws', { amount: '2650' }), broke());
    expect(log.slice(-2)).toEqual(['route:1/2147', 'walk']);
    expect(notices.at(-1)).toBe(
      t('automation.supplies.withdrew', {
        amount: '2650',
        bank: 'Bank of Godfrey',
        shop: 'General Store'
      })
    );
    arrive();
    auto.onWalkEnded(true, null, broke());
    drain();
    expect(sent.at(-1)).toBe('list');
  });

  it('prices a charm it has read', () => {
    const asked: number[] = [];
    const { planner: p } = planner({
      priceAt: () => 500,
      cashFrom: (need) => (asked.push(need), [GODFREY])
    });
    const state = broke();
    make(p).onCharacter({ ...state, progress: { ...state.progress, charm: 70 } });
    // (70 − 50) ÷ 5 = 4% off: 480 each.
    expect(asked).toEqual([1440]);
  });

  it('never asks for more than the vault holds', () => {
    const { planner: p, goTo } = planner({ priceAt: () => 500, cashFrom: () => [GODFREY] });
    const auto = make(p);
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    auto.onCharacter(stated(broke(), 2000));
    drain();
    expect(sent).toEqual(['bank', 'withdraw 2000']);
  });

  it('falls back to the next bank when the first is short of what the record said', () => {
    const {
      planner: p,
      log,
      goTo
    } = planner({
      priceAt: () => 500,
      cashFrom: () => [GODFREY, SILVERMERE]
    });
    const auto = make(p);
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    auto.onCharacter(stated(broke(), 100));
    drain();
    expect(sent).toEqual(['bank']);
    expect(log.slice(-2)).toEqual(['route:1/3000', 'walk']);
    expect(notices).toContain(
      t('automation.supplies.bankShort', {
        bank: 'Bank of Godfrey',
        held: (100).toLocaleString(),
        short: (1_650).toLocaleString()
      })
    );
  });

  it('refuses when no bank on record holds the rest, and walks nowhere', () => {
    const { planner: p, log } = planner({ priceAt: () => 500 });
    const auto = make(p);
    auto.onCharacter(broke());
    expect(log).toEqual(['hold', 'release']);
    expect(auto.current).toBeNull();
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNoBank', {
        item: 'torch',
        owed: (1_650).toLocaleString(),
        wealth: (0).toLocaleString(),
        short: (1_650).toLocaleString()
      })
    );
  });

  it('refuses when the only bank turns out short, naming it', () => {
    const { planner: p, log, goTo } = planner({ priceAt: () => 500, cashFrom: () => [GODFREY] });
    const auto = make(p);
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    auto.onCharacter(stated(broke(), 100));
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNoOtherBank', {
        item: 'torch',
        owed: (1_650).toLocaleString(),
        wealth: (0).toLocaleString(),
        short: (1_650).toLocaleString()
      })
    );
  });

  it('takes a withdrawal the bank never answers as refused', () => {
    const { planner: p, log, goTo } = planner({ priceAt: () => 500, cashFrom: () => [GODFREY] });
    const auto = make(p);
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    auto.onCharacter(stated(broke(), 9_000_000));
    drain();
    vi.advanceTimersByTime(TUNING.supplies.buyTimeoutMs + 1);
    expect(auto.current).toBeNull();
    expect(log.at(-1)).toBe('release');
    expect(notices).toContain(
      t('automation.supplies.refusalNoPayout', { bank: 'Bank of Godfrey' })
    );
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalNoOtherBank', {
        item: 'torch',
        owed: (1_650).toLocaleString(),
        wealth: (0).toLocaleString(),
        short: (1_650).toLocaleString()
      })
    );
  });

  it('falls to the next vault when one never states a balance', () => {
    const {
      planner: p,
      log,
      goTo
    } = planner({
      priceAt: () => 500,
      cashFrom: () => [GODFREY, SILVERMERE]
    });
    const auto = make(p);
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    vi.advanceTimersByTime(TUNING.supplies.buyTimeoutMs + 1);
    expect(auto.current?.stage).toBe('walking');
    expect(log.slice(-2)).toEqual(['route:1/3000', 'walk']);
    expect(notices).toContain(
      t('automation.supplies.refusalNoBalance', { bank: 'Bank of Godfrey' })
    );
  });

  it('does not take a withdrawal the player typed for the one it asked', () => {
    const { planner: p, log, goTo } = planner({ priceAt: () => 500, cashFrom: () => [GODFREY] });
    const auto = make(p);
    auto.onCharacter(broke());
    goTo('1/2170');
    auto.onWalkEnded(true, null, broke());
    auto.onCharacter(stated(broke(), 9_000_000));
    auto.onBlock(block('user-withdraws', { amount: '1' }), broke());
    expect(auto.current?.stage).toBe('withdrawing');
    expect(log.at(-1)).toBe('walk');
  });

  it('checks the whole errand against the purse at the counter, not one', () => {
    const { planner: p, log, arrive } = planner({ cashFrom: () => [GODFREY] });
    const auto = make(p);
    const state = character(2);
    const purse = { ...state, inventory: { ...state.inventory, wealth: 600 } };
    auto.onCharacter(purse);
    arrive();
    auto.onWalkEnded(true, null, purse);
    auto.onCharacter(listed(purse, '50 silver nobles'));
    drain();
    // Three at 550 is 1,650 against 600: to the vault, not to `buy`.
    expect(sent).toEqual(['list']);
    expect(log.slice(-2)).toEqual(['route:1/2170', 'walk']);
  });

  it('goes to the bank from the counter when only the quote says the purse is short', () => {
    const { planner: p, log, arrive } = planner({ cashFrom: () => [GODFREY] });
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter(listed(character(2), '90 gold crowns'));
    drain();
    expect(sent).toEqual(['list']);
    expect(log.slice(-2)).toEqual(['route:1/2170', 'walk']);
    expect(auto.current?.stage).toBe('walking');
    // The counter's own deadline went with it: the walk to the vault outlives it.
    vi.advanceTimersByTime(TUNING.supplies.buyTimeoutMs + 1);
    expect(auto.current?.stage).toBe('walking');
  });

  it('asks the vault once per errand, and then refuses a quote the purse still cannot meet', () => {
    const { planner: p, goTo, arrive } = planner({ cashFrom: () => [GODFREY] });
    const auto = make(p);
    auto.onCharacter(character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter(listed(character(2), '90 gold crowns'));
    goTo('1/2170');
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter(stated(character(2), 9_000_000));
    auto.onBlock(block('user-withdraws', { amount: '25700' }), character(2));
    arrive();
    auto.onWalkEnded(true, null, character(2));
    auto.onCharacter(listed(character(2), '90 gold crowns'));
    expect(auto.current).toBeNull();
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.supplies.refusalCannotAfford', {
        item: 'torch',
        price: (9_000).toLocaleString(),
        wealth: (5_000).toLocaleString()
      })
    );
  });
});
