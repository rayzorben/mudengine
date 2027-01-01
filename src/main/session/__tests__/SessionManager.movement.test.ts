import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { SessionManager } from '../SessionManager';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { WorldGraph } from '../../world/WorldGraph';
import { t } from '../../app/i18n';
import { personStop } from '../../automation/personStop';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { tuning } from '../../app/tuning';
import { stoppedBefore } from '../../../shared/stopShort';
import type { Errands } from '../Errands';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import {
  build,
  client,
  collect,
  haven,
  port,
  quiet,
  until,
  useSessionServer,
  wire
} from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

/*
 * A word this realm does not have, learned from the realm saying it out loud.
 *
 * `You say "<command>"` is this server family's answer to a word its dispatch
 * table has no entry for — speech in the room, seen by everybody standing
 * there. It used to retire `rm` and nothing else, so every other word the
 * realm spoke aloud was asked again on the next tick and said again.
 */
describe('a command this realm has no word for', () => {
  const dial = () => ({ host: '127.0.0.1', port, encoding: 'cp437' as const });

  it('is said once, and only for words the realm’s own table names', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    // The locate keeps its own sentence: a realm with no `rm` is one where
    // knowing where the character stands is dead reckoning and nothing else.
    const retired = t('session.loop.locateUnavailable', { command: 'rm' });
    socket.write('You say "rm"\r\n');
    await until(() => notices.includes(retired));
    expect(notices.filter((line) => line === retired)).toHaveLength(1);

    /*
     * Again under another spelling, and it is the same fact — not a second
     * line about it. The server does no prefix matching and `rm`, `roo` and
     * `room` are one command to it, which is why the set holds command names.
     */
    socket.write('You say "room"\r\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(notices.filter((line) => line === retired)).toHaveLength(1);
    expect(
      notices.some((line) => line === t('session.realm.commandUnavailable', { command: 'room' }))
    ).toBe(false);

    /*
     * And a word the command table does not name says nothing. A text exit is
     * room data — `go manhole` is missing from every realm's table by
     * construction — so refusing one here is not a fact about this realm's
     * vocabulary, and retiring it would take a real way through the realm
     * away from every room that has one.
     */
    const before = notices.length;
    socket.write('You say "go manhole"\r\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(notices).toHaveLength(before);
  });

  /*
   * Todo 846: `a y` said back means no monster here matched `y` (captures
   * 057:5, 053:158, 002:382), not that the realm has no `a`. Retiring
   * `Attack` from it stopped every attack until the realm visit ended. The
   * control is a bare word said back, which still retires its command.
   */
  it('keeps a command whose argument matched nothing, and retires a bare word', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=489/MA=171]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    manager.send('a y\r');
    socket.write('You say "a y"\r\n[HP=489/MA=171]:' + PROMPT_REPAINT);
    await until(() => manager!.lines.some((line) => line.plain === 'You say "a y"'));
    manager.send('sea\r');
    socket.write('You say "sea"\r\n');
    await until(() => notices.includes(t('session.realm.commandUnavailable', { command: 'sea' })));

    expect(notices).not.toContain(t('session.realm.commandUnavailable', { command: 'a y' }));
    expect(manager.queue.enqueue({ command: 'a rat', priority: 'combat' })).toBe(true);
    expect(manager.queue.enqueue({ command: 'sea', priority: 'probe' })).toBe(false);
  });

  /*
   * How the MajorMUD lineage actually refuses it — measured on
   * bbs.bearfather.net 2026-09-05, where `rm` came back `Your command had no
   * effect.` privately rather than being spoken in the room. The sentence
   * names nothing, so the word is the status line's own echo.
   */
  it('learns it from MajorMUD’s quiet refusal, off the status line’s echo', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=40/MA=7]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    socket.write('[HP=40/MA=7]:rm' + PROMPT_REPAINT);
    socket.write('Your command had no effect.\r\n');
    await until(() => notices.includes(t('session.loop.locateUnavailable', { command: 'rm' })));

    // And that is the lineage as well, so `death` is never tried either.
    expect(manager.queue.enqueue({ command: 'death', priority: 'probe' })).toBe(false);
    // `pro` is not on the list — MajorMUD answers it, it just carries no
    // coordinates — so it is left alone.
    expect(manager.queue.enqueue({ command: 'pro', priority: 'probe' })).toBe(true);

    /*
     * The limit that makes it safe: the same sentence answers a word the realm
     * *does* have that did nothing — `med` for a class with no mana — so it
     * must not retire an arbitrary command the way a spoken refusal can.
     */
    socket.write('[HP=40/MA=7]:sea' + PROMPT_REPAINT);
    socket.write('Your command had no effect.\r\n');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.queue.enqueue({ command: 'sea', priority: 'probe' })).toBe(true);
  });

  /*
   * A command confusion threw away — todo 02, reported 2026-09-06.
   *
   * `ActionFigure.CheckConfusion` discards whatever was sent at the top of
   * `Player.HandleCommand`, so nothing ran. Two facts follow and both are
   * driven from the echo, because the sentence names nothing: no room is
   * coming, and the decision that produced the command still holds. In the
   * report a loop's `e` was fumbled, nothing re-sent it, and the walk waited
   * out its eight-second deadline and gave up.
   */
  it('sends an automated command again when the realm throws it away', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    const written: string[] = [];
    socket.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
    manager.queue.enqueue({ command: 'e', priority: 'movement' });
    await until(() => written.join('').includes('e'));

    socket.write('[HP=134/MA=24]:e' + PROMPT_REPAINT);
    socket.write('You fumble in confusion!\r\n');
    await until(() => notices.includes(t('automation.queue.fumbledResend', { command: 'e' })));

    /*
     * And sent again once the server's own fumble delay has passed. The
     * prompts are what release the acknowledgement credit the entry probe is
     * holding, exactly as they do in a real session.
     */
    for (let tick = 0; tick < 8; tick += 1) {
      socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(written.filter((chunk) => chunk.trim() === 'e')).toHaveLength(2);
  });

  /*
   * `GMUDInGameState.Process` at twenty queued: the slow-down line, then this,
   * and the command dropped (todo 65). The same two facts as a fumble.
   */
  it('sends an automated command again when the realm ignores it for typing too quickly', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    const written: string[] = [];
    socket.on('data', (chunk: Buffer) => written.push(chunk.toString('utf8')));
    manager.queue.enqueue({ command: 'e', priority: 'movement' });
    await until(() => written.join('').includes('e'));

    socket.write('[HP=134/MA=24]:e' + PROMPT_REPAINT);
    socket.write("Why don't you slow down for a few seconds?\r\n");
    socket.write('You are typing too quickly - command ignored\r\n');
    await until(() => notices.includes(t('automation.queue.fumbledResend', { command: 'e' })));
  });

  /*
   * Rayzor on Paradigm, 2026-11-10: a walk's `sn` went out behind the username
   * and the server read it as the password.
   */
  it('takes nothing automated at a login prompt, and takes it after the status line', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('Please enter your password: ');
    await until(() => manager!.character.phase === 'authenticating');
    expect(manager.queue.offer({ command: 'sn', priority: 'movement' })).toBe('not-in-realm');

    socket.write('\r\n[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(manager.queue.offer({ command: 'sn', priority: 'movement' })).toBe('queued');
  });

  /*
   * Not a person's own typing. The queue never sees it, and the echo is what
   * says which of the two the fumbled command was.
   */
  it('does not replay an automated command when the player’s own was fumbled', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=134/MA=24]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    manager.queue.enqueue({ command: 'e', priority: 'movement' });
    await new Promise((resolve) => setTimeout(resolve, 25));

    socket.write('[HP=134/MA=24]:bank' + PROMPT_REPAINT);
    socket.write('You fumble in confusion!\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(notices.some(composes('automation.queue.fumbledResend'))).toBe(false);
  });

  /*
   * The lineage answers the question the first try would have answered, and
   * the first try is the broadcast. Once a tell has said MajorMUD, every
   * GreaterMUD-only command is refused without ever being sent.
   */
  it('refuses a GreaterMUD-only command outright once the lineage is known', async () => {
    const { sink, notices } = collect();
    manager = build(sink);
    await manager.connect(dial());
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    /*
     * `rm` spoken aloud is both facts at once: this realm has no `rm`, and a
     * realm with no `rm` is the MajorMUD lineage. The second is the one under
     * test — `death` is never sent at all, so the refusal that would have taught
     * it is never spent.
     */
    socket.write('You say "rm"\r\n');
    await until(() => notices.includes(t('session.loop.locateUnavailable', { command: 'rm' })));

    expect(manager.queue.enqueue({ command: 'death', priority: 'probe' })).toBe(false);
    // Never sent, so the notice does not say the room heard it.
    expect(notices).toContain(t('session.realm.commandMissing', { command: 'death' }));
    // A command both lineages have is untouched, and so is `pro` — measured
    // present on MajorMUD, carrying no coordinates rather than no answer.
    expect(manager.queue.enqueue({ command: 'st', priority: 'probe' })).toBe(true);
    expect(manager.queue.enqueue({ command: 'pro', priority: 'probe' })).toBe(true);
  });
});

