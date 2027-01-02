import { coinReader } from '../../../shared/coins';
import type { RealmFamily } from '../../../shared/realm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoLoot, type LootRealm } from '../AutoLoot';
import { RoomReread } from '../RoomReread';
import { CommandQueue } from '../CommandQueue';
import { DEFAULT_CONFIG, type AutomationConfig, type LootConfig } from '../../../shared/config';
import { DEFAULT_SUPPLIES, type SuppliesConfig } from '../../../shared/packConfig';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { wireItem } from '../../../shared/entities';
import type { FloorGear } from '../../../shared/upgrades';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { tradeWords } from '../../../shared/gearWeighing';
import { t } from '../../app/i18n';
import { REREAD_ROOM } from '../../../shared/commands';
import { tuning } from '../../app/tuning';
import { CharacterTracker } from '../../parse/CharacterTracker';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const loot = (over: Partial<LootConfig> = {}): LootConfig => ({
  ...DEFAULT_CONFIG.automation.loot,
  ...over
});

let seq = 0;
/** A block as the classifier would have built it — the fact, not the line. */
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

function state(over: Partial<CharacterState['vitals']> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return { ...base, phase: 'in-game', vitals: { ...base.vitals, ...over } };
}

let sent: string[];
/** The decision each sent command was offered as, in send order. */
let kinds: Array<DecisionKind | undefined>;
let queue: CommandQueue;
/**
 * The claims the commands sent are waiting on, filed as the session files
 * them: a bare Enter through `observeReread`, anything else as a command. The
 * floor read closes on the claim its own Enter filed (todo 767).
 */
let tracker: CharacterTracker;

/** A queue whose sends reach the tracker as `SessionManager`'s do. */
function queueOf(config: AutomationConfig): CommandQueue {
  return new CommandQueue(config, {
    send: (command, intent) => {
      sent.push(command);
      kinds.push(intent.decision);
      if (command.length > 0) tracker.observeCommand(command);
      else tracker.observeReread();
    }
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  kinds = [];
  tracker = new CharacterTracker();
  // In the realm, where an Enter files a claim on the room it reprints.
  tracker.apply({ ...block('status-line'), text: '[HP=80/KAI=5]:' });
  queue = queueOf(automation);
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

/** A supplies list with nothing on it, which is what most of these cases want. */
const NO_SUPPLIES: SuppliesConfig = { ...DEFAULT_SUPPLIES, enabled: false };

let notices: string[] = [];
/** On the ground, as `Grounded.down` answers it (todo 760). */
let down = false;
/** Under a timed spell the way in cast, as the session answers it (todo 765). */
let passage = false;
/** The server's family as `Vocabulary` reads it: GreaterMUD unless a case says MajorMUD. */
let family: RealmFamily | null = 'greatermud';
const REALM_WORDS: LootRealm = {
  coins: coinReader({}),
  get family() {
    return family;
  }
};
beforeEach(() => {
  family = 'greatermud';
});

/** The read after a kill, built as the session builds it. */
const floored = (build: (floor: RoomReread) => AutoLoot): AutoLoot =>
  build(new RoomReread(queue, tracker));

const make = (config: LootConfig, enabled = true, supplies = NO_SUPPLIES): AutoLoot => {
  notices = [];
  down = false;
  passage = false;
  return floored(
    (floor) =>
      new AutoLoot(config, supplies, enabled, queue, {
        notice: (m) => notices.push(m),
        onTheGround: () => down,
        moveOnly: () => passage,
        looking: () => tracker.nextRoom?.kind === 'peek',
        realm: REALM_WORDS,
        floor
      })
  );
};

/**
 * A realm that prices and weighs three things and has never heard of anything
 * else — which is the shape every derivative realm has, and the one the
 * predicates have to decline safely on.
 */
const REALM: Record<string, { price?: number; encumbrance?: number }> = {
  'gold ring': { price: 5_000, encumbrance: 1 },
  'iron anvil': { price: 9_000, encumbrance: 900 },
  'rusty nail': { price: 0, encumbrance: 1 }
};
const withRealm = (config: LootConfig): AutoLoot =>
  floored(
    (floor) =>
      new AutoLoot(config, NO_SUPPLIES, true, queue, {
        realmItem: (name) => ({
          ...wireItem(name),
          ...(REALM[name.toLowerCase()] ?? {}),
          source: REALM[name.toLowerCase()] === undefined ? 'wire' : 'hybrid'
        }),
        onTheGround: () => false,
        moveOnly: () => false,
        looking: () => tracker.nextRoom?.kind === 'peek',
        realm: REALM_WORDS,
        floor
      })
  );
const drain = (): void => void vi.advanceTimersByTime(500);

describe('coins on the floor', () => {
  it('picks up coins the moment they land', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-coins', { count: '18', coin: 'gold' }), state());
    drain();
    expect(sent).toEqual(['get gold']);
    expect(kinds).toEqual(['loot-coins']);
  });

  // Todo 830: on a realm that calls runic coins dime bags, `get dime`.
  it("picks a renamed coin up by the realm's word", () => {
    const auto = floored(
      (floor) =>
        new AutoLoot(loot({ coins: true }), NO_SUPPLIES, true, queue, {
          onTheGround: () => false,
          moveOnly: () => false,
          looking: () => tracker.nextRoom?.kind === 'peek',
          floor,
          realm: { coins: coinReader({ runic: 'dime bag' }), family: 'greatermud' }
        })
    );
    auto.onBlock(block('room-coins', { count: '4', coin: 'runic' }), state());
    auto.onBlock(block('room-coins', { count: '18', coin: 'gold' }), state());
    drain();
    expect(sent).toEqual(['get dime', 'get gold']);
  });

  /*
   * The session hands every block to the loot ahead of its own gate, so coins
   * dropping beside a character lying mortally wounded reached the wire as a
   * `get` the server refuses (`GetCommand`) (todo 760).
   */
  it('takes nothing off the floor while the character is on the ground', () => {
    const auto = make(loot({ coins: true }));
    down = true;
    auto.onBlock(block('room-coins', { count: '18', coin: 'gold' }), state());
    drain();
    expect(sent).toEqual([]);
    down = false;
    auto.onBlock(block('room-coins', { count: '18', coin: 'gold' }), state());
    drain();
    expect(sent).toEqual(['get gold']);
  });

  it('picks up coins a look lists, and only the coins', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(
      block('room-items', { items: '5 silver nobles, 17 copper farthings, a rusty key' }),
      state()
    );
    drain();
    expect(sent).toEqual(['get silver', 'get copper']);
  });

  /*
   * Rayzor, 2026-12-09: `l s` onto his death pile sent `get runic` and `get
   * platinum` in the room north of it. Wrapped, the listing reaches the loot
   * after `Obvious exits:` has answered the look, so both orders are fed; the
   * step after is the control.
   */
  it('takes nothing a look into the next room lists', () => {
    const auto = make(loot({ coins: true }));
    const feed = (read: Block): void => {
      tracker.apply(read);
      auto.onBlock(read, state());
    };
    const room = (items: Block, exitsFirst: boolean): void => {
      feed(block('room-name', { name: 'Orc Barracks' }));
      const exits = block('room-exits', { exits: 'north, south, west' });
      for (const read of exitsFirst ? [exits, items] : [items, exits]) feed(read);
    };
    const floor = (): Block =>
      block('room-items', { items: '5 silver nobles, 17 copper farthings' });
    tracker.observeCommand('l s');
    room(floor(), false);
    tracker.observeCommand('l s');
    room(floor(), true);
    drain();
    expect(sent).toEqual([]);
    tracker.observeCommand('s');
    room(floor(), true);
    drain();
    expect(sent).toEqual(['get silver', 'get copper']);
  });

  it('does nothing when coins are off, or automation is off', () => {
    make(loot({ coins: false })).onBlock(
      block('room-coins', { count: '3', coin: 'gold' }),
      state()
    );
    make(loot({ coins: true }), false).onBlock(
      block('room-coins', { count: '3', coin: 'gold' }),
      state()
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('coalesces two drops of one coin in a round into one get, and keeps two coins apart', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-coins', { count: '3', coin: 'gold' }), state());
    auto.onBlock(block('room-coins', { count: '4', coin: 'gold' }), state());
    auto.onBlock(block('room-coins', { count: '1', coin: 'silver' }), state());
    drain();
    expect(sent).toEqual(['get gold', 'get silver']);
  });
});

/*
 * Cash a `search` turned up.
 *
 * Measured on the live realm 2026-09-02, the same room twice: `4 copper
 * farthings` in the listing, `get copper` answered `You don't see any copper
 * farthings`, and `g 4 cop` took them. Seven of seven bare gets at searched-up
 * coins were refused that way across the recorded sessions, and every counted
 * one was taken.
 */
describe('cash a search turned up', () => {
  it('asks for it by quantity, which is the only form the server takes', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(
      block('room-hidden-items', { items: '4 copper farthings, scroll of minor healing' }),
      state()
    );
    drain();
    expect(sent).toEqual(['get 4 copper']);
    expect(kinds).toEqual(['loot-hidden-coins']);
  });

  /*
   * And the open floor keeps the bare form, which is the whole reason the two
   * listings are told apart: a drop line states one pile while the floor may
   * hold several, so a counted get there would take one and leave the rest.
   */
  it('leaves the open floor asking bare', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-items', { items: '4 copper farthings' }), state());
    drain();
    expect(sent).toEqual(['get copper']);
  });

  /* Items are unaffected — `get silver` off a search took `silver ring`. */
  it('still asks for a named item by name', () => {
    const auto = make(loot({ coins: false, items: ['scroll'] }));
    auto.onBlock(
      block('room-hidden-items', { items: '4 copper farthings, scroll of minor healing' }),
      state()
    );
    drain();
    expect(sent).toEqual(['get scroll']);
  });

  /*
   * A repeated search lists the same coins again, and the attempt is keyed on
   * the denomination rather than on the whole `4 copper` phrase — otherwise a
   * pile the client had already failed to take would be asked for again the
   * moment the count it was listed under changed.
   */
  it('asks once per denomination however the listing repeats', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-hidden-items', { items: '4 copper farthings' }), state());
    auto.onBlock(block('room-hidden-items', { items: '4 copper farthings' }), state());
    auto.onBlock(block('room-items', { items: '4 copper farthings' }), state());
    drain();
    expect(sent).toEqual(['get 4 copper']);
  });
});

