import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { SessionManager } from '../SessionManager';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { WorldGraph } from '../../world/WorldGraph';
import { worldOf } from '../../world/__tests__/realmFile';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { NO_REALM_PLAYERS } from '../../../shared/players';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning, tuning } from '../../app/tuning';
import type { QuestWatched } from '../../../shared/quests';
import { NO_RECORD, type CharacterRecord } from '../../../shared/belongings';
import { NOTHING_WATCHED } from '../../../shared/questWatched';
import {
  build,
  client,
  collect,
  haven,
  port,
  quiet,
  settled,
  until,
  useSessionServer
} from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

/*
 * A Goto or a Loop pressed in an unplaced room asks first (todo 812): the
 * wait is ended by the answer itself, off the character's own publish, not by
 * its clock, which would end it false.
 */
describe('placing the character before a plan', () => {
  it('asks with the locate word and ends the wait on its answer', async () => {
    const { sink } = collect();
    manager = build(sink, { world: haven() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(manager.character.room.number).toBeNull();

    /*
     * The arbiter's acceptance rather than the wire, as the counters' tests
     * do: entering the realm may have asked `rm` already, and this host prints
     * one prompt, so which one reaches the socket when is `CommandQueue`'s.
     * The locate's own reason is what says `placed()` asked.
     */
    const reason = t('session.loop.locateReason');
    const askedHere = (): boolean => {
      const { queue, sent } = manager!.automation;
      return [...queue.pending, ...sent].some((it) => it.command === 'rm' && it.reason === reason);
    };
    expect(askedHere()).toBe(false);
    const placed = manager.locating.placed();
    await until(askedHere);
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    expect(await placed).toBe(true);
    expect(manager.character.room.number).toBe(2);
  });

  /*
   * Todo 762: a realm without the word refuses the first `rm`, and that is the
   * answer. The wait used to run its whole window and then say a second thing
   * about the same ask.
   */
  it('ends the wait on the realm refusing the word, said once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    const started = Date.now();
    const placed = manager.locating.placed();
    socket.write('You say "rm"\r\n');
    expect(await placed).toBe(false);
    // Well inside the window: the refusal ended it, not the lapse.
    expect(Date.now() - started).toBeLessThan(tuning().session.locateResolveMs);
    expect(notices).toContain(t('session.loop.locateUnavailable', { command: 'rm' }));
    expect(notices.some(composes('session.loop.locateUnresolved'))).toBe(false);
  });
});

/*
 * Todo 768: a `sys go` the realm refused left its coordinates armed, and a
 * dark room has no name to check them against, so the next step into the dark
 * was placed where the refused command pointed. The wire as
 * `2026-09-19_00-44-05_vaelor2` has it: the typed echo, then the refusal glued
 * to the prompt, where no echo names the command it answers.
 */
describe('a sys go the realm refused', () => {
  const pits = (): WorldGraph =>
    worldOf([
      { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Black Pit', li: -200, x: { w: { m: 1, r: 1 } } },
      { m: 2, r: 5, n: 'Black Pit', li: -200, x: {} }
    ]);

  it('places the next dark room by the step, not by the refused coordinates', async () => {
    const { sink, lines } = collect();
    manager = build(sink, { world: pits() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Shore\r\nObvious exits: east\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 1);

    manager.send('sys go 2 5\r');
    socket.write(
      `sys go 2 5\r\n${PROMPT_REPAINT}[HP=34]:Command not allowed in live realm.\r\n${PROMPT_REPAINT}[HP=34]:`
    );
    await until(() => lines.some((line) => line.plain.includes('Command not allowed')));
    manager.send('e\r');
    socket.write(
      "\r\nThe room is pitch black - you can't see anything\r\n[HP=34]:" + PROMPT_REPAINT
    );
    await until(() => manager!.character.room.number !== 1);
    expect([manager.character.room.map, manager.character.room.number]).toEqual([1, 2]);
  });
});

/*
 * The plan to a step is priced from where the character stands, and a later
 * ask supersedes one still pricing.
 *
 * The card asks again at every room and every pack change, so the chain an
 * earlier ask started stops at its next leg rather than spending nine A*s on
 * the socket's thread for an answer the card will drop.
 */
describe('the plan to a step', () => {
  /**
   * Two rooms and one quest whose only step is an ask in the second — or,
   * `buying`, one that takes a waterskin the counter in the first sells.
   */
  function questWorld(buying = false): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-plan-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: buying ? 47 : 25,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      ...(buying
        ? {
            items: [{ id: 283, n: 'waterskin', price: 25, cur: 1 }],
            shops: [{ id: 3, n: 'General Store', items: [283], markup: 100 }]
          }
        : {}),
      quests: [
        {
          id: 134,
          name: 'TestQuest',
          steps: [
            {
              block: 1,
              who: 'Sage',
              room: '1/2',
              say: ['hello'],
              needs: [],
              takes: buying ? [{ id: 283, name: 'waterskin' }] : [],
              gives: [],
              to: 1
            }
          ]
        }
      ]
    });
    const rooms = [
      { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } }, ...(buying ? { s: 3 } : {}) },
      { m: 1, r: 2, n: 'Middle Road', x: { w: { m: 1, r: 1 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  }

  const still: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false }
  };

  /** Connects and places the character on the shore. */
  async function placed(buying = false): Promise<void> {
    const { sink } = collect();
    manager = build(sink, { world: questWorld(buying), automation: still });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nShore\r\nObvious exits: east\r\n');
    await until(() => manager!.character.room.number === 1);
  }

  it('prices the step from where the character stands', async () => {
    await placed();
    const plan = await manager!.questDesk.plan({ block: 1, to: 1 }, null);
    expect(plan?.from).toBe('1/1');
    expect(plan?.steps[0]?.moves).toBe(1);
  });

  // Todo 00: the counter's price on the row, and the whole set against the purse.
  it('prices what it buys, and calls an unread purse unread rather than short', async () => {
    await placed(true);
    const plan = await manager!.questDesk.plan({ block: 1, to: 1 }, null);
    const source = plan?.steps[0]?.items[0]?.source;
    expect(source).toMatchObject({ how: 'buy', copper: 500 });
    // Charm unread, so priced at its floor: ten percent on.
    expect(plan?.cash).toEqual({ owed: 550, unpriced: 0, purse: null, short: false });
  });

  it('answers null to an ask a later one superseded', async () => {
    await placed();
    const first = manager!.questDesk.plan({ block: 1, to: 1 }, null);
    const second = manager!.questDesk.plan({ block: 1, to: 1 }, null);
    expect(await first).toBeNull();
    expect((await second)?.from).toBe('1/1');
  });

  /*
   * Todo 743: the rank a quest was watched reaching is the character's who
   * watched it. A reroll at the menu walked back in holding the old one's
   * rank, which outranked the new one's complete listing, so a run marked
   * steps done that this character never did. Since 2026-11-18 the rank is
   * kept in the character's record, so it is still held at the menu; the
   * newer listing answers for the counter, and Forget empties the record.
   */
  describe('and the character that watched a rank gone', () => {
    const questing: AutomationConfig = { ...still, quests: { ...still.quests, enabled: true } };
    const beside = 'Location:            1,2\r\nMiddle Road\r\nObvious exits: west\r\n';

    /** A record that keeps the ranks watched as `Belongings` does, and empties them at a forget. */
    function keeping(): CharacterRecord {
      let kept: QuestWatched = NOTHING_WATCHED;
      return {
        ...NO_RECORD,
        recallQuestWatched: () => kept,
        rememberQuestWatched: (watched) => void (kept = watched),
        forget: () => {
          kept = NOTHING_WATCHED;
          return true;
        }
      };
    }

    /** In the realm beside the Sage, every map the window is sent kept in `pushed`. */
    async function withTheSage(pushed: QuestWatched[]): Promise<net.Socket> {
      const { sink } = collect();
      sink.questSaid = (progress) => pushed.push(progress);
      manager = build(sink, { world: questWorld(), automation: questing });
      manager.useRealm(NO_REALM_PLAYERS, keeping());
      await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
      const socket = await client();
      socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT + beside);
      await until(() => manager!.character.room.number === 2);
      return socket;
    }

    /** The Sage asked: rank 1 watched, and the window told. */
    async function askTheSage(pushed: QuestWatched[]): Promise<void> {
      manager!.send('ask sage hello\r');
      await until(() => manager!.questProgress[134]?.to === 1);
      // The one map sent: connect's reset held nothing, so it sent nothing.
      expect(pushed.map((map) => map[134]?.to)).toEqual([1]);
    }

    it('keeps it at the menu, and runs the next character from its own listing', async () => {
      const pushed: QuestWatched[] = [];
      const socket = await withTheSage(pushed);
      await askTheSage(pushed);

      socket.write('You will exit after a period of silent meditation.\r\n[PARADIGM]:');
      await until(() => manager!.character.phase !== 'in-game');
      // The record kept it, so the same character walking back in has lost nothing.
      expect(manager!.questProgress[134]?.to).toBe(1);
      expect(pushed).toEqual([{ 134: expect.anything() }]);

      // Back in as somebody else, whose complete listing holds no counter 134.
      socket.write(
        ['[HP=40/MA=10]:' + PROMPT_REPAINT + beside + 'Race', 'AC(2)                      50', '']
          .concat(['GrantedAbilities', '', '[HP=40/MA=10]:', ''])
          .join('\r\n')
      );
      await until(
        () =>
          manager!.character.abilities?.complete === true && manager!.character.room.number === 2
      );
      expect(await manager!.questDesk.run({ block: 1, to: 1 }, null, [])).toBeNull();
      // Step one is this character's to do, not assumed done off the last one's rank.
      expect(manager!.questDesk.progress).toMatchObject({
        status: 'running',
        steps: [{ block: 1, state: 'now' }]
      });
    });

    it('forgets it with the character the player chose to forget', async () => {
      const pushed: QuestWatched[] = [];
      await withTheSage(pushed);
      await askTheSage(pushed);

      expect(manager!.forgetCharacter()).toBe(true);
      expect(manager!.questProgress).toEqual({});
      expect(pushed.at(-1)).toEqual({});
    });
  });
});