/*
 * What this character costs to move, as the router prices it — todo 00,
 * 2026-09-06.
 *
 * The whole of that todo is the router learning to read seven conditions, and
 * every one of them is worthless if the facts never arrive: a price computed
 * against `raceId: undefined` is the flat discouragement it replaced, and it
 * would look identical in `WorldGraph`'s own tests, which hand the traveller
 * in. `travellerNow` is the join, and until now nothing exercised it — the
 * class join shipped with todo 03 untested at this level for the same reason.
 *
 * So this drives the four facts in over the wire, in the blocks the server
 * actually prints them in, and asks the manager for the traveller.
 */
describe('what this character costs to move', () => {
  /**
   * One room, and the tables the joins read: the `Races` and `Classes` rows a
   * stat sheet's words resolve against, and the two item rows a pack's names
   * do.
   */
  const tabled = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-traveller-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({
            v: 23,
            source: 'test',
            rooms: 1,
            generatedAt: 'x',
            races: [{ id: 13, n: 'Kang', ab: [[21, 100]] }],
            classes: [{ id: 3, n: 'Paladin' }],
            items: [
              { id: 191, n: 'rope and grapple' },
              { id: 1124, n: 'bone key' }
            ]
          }),
          JSON.stringify({ m: 1, r: 1, n: 'Only Room', x: {} })
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  it('joins the sheet, the roster and the pack to what the router prices', async () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);

    // The sheet, which names the class and the race in the realm's own words.
    socket.write(
      'Name: Festus Marcus                    Lives/CP:      9/1\r\n' +
        'Race: Kang        Exp: 792666          Perception:     62\r\n' +
        'Class: Paladin    Level: 10            Stealth:         0\r\n' +
        'Hits:   148/148   Armour Class:  46/5  Thievery:        0\r\n' +
        'Mana:     5/26    Spellcasting: 66     Traps:           0\r\n'
    );
    // The status line is what closes a block, exactly as it does on the wire.
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.race === 'Kang');

    // The pack, and the keys, which the server prints as two listings.
    socket.write(
      'You are carrying rope and grapple, 6 torch.\r\n' +
        'You have the following keys: bone key.\r\n' +
        'Wealth: 47000 copper farthings\r\n' +
        'Encumbrance: 1744/4128 - Medium [42%]\r\n'
    );
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.inventory.keys.length === 1);

    // The roster, which is the only place the character's own standing appears.
    socket.write(
      '         Current Adventurers\r\n' +
        '         ===================\r\n' +
        '\r\n' +
        '    Good Festus Marcus         -  Squire \r\n'
    );
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.online.length > 0);

    const traveller = manager.reach.travellerNow(manager.character);
    expect(traveller.classId).toBe(3);
    expect(traveller.raceId).toBe(13);
    expect(traveller.alignment).toBe('Good');
    // Both listings, and only the names this realm can place: `6 torch` is not
    // in its item table and says nothing rather than guessing a row.
    expect(traveller.keys?.slice().sort((a, b) => a - b)).toEqual([191, 1124]);
    // And that the list is an answer rather than a silence, which is what lets
    // the router treat a missing item as a wall.
    expect(traveller.packKnown).toBe(true);
    expect(manager.character.inventory.listedAt).not.toBeNull();
    // A Kang's race row is ImmuPoison 100, which a poison-typed room spell's damage is 0 at.
    expect(traveller.ward).toMatchObject({ poisonImmune: true, poisonProof: true });
  });

  /*
   * And the negative, which is the state every session starts in: nothing has
   * been read, so every one of them is *nobody has said* — which the router
   * discourages and never prunes.
   */
  it('says nothing about a character nothing has been read for', async () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: []
      }
    });
    const traveller = manager.reach.travellerNow(manager.character);
    expect(traveller.classId).toBeNull();
    expect(traveller.raceId).toBeNull();
    expect(traveller.alignment).toBeNull();
    expect(traveller.ward).toMatchObject({ poisonImmune: false, poisonProof: false });
    expect(traveller.keys).toEqual([]);
    /*
     * And the empty pack is a **silence**, not a claim. This is the state every
     * session starts in, and it is the one an `items: []` alone cannot tell
     * from a character genuinely carrying nothing — get it backwards and the
     * 157 exits gated on a rope shut against everybody who has never typed `i`.
     */
    expect(traveller.packKnown).toBe(false);
  });

  /*
   * And which of the two door skills the walker will spend: it picks only
   * under Auto-Pick Locks and bashes only under Auto-Bash Doors, so a route
   * planned on a switched-off skill walks up to a door and stops there. The
   * lap's traveller is the same statement, so a leg is priced alike.
   */
  it('tells the router which door skills the walker may use', () => {
    const world = tabled();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: false,
        onEnterRealm: [],
        rules: [],
        movement: { ...DEFAULT_CONFIG.automation.movement, pickLocks: false, bashDoors: true }
      }
    });
    const forcing = { pick: false, bash: true, search: true, levers: true, disarm: true };
    expect(manager.reach.travellerNow(manager.character).forcing).toEqual(forcing);
    expect(manager.lap.lapTraveller(manager.character).forcing).toEqual(forcing);
  });

  /*
   * 2026-10-01: the trainer routes a plan prices are kept while this stays
   * the same, so it is the whole traveller, the sets included, but the copper
   * and the buffs, which move on every kill and cast.
   */
  it('says what decides where a route can go in one key that moves with the traveller', () => {
    const { sink } = collect();
    manager = build(sink, { world: tabled() });
    const errands = manager['errands'];
    const base = manager.character;
    const state = { ...base, inventory: { ...base.inventory, wealth: 10 } };
    const key = errands.reachKey(state);
    expect(errands.reachKey(state)).toBe(key);
    // Copper that pays no toll it did not pay before moves nothing.
    expect(errands.reachKey({ ...state, inventory: { ...state.inventory, wealth: 11 } })).toBe(key);
    // Nor does an item no exit asks for (2026-10-02: a staff bought every 12 s).
    expect(errands.reachKey({ ...state, inventory: { ...state.inventory, rows: [999_999] } })).toBe(
      key
    );
    // Nor a room run from, which only a trip's route goes round (todo 19).
    errands.shun('1/2');
    expect(errands.reachKey(state)).toBe(key);
    expect(errands.reachKey({ ...state, progress: { ...state.progress, level: 31 } })).not.toBe(
      key
    );
  });

  /*
   * 2026-10-06: a hidden exit wanting several items states each on an action,
   * and only the first was in the key, so carrying the pearl (Paradigm's
   * 17/3042) moved nothing and a kept sweep or trainer route stayed shut.
   */
  it('moves the key for every item a way asks for, not only the first', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gates-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const action = (item: number): object => ({
      say: ['put it in hole'],
      item,
      at: { map: 1, room: 1 }
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({
            v: 23,
            source: 'test',
            rooms: 2,
            generatedAt: 'x',
            items: [
              { id: 1921, n: 'diamond' },
              { id: 1923, n: 'pearl' }
            ]
          }),
          JSON.stringify({
            m: 1,
            r: 1,
            n: 'Shadowy Passage',
            x: {
              n: {
                m: 1,
                r: 2,
                i: 'Hidden/Needs 2 Actions, any order',
                a: [action(1921), action(1923)]
              }
            }
          }),
          JSON.stringify({ m: 1, r: 2, n: 'Beyond', x: {} })
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    const { sink } = collect();
    manager = build(sink, { world });
    const errands = manager['errands'];
    const base = manager.character;
    const key = errands.reachKey(base);
    expect(errands.reachKey({ ...base, inventory: { ...base.inventory, rows: [1921] } })).not.toBe(
      key
    );
    expect(errands.reachKey({ ...base, inventory: { ...base.inventory, rows: [1923] } })).not.toBe(
      key
    );
  });
});