describe('asking once', () => {
  it('does not ask again for a name the server already refused in this room', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-items', { items: '15 copper farthings' }), state());
    drain();
    auto.onBlock(block('room-items', { items: '15 copper farthings' }), state());
    drain();
    expect(sent).toEqual(['get copper']);
  });

  it('asks again in a new room', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-items', { items: '15 copper farthings' }), state());
    drain();
    auto.onBlock(block('room-name', { name: 'Somewhere Else' }), state());
    auto.onBlock(block('room-items', { items: '15 copper farthings' }), state());
    drain();
    expect(sent).toEqual(['get copper', 'get copper']);
  });

  it('asks again once the pack confirmed the last pick-up', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-coins', { count: '3', coin: 'gold' }), state());
    drain();
    auto.onBlock(block('player-gets', { item: 'gold' }), state());
    auto.onBlock(block('room-coins', { count: '2', coin: 'gold' }), state());
    drain();
    expect(sent).toEqual(['get gold', 'get gold']);
  });
});

describe('named items', () => {
  it('takes a listed item by the prefix the server reads', () => {
    const auto = make(loot({ items: ['rusty key', 'phoenix'] }));
    auto.onBlock(
      block('room-items', { items: 'a rusty key, phoenix feather, 3 gold crowns' }),
      state()
    );
    drain();
    // The article is the listing's; `get` reads a prefix, so the name is sent as configured.
    expect(sent).toEqual(['get phoenix']);
  });

  // The mummy's crypt (2026-09-06): one `get` for the pile, by its count.
  it('takes a listed pile in one get', () => {
    make(loot({ items: ['bone key'] })).onBlock(
      block('room-items', { items: '66 bone key' }),
      state()
    );
    drain();
    expect(sent).toEqual(['get 66 bone key']);
  });

  // An errand's door wants one key, so it takes one off the pile.
  it("takes one of a pile for an errand's name", () => {
    const auto = make(loot());
    auto.alsoTake('bone key');
    auto.onBlock(block('room-items', { items: '66 bone key' }), state());
    drain();
    expect(sent).toEqual(['get bone key']);
  });

  // Soul, MajorBBS 2027-01-01: the golden lion key is off the floor seconds after the floating key dies.
  it("asks for an errand's item the moment its monster dies, ahead of the look", () => {
    const auto = make(loot());
    const key = { name: 'floating key', kind: 'mob' } as RoomOccupant;
    const room = (...occupants: RoomOccupant[]): CharacterState => {
      const base = state();
      return { ...base, room: { ...base.room, name: 'Great Pyramid', occupants } };
    };
    auto.alsoTake('golden lion key', 'floating key');
    auto.takeFromTheDead(room(key));
    drain();
    expect(sent).toEqual([]);
    auto.takeFromTheDead(room());
    drain();
    expect(sent).toEqual(['get golden lion key', REREAD_ROOM]);
  });

  // `You took 80 spade.` frees the name, so a pile listed again is asked for again.
  it('asks for a pile again once the last one is taken', () => {
    const auto = make(loot({ items: ['spade'] }));
    auto.onBlock(block('room-hidden-items', { items: '80 spade' }), state());
    drain();
    auto.onBlock(block('player-gets', { count: '80', item: 'spade' }), state());
    auto.onBlock(block('room-hidden-items', { items: '3 spade' }), state());
    drain();
    expect(sent).toEqual(['get 80 spade', 'get 3 spade']);
  });

  // `GetCommand` refuses the whole count past the free weight, so it is cut to what fits.
  it('cuts the count to what the free weight carries', () => {
    const base = state();
    withRealm(loot({ items: ['iron anvil'] })).onBlock(
      block('room-items', { items: '5 iron anvil' }),
      { ...base, inventory: { ...base.inventory, encumbrance: 100, encumbranceMax: 2_000 } }
    );
    drain();
    expect(sent).toEqual(['get 2 iron anvil']);
  });

  /*
   * Ray's lamps in the Temple, Halls of the Dead (2026-11-27): MajorMUD
   * answered `get 5 brass lamp` with `Syntax: GET 5 {Currency}` three times,
   * and each `g lam` took one.
   */
  it('takes a pile one bare get at a time where the server reads no count', () => {
    family = 'majormud';
    make(loot({ items: ['brass lamp'] })).onBlock(
      block('room-items', { items: '69 gold crowns, 5 brass lamp, smudged paper' }),
      state()
    );
    drain();
    expect(sent).toEqual(Array.from({ length: 5 }, () => 'get brass lamp'));
  });

  it('asks for no more bare gets than the free weight carries', () => {
    family = 'majormud';
    const base = state();
    withRealm(loot({ items: ['iron anvil'] })).onBlock(
      block('room-items', { items: '5 iron anvil' }),
      { ...base, inventory: { ...base.inventory, encumbrance: 100, encumbranceMax: 2_000 } }
    );
    drain();
    expect(sent).toEqual(['get iron anvil', 'get iron anvil']);
  });

  // `You took brass lamp.` frees the name while four gets wait; the pile listed again adds none.
  it('asks no more of a pile listed again while its gets wait', () => {
    family = 'majormud';
    queue = queueOf({ ...automation, pacing: { ...automation.pacing, window: 1 } });
    const auto = make(loot({ items: ['brass lamp'] }));
    auto.onBlock(block('room-items', { items: '5 brass lamp' }), state());
    drain();
    expect(sent).toEqual(['get brass lamp']);
    auto.onBlock(block('player-gets', { item: 'brass lamp' }), state());
    auto.onBlock(block('room-items', { items: '4 brass lamp' }), state());
    for (let prompt = 0; prompt < 8; prompt += 1) {
      queue.notePrompt();
      drain();
    }
    expect(sent).toEqual(Array.from({ length: 5 }, () => 'get brass lamp'));
  });

  // The reviewer's race: every get on the wire, and a listing lands between two `You took`.
  it('asks no more of a pile listed again while its gets are unanswered', () => {
    family = 'majormud';
    const lamps = Array.from({ length: 5 }, () => 'get brass lamp');
    const auto = make(loot({ items: ['brass lamp'] }));
    auto.onBlock(block('room-items', { items: '5 brass lamp' }), state());
    for (let prompt = 0; prompt < 8; prompt += 1) {
      queue.notePrompt();
      drain();
    }
    expect(sent).toEqual(lamps);
    auto.onBlock(block('player-gets', { item: 'brass lamp' }), state());
    auto.onBlock(block('room-items', { items: '4 brass lamp' }), state());
    drain();
    expect(sent).toEqual(lamps);
    // Every get answered frees the name: a lamp still lying there is asked for.
    for (let took = 0; took < 4; took += 1) {
      auto.onBlock(block('player-gets', { item: 'brass lamp' }), state());
    }
    auto.onBlock(block('room-items', { items: 'brass lamp' }), state());
    queue.notePrompt();
    drain();
    expect(sent).toEqual([...lamps, 'get brass lamp']);
  });

  it('leaves everything unnamed on the floor', () => {
    make(loot({ items: ['phoenix'] })).onBlock(
      block('room-items', { items: 'a rusty key' }),
      state()
    );
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * The supplies list states a floor and a ceiling per item, and until todo 05
 * the only way it filled one was a walk to a shop — which is no way at all for
 * the half of a list that is sold nowhere. A `black star key` at min 2, max 2
 * is found; a torch is both bought and found.
 */
describe('a supply found on the floor', () => {
  const stocking = (items: SuppliesConfig['items']): SuppliesConfig => ({
    ...DEFAULT_SUPPLIES,
    enabled: true,
    items
  });
  const supply = (
    name: string,
    min: number,
    max: number,
    shop = ''
  ): SuppliesConfig['items'][0] => ({
    name,
    min,
    max,
    shop,
    at: null,
    buy: true,
    doneOnFound: false
  });
  /** A pack holding `count` of `name`, as a listing would have left it. */
  const carrying = (name: string, count: number): CharacterState => {
    const base = state();
    return {
      ...base,
      inventory: {
        ...base.inventory,
        items: Array.from({ length: count }, () => wireItem(name))
      }
    };
  };

  it('picks one up while the pack is under the ceiling', () => {
    const auto = make(loot(), true, stocking([supply('black star key', 2, 2)]));
    auto.onBlock(
      block('room-items', { items: 'a black star key, a rusty nail' }),
      carrying('black star key', 1)
    );
    drain();
    // The configured name, not the floor's spelling: `get` reads a prefix and
    // the article is the listing's.
    expect(sent).toEqual(['get black star key']);
  });

  it('leaves it where it is once the ceiling is reached', () => {
    const auto = make(loot(), true, stocking([supply('black star key', 2, 2)]));
    auto.onBlock(block('room-items', { items: 'a black star key' }), carrying('black star key', 2));
    drain();
    expect(sent).toEqual([]);
  });

  /* The pickup festus made with three already on the ring: `i` lists keys
     apart from the pack (todo 00). */
  it('counts a key on the ring as carried', () => {
    const auto = make(loot(), true, stocking([supply('black star key', 1, 1)]));
    const base = state();
    auto.onBlock(block('room-items', { items: 'black star key' }), {
      ...base,
      inventory: { ...base.inventory, keys: ['golden idol', 'black star key'] }
    });
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The case the todo is written around: torches at min 3, max 6, four
   * carried. A fifth and a sixth are picked up and a seventh is left.
   */
  it('fills the gap between what is carried and the maximum, not the minimum', () => {
    const list = stocking([supply('torch', 3, 6, 'General Store')]);
    const at = (count: number): string[] => {
      sent = [];
      const auto = make(loot(), true, list);
      auto.onBlock(block('room-items', { items: 'a torch' }), carrying('torch', count));
      drain();
      return sent;
    };
    expect(at(4)).toEqual(['get torch']);
    expect(at(5)).toEqual(['get torch']);
    expect(at(6)).toEqual([]);
    expect(at(7)).toEqual([]);
  });

  it('takes one a search turned up, which is the same floor', () => {
    const auto = make(loot(), true, stocking([supply('black star key', 2, 2)]));
    auto.onBlock(
      block('room-hidden-items', { items: 'a black star key' }),
      carrying('black star key', 0)
    );
    drain();
    expect(sent).toEqual(['get black star key']);
  });

  /*
   * Ray's spades (2026-11-12): set to 99, one carried, 80 found. One bare
   * `get spade` took one and the walk moved on; the count takes the pile.
   */
  it('takes the whole pile a search turned up while it is short of the ceiling', () => {
    const auto = make(loot(), true, stocking([supply('spade', 0, 99)]));
    auto.onBlock(block('room-hidden-items', { items: '80 spade' }), carrying('spade', 1));
    drain();
    expect(sent).toEqual(['get 80 spade']);
  });

  it('asks for no more of a pile than the ceiling has room for', () => {
    const auto = make(loot(), true, stocking([supply('torch', 3, 6)]));
    auto.onBlock(block('room-items', { items: '5 torch' }), carrying('torch', 4));
    drain();
    expect(sent).toEqual(['get 2 torch']);
  });

  it('takes nothing off a list that is switched off', () => {
    const auto = make(loot(), true, {
      ...DEFAULT_SUPPLIES,
      enabled: false,
      items: [supply('black star key', 2, 2)]
    });
    auto.onBlock(block('room-items', { items: 'a black star key' }), carrying('black star key', 0));
    drain();
    expect(sent).toEqual([]);
  });

  it('is not the loot list: an unlisted thing beside it is still left', () => {
    const auto = make(loot(), true, stocking([supply('black star key', 2, 2)]));
    auto.onBlock(
      block('room-items', { items: 'a rusty key, a black star key' }),
      carrying('black star key', 0)
    );
    drain();
    expect(sent).toEqual(['get black star key']);
  });
});

describe('when it stands aside', () => {
  it('never stands a resting character up for coins', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-coins', { count: '9', coin: 'gold' }), state({ resting: true }));
    auto.onBlock(block('room-coins', { count: '9', coin: 'gold' }), state({ meditating: true }));
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing outside the realm', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(block('room-coins', { count: '9', coin: 'gold' }), {
      ...state(),
      phase: 'authenticating'
    });
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * What the realm's own numbers say to bend down for — the two settings that
 * became askable when a floor item started arriving with its realm row.
 *
 * The cases that matter are the *absences*, and they point opposite ways on
 * purpose: an unpriced item is never taken (a price nobody has stated is not a
 * high one) while an unweighed one is never refused (unknown is not heavy, and
 * refusing on absence would stop a derivative realm looting anything at all).
 */
describe('taking things by what the realm says they are worth', () => {
  const noticed = (...items: string[]): Block => block('room-items', { items: items.join(', ') });

  it('takes what clears the value floor and leaves what does not', () => {
    const auto = withRealm(loot({ minPrice: 1_000 }));
    auto.onBlock(noticed('gold ring', 'rusty nail'), state());
    drain();
    expect(sent).toEqual(['get gold ring']);
  });

  it('never takes something the realm cannot price', () => {
    const auto = withRealm(loot({ minPrice: 1 }));
    auto.onBlock(noticed('gnarled widget'), state());
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The ceiling outranks a name on the list, because the failure it exists for
   * is an unattended character looting itself over the encumbrance the walker
   * then stalls under — which a name cannot be allowed to cause.
   */
  it('refuses something over the weight ceiling even when it is named', () => {
    const auto = withRealm(loot({ items: ['iron anvil'], maxEncumbrance: 100 }));
    auto.onBlock(noticed('iron anvil'), state());
    drain();
    expect(sent).toEqual([]);
  });

  it('does not refuse something the realm cannot weigh', () => {
    const auto = withRealm(loot({ items: ['gnarled widget'], maxEncumbrance: 1 }));
    auto.onBlock(noticed('gnarled widget'), state());
    drain();
    expect(sent).toEqual(['get gnarled widget']);
  });

  /* Both off is the shipped default, and it must take only what is named. */
  it('does nothing on the realm’s numbers while both are zero', () => {
    const auto = withRealm(loot({ minPrice: 0, maxEncumbrance: 0 }));
    auto.onBlock(noticed('gold ring'), state());
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * Every coin denomination is also an ordinary English adjective, and the
 * pattern that spots a coin pile used to be anchored only at the start — so a
 * `gold ring` on the floor was read as a pile of gold, `get gold` went into a
 * room with no coins in it, and the ring stayed where it was. One bug for each
 * of the five denominations.
 */
describe('telling a coin pile from a thing that is merely made of one', () => {
  const noticed = (...items: string[]): Block => block('room-items', { items: items.join(', ') });

  it('takes the coins and the thing, and does not confuse them', () => {
    const auto = make(loot({ coins: true, items: ['gold ring'] }));
    auto.onBlock(noticed('15 copper farthings', 'gold ring'), state());
    drain();
    expect(sent).toEqual(['get copper', 'get gold ring']);
  });

  it('reads a bare drop line as coins, as the wire prints it', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(noticed('18 gold'), state());
    drain();
    expect(sent).toEqual(['get gold']);
  });

  it('does not read a thing named after a metal as coins', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(noticed('silver locket', 'copper kettle', 'platinum band'), state());
    drain();
    expect(sent).toEqual([]);
  });

  // festus, 2026-12-02: `You notice 5 platinum key here.` with platinum
  // collected sent `get platinum`, and the server took a key each time.
  it('does not read a counted thing named after a metal as coins', () => {
    const auto = make(loot({ coins: true, coinKinds: ['platinum', 'copper'] }));
    auto.onBlock(noticed('5 platinum key', '3 copper key', '2 platinum pieces'), state());
    drain();
    expect(sent).toEqual(['get platinum']);
  });
});

/*
 * Which coins, and when to stop — the cash settings.
 *
 * The complaint they answer is that a lap through a lair fills the purse with
 * copper, and every `get copper` is a command out of the budget the fighting is
 * done from.
 */
describe('choosing which cash to take', () => {
  const noticed = (...items: string[]): Block => block('room-items', { items: items.join(', ') });
  const dropped = (count: number, coin: string): Block =>
    block('room-coins', { count: String(count), coin });

  it('takes only the denominations it was told to', () => {
    const auto = make(loot({ coins: true, coinKinds: ['gold', 'platinum'] }));
    auto.onBlock(noticed('15 copper farthings', '2 gold crowns', '1 platinum piece'), state());
    drain();
    expect(sent).toEqual(['get gold', 'get platinum']);
  });

  /* An empty list is a real answer, and it takes nothing — the settings screen
     says so rather than the switch reading as broken. */
  it('takes nothing when the list is empty, even with the switch on', () => {
    const auto = make(loot({ coins: true, coinKinds: [] }));
    auto.onBlock(dropped(18, 'gold'), state());
    drain();
    expect(sent).toEqual([]);
  });

  /* All five is the default, and it is what `coins: true` alone always meant. */
  it('takes every denomination by default', () => {
    const auto = make(loot({ coins: true }));
    auto.onBlock(noticed('15 copper farthings', '2 gold crowns'), state());
    drain();
    expect(sent).toEqual(['get copper', 'get gold']);
  });

  describe('stopping once the load is graded', () => {
    const loaded = (word: string | null): CharacterState => {
      const base = state();
      return { ...base, inventory: { ...base.inventory, encumbranceWord: word } };
    };

    it('stops at the grade it was given, and not before', () => {
      const auto = make(loot({ coins: true, stopAtGrade: 'heavy' }));
      auto.onBlock(dropped(1, 'gold'), loaded('Medium'));
      drain();
      expect(sent).toEqual(['get gold']);

      sent.length = 0;
      const stopping = make(loot({ coins: true, stopAtGrade: 'medium' }));
      stopping.onBlock(dropped(1, 'gold'), loaded('Medium'));
      drain();
      expect(sent).toEqual([]);
    });

    /*
     * Unknown is not encumbered — `drop.whenEncumbered`'s rule. A grade nobody
     * has sampled must not stop an automation that works: only `None` and
     * `Medium` have ever been seen on the wire.
     */
    it('does not stop on a grade it cannot rank, or on none at all', () => {
      const auto = make(loot({ coins: true, stopAtGrade: 'medium' }));
      auto.onBlock(dropped(1, 'gold'), loaded(null));
      auto.onBlock(dropped(1, 'silver'), loaded('Encumbered Beyond Reason'));
      drain();
      expect(sent).toEqual(['get gold', 'get silver']);
    });
  });
});

/*
 * The coin bag — GreaterMUD's converter, which Daeron Darksong drops.
 *
 * The client cannot tell which item does this (the realm marks it no
 * differently from the other 454 items that cast a spell), so the player names
 * it and this only decides *when*.
 */
describe("a cash run's coins", () => {
  const noticed = (...items: string[]): Block => block('room-items', { items: items.join(', ') });
  const heavy = (): CharacterState => {
    const base = state();
    return { ...base, inventory: { ...base.inventory, encumbranceWord: 'Heavy' } };
  };

  it('takes the coins the run asked for, to its grade, over the file, then the file again', () => {
    const auto = make(loot({ coins: false, coinKinds: [] }));
    auto.collectCoins(['platinum'], 'heavy');
    auto.onBlock(noticed('15 copper farthings', '1 platinum piece'), state());
    drain();
    expect(sent).toEqual(['get platinum']);
    auto.onBlock(block('room-name'), state());
    auto.onBlock(noticed('2 platinum pieces'), heavy());
    drain();
    expect(sent).toEqual(['get platinum']);
    auto.collectCoinsAsConfigured();
    auto.onBlock(block('room-name'), state());
    auto.onBlock(noticed('2 platinum pieces'), state());
    drain();
    expect(sent).toEqual(['get platinum']);
  });

  it('does not shed a coin the run collects', () => {
    const auto = make(loot({ coins: true, coinKinds: ['gold'], discardKinds: ['copper'] }));
    auto.collectCoins(['copper'], 'heavy');
    const base = state();
    auto.onCharacter({
      ...base,
      inventory: { ...base.inventory, coins: { ...base.inventory.coins, copper: 15 } }
    });
    drain();
    expect(sent).toEqual([]);
  });

  it('drops the coins asked, and leaves them on the floor in this room', () => {
    const auto = make(loot({ coins: true }));
    const base = state();
    const now = {
      ...base,
      inventory: { ...base.inventory, coins: { ...base.inventory.coins, gold: 50 } }
    };
    expect(auto.dropCoins(new Map([['gold', 50]]), now)).toEqual([]);
    drain();
    expect(sent).toEqual(['drop 50 gold crowns']);
    auto.onBlock(noticed('50 gold crowns'), state());
    drain();
    expect(sent).toEqual(['drop 50 gold crowns']);
  });
});

describe('converting cash with an item', () => {
  const carrying = (name: string, word: string | null): CharacterState => {
    const base = state();
    return {
      ...base,
      inventory: {
        ...base.inventory,
        encumbranceWord: word,
        items: [wireItem(name)]
      }
    };
  };

  it('uses it once the load is graded heavily enough', () => {
    const auto = make(loot({ convertWith: 'coin bag', convertAt: 'medium' }));
    auto.onBlock(block('status-line'), carrying('coin bag', 'Medium'));
    drain();
    expect(sent).toEqual(['use coin bag']);
  });

  it('leaves it alone below the grade, and with no grade read', () => {
    const auto = make(loot({ convertWith: 'coin bag', convertAt: 'heavy' }));
    auto.onBlock(block('status-line'), carrying('coin bag', 'Medium'));
    auto.onBlock(block('status-line'), carrying('coin bag', null));
    drain();
    expect(sent).toEqual([]);
  });

  /* Asking for something not in the pack is a command spent to be told so,
     out loud in the room. */
  it('never asks for an item the pack does not list', () => {
    const auto = make(loot({ convertWith: 'coin bag', convertAt: 'medium' }));
    auto.onBlock(block('status-line'), carrying('rusty sword', 'Medium'));
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing while no item is named', () => {
    const auto = make(loot({ convertAt: 'medium' }));
    auto.onBlock(block('status-line'), carrying('coin bag', 'Heavy'));
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * The other end of the same list: the coins the player asked to be rid of.
 *
 * The pair is exclusive by construction, so nothing here can be picked up and
 * dropped for ever; a coin on neither list is *kept*, which is the third answer
 * and the reason this is two lists rather than one switch.
 */
describe('putting cash back on the floor', () => {
  const carrying = (coins: Partial<Record<string, number | null>>, items: string[] = []) => {
    const base = state();
    return {
      ...base,
      inventory: {
        ...base.inventory,
        coins: { ...base.inventory.coins, ...coins },
        items: items.map((name) => ({ name, slot: null, equipped: false }))
      }
    } as CharacterState;
  };

  it('drops what it was told to, by the count the listing states', () => {
    const auto = make(loot({ coins: true, coinKinds: ['gold'], discardKinds: ['copper'] }));
    auto.onCharacter(carrying({ copper: 15, gold: 3 }));
    drain();
    expect(sent).toEqual(['drop 15 copper farthings']);
  });

  it('drops nothing when the list is empty, which is what ships', () => {
    const auto = make(loot({ coins: true }));
    auto.onCharacter(carrying({ copper: 15 }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Null is nobody has said. A fresh session has read no listing, and a `drop`
   * composed from a count nothing stated is a command spent to be refused.
   */
  it('drops nothing for a denomination no listing has stated', () => {
    const auto = make(loot({ discardKinds: ['copper'] }));
    auto.onCharacter(carrying({ copper: null }));
    drain();
    expect(sent).toEqual([]);
  });

  it('asks once, and again only when the listing says the figure moved', () => {
    const auto = make(loot({ discardKinds: ['copper'] }));
    auto.onCharacter(carrying({ copper: 15 }));
    drain();
    auto.onCharacter(carrying({ copper: 15 }));
    drain();
    expect(sent).toEqual(['drop 15 copper farthings']);

    auto.onCharacter(carrying({ copper: 4 }));
    drain();
    expect(sent).toEqual(['drop 15 copper farthings', 'drop 4 copper farthings']);
  });

  /*
   * `ItemContainer.GetItemStacks` is tried before the purse, so `drop 1 silver`
   * is a silver ring on GreaterMUD. The coin's whole name matches no item.
   */
  it('drops one coin by its whole name past an item sharing its word, on GreaterMUD', () => {
    const auto = make(loot({ discardKinds: ['silver'] }));
    auto.onCharacter(carrying({ silver: 1 }, ['silver signet ring']));
    drain();
    expect(sent).toEqual(['drop 1 silver nobles']);
    expect(notices).toEqual([]);
  });

  /*
   * Soul on MajorBBS, 2027-01-02: the client kept the coin for the ring's sake,
   * and `drop 1 silver` typed by hand printed `You dropped 1 silver noble.`
   */
  it('drops one coin by its one word on MajorMUD, where a count is only ever coins', () => {
    family = 'majormud';
    const auto = make(loot({ discardKinds: ['silver'] }));
    auto.onCharacter(carrying({ silver: 1 }, ['silver signet ring']));
    drain();
    expect(sent).toEqual(['drop 1 silver']);
    expect(notices).toEqual([]);
  });

  it('keeps the coin, said once, until the server is read, then drops it', () => {
    family = null;
    const auto = make(loot({ discardKinds: ['silver'] }));
    // Fewer rings than coins: GreaterMUD passes the ring over, so both servers drop the coins.
    auto.onCharacter(carrying({ silver: 5 }, ['silver signet ring']));
    drain();
    expect(sent.splice(0)).toEqual(['drop 5 silver']);

    const pack = carrying({ silver: 1 }, ['silver signet ring']);
    auto.onCharacter(pack);
    auto.onCharacter(pack);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('silver signet ring');

    family = 'greatermud';
    auto.onCharacter(pack);
    drain();
    expect(sent).toEqual(['drop 1 silver nobles']);
  });

  // A command spent mid-round is one the fight paid for; and whether an
  // inventory command breaks a rest is unmeasured, as it is for `get`.
  it('drops nothing in a fight or while sitting down', () => {
    const auto = make(loot({ discardKinds: ['copper'] }));
    auto.onCharacter({ ...carrying({ copper: 15 }), inCombat: true });
    drain();
    expect(sent).toEqual([]);
    auto.onCharacter({
      ...carrying({ copper: 15 }),
      vitals: { ...EMPTY_CHARACTER.vitals, resting: true }
    });
    drain();
    expect(sent).toEqual([]);
    // The positive control: the same purse, standing up and out of the fight.
    auto.onCharacter(carrying({ copper: 15 }));
    drain();
    expect(sent).toEqual(['drop 15 copper farthings']);
  });
});

/*
 * A monster's items reach the floor in silence — `Mob.Death` tells the cash to
 * whoever targeted it and `DropAllItems` adds the rest with no word — so the
 * room is read again after a kill, and only while the loot has an item to look
 * for (todo 814).
 */
describe('reading the floor after a kill', () => {
  const kill = (): Block => block('user-gain-experience', { exp: '775' });
  /** A block as the session hands it on: the modules first, then the tracker. */
  const hear = (auto: AutoLoot, heard: Block): void => {
    auto.onBlock(heard, state());
    tracker.apply(heard);
  };

  it('asks for the room once something it was paid for died', () => {
    const auto = make(loot({ items: ['rusty key'] }));
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual(['']);
    expect(auto.floorInFlight).toBe(true);
  });

  // Coins say so as they land; with nothing but coins on the list, a kill is not asked about.
  it('spends nothing where the loot takes only what announces itself', () => {
    const auto = make(loot({ coins: true, upgrades: false }));
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual([]);
    expect(auto.floorInFlight).toBe(false);
    // The positive control: an errand wanting something turns the same kill into a read.
    auto.alsoTake('black star key');
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual(['']);
  });

  it('asks nothing with automation off', () => {
    const auto = make(loot({ items: ['rusty key'] }), false);
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual([]);
    expect(auto.floorInFlight).toBe(false);
  });

  it('asks for a supply only while the pack is under its ceiling', () => {
    const torches = (count: number): CharacterState => {
      const base = state();
      return {
        ...base,
        inventory: {
          ...base.inventory,
          items: Array.from({ length: count }, () => wireItem('torch'))
        }
      };
    };
    const auto = make(loot({ upgrades: false }), true, {
      ...DEFAULT_SUPPLIES,
      enabled: true,
      items: [{ name: 'torch', min: 2, max: 4, shop: '', at: null, buy: true, doneOnFound: false }]
    });
    auto.onBlock(kill(), torches(4));
    drain();
    expect(sent).toEqual([]);
    auto.onBlock(kill(), torches(3));
    drain();
    expect(sent).toEqual(['']);
  });

  it('is in flight until the reprint it asked for has been read, then takes what it lists', () => {
    const auto = make(loot({ items: ['rusty key'] }));
    auto.onBlock(kill(), state());
    drain();
    hear(auto, block('room-name', { name: 'Dark Cave, Tunnel' }));
    hear(auto, block('room-items', { items: 'rusty key, 12 silver nobles' }));
    expect(auto.floorInFlight).toBe(true);
    hear(auto, block('room-exits', { exits: 'west' }));
    expect(auto.floorInFlight).toBe(false);
    drain();
    expect(sent).toEqual(['', 'get rusty key']);
  });

  // Never a wait on the walk that nothing ends: the window lapses by itself.
  it('lets go of the wait once the read is no longer worth having', () => {
    const auto = make(loot({ items: ['rusty key'] }));
    auto.onBlock(kill(), state());
    drain();
    expect(auto.floorInFlight).toBe(true);
    vi.advanceTimersByTime(tuning().loot.expiresMs);
    expect(auto.floorInFlight).toBe(false);
  });

  // A dark room answers with no exits; the next kill's read is not owed the last one's.
  it('carries nothing owed past a read whose room never came', () => {
    const auto = make(loot({ items: ['rusty key'] }));
    auto.onBlock(kill(), state());
    drain();
    vi.advanceTimersByTime(tuning().loot.expiresMs);
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual(['', '']);
    expect(auto.floorInFlight).toBe(true);
    // The first read's claim is written off on its own clock (`Claims.settle`), so
    // the next room is the second read's.
    vi.advanceTimersByTime(tuning().parse.staleMoveMs - tuning().loot.expiresMs);
    expect(tracker.expireStaleClaims(Date.now())).toHaveLength(1);
    expect(auto.floorInFlight).toBe(true);
    hear(auto, block('room-exits', { exits: 'west' }));
    expect(auto.floorInFlight).toBe(false);
  });

  /*
   * Todo 765: the walk wakes on the read closing now, and a step (movement
   * band) outranks a queued `get` (probe band), so a take the reprint produced
   * that is still waiting for credit keeps the read in flight, or the step
   * would put it in the next room.
   */
  it('stays in flight while a take its reprint produced is still queued', () => {
    queue.dispose();
    queue = queueOf({ ...automation, pacing: { ...automation.pacing, window: 1 } });
    const auto = make(loot({ items: ['rusty key'] }));
    auto.onBlock(kill(), state());
    expect(sent).toEqual(['']);
    hear(auto, block('room-items', { items: 'rusty key' }));
    hear(auto, block('room-exits', { exits: 'west' }));
    // The read is answered; its take waits for the prompt's credit.
    expect(sent).toEqual(['']);
    expect(auto.floorInFlight).toBe(true);
    queue.notePrompt();
    expect(sent).toEqual(['', 'get rusty key']);
    expect(auto.floorInFlight).toBe(false);
  });

  /*
   * No kill at all: a search turned the spade up, and `ne` (movement) went
   * ahead of the queued `get spade` (probe), answered `You don't see spade
   * here.` in the next room (user's log, 2026-11-13).
   */
  it('holds the walk while a take off a search is still queued, until it goes or lapses', () => {
    queue.dispose();
    queue = queueOf({ ...automation, pacing: { ...automation.pacing, window: 1 } });
    const auto = make(loot({ items: ['spade', 'rusty key'] }));
    queue.enqueue({ command: 'search', priority: 'probe' });
    expect(sent).toEqual(['search']);
    auto.onBlock(block('room-hidden-items', { items: 'spade' }), state());
    expect(sent).toEqual(['search']);
    expect(auto.floorInFlight).toBe(true);
    queue.notePrompt();
    expect(sent).toEqual(['search', 'get spade']);
    expect(auto.floorInFlight).toBe(false);

    // A take that never gets its credit holds nothing past its expiry.
    auto.onBlock(block('room-hidden-items', { items: 'rusty key' }), state());
    expect(auto.floorInFlight).toBe(true);
    vi.advanceTimersByTime(tuning().loot.expiresMs);
    expect(auto.floorInFlight).toBe(false);
  });

  /*
   * Todo 765: under a timed spell the walk moves and does nothing else
   * (`parts/walking.md`, the corridor), and the loot's block path escaped the
   * stand-down its state path has: a read and a `get` behind a step that no
   * longer waits for them land in the next room.
   */
  it('asks nothing and takes nothing under a timed spell', () => {
    const auto = make(loot({ items: ['rusty key'] }));
    passage = true;
    auto.onBlock(kill(), state());
    auto.onBlock(block('room-items', { items: 'rusty key' }), state());
    drain();
    expect(sent).toEqual([]);
    expect(auto.floorInFlight).toBe(false);
    // The positive control: out of the passage, the same blocks read and take.
    passage = false;
    auto.onBlock(kill(), state());
    auto.onBlock(block('room-items', { items: 'rusty key' }), state());
    drain();
    expect(sent).toEqual(['', 'get rusty key']);
  });

  it('does not read a reprint it has not asked for yet as its answer', () => {
    // A window of one, already spent: the read waits in the queue.
    queue.dispose();
    queue = queueOf({ ...automation, pacing: { ...automation.pacing, window: 1 } });
    const auto = make(loot({ items: ['rusty key'] }));
    queue.enqueue({ command: 'l', priority: 'user' });
    auto.onBlock(kill(), state());
    expect(sent).toEqual(['l']);
    // The look's own room lands first: not the floor read's answer.
    hear(auto, block('room-exits', { exits: 'west' }));
    expect(auto.floorInFlight).toBe(true);
  });

  /*
   * Todo 767: sent, the read still closes on its own reprint — the room the
   * tracker says answered its bare Enter — and not on one already on the
   * wire. Auto-combat's refresh went out first and its room landed after the
   * read did; counted here, that room closed the read and the walk stepped
   * before the listing the read asked for had been read.
   */
  it('closes on its own reprint, not on a room asked for ahead of it', () => {
    const auto = make(loot({ items: ['rusty key'] }));
    queue.enqueue({ command: REREAD_ROOM, priority: 'probe', coalesceKey: 'combat:refresh' });
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual(['', '']);
    // The refresh's room: an answer, and not the read's.
    hear(auto, block('room-name', { name: 'Dark Cave' }));
    hear(auto, block('room-exits', { exits: 'west' }));
    expect(auto.floorInFlight).toBe(true);
    // The positive control: the read's own reprint closes it, and its listing is taken.
    hear(auto, block('room-name', { name: 'Dark Cave' }));
    hear(auto, block('room-items', { items: 'rusty key' }));
    hear(auto, block('room-exits', { exits: 'west' }));
    expect(auto.floorInFlight).toBe(false);
    drain();
    expect(sent).toEqual(['', '', 'get rusty key']);
  });

  // Outside the realm an Enter is answered by a menu, so a read sent there owes nothing.
  it('waits on nothing for a read whose Enter filed no claim', () => {
    tracker.reset();
    const auto = make(loot({ items: ['rusty key'] }));
    auto.onBlock(kill(), state());
    drain();
    expect(sent).toEqual(['']);
    expect(auto.floorInFlight).toBe(false);
  });
});

describe('gear better than what is worn (todo 77)', () => {
  const BETTER: FloorGear = {
    kind: 'better',
    slot: 'Feet',
    over: 'sandals',
    replaces: null,
    hands: null,
    trade: null
  };
  /** A loot whose weighing calls leather boots better and anything else nothing. */
  const withGear = (config: LootConfig, verdict: FloorGear = BETTER): AutoLoot => {
    notices = [];
    return floored(
      (floor) =>
        new AutoLoot(config, NO_SUPPLIES, true, queue, {
          notice: (m) => notices.push(m),
          onTheGround: () => false,
          moveOnly: () => false,
          looking: () => tracker.nextRoom?.kind === 'peek',
          floor,
          // Leather boots weigh 60, for Max Item Weight.
          realmItem: (name) => ({ ...wireItem(name), encumbrance: 60 }),
          floorGear: (item) => (item.name === 'leather boots' ? verdict : null)
        })
    );
  };
  const carrying = (equipped: boolean, over: Partial<CharacterState> = {}): CharacterState => {
    const base = state();
    return {
      ...base,
      ...over,
      inventory: {
        ...base.inventory,
        items: [
          wireItem('sandals', { equipped: true, slot: 'Feet' }),
          wireItem('leather boots', { equipped })
        ]
      }
    };
  };

  it('takes it with why on the loot line, and puts it on once the pack holds it', () => {
    const auto = withGear(loot({ upgrades: true }));
    auto.onBlock(block('room-items', { items: 'leather boots, rusty key' }), state());
    drain();
    expect(sent).toEqual(['get leather boots']);
    auto.onCharacter(carrying(false));
    drain();
    expect(sent).toEqual(['get leather boots', 'wear leather boots']);
    // Once: the next state asks nothing more.
    auto.onCharacter(carrying(false));
    drain();
    expect(sent).toHaveLength(2);
  });

  it('waits out a fight before putting it on', () => {
    const auto = withGear(loot({ upgrades: true }));
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    auto.onCharacter(carrying(false, { inCombat: true }));
    drain();
    expect(sent).toEqual(['get leather boots']);
    // The positive control: the fight over, it goes on.
    auto.onCharacter(carrying(false));
    drain();
    expect(sent).toEqual(['get leather boots', 'wear leather boots']);
  });

  it('takes nothing with the setting off', () => {
    const auto = withGear(loot({ upgrades: false }));
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    drain();
    expect(sent).toEqual([]);
  });

  it('says a refusal once and takes nothing', () => {
    const auto = withGear(loot({ upgrades: true }), {
      kind: 'refused',
      slot: 'Feet',
      why: 'heavy',
      worn: null
    });
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    auto.onBlock(block('room-name', { name: 'Dark Cave' }), state());
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it('says Max Item Weight refused it, and puts on nothing typed after', () => {
    const auto = withGear(loot({ upgrades: true, maxEncumbrance: 50 }));
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toHaveLength(1);
    // The player's own `get` lands it in the pack: nothing was owed a wear.
    auto.onCharacter(carrying(false));
    drain();
    expect(sent).toEqual([]);
  });

  it('owes no read after a kill where nothing can weigh gear', () => {
    notices = [];
    const auto = make(loot());
    auto.onBlock(block('user-gain-experience', { exp: '775' }), state());
    drain();
    expect(sent).toEqual([]);
  });

  it('reads the floor after a kill while it is on', () => {
    const auto = withGear(loot({ upgrades: true }));
    auto.onBlock(block('user-gain-experience', { exp: '775' }), state());
    drain();
    expect(sent).toEqual(['']);
  });

  it('says on the loot line what the swap gains and gives up (todo 117)', () => {
    const trade = {
      gained: [{ ability: 2, by: 75 }],
      lost: [{ ability: 24, by: -5 }]
    };
    const offer = vi.spyOn(queue, 'offer');
    const auto = withGear(loot({ upgrades: true }), { ...BETTER, trade });
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    expect(offer.mock.calls.map(([intent]) => intent.reason)).toContain(
      t('automation.loot.reasonGearTrade', {
        item: 'leather boots',
        worn: 'sandals',
        slot: 'Feet',
        gained: tradeWords(trade.gained),
        lost: tradeWords(trade.lost)
      })
    );
  });

  it('says once that an unread class swaps no armour', () => {
    const auto = withGear(loot({ upgrades: true }), {
      kind: 'refused',
      slot: 'Feet',
      why: 'classUnread',
      worn: 'sandals'
    });
    auto.onBlock(block('room-items', { items: 'leather boots' }), state());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.loot.gearClassUnread', { item: 'leather boots', slot: 'Feet', worn: 'sandals' })
    ]);
  });
});