/*
 * Two characters on one realm, in one client. What one sees somebody wearing
 * is what the other's flyout shows — live, with no restart and no second look.
 */
/*
 * The walk's own nudge, end to end through the real arbiter.
 *
 * `Walker` answers a step that has gone unanswered for a second with a bare
 * Enter, and the server then answers the step and the nudge together — two
 * identical room blocks in one packet. The client read the second as the
 * arrival of the step it had just sent off the first, so it ran a room ahead
 * of the character for the rest of the lap (`2026-09-02_18-07-07_festus`,
 * t=4862445: `e` twice inside three milliseconds, then a fight opened out of a
 * room the character was already leaving).
 *
 * **This test exists because the unit tests could not see it.** An empty line
 * is deliberately not a command, so `SessionManager` skips all three observers
 * for one — which meant the expectation the fix adds was never filed by
 * anything the client actually does, and a harness of its own that called the
 * tracker directly passed anyway. That is `CLAUDE.md`'s "do not let a test
 * harness do something the client should be doing", and the only cure is
 * driving the real session.
 */
describe('the walk’s own nudge, in a corridor of namesakes', () => {
  /* Four rooms of one name, each printing exits the next also has — the sewer,
     where nothing in a room block can say whether it is a reprint. */
  const corridor = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-nudge-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Sewer Tunnel', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Sewer Tunnel', x: { n: { m: 1, r: 3 }, s: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Sewer Tunnel', x: { n: { m: 1, r: 4 }, s: { m: 1, r: 2 } } },
      { m: 1, r: 4, n: 'Sewer Tunnel', x: { s: { m: 1, r: 3 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 4, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /*
   * These four silences matter: the control below asserts the exact bytes
   * that followed the step, and the idle keep-alive, the entry probe, the
   * rules and the once-a-session `abil` (all off in `quiet`) go through the
   * command queue. Turning one on to test something adjacent will read as a
   * nudge regression: `abil` takes one of the queue's three slots and this
   * host never answers it, so with the step and the nudge also out, the next
   * step waited the queue's three seconds for that slot, the same as
   * `until`'s own deadline, and under load it lost.
   */
  const MIDDLE = 'Sewer Tunnel\r\nObvious exits: north, south\r\n';

  it('does not let the reprint it asked for answer the step behind it', async () => {
    const world = corridor();
    const { sink } = collect();
    manager = build(sink, { world, automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,4\r\nSewer Tunnel\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);

    const route = world.route('1/4', '1/1');
    expect(route.steps).toHaveLength(3);
    expect(manager!.walker.start(route, manager!.character)).toBeNull();

    // The first step goes out and the server says nothing, so the walk nudges.
    await until(() => wire().includes('s\r\n'));
    const afterStep = wire().length;
    await until(() => wire().length > afterStep, 4000);
    // The positive control: the bare Enter really did reach the wire, so what
    // follows is a test of how its answer is read rather than of a nudge that
    // never fired.
    expect(wire().slice(afterStep)).toBe('\r\n');

    // And the server answers both at once: the arrival, then the reprint.
    socket.write(MIDDLE);
    await until(() => manager!.character.room.number === 3);
    // Which confirms the step, so the walk sends the next one.
    await until(() => wire().split('s\r\n').length === 3);

    /*
     * The nudge's reprint, identical to the block before it — and a changed
     * status line behind it, because the whole claim here is that the reprint
     * changes *nothing*. The server writes in order, so waiting for the health
     * to move is what proves the reprint was read before the assertion; a
     * fixed sleep would pass just as well against a client that never framed
     * either.
     */
    socket.write(MIDDLE);
    socket.write('[HP=33]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 33);

    /*
     * Standing where the arrival put it. Before this, the reprint answered the
     * step and the client moved itself to 1/2 with nothing on the wire having
     * said so — and every command it sent from then on was aimed a room ahead
     * of the character.
     */
    expect(manager!.character.room.number).toBe(3);
    expect(manager!.walker.progress.status).toBe('walking');
    /*
     * And the half the room number alone does not cover: the walk did not
     * *confirm* a second arrival, so it did not send a third step. That is the
     * reported symptom in its own terms — `e` twice inside three milliseconds
     * — and asserting it here also rules out the client having reached 1/3 by
     * some route other than the one under test.
     */
    expect(wire().split('s\r\n')).toHaveLength(3);
  });

  /*
   * The same interleaving, with the player's own Enter instead of the walker's
   * nudge — and it is the *likelier* one, because somebody watching a walk
   * stall for a second is exactly the person who presses Return. Two call
   * sites file the re-read (`SessionManager`'s arbiter and its committed-line
   * path) and deleting either must fail something; before this test, deleting
   * the player's half broke nothing in 1,520 tests.
   */
  it('files the player’s own bare Enter the same way', async () => {
    const world = corridor();
    const { sink } = collect();
    manager = build(sink, { world, automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,4\r\nSewer Tunnel\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);

    const route = world.route('1/4', '1/1');
    expect(manager!.walker.start(route, manager!.character)).toBeNull();
    await until(() => wire().includes('s\r\n'));

    // The player presses Return while the step is still out.
    manager!.send('\r');
    await until(() => wire().includes('s\r\n\r\n'));

    // The step's arrival, which confirms it and releases the next step — waited
    // for, because a reprint that lands before the walk has sent that step
    // finds an empty queue and cannot answer anything, which is a test that
    // passes whatever the client does.
    socket.write(MIDDLE);
    await until(() => manager!.character.room.number === 3);
    await until(() => wire().split('s\r\n').length === 3);

    // And then the answer to the Enter.
    socket.write(MIDDLE);
    socket.write('[HP=33]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 33);

    expect(manager!.character.room.number).toBe(3);
  });
});

/*
 * Typing is not taking the wheel.
 *
 * A walk and a loop stand down when the *player* moves the character — two
 * drivers with one wheel — and for as long as that fired on any committed
 * command, checking a stat sheet mid-lap ended the lap. Captured from the
 * user's own console, 2026-08-31: `st` during a fight, and
 * `Loop stopped: Manually stopped`.
 */
describe('typing while a route is being walked', () => {
  /** Three rooms in a line: 1/3 north end, 1/2 middle, 1/1 south end. */
  const line = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-typing-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'South End', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Middle Road', x: { s: { m: 1, r: 1 }, n: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'North End', x: { s: { m: 1, r: 2 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 4, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** In the realm at the north end, with a reader for what reached the wire. */
  async function atTheNorthEnd(automation: AutomationConfig = quiet): Promise<{
    socket: net.Socket;
    world: WorldGraph;
    wire: () => string;
  }> {
    const world = line();
    const { sink } = collect();
    manager = build(sink, { world, automation });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,3\r\nNorth End\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    return { socket, world, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  /** ...and walking the two steps south from it. */
  function walkSouth(world: WorldGraph): void {
    const route = world.route('1/3', '1/1');
    expect(route.steps).toHaveLength(2);
    expect(manager!.walker.start(route, manager!.character)).toBeNull();
    expect(manager!.walker.progress.status).toBe('walking');
  }

  it('keeps walking when the player types something that is not a move', async () => {
    const { world, wire } = await atTheNorthEnd();
    walkSouth(world);
    manager!.send('st\r');
    /*
     * The command really was committed and really did reach the wire — the
     * positive control, without which a walk that is still walking could be
     * one this test never reached.
     */
    await until(() => wire().includes('st\r\n'));
    expect(manager!.walker.progress.status).toBe('walking');
  });

  /*
   * Jeroboam, MajorBBS, 2026-12-30: a step refused right behind a `sys go sil`
   * that printed no room. The refusal took the go's claim, and the Enter for
   * its room was never sent (`2026-12-30_09-16-05_jeroboam.mudcap.jsonl`, t=52092).
   */
  it('asks for a sys go’s room though a step behind it was refused', async () => {
    const { socket, wire } = await atTheNorthEnd();
    manager!.send('sys go sil\r');
    manager!.send('e\r');
    socket.write('sys go sil\r\n[HP=34]:' + PROMPT_REPAINT);
    socket.write('e\r\nThere is no exit in that direction!\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() => wire().endsWith('\r\n\r\n'));
    socket.write('Middle Road\r\nObvious exits: south, north\r\n[HP=33]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2);
    await until(() => manager!.character.vitals.hp === 33);
  });

  /* A step refused in a room the client had wrong: Jeroboam lost three exits to it. */
  it('reads the room again on a refusal, and plans from the one it prints', async () => {
    const { socket, world, wire } = await atTheNorthEnd();
    walkSouth(world);
    await until(() => wire().endsWith('s\r\n'));
    socket.write('There is no exit in that direction!\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() => wire().endsWith('s\r\n\r\n'));
    socket.write('Middle Road\r\nObvious exits: south, north\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() => wire().endsWith('\r\n\r\ns\r\n'));
    expect(manager!.walker.progress.status).toBe('walking');
    expect(manager!.walker.progress.total).toBe(1);
  });

  it('reads the room again when the player walks into a wall', async () => {
    const { socket, wire } = await atTheNorthEnd();
    manager!.send('e\r');
    socket.write('There is no exit in that direction!\r\n[HP=33]:' + PROMPT_REPAINT);
    await until(() => wire().endsWith('e\r\n\r\n'));
  });

  /* The one case that does stand it down: the move landed. */
  it('stops when the player’s own direction lands them somewhere else', async () => {
    const { socket, world } = await atTheNorthEnd();
    walkSouth(world);
    manager!.send('s\r');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: south, north\r\n');
    await until(() => manager!.walker.progress.status !== 'walking');
    expect(manager!.walker.progress.reason).toBe(t('automation.walk.reasonPlayerTookOver'));
  });

  /*
   * The end-to-end of `Holds.holdForFight` and the `replan` this session
   * answers it with. The unit tests prove the walker holds and asks; this is
   * the one that proves somebody is listening — a route that asks for a plan
   * nothing answers stops as off-path, which is the old behaviour wearing a
   * new reason.
   *
   * The reported shape exactly (`logs/2026-09-02_16-54-23_festus.mudcap.jsonl`
   * scaled to three rooms): walking, a monster, a fight, and then a client
   * that sent nothing at all until a person pressed Enter.
   */
  it('waits a fight out and then walks on, from wherever the fight left it', async () => {
    // Auto-combat on: a route holds only for a fight something is fighting.
    const { socket, world } = await atTheNorthEnd(quiet);
    walkSouth(world);
    await until(() => manager!.walker.progress.status === 'walking');

    // Something wandered in and opened on the character mid-step.
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.walker.progress.hold === 'fight');
    // Held, not ended: the destination and the journey both survive it.
    expect(manager!.walker.progress.status).toBe('walking');
    expect(manager!.walker.progress.destination).toBe('South End');

    /*
     * The step the fight interrupted landed after all, so the fight is being
     * fought a room further on than the route was drawn from. Written as the
     * server writes an arrival — no `Location:` line, which is the `rm` answer
     * and not what a move produces — because the arriving room is also what
     * answers the move this walk has outstanding, and the resume deliberately
     * refuses to plan while one is.
     */
    socket.write('Middle Road\r\nObvious exits: south, north\r\n');
    await until(() => manager!.character.room.number === 2);
    expect(manager!.walker.progress.hold).toBe('fight');

    socket.write('*Combat Off*\r\n');
    socket.write('[HP=34]:' + PROMPT_REPAINT);

    // Planned again from 1/2 rather than resumed from 1/3, and walking.
    await until(() => manager!.walker.progress.hold === null);
    expect(manager!.walker.progress.status).toBe('walking');
    expect(manager!.walker.progress.total).toBe(1);
    expect(manager!.walker.progress.destination).toBe('South End');
  });

  /*
   * A direction the realm refuses moves nobody, so it must not be left armed
   * to be answered by somebody else's arrival. Without the disarm the walk
   * below — started afterwards, and confirming its own first step — stopped
   * blaming a player who had walked into a wall a moment earlier.
   */
  it('does not blame the player for a walk step after their direction hit a wall', async () => {
    const { socket, world } = await atTheNorthEnd();
    manager!.send('e\r');
    socket.write('There is no exit in that direction!\r\n');
    socket.write('[HP=33]:' + PROMPT_REPAINT);
    await settled(33);

    walkSouth(world);
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: south, north\r\n');
    // The first of two steps confirmed, and the walk carries on to the second.
    await until(() => manager!.walker.progress.done === 1);
    expect(manager!.walker.progress.status).toBe('walking');
  });
});

/**
 * Giving up on a step nothing answered, and everything that was waiting on it.
 *
 * Reported 2026-09-03 as a console reading *"A step went unanswered"* in the
 * middle of a walk whose rooms were arriving normally. The message was true —
 * a step really had been lost, somewhere back up the log — and the defect was
 * what happened next: `pendingMoves` falls only when a room or a refusal
 * answers the step, six things gate on it, and exactly one of them
 * (auto-combat) had a clock. So the client said one sentence, hit back again,
 * and left the character unable to run away, walk a route or run a loop for
 * the rest of the session with nothing further said.
 *
 * Driven end to end because that is where it lives: the claim is made on the
 * command path, the bound is in `Expectations`, and the recovery is read by
 * `Walker.start` — three files, none of which can see the failure alone.
 */
describe('a step the server never answers', () => {
  const life = 300;

  beforeEach(() => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleMoveMs: life },
      // The write-off is read on the reconsider tick, so the tick is inside the wait below.
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
  });
  afterEach(() => setTuning(DEFAULT_INTERNAL.tuning));

  /** In the realm, with one move sent and nothing coming back for it. */
  async function lostAStep(): Promise<{ socket: net.Socket; notices: string[] }> {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Guild Street\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Guild Street');

    manager.send('n\r');
    // The claim really was made, so what follows is a bound lapsing rather
    // than a command the tracker never saw.
    await until(() => manager!.character.room.name === 'Guild Street');
    return { socket, notices };
  }

  /*
   * And the probe goes out on its own clock, not on the next line.
   *
   * Asked only when something arrived, a step followed by silence was probed
   * at the first line after it — a room answering a *later* command, arriving
   * past the write-off — and the probe then kept the stale step alive long
   * enough to be credited with that room: the smoke's `climb cliff` was filed
   * as the way `n` went. Here nothing at all arrives after the move, and the
   * `rm` has to reach the wire anyway.
   */
  it('probes a step on time through a silence, with nothing arriving', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleProbeMs: 100, staleMoveMs: 2000 },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
    const { sink, notices } = collect();
    // On, because the probe is automation's: the queue refuses it otherwise.
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => sent.push(chunk));
    const wire = (): string => Buffer.concat(sent).toString('latin1');
    socket.write('Guild Street\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Guild Street');

    manager.send('n\r');
    await until(() => wire().includes('n\r\n'));
    // Nothing is written back from here on: the positive control for the
    // silence is that the move itself reached the wire.
    await until(() => wire().includes('rm\r\n'));
    expect(
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    ).toBe(true);
    // Probed once: one `rm` answers the question, and a second only spends.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(wire().split('rm\r\n')).toHaveLength(2);
  });

  /*
   * The server backlogs its answers behind the player's half-typed line
   * (`TGSSocket.Send`), so a step taken just before a gossip is answered at
   * the Enter. Probed mid-line, the player read that the step was lost.
   */
  it('does not probe a step while the player is typing, and does after the commit', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleProbeMs: 100, staleMoveMs: 2000 },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => sent.push(chunk));
    const wire = (): string => Buffer.concat(sent).toString('latin1');
    socket.write('Guild Street\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Guild Street');

    manager.send('n\r');
    manager.send('-need');
    await until(() => wire().includes('-need'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(wire()).not.toContain('rm\r\n');
    expect(
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    ).toBe(false);

    // Positive control: the same silence, the line committed, and the probe.
    manager.send(' gear\r');
    await until(() => wire().includes('rm\r\n'));
    expect(
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    ).toBe(true);
  });

  it('gives up on it, and says which step, once', async () => {
    const { socket, notices } = await lostAStep();

    // Nothing answers the move. The bound lapses on the next line off the wire,
    // because what the server owes this client is a fact about the wire.
    await new Promise((resolve) => setTimeout(resolve, life + 50));
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() =>
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    );

    const said = notices.filter(
      composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
    );
    expect(said).toHaveLength(1);
    // Said in whole seconds off the tuning key rather than as a bare number.
    expect(said[0]).toBe(t('session.walk.claimLapsed', { command: 'n', seconds: 0 }));
  });

  /*
   * The half the report was about: everything that was waiting on the claim
   * starts working again.
   *
   * Auto-combat is the one of the six that sends a command, so it is what can
   * be *seen* from here — and its refusal while a step is outstanding is right
   * (a fight opened now lands in the room being left). What was wrong is that
   * the refusal was permanent. The two assertions are each other's control:
   * silence before the bound and a swing after it, from one unchanged stream
   * of blows.
   */
  it('lets what was waiting on it work again', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        combat: { ...DEFAULT_CONFIG.automation.combat, retaliate: true }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write(
      'Guild Street\r\nAlso here: slime beast.\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.room.occupants.length === 1);

    manager.send('n\r');
    await until(() => wire().includes('n\r\n'));

    // It opens on the character while the step is still outstanding. Nothing
    // is swung back: a fight opened now would land in the room being left.
    socket.write('The slime beast slashes you for 3 damage!\r\n');
    socket.write('[HP=53/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.combat.attackers.includes('slime beast'));
    expect(wire()).not.toContain('slime beast');

    // Nothing ever answers the step. Past the bound, the same blow is hit back.
    await new Promise((resolve) => setTimeout(resolve, life + 50));
    socket.write('The slime beast slashes you for 3 damage!\r\n');
    socket.write('[HP=50/MA=12]:' + PROMPT_REPAINT);
    await until(() => wire().includes('slime beast'));
  });

  /*
   * Todo 759, `logs/2026-09-16_09-47-24_festus.mudcap.jsonl` t=13378496: a
   * step answered 56s late, its claim lapsed, so the room landed unplaced and
   * eight status lines came in the same read. The loop asked on each one, and
   * each prompt's credit put the last ask on the wire before the next was
   * proposed, so the coalesce key never saw two queued: five `rm`s in 3ms.
   */
  it('asks where a late room is once, however many prompts follow it', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleMoveMs: life },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 },
      // Only the answer may re-plan the leg here, never the backstop.
      loop: { ...DEFAULT_INTERNAL.tuning.loop, locateWaitMs: 60_000 }
    });
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const asked = (): number => Buffer.concat(chunks).toString('latin1').split('rm\r\n').length - 1;
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Home\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);

    // The step goes out and nothing answers it until its claim has lapsed.
    manager.send('n\r');
    await until(() =>
      notices.some(
        composes(['session.walk.claimProbed', 'session.walk.claimLapsed'], { command: 'n' })
      )
    );
    socket.write('Dark Alley\r\nObvious exits: east\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Dark Alley');
    expect(manager.character.room.number).toBeNull();

    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    await until(() => asked() === 1);
    // Seven more prompts in one read, the last one's figure the proof all were read.
    const prompts = [56, 56, 56, 55, 55, 55, 54].map((hp) => `[HP=${hp}/MA=12]:` + PROMPT_REPAINT);
    socket.write(prompts.join(''));
    await until(() => manager!.character.vitals.hp === 54);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(asked()).toBe(1);

    // Positive control: the answer places the character and the lap goes on.
    socket.write('Location: 1,2140\r\n[HP=54/MA=12]:' + PROMPT_REPAINT);
    await until(() => (manager!.loops.place?.lapBegunAt ?? null) !== null);
    expect(asked()).toBe(1);
  });

  /*
   * Todo 764: one silence, two askers. A lap waiting on a move asked `rm` on
   * its own backstop (`locateWaitMs`) and the claim's stale probe asked again
   * on its own key (`staleProbeMs`): coalescing stops at the socket, so both
   * went out. The claim's own probe is the one asker.
   */
  it('asks once about a move nothing answers, whether a lap waits on it or not', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      parse: { ...DEFAULT_INTERNAL.tuning.parse, staleProbeMs: 300, staleMoveMs: 60_000 },
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 },
      // The backstop due first, as it is by default (2.5s against 3s).
      loop: { ...DEFAULT_INTERNAL.tuning.loop, locateWaitMs: 150 }
    });
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const asked = (): number => Buffer.concat(chunks).toString('latin1').split('rm\r\n').length - 1;
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Home\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    const before = asked();

    manager.send('n\r');
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    // Past both clocks, several backstops over.
    await until(() => asked() > before);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(asked() - before).toBe(1);

    // Positive control: the probe's answer settles the step and the lap goes on.
    socket.write('Location: 1,2140\r\n[HP=56/MA=12]:' + PROMPT_REPAINT);
    await until(() => (manager!.loops.place?.lapBegunAt ?? null) !== null);
    expect(asked() - before).toBe(1);
  });

  /* And a step that *is* answered costs nothing: the claim goes when the room
     comes, and no notice is raised. */
  it('says nothing at all when the room arrives', async () => {
    const { socket, notices } = await lostAStep();
    socket.write(
      'Guild Street\r\nObvious exits: north, south, east\r\n[HP=56/MA=12]:' + PROMPT_REPAINT
    );
    await until(() => manager!.character.room.exits.length === 3);
    await new Promise((resolve) => setTimeout(resolve, life + 50));
    socket.write('[HP=56/MA=12]:' + PROMPT_REPAINT);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(
      notices.filter(composes(['session.walk.claimLapsed', 'session.walk.claimLapsedUntyped']))
    ).toEqual([]);
  });
});