/*
 * A lap walks the shortest way to its next stop, whatever waits on it
 * (2026-09-18). On bearfather a four-step leg to Dark Alley 1/1167 was planned
 * as 146 steps round a lair priced past half the health left — down a manhole
 * and through the Crumbling Tunnels, which nothing priced — and the lap died
 * there. The monsters on a loop are what it is walked for.
 */
describe('a lap walks the shortest way', () => {
  /** North through the den is two steps; round by the tunnels is four. */
  const den = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-lap-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Cave Mouth', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 4 } } },
      {
        m: 1,
        r: 2,
        n: 'Troll Den',
        x: { s: { m: 1, r: 1 }, n: { m: 1, r: 3 } },
        lair: '(Max 2): 7,'
      },
      { m: 1, r: 3, n: 'Far Gallery', x: { s: { m: 1, r: 2 }, e: { m: 1, r: 6 } } },
      { m: 1, r: 4, n: 'Side Tunnel', x: { w: { m: 1, r: 1 }, n: { m: 1, r: 5 } } },
      { m: 1, r: 5, n: 'Damp Tunnel', x: { s: { m: 1, r: 4 }, n: { m: 1, r: 6 } } },
      { m: 1, r: 6, n: 'Upper Tunnel', x: { s: { m: 1, r: 5 }, w: { m: 1, r: 3 } } }
    ];
    const header = {
      v: 32,
      source: 'test',
      rooms: rooms.length,
      generatedAt: 'x',
      mobs: [
        {
          n: 'cave troll',
          hp: 500,
          i: [7],
          d: 'h',
          ac: 50,
          xp: 1000,
          pf: [{ a: [[1, 1, 200, 40, 80, 250, 0]], c: [] }]
        }
      ]
    };
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [JSON.stringify(header), ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** In the realm, placed by `rm`'s answer, with a reader for what reached the wire. */
  async function standingIn(
    location: string,
    walk: Partial<AutomationConfig['walk']> = {}
  ): Promise<{ world: WorldGraph; socket: net.Socket; wire: () => string }> {
    const world = den();
    const { sink } = collect();
    manager = build(sink, {
      world,
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        walk: { ...DEFAULT_CONFIG.automation.walk, ...walk },
        onEnterRealm: [],
        rules: []
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 20/20 [100%]\r\n');
    socket.write('[HP=20]:' + PROMPT_REPAINT);
    socket.write(location);
    await until(() => manager!.character.room.number !== null);
    return { world, socket, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  it('goes through the lair a route the player asked for would go round', async () => {
    const { world, wire } = await standingIn(
      'Location:            1,1\r\nCave Mouth\r\nObvious exits: north, east\r\n'
    );

    // Positive control: priced as a person's route is, the den is walked round.
    const priced = world.route('1/1', '1/3', manager!.reach.travellerNow(manager!.character));
    expect(priced.steps.map((step) => step.command)).toEqual(['e', 'n', 'n', 'w']);

    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Far Gallery' }, { room: 'Cave Mouth' }] },
        manager!.character
      )
    ).toBeNull();
    await until(() => /\b[ne]\r\n/.test(wire()));
    expect(wire()).toMatch(/\bn\r\n/);
    expect(wire()).not.toMatch(/\be\r\n/);
  });

  /*
   * And the resume measures the wander the same way, or it quotes a detour the
   * leg will never take: from Far Gallery the lap's way to Cave Mouth is two
   * steps, one fewer than from the room it stopped in; priced, it is four.
   */
  it('measures a stopped lap’s wander by the way it will walk', async () => {
    const { socket, wire } = await standingIn(
      'Location:            1,6\r\nUpper Tunnel\r\nObvious exits: south, west\r\n',
      { resumeAskSteps: 0 }
    );
    // Started mid-fight, so the lap waits and sends nothing: stopped in Upper
    // Tunnel, heading for Cave Mouth.
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Cave Mouth' }, { room: 'Far Gallery' }] },
        manager!.character
      )
    ).toBeNull();
    manager!.stopMoving();
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);

    manager!.send('w\r');
    await until(() => /\bw\r\n/.test(wire()));
    socket.write('Far Gallery\r\nObvious exits: south, east\r\n');
    await until(() => manager!.character.room.number === 3);

    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    await until(() => /\bs\r\n/.test(wire()));
  });
});

