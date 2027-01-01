import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecoveredLoot, type Fallen } from '../RecoveredLoot';
import { t } from '../../app/i18n';
import { CommandQueue } from '../../automation/CommandQueue';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { coinReader, type CoinNames } from '../../../shared/coins';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { withDeath, withReach } from '../../../shared/deathPile';
import { wireItem } from '../../../shared/entities';
import type { RealmFamily } from '../../../shared/realm';

let seq = 0;
function block(type: BlockType, groups: Record<string, string> = {}): Block {
  seq += 1;
  return {
    seq,
    at: 0,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

describe('what recover takes out of another player’s corpse', () => {
  let state: CharacterState;
  let notices: string[];
  let sent: string[];
  let connected: boolean;
  let queue: CommandQueue;
  let loot: RecoveredLoot;
  let fallen: Fallen[];

  const lootFor = (coins: CoinNames, family: RealmFamily = 'greatermud'): RecoveredLoot =>
    new RecoveredLoot(
      queue,
      {
        tracker: {
          get current() {
            return state;
          },
          amendLeftBehind: (change) => {
            state = { ...state, ...change(state) };
            return true;
          }
        },
        vocabulary: { coins: coinReader(coins), family },
        publish: () => {},
        fallen: () => fallen
      },
      (message) => notices.push(message)
    );

  /** Festus's wire, 2026-11-19, cut to five of its lines. */
  const recover = (player: string): void => {
    loot.onBlock(block('user-picks-through-corpse', { player }));
    loot.onBlock(block('user-gets-coins', { count: '4', coin: 'silver nobles' }));
    loot.onBlock(block('user-gets-coins', { count: '51', coin: 'gold crowns' }));
    loot.onBlock(block('player-gets', { item: 'moonstone ring' }));
    loot.onBlock(block('player-gets', { item: 'silver ring' }));
    loot.onBlock(block('player-gets', { item: 'silver ring' }));
    loot.onBlock(block('user-recovers-corpse', { player }));
  };
  /** The server's prompt after one command's answer: the next command goes. */
  const prompts = (count = 1): void => {
    for (let i = 0; i < count; i += 1) {
      vi.advanceTimersByTime(50);
      queue.notePrompt();
      loot.onBlock(block('status-line'));
    }
    vi.advanceTimersByTime(50);
  };
  const give = (player: string): void => loot.answer({ kind: 'give', player });
  const listed = (): string[] => {
    notices = [];
    loot.answer({ kind: 'list' });
    return notices;
  };
  const carrying = (things: string, player = 'Cretin'): string =>
    t('session.return.carrying', { player, things });
  const everything = '51 gold crowns, 4 silver nobles, moonstone ring, 2 silver ring';

  beforeEach(() => {
    vi.useFakeTimers();
    state = { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game', name: 'Festus' };
    notices = [];
    sent = [];
    connected = true;
    fallen = [];
    queue = new CommandQueue(
      { ...DEFAULT_CONFIG.automation, pacing: { window: 1, minGapMs: 10, ackTimeoutMs: 30_000 } },
      { send: (command) => sent.push(command), connected: () => connected }
    );
    loot = lootFor({});
  });

  afterEach(() => {
    queue.dispose();
    vi.useRealTimers();
  });

  it('is given back by return a prompt at a time, coins by their whole name', () => {
    recover('Cretin');
    expect(notices).toEqual([t('session.return.filed', { player: 'Cretin', word: 'cretin' })]);
    give('cretin');
    expect(sent).toEqual(['give 51 gold crowns to Cretin']);
    prompts(3);
    expect(sent).toEqual([
      'give 51 gold crowns to Cretin',
      'give 4 silver nobles to Cretin',
      'give moonstone ring to Cretin',
      'give 2 silver ring to Cretin'
    ]);
  });

  it('is given back on MajorMUD with coins by their one word and items one at a time', () => {
    loot = lootFor({}, 'majormud');
    recover('Cretin');
    give('cretin');
    prompts(4);
    expect(sent).toEqual([
      'give 51 gold to Cretin',
      'give 4 silver to Cretin',
      'give moonstone ring to Cretin',
      'give silver ring to Cretin',
      'give silver ring to Cretin'
    ]);
  });

  it('gives each thing once when return is typed twice', () => {
    recover('Cretin');
    give('cretin');
    give('cretin');
    prompts(6);
    // The gold was on the wire at the second return, and the rest was queued once over.
    expect(sent).toEqual([
      'give 51 gold crowns to Cretin',
      'give 4 silver nobles to Cretin',
      'give moonstone ring to Cretin',
      'give 2 silver ring to Cretin'
    ]);
  });

  it('is listed by return alone, and forgotten as the server says each was given', () => {
    recover('Cretin');
    loot.onBlock(block('user-gives', { count: '51', coin: 'gold crowns', target: 'Cretin' }));
    loot.onBlock(block('user-gives', { item: 'moonstone ring', target: 'Cretin' }));
    loot.onBlock(block('user-gives', { count: '2', item: 'silver ring', target: 'Cretin' }));
    expect(listed()).toEqual([carrying('4 silver nobles')]);
    loot.onBlock(block('user-gives', { count: '4', coin: 'silver nobles', target: 'Cretin' }));
    expect(notices).toContain(t('session.return.returned', { player: 'Cretin', to: 'Cretin' }));
    notices = [];
    give('cretin');
    expect(notices).toEqual([t('session.return.nobody', { player: 'cretin' })]);
    expect(sent).toEqual([]);
  });

  it('keeps what the server did not hand over, and forgets a give it says cannot be made', () => {
    recover('Cretin');
    give('cre');
    // The gold is sent and nothing answers it but the prompt.
    prompts();
    loot.onBlock(block('user-gives-nothing', { what: '4 silver nobles' }));
    expect(notices).toContain(
      t('session.return.refused', { player: 'Cretin', things: '4 silver nobles' })
    );
    prompts(2);
    loot.onBlock(block('user-gives-nothing', { what: '2 silver ring' }));
    prompts();
    expect(sent).toHaveLength(4);
    expect(listed()).toEqual([carrying('51 gold crowns, moonstone ring')]);
  });

  it('forgets nothing on a refusal that comes after the give’s own prompt', () => {
    recover('Cretin');
    give('cretin');
    prompts(4);
    // Positive control: all four went, and the test above forgets on the same line in time.
    expect(sent).toHaveLength(4);
    loot.onBlock(block('user-gives-nothing', { what: '4 silver nobles' }));
    loot.onBlock(block('user-gives-nothing', { what: '2 silver ring' }));
    expect(listed()).toEqual([carrying(everything)]);
  });

  it('forgets nothing on a refusal of a give typed by hand', () => {
    recover('Cretin');
    recover('Crank');
    loot.onBlock(block('user-gives-nothing', { what: '2 silver ring' }));
    loot.onBlock(block('user-gives-nothing', { what: '4 silver nobles' }));
    expect(listed()).toEqual([carrying(everything), carrying(everything, 'Crank')]);
  });

  it('does not send a give for what a listed pack no longer holds, and says so', () => {
    recover('Cretin');
    state = {
      ...state,
      inventory: {
        ...state.inventory,
        listedAt: 1,
        coins: { ...state.inventory.coins, gold: 51, silver: 0 },
        items: [wireItem('moonstone ring'), wireItem('silver ring')]
      }
    };
    notices = [];
    give('cretin');
    prompts(2);
    expect(sent).toEqual([
      'give 51 gold crowns to Cretin',
      'give moonstone ring to Cretin',
      'give silver ring to Cretin'
    ]);
    expect(notices).toEqual([
      t('session.return.gone', { player: 'Cretin', things: '4 silver nobles, silver ring' })
    ]);
  });

  it('files nothing from the character’s own corpse, an unread name’s, or a get', () => {
    recover('Festus');
    state = { ...state, name: null };
    recover('Cretin');
    loot.onBlock(block('player-gets', { item: 'torch' }));
    expect(listed()).toEqual([t('session.return.none')]);
    // Positive control: with the name read, another player's corpse is filed by the same lines.
    state = { ...state, name: 'Festus' };
    recover('Cretin');
    expect(notices).toContain(t('session.return.filed', { player: 'Cretin', word: 'cretin' }));
  });

  it('names the players a short name could be, and sends nothing', () => {
    recover('Cretin');
    recover('Crank');
    notices = [];
    give('cr');
    expect(notices).toEqual([
      t('session.return.several', { name: 'cr', players: 'Cretin, Crank' })
    ]);
    expect(sent).toEqual([]);
  });

  it('keeps the files through a reconnect, and closes a recover it cut off', () => {
    recover('Cretin');
    loot.onBlock(block('user-picks-through-corpse', { player: 'Crank' }));
    loot.reset();
    loot.onBlock(block('player-gets', { item: 'torch' }));
    expect(listed()).toEqual([carrying(everything)]);
  });

  it('says so and keeps the files where the queue takes nothing', () => {
    recover('Cretin');
    connected = false;
    notices = [];
    give('cretin');
    expect(notices).toEqual([
      t('session.macro.restRefused', { command: 'give 51 gold crowns to Cretin' })
    ]);
    expect(sent).toEqual([]);
    expect(listed()).toEqual([carrying(everything)]);
  });

  it('sends a realm’s own coin name, and reads its refusal spelled the stock way', () => {
    loot = lootFor({ runic: 'dime bag' });
    loot.onBlock(block('user-picks-through-corpse', { player: 'Cretin' }));
    loot.onBlock(block('user-gets-coins', { count: '2', coin: 'runic coins' }));
    loot.onBlock(block('user-recovers-corpse', { player: 'Cretin' }));
    give('cretin');
    expect(sent).toEqual(['give 2 dime bags to Cretin']);
    loot.onBlock(block('user-gives-nothing', { what: '2 runic coins' }));
    expect(listed()).toEqual([t('session.return.none')]);
  });

  /* Soul picking up Rayzor's pile on MajorBBS, 2026-12-31, cut to a few of its lines. */
  describe('and off another player’s death pile', () => {
    const BRIDGE = { map: 15, number: 1034, name: 'Lava Cavern, Obsidian Cliffs' };
    const NEXT = { map: 15, number: 1035, name: 'Lava Cavern, Obsidian Cliffs' };
    const NAMES = ['fine platinum chain', 'silver ring', 'thunderstaff', 'glass key'];
    const died = (): Fallen[] => {
      const coins = { runic: 3, platinum: 42, gold: 0, silver: 0, copper: 0 };
      const piles = withDeath([], BRIDGE, { names: NAMES, coins }, 100);
      return [{ player: 'Rayzor', piles: withReach(piles, 100, ['15/1034', '15/1035']) }];
    };
    const standing = (room: typeof BRIDGE, floor: string[], platinum = 0): void => {
      const cash = {
        runic: 0,
        platinum,
        gold: 0,
        silver: 0,
        copper: 0,
        totalCopper: platinum * 10_000
      };
      const items = floor.map((name) => wireItem(name));
      state = { ...state, room: { ...state.room, ...room, items, cash } };
    };
    /** `You took` the item, which leaves the floor for the pack. */
    const took = (item: string): void => {
      loot.onBlock(block('player-gets', { item }));
      const { room, inventory } = state;
      state = {
        ...state,
        room: { ...room, items: room.items.filter((each) => each.name !== item) },
        inventory: { ...inventory, items: [...inventory.items, wireItem(item)] }
      };
    };

    beforeEach(() => {
      loot = lootFor({}, 'majormud');
      fallen = died();
      const coins = { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 };
      state = { ...state, name: 'Soul', inventory: { ...state.inventory, coins, listedAt: 1 } };
    });

    it('takes what the saved list names, items before coins, and one return gives back every room of it', () => {
      standing(BRIDGE, ['log raft', 'fine platinum chain', 'silver ring'], 42);
      expect(loot.takePile()).toEqual([
        'get fine platinum chain',
        'get silver ring',
        'get platinum'
      ]);
      took('fine platinum chain');
      took('silver ring');
      loot.onBlock(block('user-gets-coins', { count: '42', coin: 'platinum pieces' }));
      const { inventory } = state;
      const coins = { ...inventory.coins, platinum: 42 };
      state = { ...state, inventory: { ...inventory, coins } };
      loot.onBlock(block('status-line'));
      expect(notices).toContain(
        t('session.deathPile.gotSome', {
          player: 'Rayzor',
          got: 2,
          had: 4,
          things: 'thunderstaff, glass key, 3 runic coins'
        })
      );

      standing(NEXT, ['thunderstaff']);
      // By hand: a listed pile's item is filed however it was asked for.
      took('thunderstaff');
      loot.answer({ kind: 'pile', player: 'rayzor' });
      prompts(5);
      expect(sent).toEqual([
        'give 42 platinum to Rayzor',
        'give fine platinum chain to Rayzor',
        'give silver ring to Rayzor',
        'give thunderstaff to Rayzor'
      ]);
      loot.onBlock(block('user-gives', { target: 'Rayzor', count: '42', coin: 'platinum' }));
      for (const item of ['fine platinum chain', 'silver ring'])
        loot.onBlock(block('user-gives', { target: 'Rayzor', item }));
      expect(state.heldLoot).toHaveLength(1);
      loot.onBlock(block('user-gives', { target: 'Rayzor', item: 'thunderstaff' }));
      expect(state.heldLoot).toEqual([]);
    });

    it('files no more coins than the pile lost, and leaves the character its own', () => {
      standing(BRIDGE, [], 100);
      expect(loot.takePile()).toEqual(['get 42 platinum']);
      // Taken by hand, the whole pile: 58 of it is Soul's.
      loot.onBlock(block('user-gets-coins', { count: '100', coin: 'platinum pieces' }));
      const coins = { ...state.inventory.coins, platinum: 100 };
      state = { ...state, inventory: { ...state.inventory, coins } };
      loot.answer({ kind: 'give', player: 'rayzor' });
      expect(sent).toEqual(['give 42 platinum to Rayzor']);
    });

    it('counts an item dropped and taken again once, a copy at a time', () => {
      const { coins } = state.inventory;
      const names = ['silver ring', 'silver ring'];
      fallen = [{ player: 'Rayzor', piles: withDeath([], BRIDGE, { names, coins }, 100) }];
      standing(BRIDGE, []);
      took('silver ring');
      took('silver ring');
      state = { ...state, inventory: { ...state.inventory, items: [] } };
      took('silver ring');
      took('silver ring');
      expect(state.heldLoot[0]!.items).toMatchObject([{ had: 2, got: 2, held: 2 }]);
    });

    it('takes the same item again from a second death while the first is still carried', () => {
      standing(BRIDGE, ['silver ring']);
      took('silver ring');
      const [{ player, piles }] = fallen as [Fallen];
      const tunnel = { map: 15, number: 1050, name: 'Crimson Tunnel' };
      const { coins } = state.inventory;
      fallen = [
        { player, piles: withDeath(piles, tunnel, { names: ['silver ring'], coins }, 200) }
      ];
      standing(tunnel, ['silver ring']);
      expect(loot.takePile()).toEqual(['get silver ring']);
      took('silver ring');
      expect(state.heldLoot[0]!.items.find(({ name }) => name === 'silver ring')?.held).toBe(2);
    });

    it('counts a floor nobody lists once, however often the command is typed there', () => {
      fallen = [];
      standing(BRIDGE, ['thunderstaff', 'silver ring']);
      loot.takePile();
      took('thunderstaff');
      loot.reset();
      loot.takePile();
      took('silver ring');
      expect(state.heldLoot[0]!.items.map(({ had, got }) => [had, got])).toEqual([
        [1, 1],
        [1, 1]
      ]);
    });

    it('asks for nothing twice that is carried for them already', () => {
      standing(BRIDGE, ['silver ring']);
      took('silver ring');
      standing(BRIDGE, ['silver ring', 'thunderstaff']);
      expect(loot.takePile()).toEqual(['get thunderstaff']);
    });

    it('takes the whole floor where no list names it, and returns it to whoever is named', () => {
      fallen = [];
      standing(BRIDGE, ['thunderstaff', 'silver ring']);
      expect(loot.takePile()).toEqual(['get thunderstaff', 'get silver ring']);
      took('thunderstaff');
      loot.onBlock(block('player-gets', { item: 'log raft' }));
      loot.answer({ kind: 'pile', player: 'yang' });
      expect(sent).toEqual(['give thunderstaff to yang']);
      loot.onBlock(block('user-gives', { target: 'Yang', item: 'thunderstaff' }));
      expect(state.heldLoot).toEqual([]);
    });
  });
});