/*
 * A corridor the server refuses is avoided for the session — and taken back the
 * moment the server prints it.
 *
 * todo 04, reported with the room number in it: `Crypt, Stone Hallway` 1/1056
 * leaves north through `Hidden/Needs 2 Actions`, the walk was refused, and the
 * console said *the realm data promised an exit n that the realm refuses*. The
 * exit is in the file with both its levers; what the server said was that the
 * way is **shut**. Two things were wrong with writing that down: the sentence
 * accused the data of the one thing it had right, and nothing ever took the
 * entry out again — so a player who walked over and pulled the levers by hand
 * found every route still avoiding the corridor until they reconnected.
 */
describe('a corridor the server refused', () => {
  const shut = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-shut-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Stone Hallway', x: { n: { m: 1, r: 2, i: 'Hidden/Passable' } } },
      { m: 1, r: 2, n: 'Beyond', x: { s: { m: 1, r: 1 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  it('says the way is shut rather than absent, and uses it again once the room lists it', async () => {
    const world = shut();
    const { sink, notices } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // In the realm: before a status line the queue takes no step.
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,1\r\nStone Hallway\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 1);

    const route = world.route('1/1', '1/2');
    expect(route.steps).toHaveLength(1);
    const written: string[] = [];
    socket.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
    expect(manager!.walker.start(route, manager!.character)).toBeNull();
    // The step is on the wire before the server refuses it.
    await until(() => written.join('').split('\r\n').includes(route.steps[0]!.command));

    socket.write('There is no exit in that direction!\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    // The room is asked for before the exit is blamed (2026-12-30), and it is this one.
    await until(() => written.join('').endsWith('\r\n\r\n'));
    expect(notices.some(composes('session.walk.exitShut'))).toBe(false);
    socket.write('Stone Hallway\r\nObvious exits: south\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    /*
     * **Shut, not invented.** The realm data records this exit as hidden, so
     * the refusal is the data being right; the other sentence would accuse it
     * of the one thing it got correct.
     */
    await until(() => notices.some(composes('session.walk.exitShut')));
    expect(notices.some(composes('session.walk.exitRefused'))).toBe(false);

    /*
     * And now somebody pulls the levers by hand and the room lists the way.
     * A fact the server printed outranks a guess this client made — the same
     * source `Barriers.mustSearchFirst` reads to decide a hidden exit has been
     * found.
     */
    socket.write('Stone Hallway\r\nObvious exits: north, south\r\n');
    // Canonical short, as every direction on screen is — it is what the realm
    // database uses and what the refusal above named.
    await until(() => notices.includes(t('session.walk.exitBackOpen', { direction: 'n' })));
  });
});