describe('starting and stopping a movement', () => {
  /** Forty rooms in a line, `1/1` at the south end and `1/40` at the north. */
  const corridor = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-moving-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = Array.from({ length: 40 }, (_unused, index) => {
      const r = index + 1;
      return {
        m: 1,
        r,
        // Two rooms share a name, as thirteen are called Town Gates.
        n: r === 25 || r === 27 ? 'Town Gates' : `Room ${r}`,
        x: {
          ...(r < 40 ? { n: { m: 1, r: r + 1 } } : {}),
          ...(r > 1 ? { s: { m: 1, r: r - 1 } } : {})
        }
      };
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** In the realm at the north end of the corridor. */
  async function atTheNorthEnd(automation: AutomationConfig = quiet): Promise<{
    socket: net.Socket;
    world: WorldGraph;
    notices: string[];
  }> {
    const world = corridor();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,40\r\nRoom 40\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 40);
    return { socket, world, notices };
  }

  /**
   * Puts the character somewhere else without walking it there. The exits are
   * the room's own: a nameless block printing one the room lacks is not kept
   * as that room (todo 151).
   */
  async function standIn(socket: net.Socket, room: number): Promise<void> {
    const exits = [room > 1 ? 'south' : null, room < 40 ? 'north' : null].filter(Boolean);
    socket.write(
      `Location:            1,${room}\r\nRoom ${room}\r\nObvious exits: ${exits.join(', ')}\r\n`
    );
    await until(() => manager!.character.room.number === room);
  }

  it('picks a stopped route back up from where the character is standing', async () => {
    const { socket, world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
    manager!.stopMoving();
    expect(manager!.walker.progress.status).toBe('stopped');

    // One step of it was walked by hand, so the route it picks back up is one
    // step shorter than the one it stopped: planned afresh, never replayed.
    await standIn(socket, 39);
    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 1 });
  });

  /*
   * The length of the route is not the question — how much *further away* the
   * character is than when it stopped is. A route somebody stopped at the top
   * of and never left must never ask, however long it is.
   */
  it('asks nothing about a long route the character has not wandered off', async () => {
    const { world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/1'))).toBeNull();
    expect(manager!.walker.progress.total).toBe(39);
    manager!.stopMoving();
    expect(manager!.startMoving(null, null)).toEqual({ started: true });
  });

  it('asks before walking a wandered character back to its route', async () => {
    const { socket, world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
    manager!.stopMoving();
    // Thirty-seven steps from the two it still owed: thirty-five further away
    // than it was, over the thirty `resumeAskSteps` allows.
    await standIn(socket, 1);
    expect(manager!.startMoving(null, null)).toEqual({
      confirm: { kind: 'route', name: 'Room 38', steps: 35 }
    });
    // Nothing was sent on the strength of a question.
    expect(manager!.walker.progress.status).toBe('stopped');

    expect(manager!.startMoving(null, 35)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 37 });
  });

  /*
   * A plan is drawn from where the character stood when it was drawn, and a
   * lap, a party leader or a retreat moves it between the drawing and the
   * press. `Walker.start` refuses such a plan — its first step leaves a room
   * the character is not in — and that refusal used to be the whole answer,
   * which left the panel's only button having just failed and no way forward
   * but drawing the same plan again by hand. It is drawn again here instead.
   */
  it('redraws a plan the character strayed a few rooms from, and walks it', async () => {
    const { socket, world, notices } = await atTheNorthEnd();
    const plan = world.route('1/40', '1/30');
    expect(plan.steps).toHaveLength(10);

    // Five rooms down the corridor, and the way on from here asks for nothing
    // the old way did not.
    await standIn(socket, 35);
    expect(manager!.walkPlan(plan)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      total: 5,
      stoppedShort: false,
      arrivalAt: null
    });
    // Said out loud: the steps walked are not the steps that were read.
    expect(notices.some(composes('session.walk.replanned'))).toBe(true);
  });

  /*
   * And a character that has gone a long way is walked too (the user,
   * 2026-12-10): a lap moves it twenty rooms while the panel is open, and the
   * way from there asks for nothing new. It used to come back to be read.
   */
  it('walks the plan again from twenty rooms along', async () => {
    const { socket, world, notices } = await atTheNorthEnd();
    const plan = world.route('1/40', '1/30');
    await standIn(socket, 20);

    expect(manager!.walkPlan(plan)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 10 });
    expect(notices.some(composes('session.walk.replanned'))).toBe(true);
  });

  /*
   * Todo 157: *Stop before entering* hands in the way one short and the room
   * it stops before. A redraw is drawn to that room and walked one short of
   * it; drawn to the room before, it stopped two short.
   */
  it('walks a stop-short plan redrawn from far along to the room before', async () => {
    const { socket, world } = await atTheNorthEnd();
    const short = stoppedBefore(world.route('1/40', '1/30'));
    await standIn(socket, 20);

    expect(manager!.walkPlan(short)).toEqual({ started: true });
    // Room 20 to Room 29: nine steps, and the walk says it stops short.
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      total: 9,
      stoppedShort: true
    });
  });

  it('walks a stop-short plan redrawn quietly to the room before', async () => {
    const { socket, world } = await atTheNorthEnd();
    await standIn(socket, 35);
    const short = stoppedBefore(world.route('1/40', '1/30'));
    expect(manager!.walkPlan(short)).toEqual({ started: true });
    // Room 35 to Room 31: four steps, not the five into Room 30.
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      total: 4,
      stoppedShort: true
    });
  });

  /*
   * Todo 03: automation turned off to log a hurt character back in, then a
   * room picked to run to. The press turns it back on, read back before the
   * first step, so the step goes out now.
   */
  it('turns automation back on to walk a route the player pressed', async () => {
    const world = corridor();
    const { sink, notices } = collect();
    const switched: boolean[] = [];
    manager = build(
      {
        ...sink,
        switchAutomationNow: (name, on) => {
          switched.push(on);
          if (name === 'automation') {
            manager!.configure({ ...quiet, enabled: on }, DEFAULT_CONFIG.connection.login);
          }
          return true;
        }
      },
      { world, automation: { ...quiet, enabled: false } }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,40\r\nRoom 40\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 40);

    expect(manager.walkPlan(world.route('1/40', '1/38'))).toEqual({ started: true });
    expect(switched).toEqual([true]);
    expect(manager.walker.progress).toMatchObject({ status: 'walking', total: 2 });
    expect(notices.some(composes('session.walk.automationOn'))).toBe(true);
    await until(() => Buffer.concat(chunks).toString('latin1').includes('s\r\n'));
  });

  /* A plan drawn from where the character is standing is walked untouched. */
  it('leaves a plan that still starts here alone', async () => {
    const { world, notices } = await atTheNorthEnd();
    expect(manager!.walkPlan(world.route('1/40', '1/38'))).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 2 });
    expect(notices.some(composes('session.walk.replanned'))).toBe(false);
  });

  /*
   * Festus on OCI, 2026-11-21: Cretin had died the day before, dropped out of
   * the party and sent `@wait (HP's too low)` with nothing moving, and never
   * sent `@ok`. That wait was still kept when Grogu was knocked flat on a
   * route, so Grogu's `@ok` printed "Grogu is ready." and the route stayed
   * stopped until Stop and Play were pressed. The corridor's rooms are named
   * with digits, which no room name carries, so each is placed by `rm`'s line.
   */
  it("walks a route on at a held member's @ok, after another member's @wait that stopped nothing", async () => {
    const paces: AutomationConfig['remotes']['players'][string] = {
      allow: ['wait', 'held', 'ok'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    };
    const { socket, world, notices } = await atTheNorthEnd({
      ...quiet,
      remotes: { ...quiet.remotes, enabled: true, players: { cretin: paces, grogu: paces } }
    });
    const prompt = '[HP=100/MA=50]:' + PROMPT_REPAINT;
    const said = (key: 'followerWait' | 'followerReady', from: string): boolean =>
      notices.includes(t(`automation.remotes.${key}`, { from }));

    socket.write("Cretin telepaths: @wait (HP's too low)\r\n" + prompt);
    await until(() => said('followerWait', 'Cretin'));

    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    const room = 'Room 39\r\nAlso here: Grogu.\r\nObvious exits: north, south\r\n';
    const placed = 'Location:            1,39\r\n' + prompt;
    socket.write(room + '*Combat Engaged*\r\n' + prompt + placed);
    await until(() => manager!.character.room.number === 39 && manager!.character.inCombat);
    socket.write("Grogu telepaths: @wait (can't move)\r\n" + prompt);
    await until(() => manager!.walker.progress.status === 'stopped');
    socket.write('Grogu telepaths: @held\r\n' + prompt);
    socket.write('*Combat Off*\r\n' + prompt + room + prompt + placed);
    await until(() => manager!.character.inCombat === false);

    socket.write('Grogu telepaths: @ok\r\n' + prompt);
    await until(() => said('followerReady', 'Grogu'));
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', destination: 'Room 30' });
  });

  /*
   * A lap's leg is short only once the lap is being walked: the first leg of a
   * lap across the realm is a journey. So the lap measures what the route
   * measures — how much further away the character is than when it stopped —
   * and a lap stopped for a breath and started again from the same room asks
   * nothing, however far its leg still had to go (todo 03).
   */
  it('asks nothing about a long leg the character has not wandered off', async () => {
    await atTheNorthEnd();
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Room 1' }, { room: 'Room 2' }] },
        manager!.character
      )
    ).toBeNull();
    // Thirty-nine steps to the first stop, well past the thirty `resumeAskSteps`
    // allows, and every one of them the lap's own business.
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 39 });

    manager!.stopMoving();
    expect(manager!.startMoving('lap', null)).toEqual({ started: true });
    expect(manager!.loops.progress.status).toBe('running');
  });

  it('asks before walking a wandered character back to its lap', async () => {
    const { socket } = await atTheNorthEnd();
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
        manager!.character
      )
    ).toBeNull();
    manager!.stopMoving();
    // Two steps from the stop it was heading for when it stopped, thirty-seven
    // from where the character has since been put: thirty-five further away.
    await standIn(socket, 1);
    expect(manager!.startMoving('lap', null)).toEqual({
      confirm: { kind: 'loop', name: 'lap', steps: 35 }
    });
    expect(manager!.loops.progress.status).toBe('stopped');

    expect(manager!.startMoving('lap', 35)).toEqual({ started: true });
    expect(manager!.loops.progress.status).toBe('running');
  });

  /*
   * A lap keeps its place through a stop, and the same play resumes it. The
   * name the picker holds is the lap already stopped, which is what makes it a
   * resume rather than a fresh start — a different name would start that one.
   */
  it('stops a lap and its leg together, and resumes the same lap', async () => {
    await atTheNorthEnd();
    expect(
      manager!.loops.start(
        { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
        manager!.character
      )
    ).toBeNull();
    expect(manager!.walker.progress.status).toBe('walking');

    manager!.stopMoving();
    expect(manager!.loops.progress).toMatchObject({ status: 'stopped', name: 'lap', stop: 1 });
    expect(manager!.walker.progress.status).toBe('stopped');

    expect(manager!.startMoving('lap', null)).toEqual({ started: true });
    expect(manager!.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
  });

  /*
   * One movement at a time. A route asked for while a lap runs used to start
   * both: `Walker.start` supersedes the leg silently, so the lap sat waiting
   * for a leg that was never coming and then read the route's arrival as its
   * own.
   */
  it('stops a running lap when the player asks for a route', async () => {
    const { world } = await atTheNorthEnd();
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
      manager!.character
    );
    expect(manager!.loops.progress.status).toBe('running');

    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    expect(manager!.loops.progress).toMatchObject({
      status: 'stopped',
      reason: t('session.loop.stoppedForRoute')
    });
    // And the lap is left where it was, for the play that picks it back up.
    expect(manager!.loops.progress.name).toBe('lap');
    expect(manager!.movement).toEqual({
      kind: 'route',
      moving: true,
      resumable: false,
      onTrack: true
    });
  });

  it('refuses play while the character is already moving', async () => {
    const { world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    expect(manager!.startMoving(null, null)).toEqual({
      refused: t('session.move.alreadyMoving')
    });
  });

  it('refuses play when nothing has been walked at all', async () => {
    await atTheNorthEnd();
    expect(manager!.startMoving(null, null)).toEqual({
      refused: t('session.move.nothingToResume')
    });
  });

  /*
   * Agreeing to a journey is agreeing to *that* journey.
   *
   * `confirmed` is the figure the player was shown, not a flag: the prompt
   * sits open, the character is killed and reborn somewhere else, and *walk it
   * back* would otherwise be a blank cheque for a walk across the realm — the
   * exact sequence the prompt's own words describe.
   */
  it('asks again when the journey has grown since it was agreed to', async () => {
    const { socket, world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
    manager!.stopMoving();
    await standIn(socket, 5);
    const asked = manager!.startMoving(null, null);
    expect(asked).toMatchObject({ confirm: { steps: 31 } });

    // Further away than the figure that was agreed to: asked afresh, and
    // nothing walked on the strength of the old answer.
    await standIn(socket, 1);
    expect(manager!.startMoving(null, 31)).toEqual({
      confirm: { kind: 'route', name: 'Room 38', steps: 35 }
    });
    expect(manager!.walker.progress.status).toBe('stopped');
    // The figure it was actually shown walks it.
    expect(manager!.startMoving(null, 35)).toEqual({ started: true });
  });

  /*
   * A lap that was stopped keeps its place, so the walker is left holding the
   * leg it was walking — and that stopped route is the lap's own footwork.
   * Reported as a route it would take the card, and play would walk the leg
   * rather than resume the lap.
   */
  it('picks the lap back up rather than the leg it left stopped', async () => {
    await atTheNorthEnd();
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
      manager!.character
    );
    manager!.stopMoving();
    expect(manager!.walker.progress).toMatchObject({ status: 'stopped', asked: false });
    expect(manager!.movement).toEqual({
      kind: 'loop',
      moving: false,
      resumable: true,
      onTrack: false
    });
    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    expect(manager!.loops.progress).toMatchObject({ status: 'running', name: 'lap' });
  });

  /*
   * And the other way round: a route the player asked for stopped the lap, so
   * when *it* stops the card has to go on reporting it. Drawn as the lap it
   * displaced, the route's reason would be unreadable and play would walk away
   * from where the player was going.
   */
  it('keeps reporting a route that displaced a lap, once it stops too', async () => {
    const { world } = await atTheNorthEnd();
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] },
      manager!.character
    );
    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    manager!.stopMoving();
    expect(manager!.movement).toEqual({
      kind: 'route',
      moving: false,
      resumable: true,
      onTrack: false
    });
    expect(manager!.walker.progress.asked).toBe(true);
  });

  /* Todo 15: `@stop` and `@rego`, the same Stop and Play on another player's word. */
  describe("on another player's word", () => {
    const granted: AutomationConfig = {
      ...quiet,
      remotes: {
        ...quiet.remotes,
        enabled: true,
        party: [],
        players: {
          brackle: {
            allow: ['stop', 'rego', 'loop', 'goto', 'comeback-room'],
            deny: [],
            allowAll: false,
            autoInvite: false,
            ...NO_PEER_GRANT
          }
        }
      },
      loops: [
        { name: 'Corridor: Middle Rooms', stops: [{ room: 'Room 20 1/20' }, { room: 'Room 22' }] },
        { name: 'Corridor: South Rooms', stops: [{ room: 'Room 2 1/2' }, { room: 'Room 4' }] }
      ]
    };

    it('stops a route, and walks it again from far away on @rego without asking', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.walker.progress.status === 'stopped');
      expect(manager!.walker.progress.reason).toBe(personStop('Brackle'));
      await until(() => sent().includes('/Brackle {ok}'));

      // Thirty-five steps further away than it stopped: Play would ask first.
      await standIn(socket, 1);
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.walker.progress.status === 'walking');
      expect(manager!.walker.progress.total).toBe(37);
      await until(() => sent().split('/Brackle {ok}').length === 3);
      expect(notices).toContain(
        t('session.remotes.regoResumed', { who: 'Brackle', name: 'Room 38' })
      );
    });

    it('resumes a stopped lap on @rego', async () => {
      const { socket } = await atTheNorthEnd(granted);
      expect(
        manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
      ).toEqual({ started: true });
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.loops.progress.status === 'stopped');
      expect(manager!.loops.progress.reason).toBe(personStop('Brackle'));
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.loops.progress.status === 'running');
    });

    /* A stop the player pressed is theirs to end, as `@ok` leaves it alone. */
    it('resumes nothing the player stopped, and says so', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
      manager!.stopMoving();
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => notices.includes(t('session.remotes.regoNothing', { who: 'Brackle' })));
      expect(manager!.walker.progress.status).toBe('stopped');
      expect(sent()).not.toContain('{ok}');
    });

    /* Todo 16: `@loop` by name or by start room, as the palette starts one. */
    it('starts a loop by part of its name, says who, and @stop and @rego work on it', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @loop middle rooms\r\n');
      await until(() => manager!.loops.progress.status === 'running');
      expect(manager!.loops.progress.name).toBe('Corridor: Middle Rooms');
      await until(() => sent().includes('/Brackle {ok}'));
      expect(notices).toContain(
        t('session.remotes.loopStarted', { who: 'Brackle', name: 'Corridor: Middle Rooms' })
      );
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.loops.progress.status === 'stopped');
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.loops.progress.status === 'running');
    });

    it('takes a running route off for a loop named by its start room, out loud', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      expect(manager!.walkRoute(world.route('1/40', '1/38'))).toBeNull();
      socket.write('Brackle telepaths: @loop 1/2\r\n');
      await until(() => manager!.loops.progress.status === 'running');
      expect(manager!.loops.progress.name).toBe('Corridor: South Rooms');
      expect(notices).toContain(
        t('session.remotes.loopReplaced', {
          who: 'Brackle',
          name: 'Corridor: South Rooms',
          was: 'Room 38'
        })
      );
    });

    it('starts nothing when several loops match, and lists them', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @loop rooms\r\n');
      const said = t('session.remotes.loopSeveral', {
        who: 'Brackle',
        request: 'rooms',
        count: 2,
        names: 'Corridor: Middle Rooms; Corridor: South Rooms'
      });
      await until(() => notices.includes(said));
      expect(manager!.loops.progress.status).toBe('idle');
      expect(sent()).not.toContain('{ok}');
    });

    /* Todo 17: `@goto` reads a room the way a loop stop names one. */
    it('walks to a room by name, says who sent it, and @stop and @rego work on it', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @goto Room 36\r\n');
      await until(() => manager!.walker.progress.status === 'walking');
      expect(manager!.walker.progress).toMatchObject({ destination: 'Room 36', total: 4 });
      await until(() => sent().includes('/Brackle {ok}'));
      expect(notices).toContain(
        t('session.remotes.gotoWalking', {
          who: 'Brackle',
          stepCount: 4,
          room: 'Room 36',
          address: '1/36'
        })
      );
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => manager!.walker.progress.status === 'stopped');
      socket.write('Brackle telepaths: @rego\r\n');
      await until(() => manager!.walker.progress.status === 'walking');
    });

    it('settles a shared name by its map/room, and takes a running lap off out loud', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      expect(
        manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
      ).toEqual({ started: true });
      socket.write('Brackle telepaths: @goto Town Gates 1/27\r\n');
      await until(() => manager!.walker.progress.destination === 'Town Gates');
      expect(manager!.loops.progress.status).toBe('stopped');
      expect(manager!.walker.progress.total).toBe(13);
      expect(notices).toContain(
        t('session.remotes.gotoReplaced', {
          who: 'Brackle',
          stepCount: 13,
          room: 'Town Gates',
          address: '1/27',
          was: 'lap'
        })
      );
    });

    it('walks nothing for a name several rooms share, and lists them', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @goto town gates\r\n');
      const said = t('session.remotes.gotoSeveral', {
        who: 'Brackle',
        request: 'town gates',
        count: 2,
        addresses: '1/25, 1/27'
      });
      await until(() => notices.includes(said));
      expect(manager!.walker.progress.status).toBe('idle');
      expect(sent()).not.toContain('{ok}');
    });

    /* MegaMUD's four-letter room codes are not read: `BFOT` is a name nothing holds. */
    it('walks nothing for a room nothing is called, a room code included', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @goto BFOT\r\n');
      const said = t('session.remotes.gotoNone', { who: 'Brackle', request: 'BFOT' });
      await until(() => notices.includes(said));
      expect(manager!.walker.progress.status).toBe('idle');
      expect(sent()).not.toContain('{ok}');
    });

    /* Rayzor, 2026-10-31: walked as a route of his own, the stopped lap was never gone on with. */
    it('walks to the address @comeback-room states, keeping the lap it stops', async () => {
      const { socket } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      expect(
        manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
      ).toEqual({ started: true });
      // Walked back for only somebody in the party (2026-12-18), listed here and standing elsewhere.
      socket.write(
        'The following people are in your travel party:\r\n' +
          '  Rayzor Blade                  (Priest)     [M: 18%] [H: 87%]  - Frontrank\r\n' +
          '  Brackle                       (Mystic)              [H:100%]  - Frontrank\r\n' +
          '[HP=100/MA=50]:' +
          PROMPT_REPAINT
      );
      await until(() => manager!.character.party.members.some((m) => m.name === 'Brackle'));
      socket.write('Brackle telepaths: @comeback-room 1/38\r\n');
      await until(() => manager!.walker.progress.destination === 'Room 38');
      await until(() => sent().includes('/Brackle {ok}'));
      expect(manager!.loops.progress.status).toBe('stopped');
      expect(manager!.walker.progress.asked).toBe(false);
    });

    /* Soul fought on one step from a held Rayzor, who teleported out as he came in (2027-01-01). */
    it('steps back at once for @comeback-room, out of the fight it is in', async () => {
      const { socket } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write(
        'The following people are in your travel party:\r\n' +
          '  Rayzor Blade                  (Priest)     [M: 18%] [H: 87%]  - Frontrank\r\n' +
          '  Brackle                       (Mystic)              [H:100%]  - Frontrank\r\n' +
          'Room 40\r\nAlso here: cave rat.\r\nObvious exits: south\r\n' +
          '*Combat Engaged*\r\nThe cave rat bites you for 1 damage!\r\n' +
          '[HP=99/MA=50]:' +
          PROMPT_REPAINT
      );
      await until(() => manager!.character.combat.attackers.length === 1);
      socket.write('Brackle telepaths: @comeback-room 1/38\r\n[HP=99/MA=50]:' + PROMPT_REPAINT);
      await until(() => manager!.walker.progress.destination === 'Room 38');
      // The server answers what was sent before the step.
      for (let n = 0; n < 5; n += 1) socket.write('[HP=99/MA=50]:' + PROMPT_REPAINT);
      await until(() => /(^|[\r\n])s\r/.test(sent()));
      expect(manager!.character.inCombat).toBe(true);
      expect(manager!.walker.progress.hold).toBeNull();
    });

    it('ends the walk back where the player starts a route of their own', async () => {
      const { socket, world, notices } = await atTheNorthEnd(granted);
      socket.write(
        'The following people are in your travel party:\r\n' +
          '  Rayzor Blade                  (Priest)     [M: 18%] [H: 87%]  - Frontrank\r\n' +
          '  Brackle                       (Mystic)              [H:100%]  - Frontrank\r\n' +
          '[HP=100/MA=50]:' +
          PROMPT_REPAINT
      );
      await until(() => manager!.character.party.members.some((m) => m.name === 'Brackle'));
      socket.write('Brackle telepaths: @comeback-room 1/38\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
      await until(() => manager!.automation.combatPaused);
      expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
      const reason = t('session.comeBack.ownRoute');
      expect(notices).toContain(t('session.comeBack.stopped', { who: 'Brackle', reason }));
      socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
      await until(() => !manager!.automation.combatPaused);
    });

    it('stops nothing when nothing is moving, and says so', async () => {
      const { socket, notices } = await atTheNorthEnd(granted);
      const sent = wire(socket);
      socket.write('Brackle telepaths: @stop\r\n');
      await until(() => notices.includes(t('session.remotes.stopNothing', { who: 'Brackle' })));
      expect(sent()).not.toContain('{ok}');
    });
  });

  /* One movement at a time from every door, not only from a route: a lap
     started from the palette takes the character off the route it was walking,
     out loud, rather than being superseded silently by its own first leg. */
  it('stops a route the player was walking when a lap is started', async () => {
    const { world } = await atTheNorthEnd();
    expect(manager!.walkRoute(world.route('1/40', '1/30'))).toBeNull();
    expect(
      manager!.startLoop({ name: 'lap', stops: [{ room: 'Room 38' }, { room: 'Room 36' }] })
    ).toEqual({ started: true });
    expect(manager!.loops.progress.status).toBe('running');
  });
});

