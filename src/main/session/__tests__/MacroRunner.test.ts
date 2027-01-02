import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../../automation/CommandQueue';
import { MacroRunner, type MacroRunnerParts } from '../MacroRunner';
import type { AliasFile } from '../aliasAnswers';
import { aliasRefusalText } from '../../../shared/aliases';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { coinReader, currencyOf } from '../../../shared/coins';
import { wireItem } from '../../../shared/entities';
import type { KeyBindings } from '../../../shared/keys';
import type { RoomMatch } from '../../../shared/loops';
import type { ReturnCommand } from '../../../shared/returnCommand';
import type { RealmFamily } from '../../../shared/realm';
import type { RoomReference } from '../../../shared/world';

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

describe('a macro', () => {
  let sent: string[];
  let typed: string[];
  let notices: string[];
  let queue: CommandQueue;
  let state: CharacterState;
  let mob: string | null;
  let maxGets = DEFAULT_CONFIG.automation.remotes.maxGets;
  let enabled: boolean;
  let autoSneak: boolean;
  let keys: KeyBindings;
  let aliases: Record<string, string>;
  let pending: boolean;
  let blocked: boolean;
  let givenUp: boolean;
  let match: RoomMatch;
  let walks: RoomReference[];
  let walkAnswer: { stepCount: number; room: string } | string;
  let owed: boolean;
  let onWalk: () => void;
  let file: AliasFile | null;
  let writes: Array<[string, string | null]>;
  let runner: MacroRunner;
  let returns: ReturnCommand[];
  /** The move into a room that wants its ward used first (`RoomAhead`), or null. */
  let wardedMove: string | null;
  let family: RealmFamily | null;

  const parts = (): MacroRunnerParts => ({
    // The session's door: a line the runner wants at Enter is run, any other is on the wire.
    send: (data) => {
      const line = data.trim();
      if (runner.wants(line)) runner.run(line);
      else typed.push(line);
    },
    queue,
    connected: () => true,
    notice: (message) => notices.push(message),
    published: () => undefined,
    realm: {
      get family() {
        return family;
      },
      coins: coinReader({})
    },
    takePile: () => [],
    state: () => state,
    mob: () => mob,
    automation: () => ({
      aliases,
      remotes: { maxGets },
      enabled,
      movement: { sneak: autoSneak }
    }),
    keys: () => keys,
    aliasFile: () => file,
    giveBack: (command) => void returns.push(command),
    movesPending: () => pending,
    sneakBlocked: () => blocked,
    sneakGivenUp: () => givenUp,
    roomNamed: () => match,
    walkTo: (at) => {
      walks.push(at);
      onWalk();
      return walkAnswer;
    },
    routeOwed: () => owed,
    ahead: {
      lineOwes: (line) => line === wardedMove,
      beforeLine: (line) => {
        if (line !== wardedMove) return;
        queue.enqueue({ command: 'use waterskin', priority: 'user', coalesceKey: 'ward:711' });
        // A ward asked for is not owed again inside its retry floor (`Wards.choose`).
        wardedMove = null;
      }
    }
  });

  /** Each prompt credits one command and lets the next go. */
  const prompts = (count: number): void => {
    for (let i = 0; i < count; i += 1) {
      vi.advanceTimersByTime(50);
      queue.notePrompt();
    }
    vi.advanceTimersByTime(50);
  };

  const at = (map: number, room: number): CharacterState => ({
    ...state,
    room: { ...state.room, map, number: room }
  });

  beforeEach(() => {
    maxGets = DEFAULT_CONFIG.automation.remotes.maxGets;
    enabled = true;
    autoSneak = false;
    vi.useFakeTimers();
    sent = [];
    typed = [];
    notices = [];
    returns = [];
    wardedMove = null;
    family = null;
    mob = null;
    keys = {};
    aliases = {};
    pending = false;
    blocked = false;
    givenUp = false;
    match = { kind: 'one', at: { map: 1, room: 297 } };
    walks = [];
    walkAnswer = { stepCount: 4, room: 'Town Square' };
    owed = false;
    onWalk = () => undefined;
    writes = [];
    file = {
      own: () => [{ name: 'dg', text: 'dig grave' }],
      write: (word, line) => {
        writes.push([word, line]);
        return null;
      }
    };
    state = { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game' };
    queue = new CommandQueue(
      { ...DEFAULT_CONFIG.automation, pacing: { window: 1, minGapMs: 10, ackTimeoutMs: 30_000 } },
      {
        // As the session sends a typed line at its turn (`SessionManager`'s queue).
        send: (command) => runner.turnCame(command, () => sent.push(command)),
        connected: () => true
      }
    );
    runner = new MacroRunner(parts());
  });

  afterEach(() => {
    queue.dispose();
    vi.useRealTimers();
  });

  // The player's own move into a room whose spell a carried item stops (2026-12-01).
  describe('a move into a room that wants something first', () => {
    it('queues the move behind what the room wants', () => {
      wardedMove = 'jump down';
      runner.run('jump down');
      expect(typed).toEqual([]);
      expect(sent).toEqual(['use waterskin']);
      prompts(1);
      expect(sent).toEqual(['use waterskin', 'jump down']);
    });

    it('readies for the first command of a line of several', () => {
      wardedMove = 'e';
      runner.run('e;get all');
      prompts(1);
      expect(sent).toEqual(['use waterskin', 'e']);
    });

    it('sends any other move as typed', () => {
      wardedMove = 'jump down';
      runner.run('e');
      expect(typed).toEqual(['e']);
      expect(sent).toEqual([]);
    });

    it('sends the move as typed over a waiting macro, said once', () => {
      wardedMove = 'e';
      runner.run('{goto 1/297};l');
      expect(runner.wants('e')).toBe(true);
      runner.run('e');
      expect(typed).toEqual(['e']);
      expect(notices).toEqual([t('session.macro.nothingAhead')]);
    });

    it('sends a macro’s later move at its turn, said once, and takes nothing back', () => {
      wardedMove = 'e';
      runner.run('n;e');
      prompts(2);
      expect(sent).toEqual(['n', 'e']);
      expect(notices).toEqual([t('session.macro.nothingAhead')]);
      expect(queue.snapshot.depth).toBe(0);
    });
  });

  // Steps worked out at their turn (todo 83): a client command and `{mob}`.
  describe('step worked out at its turn', () => {
    it('gets what is on the floor of the room the step before walked into', () => {
      runner.run('sw;get all');
      expect(sent).toEqual(['sw']);
      state = { ...state, room: { ...state.room, items: [wireItem('torch'), wireItem('rope')] } };
      prompts(2);
      expect(sent).toEqual(['sw', 'get torch', 'get rope']);
    });

    // The Grand Library floor (the user, 2026-12-21): one `get` per copy, MajorMUD taking no count.
    it('gets every copy of a counted row', () => {
      const room = {
        ...state.room,
        items: [
          wireItem('etched adamant broadsword', { count: 2 }),
          wireItem('etched adamant greatsword')
        ]
      };
      state = { ...state, room };
      runner.run('get all');
      prompts(3);
      expect(sent).toEqual([
        'get etched adamant broadsword',
        'get etched adamant broadsword',
        'get etched adamant greatsword'
      ]);
    });

    it('sells every unworn copy of the item named, by the starts of its words', () => {
      const inventory = {
        ...state.inventory,
        listedAt: 1,
        items: [
          wireItem('etched adamant warhammer'),
          wireItem('etched adamant warhammer'),
          wireItem('etched adamant warhammer', { slot: 'Weapon Hand', equipped: true }),
          wireItem('torch')
        ]
      };
      state = { ...state, inventory };
      runner.run('sell all etch war');
      prompts(2);
      expect(sent).toEqual(['sell etched adamant warhammer', 'sell etched adamant warhammer']);
    });

    it('sells nothing where the words fit two items, and names both', () => {
      const inventory = {
        ...state.inventory,
        listedAt: 1,
        items: [wireItem('etched adamant warhammer'), wireItem('etched adamant broadsword')]
      };
      state = { ...state, inventory };
      // Positive control: the command after it goes out, so the sell step has had its turn.
      runner.run('sell all etched;l');
      prompts(1);
      expect(sent).toEqual(['l']);
      expect(notices).toContain(
        t('session.clientCommand.sellAllSeveral', {
          item: 'etched',
          names: 'etched adamant warhammer, etched adamant broadsword'
        })
      );
    });

    it('sells nothing from a pack nobody has listed', () => {
      runner.run('sell all torch;l');
      prompts(1);
      expect(sent).toEqual(['l']);
      expect(notices).toContain(t('session.clientCommand.sellAllUnlisted'));
    });

    it('gets no more than the remotes block allows, read at the step’s turn', () => {
      runner.run('sw;get all');
      maxGets = 1;
      state = { ...state, room: { ...state.room, items: [wireItem('torch'), wireItem('rope')] } };
      prompts(2);
      expect(sent).toEqual(['sw', 'get torch']);
      expect(notices).toContain(t('session.clientCommand.getAllCapped', { max: 1, total: 2 }));
    });

    it('names the monster auto-combat would open on, at its turn', () => {
      runner.run('sw;a {mob};grin');
      mob = 'giant rat';
      prompts(2);
      expect(sent).toEqual(['sw', 'a giant rat', 'grin']);
    });

    it('stops the line at a {mob} with nothing to attack, and says so', () => {
      runner.run('sw;a {mob};grin');
      prompts(3);
      // Positive control: the step before it went.
      expect(sent).toEqual(['sw']);
      expect(notices).toContain(t('session.macro.noMob', { command: 'a {mob}' }));
      expect(queue.snapshot.depth).toBe(0);
    });

    it('refuses a name it cannot fill inside a line, before anything goes', () => {
      runner.run('sw;a {who}');
      expect(sent).toEqual([]);
      expect(notices).toContain(t('session.macro.inside', { name: '{who}' }));
    });

    it('fills a guard field at its turn, and stops at one not read yet', () => {
      runner.run('get {hp} gold;grin');
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('session.macro.noValue', { command: 'get {hp} gold', name: '{hp}' })
      );
      state = { ...state, vitals: { ...state.vitals, hp: 42 } };
      runner.run('get {hp} gold');
      prompts(1);
      expect(sent).toEqual(['get 42 gold']);
    });

    it('fills the leader, the first thing on the floor and the last telepath (todo 134)', () => {
      state = {
        ...state,
        party: { ...state.party, following: 'Soul' },
        room: { ...state.room, items: [wireItem('torch')] }
      };
      runner.onBlock(block('conversation-telepath', { player: 'Festus', message: 'hi' }));
      // The receipt of one sent names the other end, and is not who telepathed.
      runner.onBlock(block('conversation-telepath', { player: 'Rayzor' }));
      runner.run('fol {leader};get {item};/{telepath} ok');
      prompts(3);
      expect(sent).toEqual(['fol Soul', 'get torch', '/Festus ok']);
    });

    it('stops at a value nobody has said, and says which', () => {
      runner.run('fol {leader};grin');
      prompts(2);
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('session.macro.noValue', { command: 'fol {leader}', name: '{leader}' })
      );
    });

    it('sends a marked line as typed, mark off and braces kept', () => {
      runner.run('\\a {mob}');
      expect(typed).toEqual(['a {mob}']);
    });
  });

  // MajorMUD answers `drop 2 golden vial` with `Syntax: DROP 2 {Currency}` (Soul, 2026-12-24).
  describe('a count before an item on MajorMUD', () => {
    beforeEach(() => {
      family = 'majormud';
    });

    it.each(['get', 'g', 'drop', 'sell', 'buy'])('sends %s once per item', (verb) => {
      expect(runner.wants(`${verb} 2 golden vial`)).toBe(true);
      runner.run(`${verb} 2 golden vial`);
      prompts(3);
      expect(sent).toEqual([`${verb} golden vial`, `${verb} golden vial`]);
      expect(typed).toEqual([]);
    });

    it('gives items one at a time, and coins as typed', () => {
      const items = [wireItem('platinum key', { count: 2 })];
      const inventory = { ...state.inventory, items, coins: currencyOf({ runic: 80 }) };
      state = { ...state, inventory };
      const asTyped = ['give 50 runic to yang', 'give 5 silver to yang', 'give 2 vial yang'];
      for (const line of asTyped) runner.run(line);
      expect(typed).toEqual(asTyped);
      runner.run('give 2 golden vial to yang');
      prompts(2);
      runner.run('give 2 plat to yang');
      prompts(2);
      expect(sent).toEqual([
        'give golden vial to yang',
        'give golden vial to yang',
        'give platinum key to yang',
        'give platinum key to yang'
      ]);
    });

    it.each(['greatermud', null] as const)('leaves the count to %s', (other) => {
      family = other;
      expect(runner.wants('g 2 raft')).toBe(false);
      runner.run('g 2 raft');
      expect(typed).toEqual(['g 2 raft']);
      expect(sent).toEqual([]);
    });

    it('leaves a coin its count, however the coin is shortened', () => {
      const cash = currencyOf({ platinum: 52, gold: 10 });
      const items = [wireItem('platinum key', { count: 2 })];
      state = { ...state, room: { ...state.room, items, cash } };
      for (const line of ['g 52 plat', 'get 3 gold crowns', 'drop 5 silver']) runner.run(line);
      expect(typed).toEqual(['g 52 plat', 'get 3 gold crowns', 'drop 5 silver']);
    });

    it('takes the item a coin’s word names where there is none of that coin', () => {
      const items = [wireItem('platinum key', { count: 2 })];
      state = { ...state, room: { ...state.room, items } };
      runner.run('g 2 plat');
      prompts(2);
      expect(sent).toEqual(['g platinum key', 'g platinum key']);
    });

    // Coins another player dropped are uncounted: `g 30 plat` is not thirty keys.
    it('leaves the count to the server where fewer of the item are here', () => {
      const items = [wireItem('platinum key')];
      state = { ...state, room: { ...state.room, items, cash: null } };
      runner.run('g 30 plat');
      expect(typed).toEqual(['g 30 plat']);
      expect(sent).toEqual([]);
    });

    it('leaves coins a search found their count', () => {
      const items = [wireItem('platinum key', { count: 2 })];
      const hiddenCash = currencyOf({ platinum: 2 });
      state = { ...state, room: { ...state.room, items, hiddenCash } };
      runner.run('g 2 plat');
      expect(typed).toEqual(['g 2 plat']);
    });

    it('keeps a line typed after it behind every one of its commands', () => {
      runner.run('drop 3 vial');
      expect(sent).toEqual(['drop vial']);
      expect(runner.wants('n')).toBe(true);
      expect(runner.wants('')).toBe(false);
      runner.run('n');
      runner.run('\\drop 2 vial');
      expect(typed).toEqual([]);
      prompts(5);
      expect(sent).toEqual(['drop vial', 'drop vial', 'drop vial', 'n', 'drop 2 vial']);
      // Once they have gone, a line goes straight out again.
      runner.run('e');
      expect(typed).toEqual(['e']);
    });

    it('holds a line of several counts to the most one line can come to', () => {
      const limit = tuning().session.macroCommands;
      runner.run(`sell ${limit - 1} torch;sell 2 vial`);
      prompts(limit + 2);
      expect(sent).toHaveLength(limit - 1);
      expect(sent).not.toContain('sell vial');
      expect(notices).toEqual([t('session.macro.tooMany', { limit })]);
    });

    it('works a macro’s count out at its turn, and keeps the lines after it behind', () => {
      runner.run('sw;g 2 {item};ne');
      state = { ...state, room: { ...state.room, items: [wireItem('raft')] } };
      prompts(4);
      expect(sent).toEqual(['sw', 'g raft', 'g raft', 'ne']);
    });

    it('sends a marked line as typed, alone and in a macro', () => {
      expect(runner.wants('\\drop 2 vial')).toBe(true);
      runner.run('\\drop 2 vial');
      expect(typed).toEqual(['drop 2 vial']);
      runner.run('n;\\drop 2 vial');
      prompts(2);
      expect(sent).toEqual(['n', 'drop 2 vial']);
    });

    it('sends none of a count past the most one line can come to, and says so', () => {
      const limit = tuning().session.macroCommands;
      runner.run(`sell ${limit + 1} torch`);
      // Positive control: the refusal is what the turn came to.
      expect(notices).toEqual([t('session.macro.tooMany', { limit })]);
      prompts(2);
      expect(sent).toEqual([]);
      runner.run(`sell ${limit} torch`);
      prompts(limit);
      expect(sent).toHaveLength(limit);
    });

    it('leaves a macro waiting on its walk alone', () => {
      runner.run('{goto 1/297};l');
      runner.run('drop 2 vial');
      prompts(2);
      expect(sent).toEqual(['drop vial', 'drop vial']);
      runner.onWalkEnded(true, null, at(1, 297));
      prompts(1);
      expect(sent).toEqual(['drop vial', 'drop vial', 'l']);
    });
  });

  describe('written one command a line', () => {
    it('keeps a line with a ; whole', () => {
      runner.run('gos gg ;)\nn');
      prompts(1);
      expect(sent).toEqual(['gos gg ;)', 'n']);
    });
  });

  it('runs a counted client command that many times', () => {
    state = { ...state, room: { ...state.room, items: [wireItem('torch')] } };
    runner.run('2get all');
    prompts(2);
    expect(sent).toEqual(['get torch', 'get torch']);
  });

  describe('calling another macro', () => {
    it('runs a key’s lines in place', () => {
      keys = { F2: 'n\ns' };
      runner.run('{f2}\nl');
      prompts(2);
      expect(sent).toEqual(['n', 's', 'l']);
    });

    it('runs an alias’s lines in place', () => {
      aliases = { doit: 'ne;recover corpse;sw' };
      runner.run('{doit}');
      prompts(2);
      expect(sent).toEqual(['ne', 'recover corpse', 'sw']);
    });

    it('refuses a macro that runs itself, before anything goes', () => {
      keys = { F1: '{f2}', F2: 'n\n{f1}' };
      runner.run('{f1}');
      expect(sent).toEqual([]);
      expect(notices).toContain(t('session.macro.loops', { chain: 'F1 → F2 → F1' }));
    });

    it('refuses a call to a macro the character does not have', () => {
      runner.run('n;{f9}');
      expect(sent).toEqual([]);
      expect(notices).toContain(t('session.macro.missing', { name: '{f9}' }));
    });
  });

  describe('{goto}', () => {
    it('queues the lines after it only once the walk arrives', () => {
      runner.run('{goto 1/297};l');
      // The trigger: the walk was asked for.
      expect(walks).toEqual([{ map: 1, room: 297 }]);
      prompts(2);
      expect(sent).toEqual([]);
      runner.onWalkEnded(true, null, at(1, 297));
      // Positive control: arrival lets the rest go.
      expect(sent).toEqual(['l']);
    });

    it('waits for a move still on its way before walking', () => {
      runner.run('n;{goto 1/297};l');
      expect(sent).toEqual(['n']);
      pending = true;
      prompts(1);
      expect(walks).toEqual([]);
      pending = false;
      runner.onBlock(block('room-name', { name: 'Town' }));
      expect(walks).toEqual([{ map: 1, room: 297 }]);
    });

    it('keeps waiting through a leg that ends short of the room', () => {
      runner.run('{goto 1/297};l');
      owed = true;
      runner.onWalkEnded(true, null, at(1, 5));
      prompts(1);
      expect(sent).toEqual([]);
      runner.onWalkEnded(true, null, at(1, 297));
      expect(sent).toEqual(['l']);
    });

    it('drops the rest when the walk ends anywhere else with nothing owed', () => {
      runner.run('{goto 1/297};l');
      expect(walks).toHaveLength(1);
      runner.onWalkEnded(true, null, at(1, 5));
      prompts(1);
      expect(sent).toEqual([]);
      expect(notices).toContain(t('session.macro.walkElsewhere', { room: 'Town Square' }));
    });

    it('starts a walk whose first step the queue takes from inside the turn', () => {
      // The walk's step is offered while the queue is resolving the marker.
      onWalk = () => {
        queue.enqueue({ command: 'e', priority: 'movement', coalesceKey: 'walk' });
      };
      runner.run('{goto 1/297};l');
      prompts(1);
      expect(sent).toEqual(['e']);
      runner.onWalkEnded(true, null, at(1, 297));
      prompts(1);
      expect(sent).toEqual(['e', 'l']);
    });

    it('drops the rest when the walk stops, and says why', () => {
      runner.run('{goto 1/297};l');
      expect(walks).toHaveLength(1);
      runner.onWalkEnded(false, 'the door is locked', at(1, 5));
      runner.onWalkEnded(true, null, at(1, 297));
      prompts(1);
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('session.macro.walkStopped', { room: 'Town Square', reason: 'the door is locked' })
      );
    });

    it('names every room a request matches rather than picking one', () => {
      match = {
        kind: 'several',
        rooms: [
          { map: 1, room: 2 },
          { map: 3, room: 4 }
        ]
      };
      runner.run('{goto Temple};l');
      prompts(1);
      expect(walks).toEqual([]);
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('session.macro.gotoSeveral', { request: 'Temple', addresses: '1/2, 3/4' })
      );
    });

    it('is refused written inside a line', () => {
      runner.run('say {goto 1/297}');
      expect(walks).toEqual([]);
      expect(notices).toContain(t('session.macro.inside', { name: '{goto 1/297}' }));
    });
  });

  describe('{sneak}', () => {
    it('sends nothing when already sneaking, and goes on', () => {
      state = { ...state, stealth: 'sneaking' };
      runner.run('{sneak};bs barry');
      prompts(1);
      expect(sent).toEqual(['bs barry']);
    });

    it('sends sn when seen, and goes on at the attempt', () => {
      state = { ...state, stealth: 'seen' };
      runner.run('{sneak};bs barry');
      expect(sent).toEqual(['sn']);
      prompts(1);
      expect(sent).toEqual(['sn']);
      runner.onBlock(block('user-sneak-initiate'));
      prompts(1);
      expect(sent).toEqual(['sn', 'bs barry']);
    });

    it('stops the macro when the sneak fails', () => {
      state = { ...state, stealth: 'seen' };
      runner.run('{sneak};bs barry');
      expect(sent).toEqual(['sn']);
      runner.onBlock(block('user-sneak-failed'));
      prompts(2);
      expect(sent).toEqual(['sn']);
      expect(notices).toContain(t('session.macro.notSneaking'));
    });

    it('stops the macro when nothing answers sn', () => {
      state = { ...state, stealth: 'unknown' };
      runner.run('{sneak};bs barry');
      expect(sent).toEqual(['sn']);
      vi.advanceTimersByTime(60_000);
      prompts(1);
      expect(sent).toEqual(['sn']);
      expect(notices).toContain(t('session.macro.sneakUnanswered'));
    });

    it('stops in a room the server refuses sn in', () => {
      blocked = true;
      runner.run('{sneak};bs barry');
      prompts(1);
      expect(sent).toEqual([]);
      expect(notices).toContain(t('session.macro.cannotSneak'));
    });
  });

  // Auto-Sneak on Move covers the player's own moves too (the user, 2026-11-02).
  describe('Auto-Sneak on Move ahead of a move', () => {
    beforeEach(() => {
      autoSneak = true;
      state = { ...state, stealth: 'seen' };
    });

    it('sends sn ahead of a keypad move and steps at the attempt', () => {
      runner.run('e');
      expect(typed).toEqual([]);
      expect(sent).toEqual(['sn']);
      prompts(1);
      expect(sent).toEqual(['sn']);
      runner.onBlock(block('user-sneak-initiate'));
      prompts(1);
      expect(sent).toEqual(['sn', 'e']);
    });

    it('sends a move as it always has when already sneaking', () => {
      state = { ...state, stealth: 'sneaking' };
      runner.run('e');
      expect(typed).toEqual(['e']);
      expect(sent).toEqual([]);
    });

    it('sends a line that is no move as it always has', () => {
      runner.run('grin');
      expect(typed).toEqual(['grin']);
      expect(sent).toEqual([]);
    });

    it('sneaks ahead of each move of a line', () => {
      runner.run('e;grin;n');
      expect(sent).toEqual(['sn']);
      runner.onBlock(block('user-sneak-initiate'));
      prompts(2);
      expect(sent).toEqual(['sn', 'e', 'grin']);
      state = { ...state, stealth: 'seen' };
      prompts(1);
      expect(sent).toEqual(['sn', 'e', 'grin', 'sn']);
      runner.onBlock(block('user-sneak-initiate'));
      prompts(1);
      expect(sent).toEqual(['sn', 'e', 'grin', 'sn', 'n']);
    });

    // The user, 2026-12-06: "it should keep trying to sneak".
    it('asks again after every refusal, and steps at the attempt', () => {
      runner.run('e');
      const refusals = 8;
      for (let i = 0; i < refusals; i += 1) {
        runner.onBlock(block('user-sneak-failed'));
        prompts(1);
      }
      // One `sn` per refusal and one more, still unanswered: the move has not gone.
      const asked = Array<string>(refusals + 1).fill('sn');
      expect(sent).toEqual(asked);
      runner.onBlock(block('user-sneak-initiate'));
      prompts(1);
      expect(sent).toEqual([...asked, 'e']);
      expect(notices).toEqual([]);
    });

    // The user, 2026-12-12: a log raft in the pack, give up after 3 tries.
    it('moves unsneaked on a refusal once sneaking is given up', () => {
      runner.run('e');
      runner.onBlock(block('user-sneak-failed'));
      prompts(1);
      // Positive control: a refusal before the give-up asks again.
      expect(sent).toEqual(['sn', 'sn']);
      givenUp = true;
      runner.onBlock(block('user-sneak-failed'));
      prompts(1);
      expect(sent).toEqual(['sn', 'sn', 'e']);
      // And the next move goes as typed, with no `sn` ahead of it.
      expect(runner.wants('w')).toBe(false);
    });

    it('steps at once on You may not sneak right now with a monster here, said', () => {
      runner.run('e');
      blocked = true;
      runner.onBlock(block('user-cant-sneak'));
      prompts(1);
      expect(sent).toEqual(['sn', 'e']);
      expect(notices).toEqual([t('session.macro.movingRefused')]);
    });

    // The user, 2026-12-11: "you try again unless there is a mob in there".
    it('asks again on You may not sneak right now with no monster here, and steps at the attempt', () => {
      const { sneakAgainMs } = tuning().walk;
      runner.run('e');
      runner.onBlock(block('user-cant-sneak'));
      prompts(1);
      // The move has not gone, and the next ask waits out the beat.
      expect(sent).toEqual(['sn']);
      vi.advanceTimersByTime(sneakAgainMs);
      prompts(1);
      expect(sent).toEqual(['sn', 'sn']);
      runner.onBlock(block('user-cant-sneak'));
      vi.advanceTimersByTime(sneakAgainMs);
      prompts(1);
      expect(sent).toEqual(['sn', 'sn', 'sn']);
      runner.onBlock(block('user-sneak-initiate'));
      prompts(1);
      expect(sent).toEqual(['sn', 'sn', 'sn', 'e']);
      // Said at the first refusal only.
      expect(notices).toEqual([t('session.macro.moveSneakAgain')]);
    });

    it('moves unsneaked, said, once refused for the whole bound with no monster listed', () => {
      const { sneakAgainMs, sneakRefusedMs } = tuning().walk;
      const refuse = (): void => {
        runner.onBlock(block('user-cant-sneak'));
        vi.advanceTimersByTime(sneakAgainMs);
        prompts(1);
      };
      runner.run('e');
      const since = Date.now();
      let asks = 0;
      for (; Date.now() - since < sneakRefusedMs; asks += 1) refuse();
      // Positive control: every refusal so far asked again, and the move waited.
      expect(sent).toEqual(Array<string>(asks + 1).fill('sn'));
      refuse();
      expect(sent).toEqual([...Array<string>(asks + 1).fill('sn'), 'e']);
      expect(notices).toContain(
        t('session.macro.moveSneakSpent', { seconds: sneakRefusedMs / 1000 })
      );
    });

    it('sends a move as it always has while another macro waits', () => {
      runner.run('{goto 1/297};l');
      runner.run('e');
      expect(typed).toEqual(['e']);
      expect(notices).toEqual([]);
    });

    it('sends a move as it always has where the server refuses sn', () => {
      blocked = true;
      runner.run('e');
      expect(typed).toEqual(['e']);
      expect(notices).toEqual([]);
    });

    it('sends a move as it always has for a character with no Stealth', () => {
      state = { ...state, progress: { ...state.progress, stealthSkill: 0 } };
      runner.run('e');
      expect(typed).toEqual(['e']);
    });

    it('steps when nothing answers sn, said', () => {
      runner.run('e');
      expect(sent).toEqual(['sn']);
      vi.advanceTimersByTime(60_000);
      prompts(1);
      expect(sent).toEqual(['sn', 'e']);
      expect(notices).toContain(t('session.macro.moveSneakUnanswered'));
    });

    it('sends nothing ahead of a move with automation switched off', () => {
      enabled = false;
      runner.run('e');
      expect(typed).toEqual(['e']);
      expect(sent).toEqual([]);
    });

    // Yang, 2026-12-11: `n` typed in the terminal while resting went out with no `sn`.
    describe('typed in the terminal', () => {
      it('takes a move at Enter while seen', () => {
        expect(runner.wants('n')).toBe(true);
      });

      it('leaves alone a move while sneaking, a line that is no move, and a ; line', () => {
        expect(runner.wants('grin')).toBe(false);
        expect(runner.wants('n;e')).toBe(false);
        state = { ...state, stealth: 'sneaking' };
        expect(runner.wants('n')).toBe(false);
      });

      it('leaves a move alone with automation switched off', () => {
        enabled = false;
        expect(runner.wants('n')).toBe(false);
      });

      it('sends a second move behind the first while its sn is unanswered', () => {
        runner.run('n');
        expect(runner.wants('e')).toBe(true);
        runner.run('e');
        expect(typed).toEqual([]);
        expect(sent).toEqual(['sn']);
        runner.onBlock(block('user-sneak-initiate'));
        prompts(2);
        expect(sent).toEqual(['sn', 'n', 'sn']);
        runner.onBlock(block('user-sneak-initiate'));
        prompts(1);
        expect(sent).toEqual(['sn', 'n', 'sn', 'e']);
      });

      it('sends a line that is no move behind a move still waiting on its sn', () => {
        runner.run('n');
        expect(runner.wants('l')).toBe(true);
        runner.run('l');
        expect(typed).toEqual([]);
        runner.onBlock(block('user-sneak-initiate'));
        prompts(2);
        expect(sent).toEqual(['sn', 'n', 'l']);
      });

      it('uses the ward a second move wants at that move’s turn', () => {
        wardedMove = 'e';
        runner.run('n');
        runner.run('e');
        expect(sent).toEqual(['sn']);
        runner.onBlock(block('user-sneak-initiate'));
        prompts(3);
        expect(sent).toEqual(['sn', 'n', 'use waterskin', 'sn']);
        runner.onBlock(block('user-sneak-initiate'));
        prompts(1);
        expect(sent).toEqual(['sn', 'n', 'use waterskin', 'sn', 'e']);
      });

      it('takes nothing once the move has gone', () => {
        runner.run('n');
        runner.onBlock(block('user-sneak-initiate'));
        prompts(1);
        expect(runner.wants('l')).toBe(false);
      });
    });
  });

  it('drops a waiting macro when another starts, and says so', () => {
    runner.run('{goto 1/297};l');
    expect(walks).toHaveLength(1);
    // A plain line typed on the way is no macro, and leaves it waiting.
    runner.run('grin');
    expect(notices).toEqual([]);
    runner.run('grin;smile');
    expect(notices).toContain(t('session.macro.replaced', { line: '{goto 1/297};l' }));
    runner.onWalkEnded(true, null, at(1, 297));
    prompts(2);
    expect(typed).toEqual(['grin']);
    expect(sent).toEqual(['grin', 'smile']);
  });

  it('drops a waiting macro on the Talk box’s Drop', () => {
    runner.run('{goto 1/297};l');
    runner.drop();
    runner.onWalkEnded(true, null, at(1, 297));
    expect(sent).toEqual([]);
    expect(notices).toContain(t('session.macro.droppedRest', { line: '{goto 1/297};l' }));
  });

  describe('the alias command', () => {
    it('sets an alias with its ; kept, queuing nothing', () => {
      runner.run('alias doit ne;recover corpse;sw');
      expect(writes).toEqual([['doit', 'ne;recover corpse;sw']]);
      expect(sent).toEqual([]);
      expect(typed).toEqual([]);
    });

    it('refuses an alias it would not load, writing nothing', () => {
      runner.run('alias alias x');
      // Positive control: a word that loads is written.
      runner.run('alias dg dig grave');
      expect(writes).toEqual([['dg', 'dig grave']]);
      expect(notices).toContain(
        t('session.alias.refused', { word: 'alias', reason: aliasRefusalText('client', t) })
      );
    });

    it('refuses an alias that would run itself, through a key or another alias', () => {
      keys = { F2: '{doit}' };
      runner.run('alias doit l;{f2}');
      runner.run('alias self {self}');
      expect(writes).toEqual([]);
      const reason = aliasRefusalText('loops', t);
      expect(notices).toEqual([
        t('session.alias.refused', { word: 'doit', reason }),
        t('session.alias.refused', { word: 'self', reason })
      ]);
    });

    it('lists the character’s and Global’s, Global’s marked', () => {
      aliases = { dg: 'dig grave', kk: 'pu kobold' };
      runner.run('alias');
      expect(notices).toEqual([
        [
          t('session.alias.listed', { count: 2 }),
          t('session.alias.own', { word: 'dg', line: 'dig grave' }),
          t('session.alias.global', { word: 'kk', line: 'pu kobold' })
        ].join('\n')
      ]);
    });

    it('removes one', () => {
      aliases = { dg: 'dig grave' };
      runner.run('unalias dg');
      expect(writes).toEqual([['dg', null]]);
      expect(notices).toContain(t('session.alias.removed', { word: 'dg' }));
    });

    it('sends \\alias to the server', () => {
      runner.run('\\alias');
      expect(typed).toEqual(['alias']);
      expect(writes).toEqual([]);
    });
  });

  // `return` (`shared/returnCommand.ts`); what it gives is `RecoveredLoot`'s.
  describe('return', () => {
    it('is handed over whole, and nothing of it goes as typed', () => {
      runner.run('return cretin');
      runner.run('Return');
      expect(returns).toEqual([{ kind: 'give', player: 'cretin' }, { kind: 'list' }]);
      expect(typed).toEqual([]);
      expect(sent).toEqual([]);
    });

    it('sends \\return to the server', () => {
      runner.run('\\return cretin');
      expect(typed).toEqual(['return cretin']);
      expect(returns).toEqual([]);
    });
  });
});