/**
 * Back: one room the way the character came, per press.
 *
 * The trail is a list of rooms and the move that joined each pair, so going
 * back is a **route to the previous room** and never the opposite of the last
 * direction — the one-way corridor below is the whole reason. And the entry is
 * given up when the character arrives, so the second press goes one further
 * back rather than returning to where the first press started (todo 04).
 */
describe('stepping back the way the character came', () => {
  /**
   * Shore —n→ Cliff Path —e→ Lookout —w→ Shore: a ring walked one way only.
   * The step out of Shore has no opposite, which is what makes going back two
   * steps instead of one.
   */
  const ring = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-back-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Shore', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Cliff Path', x: { e: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'Lookout', x: { w: { m: 1, r: 1 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** Shore —n⇄s— Beach —n⇄s— Dunes: an ordinary corridor, walkable both ways. */
  const beach = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-back-line-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Shore', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Beach', x: { n: { m: 1, r: 3 }, s: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Dunes', x: { s: { m: 1, r: 2 } } }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n'
      )
    );
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return world;
  };

  /** On the shore, in the realm, with a prompt's credit to spend. */
  async function onTheShore(world = ring()): Promise<{
    socket: net.Socket;
    world: WorldGraph;
    wire: () => string;
    notices: string[];
  }> {
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: quiet });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nShore\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    return { socket, world, wire: () => Buffer.concat(chunks).toString('latin1'), notices };
  }

  /**
   * The step reaches the wire, and the room it lands in comes back.
   *
   * **Waiting for the command first is load-bearing**: the arriving room is
   * what *answers the expectation the step queued*, and a room block written
   * before the step is sent resolves off the map instead — which places the
   * character correctly and records no move, so nothing reaches the trail.
   *
   * The block is the name and its exits with no `Location:` line, for the same
   * reason: a stated location is a placement, and this is an arrival.
   */
  async function lands(
    socket: net.Socket,
    wire: () => string,
    command: string,
    name: string,
    exits: string
  ): Promise<void> {
    const before = wire().length;
    await until(() => wire().slice(before).includes(`${command}\r\n`));
    socket.write(`${name}\r\nObvious exits: ${exits}\r\n`);
    /*
     * And the prompt behind it, which every room block on the wire carries.
     * It is the credit the queue's *next* command waits on — without it a
     * fake host of three rooms is a session where the fourth command never
     * goes out, which is the harness's budget and not the client's.
     */
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === name);
  }

  it('asks before a back press becomes a journey, and walks it when agreed', async () => {
    const { socket, world, wire } = await onTheShore();
    expect(manager!.walkRoute(world.route('1/1', '1/2'))).toBeNull();
    await lands(socket, wire, 'n', 'Cliff Path', 'east');

    // No way back west: the ring is walked round, which is two steps.
    expect(manager!.stepBack(null)).toEqual({ confirm: { kind: 'back', name: 'Shore', steps: 2 } });
    // Nothing was sent on the strength of a question.
    expect(manager!.walker.progress.status).not.toBe('walking');

    expect(manager!.stepBack(2)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 2 });
  });

  /*
   * And the entry is given up on arrival. Without that, the walk back records
   * itself and the next press walks back over *that* — two rooms oscillating
   * for ever, which is the naive reverse under another name.
   */
  it('gives the step up on arrival, so the next press goes one further back', async () => {
    const { socket, world, wire } = await onTheShore(beach());
    expect(manager!.walkRoute(world.route('1/1', '1/3'))).toBeNull();
    await lands(socket, wire, 'n', 'Beach', 'north, south');
    await lands(socket, wire, 'n', 'Dunes', 'south');

    // One step south, the way the trail says it came.
    expect(manager!.stepBack(null)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      destinationRoom: { map: 1, room: 2 }
    });
    await lands(socket, wire, 's', 'Beach', 'north, south');

    // Not back to the Dunes it has just come from: one further back.
    expect(manager!.stepBack(null)).toEqual({ started: true });
    expect(manager!.walker.progress.destinationRoom).toEqual({ map: 1, room: 1 });
  });

  /* The user, 2026-11-07: after stepping back any number of rooms, Play resumes. */
  it('keeps the stopped route for Play after a step back, and walks it on', async () => {
    const { socket, world, wire } = await onTheShore(beach());
    expect(manager!.walkRoute(world.route('1/1', '1/3'))).toBeNull();
    await lands(socket, wire, 'n', 'Beach', 'north, south');
    manager!.stopMoving();

    expect(manager!.stepBack(null)).toEqual({ started: true });
    await lands(socket, wire, 's', 'Shore', 'north');
    expect(manager!.movement).toMatchObject({ kind: 'route', moving: false, resumable: true });

    expect(manager!.startMoving(null, null)).toEqual({ started: true });
    expect(manager!.walker.progress).toMatchObject({
      status: 'walking',
      destinationRoom: { map: 1, room: 3 }
    });
  });

  it('gives Back as the reason of a loop the party’s wait had stopped', async () => {
    const { socket, world, wire } = await onTheShore(beach());
    expect(manager!.walkRoute(world.route('1/1', '1/2'))).toBeNull();
    await lands(socket, wire, 'n', 'Beach', 'north, south');
    manager!.loops.start(
      { name: 'lap', stops: [{ room: 'Dunes' }, { room: 'Shore' }] },
      manager!.character
    );
    manager!.loops.stop('Waiting for Yang to rejoin the party', 'party-wait');
    manager!.walker.stop('Waiting for Yang to rejoin the party');

    expect(manager!.stepBack(null)).toEqual({ started: true });
    expect(manager!.loops.progress).toMatchObject({
      status: 'stopped',
      reason: t('session.back.stoppedForBack')
    });
  });

  it('refuses a back press with nothing behind the character', async () => {
    await onTheShore();
    expect(manager!.stepBack(null)).toEqual({ refused: t('session.back.nothingBehind') });
  });

  /** A route from the Shore to the Dunes pressed, and its first step on the wire unanswered. */
  async function walkingNorth(world: WorldGraph, wire: () => string): Promise<void> {
    expect(manager!.walkPlan(world.route('1/1', '1/3'))).toEqual({ started: true });
    await until(() => /(^|\n)n\r\n/.test(wire()));
  }

  /** The step's answer: the Beach as an arrival, and its prompt. */
  async function landsOnTheBeach(socket: net.Socket): Promise<void> {
    socket.write('Beach\r\nObvious exits: north, south\r\n');
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.name === 'Beach');
  }

  /*
   * A press made while a route is walking lands on an unanswered step: the
   * room on the books is the one being left, and `Walker.start` refuses a
   * plan made from it. The press is kept, and planned from the room the step
   * ends in (the user, 2026-12-10).
   */
  it('keeps a press made across an unanswered step and walks it where the step ends', async () => {
    const { socket, world, wire, notices } = await onTheShore(beach());
    await walkingNorth(world, wire);

    // The step north is on the wire, and this plan was drawn on the Shore too.
    expect(manager!.walkPlan(world.route('1/1', '1/3'))).toEqual({ started: true });
    expect(notices.some(composes('session.walk.pressKept'))).toBe(true);
    expect(notices.some(composes('session.walk.replanned'))).toBe(false);

    await landsOnTheBeach(socket);
    // Planned from the Beach: one step to the Dunes, where the Shore's plan had two.
    await until(() => notices.some(composes('session.walk.replanned')));
    expect(manager!.walker.progress).toMatchObject({ status: 'walking', total: 1 });
  });

  /* A Stop pressed while a press waits on its step drops the press, said. */
  it('drops a kept press when the player stops', async () => {
    const { socket, world, wire, notices } = await onTheShore(beach());
    await walkingNorth(world, wire);
    expect(manager!.walkPlan(world.route('1/1', '1/3'))).toEqual({ started: true });

    manager!.stopMoving();
    expect(notices.some(composes('session.walk.notResumed'))).toBe(true);
    await landsOnTheBeach(socket);
    expect(manager!.walker.progress.status).toBe('stopped');
    expect(notices.some(composes('session.walk.replanned'))).toBe(false);
  });
});

/*
 * A talk-box line of several commands (todo 04): `s;recover corpse;2d,6s`.
 * Queued at the player's own band and sent a prompt at a time, because the
 * realm drops the twentieth command it is handed at once, and each one goes
 * out down the path a keystroke takes, so it is the player's.
 */
describe('a talk-box line of several commands', () => {
  const paced: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    // Off: the player's own line goes whatever the master switch says.
    enabled: false,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    pacing: { window: 2, minGapMs: 10, ackTimeoutMs: 30_000 }
  };

  async function inTheRealm(automation: AutomationConfig = paced): Promise<{
    socket: net.Socket;
    sent: Array<{ command: string; source: string }>;
    notices: string[];
  }> {
    const sent: Array<{ command: string; source: string }> = [];
    const { sink, notices } = collect();
    manager = build(
      { ...sink, command: (command, source) => sent.push({ command, source }) },
      { automation }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    return { socket, sent, notices };
  }

  it('sends each command in turn, a prompt at a time, as the player’s own', async () => {
    const { socket, sent } = await inTheRealm();
    manager!.sendMacro('smile;2wave');
    await until(() => sent.length === 2);
    // The window is two, so the third waits for the realm to answer.
    expect(manager!.queue.snapshot.pending).toEqual([
      expect.objectContaining({ command: 'wave', priority: 'user', typed: true })
    ]);
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => sent.length === 3);
    expect(sent).toEqual([
      { command: 'smile', source: 'user' },
      { command: 'wave', source: 'user' },
      { command: 'wave', source: 'user' }
    ]);
  });

  it('expands an alias first, so a named macro goes out a prompt at a time (todo 74)', async () => {
    const { socket, sent } = await inTheRealm({
      ...paced,
      aliases: { ret: 'smile;2wave', kk: 'grin' }
    });
    // Positive control: a line that is no alias goes as typed.
    manager!.sendMacro('nod');
    await until(() => sent.length === 1);
    manager!.sendMacro('kk at all');
    await until(() => sent.length === 2);
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    manager!.sendMacro('ret');
    await until(() => sent.length === 4);
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => sent.length === 5);
    expect(sent.map((entry) => entry.command)).toEqual([
      'nod',
      'grin at all',
      'smile',
      'wave',
      'wave'
    ]);
  });

  it('refuses a line for a character that is not connected, out loud', () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: paced });
    manager.sendMacro('smile;wave');
    expect(notices).toContain(t('session.macro.offline'));
    expect(manager.queue.snapshot.depth).toBe(0);
  });

  it('refuses a line that stands for more than the ceiling, out loud', async () => {
    const { sent, notices } = await inTheRealm();
    const count = tuning().session.macroCommands + 1;
    manager!.sendMacro(`${count}s`);
    expect(notices).toContain(
      t('session.macro.tooMany', { count, limit: tuning().session.macroCommands })
    );
    expect(manager!.queue.snapshot.depth).toBe(0);
    expect(sent).toEqual([]);
  });

  it('drops what is still waiting at the box’s press, and at a death, and says so', async () => {
    const { socket, sent, notices } = await inTheRealm();
    manager!.sendMacro('4s');
    await until(() => sent.length === 2);
    manager!.dropTyped();
    expect(notices).toContain(t('session.macro.dropped.many', { count: 2 }));
    expect(manager!.queue.snapshot.depth).toBe(0);

    // Two still in flight, so all three of these wait.
    manager!.sendMacro('3n');
    expect(manager!.queue.snapshot.depth).toBe(3);
    socket.write('You have been killed!\r\n');
    await until(() => notices.includes(t('session.macro.droppedDied.many', { count: 3 })));
    expect(manager!.queue.snapshot.depth).toBe(0);
  });

  // Todo 83: the terminal sends each key, so the server holds the line by Enter.
  it('erases a client command typed in the terminal and runs it instead', async () => {
    const { socket, notices } = await inTheRealm();
    const written = wire(socket);
    for (const key of 'get all') manager!.send(key);
    manager!.send('\r');
    // Positive control: the floor is empty, so the command ran and said so.
    await until(() => notices.includes(t('session.clientCommand.getAllEmpty')));
    await until(() => written().length >= 14);
    expect(written()).toBe(`get all${'\b'.repeat(7)}`);
    expect(manager!.queue.snapshot.depth).toBe(0);
  });

  // A line kept at the statline arrives whole with its Enter (`terminal.lineOnEnter`, 2026-12-04).
  it('runs an alias that arrives whole with its Enter, nothing of it on the wire', async () => {
    const { socket, sent } = await inTheRealm({ ...paced, aliases: { kk: 'grin' } });
    const written = wire(socket);
    // Positive control: a line that is no alias goes as typed.
    manager!.send('nod\r');
    await until(() => written().includes('nod\r\n'));
    manager!.send('kk\r');
    await until(() => sent.some((entry) => entry.command === 'grin'));
    await until(() => written().includes('grin\r\n'));
    expect(written()).toBe('nod\r\ngrin\r\n');
  });

  it('commits any other line typed in the terminal as it always has', async () => {
    const { socket } = await inTheRealm();
    const written = wire(socket);
    for (const key of 'smile') manager!.send(key);
    manager!.send('\r');
    await until(() => written().includes('\r\n'));
    expect(written()).toBe('smile\r\n');
  });

  // Cretin, 2026-12-12: the queue's own send of the `sn` was taken back at Enter and queued again, for ever.
  it('sends the sn ahead of a typed move, then the move and the line typed behind it', async () => {
    const { socket, sent } = await inTheRealm({
      ...paced,
      enabled: true,
      movement: { ...paced.movement, sneak: true }
    });
    // The master switch is on, so automation asks its own; only the player's lines are read here.
    const typed = (): typeof sent => sent.filter((entry) => entry.source === 'user');
    manager!.send('u\r');
    await until(() => typed().length === 1);
    manager!.send('list\r');
    socket.write('Attempting to sneak...\r\n[HP=100]:' + PROMPT_REPAINT);
    await until(() => typed().length === 2);
    // The window is two, so the line behind the move waits for the realm to answer.
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    await until(() => typed().length === 3);
    expect(typed()).toEqual([
      { command: 'sn', source: 'user' },
      { command: 'u', source: 'user' },
      { command: 'list', source: 'user' }
    ]);
  });
});

/* 2026-10-02: every settings reload planned the preferred loops' legs again, 184ms each time. */
describe('the corridors this character prefers', () => {
  it('are planned again when the loops change, not on every reload', () => {
    const world = haven();
    const preferring: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      loops: [
        {
          name: 'hall',
          stops: [{ room: 'Haven Hall 1/1' }, { room: 'Rat Lair 1/3' }],
          bounce: true,
          prefer: true
        }
      ]
    };
    manager = build(collect().sink, { world, automation: preferring });
    const errands = (manager as unknown as { errands: Errands }).errands;
    const route = vi.spyOn(world, 'route');
    expect(errands.preferredEdges().size).toBeGreaterThan(0);
    const planned = route.mock.calls.length;
    expect(planned).toBeGreaterThan(0);
    manager.configure(structuredClone(preferring), DEFAULT_CONFIG.connection.login);
    errands.preferredEdges();
    expect(route.mock.calls.length).toBe(planned);
    manager.configure({ ...preferring, loops: [] }, DEFAULT_CONFIG.connection.login);
    expect(errands.preferredEdges().size).toBe(0);
  });
});
