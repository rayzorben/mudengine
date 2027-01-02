import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { SessionManager } from '../SessionManager';
import type { SessionSink } from '../SessionSink';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { WorldGraph } from '../../world/WorldGraph';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { NO_REALM_PLAYERS } from '../../../shared/players';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning } from '../../app/tuning';
import { NO_RECORD, type CharacterRecord, type KeptRoom } from '../../../shared/belongings';
import { NOTHING_UNDERWAY, type Underway } from '../../../shared/underway';
import { build, client, collect, port, until, useSessionServer, wire } from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

/*
 * A lost socket is not the character leaving: it stands wherever the link
 * went, with whatever was in the room, and `Reconnect` dials it back. What it
 * was doing has to still be there when it is — before this, the loop was left
 * nominally running on the closed socket with the leg booked as a failed stop,
 * and the next dial reset it to nothing.
 */
describe('picking up after a lost connection', () => {
  const dial = () => ({ host: '127.0.0.1', port, encoding: 'cp437' as const });
  const automation = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    // No rest: a lap paused for a rejoin is standing still, and this server answers no `med`.
    health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0, useMeditate: false },
    onEnterRealm: [],
    rules: []
  });

  /** Into the realm and placed at Home, on this socket. */
  async function placed(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
  }

  it('holds a running loop through the loss, and walks it on once the character is back and placed', async () => {
    const { sink, notices, drops } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();

    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
    // And it is still reported as a loss, so `Reconnect` dials it back.
    expect(drops).toEqual([null]);

    // Dialled back to the same address: the loop is carried, still held.
    await manager.connect(dial());
    const second = await client(1);
    expect(manager.loops.progress).toMatchObject({ status: 'running', hold: 'offline' });
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // In the realm is not enough: nothing is planned from an unknown room.
    expect(manager.loops.progress.hold).toBe('offline');
    await until(() => notices.includes(t('session.reconnect.waitingToBePlaced')));

    second.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
    expect(notices).toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  /*
   * Yang, 2026-11-11: stock MajorMUD has no `rm`, the relogin room could not
   * be placed, and the lap waited thirteen hours for a room nothing walked to.
   */
  it('steps through an exit to be placed where the realm cannot say where the character is', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    await manager.connect(dial());
    const second = await client(1);
    const sent = wire(second);
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    manager.send('rm\r');
    second.write('You say "rm"\r\n');
    await until(() => notices.includes(t('session.loop.locateUnavailable', { command: 'rm' })));
    second.write(
      'Sewer Tunnel, Intersection\r\nObvious exits: north, south, east\r\n[HP=100/MA=50]:' +
        PROMPT_REPAINT
    );
    await until(() => notices.includes(t('session.loop.placingStep', { direction: 'n' })));
    // The prompts that answer what entering the realm asked free the queue.
    second.write(('[HP=100/MA=50]:' + PROMPT_REPAINT).repeat(3));
    await until(() => /(^|\n)n\r\n/.test(sent()));
    expect(manager.loops.progress.hold).toBe('offline');
  });

  /* The last room outlives the socket, but it is where the character was, not where the server put it. */
  it('does not walk on from a remembered room, only from one the server placed', async () => {
    let room: KeptRoom | null = null;
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallRoom: () => room,
      rememberRoom: (place) => {
        room = place;
      },
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    expect(room).toMatchObject({ map: 1, room: 2140 });
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The positive control: the record's room is standing, as remembered.
    expect(manager.character.room).toMatchObject({ number: 2140, resolvedBy: 'remembered' });
    await until(() => notices.includes(t('session.reconnect.waitingToBePlaced')));
    expect(manager.loops.progress.hold).toBe('offline');

    second.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.character.room.resolvedBy).not.toBe('remembered');
  });

  /* Disconnect and quit are not Stop (todo 01): the lap is held as a loss holds it. */
  it('holds the loop through a disconnect this client asked for, and walks it on at the next dial', async () => {
    const { sink, notices, drops } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    await placed(await client());
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    expect(manager.loops.progress).toMatchObject({ status: 'running', hold: 'offline' });
    expect(manager.loops.carried).toBe(true);
    // Still not a loss: nothing dials a Disconnect back.
    expect(drops).toEqual([]);

    await manager.connect(dial());
    await placed(await client(1));
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap' });
    expect(notices).toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  /* Stop on a held lap is the player ending it, and no line follows to say so: the publish writes it. */
  it('writes a lap stopped while the socket is closed as stopped', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    await placed(await client());
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    expect(kept.lap).toMatchObject({ running: true });

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    expect(kept.lap).toMatchObject({ running: true });
    manager.stopMoving();
    expect(kept.lap).toMatchObject({ running: false, loop: { name: 'lap' } });
  });

  /*
   * Rayzor, 2026-10-28: the listing is a batch, which never reached `Remotes`,
   * so Brakkle stayed owed all evening and the lap never walked on. The rows
   * are from 2026-10-29_01-15-40_rayzor.mudcap.jsonl (UTC), own row first.
   */
  it('walks the lap on once a party list prints the member a lost connection took out', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    first.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.length > 0);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    await manager.connect(dial());
    const second = await client(1);
    const seen = wire(second);
    await placed(second);
    await until(() => manager!.loops.progress.status === 'stopped');
    expect(notices).toContain(
      t('automation.loops.stopped', {
        reason: t('session.loop.pausedForRejoin', { who: 'Soul' })
      })
    );

    second.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\bpar(ty)?\r\n/.test(seen()));
    second.write(
      'The following people are in your travel party:\r\n' +
        '  Rayzor Blade                  (Priest)     [M: 18%] [H: 87%]  - Frontrank\r\n' +
        '  Soul                          (Ninja)               [H:100%]  - Frontrank\r\n' +
        '[HP=100/MA=50]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.loops.progress.status === 'running');
    expect(notices).toContain(t('automation.loops.resumed'));
  });

  /*
   * Rayzor, 2026-10-29, the user's log: Brakkle hung up and reconnected where
   * he stood, so he never arrived and was never invited, and the lap walked
   * on at 3am. The lines are the log's, in its order.
   */
  it('asks the party list on a member hanging up, invites him back where he stands, and waits for the list', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const socket = await client();
    const seen = wire(socket);
    const lists = (): number => seen().match(/\bpar(ty)?\r\n/g)?.length ?? 0;
    const prompt = '[HP=114/135,MA=9/123]:' + PROMPT_REPAINT;
    // The bare Enter each walking in asks for (`ArrivalReread`), answered.
    // A lookbehind, so two Enters one after the other count as two.
    const rereads = (): number => seen().match(/(?<=^|\n)\r\n/g)?.length ?? 0;
    const answerReread = async (count: number): Promise<void> => {
      await until(() => rereads() >= count);
      socket.write(prompt);
    };
    await placed(socket);
    socket.write(
      'Brakkle just entered the Realm.\r\nBrakkle walks into the room from the north.\r\n' +
        'Brakkle started to follow you.\r\n' +
        prompt
    );
    await until(() => manager!.character.party.members.some((m) => m.name === 'Brakkle'));
    await answerReread(1);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);

    const before = lists();
    socket.write(
      'Brakkle is no longer following you.\r\nYour party has been disbanded.\r\n' +
        'Brakkle just disconnected!!!\r\nBrakkle just disconnected!!!\r\n' +
        prompt
    );
    await until(() => lists() > before);
    await until(() => manager!.loops.progress.status === 'stopped');
    expect(notices).toContain(
      t('automation.loops.stopped', {
        reason: t('session.loop.pausedForRejoin', { who: 'Brakkle' })
      })
    );
    socket.write(
      'You are not in a party at the present time.\r\n' +
        '  Rayzor Blade                  (Priest)     [M:  7%] [H: 84%]  - Frontrank\r\n' +
        prompt
    );

    socket.write(
      'Brakkle just entered the Realm.\r\nBrakkle walks into the room from nowhere.\r\n' + prompt
    );
    await until(() => /invite Brakkle\r\n/.test(seen()));
    expect(manager.character.room.occupants.filter((o) => o.name === 'Brakkle')).toHaveLength(1);
    await answerReread(2);
    // And the one that goes with the first `@where` to him (`MemberWhere`).
    await answerReread(3);

    const joined = lists();
    socket.write('Brakkle started to follow you.\r\n' + prompt);
    await until(() => lists() > joined);
    expect(manager.loops.progress.status).toBe('stopped');
    socket.write(
      'The following people are in your travel party:\r\n' +
        '  Rayzor Blade                  (Priest)     [M:  7%] [H: 84%]  - Frontrank\r\n' +
        '  Brakkle                       (Ninja)               [H:100%]  - Frontrank\r\n' +
        prompt
    );
    await until(() => manager!.loops.progress.status === 'running');
  });

  /* A quit disposes the session; the character's record is what carries the lap to the next launch. */
  it('picks up the lap the last launch was running, from the character record', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const before = collect();
    manager = build(before.sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    expect(kept.lap).toMatchObject({ running: true, index: 0, loop: { name: 'lap' } });
    manager.dispose();

    const after = collect();
    manager = build(after.sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    expect(manager.loops.progress).toMatchObject({ status: 'running', hold: 'offline' });
    expect(after.notices).toContain(t('automation.loops.carriedOver', { loopName: 'lap' }));
    await placed(await client(1));
    await until(() => manager!.loops.progress.hold === null);
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap' });
  });

  /*
   * Rayzor and Yang on stock MajorMUD, OCI, 2026-12-02 19:28:59: the client
   * restarted, the record carried the party, and Rayzor walked back to the
   * room Yang was last seen in as Yang entered the realm beside him. The lines
   * are the log's; the answer is this client's own `@where` wording.
   */
  it('asks a carried member who is in the realm and not in the room @where, and keeps the room they answer', async () => {
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => ({
        ...NOTHING_UNDERWAY,
        // A party is formed again only beside a lap or route it was on (2026-12-18).
        route: { to: '1/2140', name: 'Home', run: false },
        party: { kind: 'leading', members: [{ name: 'Yang', droppedAt: null, quit: false }] }
      }),
      rememberUnderway: () => {}
    };
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const socket = await client();
    const seen = wire(socket);
    await placed(socket);
    expect(seen()).not.toMatch(/@where/);

    socket.write('Yang just entered the Realm.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\/Yang @where\r\n/.test(seen()));
    expect(notices).toContain(t('automation.party.askWhere', { member: 'Yang' }));

    socket.write(
      'Yang telepaths: {Crypt, Stone Hallway (Exits: N,S) (1/1037)}\r\n[HP=100/MA=50]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.players['yang']?.lastRoom === '1/1037');
    expect(manager.players['yang']?.lastRoomName).toBe('Crypt, Stone Hallway');
  });

  /* A loop is a list of rooms in one realm. */
  it('puts the loop down when the next dial is to a different realm, and says so', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    first.destroy();
    await until(() => manager!.loops.progress.hold === 'offline');

    const other = net.createServer((socket) => socket.on('error', () => {}));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const otherPort = (other.address() as net.AddressInfo).port;
    try {
      await manager.connect({ host: '127.0.0.1', port: otherPort, encoding: 'cp437' });
      expect(manager.loops.progress.status).toBe('idle');
      expect(notices).toContain(
        t('automation.loops.stopped', { reason: t('session.loop.stoppedRealmChanged') })
      );
    } finally {
      manager.disconnect();
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  /*
   * And a lap that was **stopped** when the link went, which is the case a
   * stop keeping its place created.
   *
   * The guard read `if (carried) stop(...)`, which worked while a stopped lap
   * was one nothing carried. Since a stop is a pause the lap is carried too,
   * and `stop()` early-returns on one — so nothing was said, `offline` was
   * never cleared, `carried` stayed true and the reset below it was skipped:
   * the old realm's lap survived into the new one with the old world's room
   * ids in it, and the card offered play on it.
   */
  it('puts a stopped lap down too, rather than carrying it into another realm', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    manager.stopMoving();
    first.destroy();
    // The positive control: it really was carried, so the drop below is a
    // decision rather than a lap that was never there.
    await until(() => manager!.loops.carried);

    const other = net.createServer((socket) => socket.on('error', () => {}));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const otherPort = (other.address() as net.AddressInfo).port;
    try {
      await manager.connect({ host: '127.0.0.1', port: otherPort, encoding: 'cp437' });
      expect(manager.loops.progress).toMatchObject({ status: 'idle', name: null });
      expect(manager.loops.carried).toBe(false);
      expect(manager.movement).toEqual({
        kind: null,
        moving: false,
        resumable: false,
        onTrack: false
      });
      expect(notices).toContain(
        t('automation.loops.stopped', { reason: t('session.loop.stoppedRealmChanged') })
      );
    } finally {
      manager.disconnect();
      await new Promise<void>((resolve) => other.close(() => resolve()));
    }
  });

  /* Four rooms in a line, each with its own name so nothing is ambiguous. */
  const line = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-pickup-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [
      { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Road', x: { n: { m: 1, r: 3 }, s: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Bridge', x: { n: { m: 1, r: 4 }, s: { m: 1, r: 2 } } },
      { m: 1, r: 4, n: 'Square', x: { s: { m: 1, r: 3 } } }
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

  /* Ray, 2027-01-02: Yang, away two minutes, is asked @where and fetched past Walk Back Up To. */
  it('walks to the room a member long away answers with, past Walk Back Up To', async () => {
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => ({
        ...NOTHING_UNDERWAY,
        party: {
          kind: 'leading',
          members: [{ name: 'Yang', droppedAt: Date.now() - 3 * 60_000, quit: false }]
        },
        lap: {
          loop: { name: 'lap', stops: [{ room: 'Gate 1/1' }, { room: 'Road 1/2' }] },
          index: 0,
          forward: true,
          laps: 0,
          running: true,
          reason: null,
          startedAt: null,
          lapBegunAt: null,
          expAtStart: null
        }
      }),
      rememberUnderway: () => {}
    };
    const config = automation();
    const { sink, notices } = collect();
    manager = build(sink, {
      world: line(),
      automation: { ...config, party: { ...config.party, comebackRooms: 1 } }
    });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect(dial());
    const socket = await client();
    const seen = wire(socket);
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nGate\r\nObvious exits: north\r\n[HP=34]:');
    await until(() => manager!.character.room.number === 1);
    socket.write('Yang just entered the Realm.\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() => /\/Yang @where\r\n/.test(seen()));
    socket.write('Yang telepaths: {Square (Exits: S) (1/4)}\r\n[HP=34]:' + PROMPT_REPAINT);
    await until(() =>
      notices.includes(
        t('session.comeBack.returning.many', { who: 'Yang', address: '1/4', stepCount: 3 })
      )
    );
  });

  it('plans the route the player was walking again, from wherever the character is now', async () => {
    const world = line();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation() });
    await manager.connect(dial());
    const first = await client();
    const before: Buffer[] = [];
    first.on('data', (chunk) => before.push(chunk));
    first.write('[HP=34]:' + PROMPT_REPAINT);
    first.write('Location:            1,4\r\nSquare\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);
    const route = world.route('1/4', '1/1');
    expect(route.steps).toHaveLength(3);
    expect(manager.walker.start(route, manager.character)).toBeNull();
    await until(() => Buffer.concat(before).toString('latin1').includes('s\r\n'));

    first.destroy();
    await until(() => manager!.walker.progress.status === 'stopped');

    await manager.connect(dial());
    const second = await client(1);
    const after: Buffer[] = [];
    second.on('data', (chunk) => after.push(chunk));
    // The step had landed before the link went, so the character is a room on.
    second.write('[HP=34]:' + PROMPT_REPAINT);
    second.write('Location:            1,3\r\nBridge\r\nObvious exits: north, south\r\n');
    await until(() => manager!.walker.progress.status === 'walking');
    // Two steps left, not three: planned from Bridge, not from the old route.
    expect(manager.walker.progress).toMatchObject({ total: 2, destination: 'Gate' });
    await until(() => Buffer.concat(after).toString('latin1').includes('s\r\n'));
    expect(notices).toContain(t('session.walk.resumed', { destination: 'Gate' }));
  });

  /* Dialled back into the lair it was standing in and killed before the entry
     probe placed it: the temple is where it is now, and the route it was
     walking would lead back out. */
  it('drops the route when the character dies before it is placed', async () => {
    const world = line();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation() });
    await manager.connect(dial());
    const first = await client();
    first.write('[HP=34]:' + PROMPT_REPAINT);
    first.write('Location:            1,4\r\nSquare\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);
    expect(manager.walker.start(world.route('1/4', '1/1'), manager.character)).toBeNull();
    first.destroy();
    await until(() => manager!.walker.progress.status === 'stopped');

    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    second.write('You have been killed!\r\n');
    await until(() =>
      notices.includes(
        t('session.walk.notResumed', {
          destination: 'Gate',
          reason: t('session.loop.stoppedDied')
        })
      )
    );
    // The temple places the character; nothing is picked up from it.
    second.write('Location:            1,3\r\nBridge\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 3);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.walker.progress.status).not.toBe('walking');
  });

  /* A stopped lap is carried stopped, so nothing walks on when the room
     arrives and the client must not say that something will. The placement
     letting the carry go is the positive control. */
  it('carries a stopped lap stopped, without promising that it walks on', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation() });
    await manager.connect(dial());
    const first = await client();
    await placed(first);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    manager.stopMoving();
    first.destroy();
    await until(() => manager!.loops.carried);

    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    second.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => !manager!.loops.carried);
    expect(manager.loops.progress).toMatchObject({ status: 'stopped', name: 'lap' });
    expect(notices).not.toContain(t('session.reconnect.waitingToBePlaced'));
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  /* Disconnect is not Stop (todo 01): the route is picked up as a loss's is. */
  it('walks the route on after a disconnect this client asked for', async () => {
    const world = line();
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation() });
    await manager.connect(dial());
    const first = await client();
    first.write('[HP=34]:' + PROMPT_REPAINT);
    first.write('Location:            1,4\r\nSquare\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 4);
    expect(manager.walker.start(world.route('1/4', '1/1'), manager.character)).toBeNull();

    manager.disconnect();
    await until(() => manager!.state.phase === 'closed');
    await manager.connect(dial());
    const second = await client(1);
    second.write('[HP=34]:' + PROMPT_REPAINT);
    second.write('Location:            1,3\r\nBridge\r\nObvious exits: north, south\r\n');
    await until(() => manager!.walker.progress.status === 'walking');
    expect(notices).toContain(t('session.walk.resumed', { destination: 'Gate' }));
  });
});

/**
 * A socket that is open is not a connection that is alive.
 *
 * The rule and its arithmetic are `LinkWatch.test.ts`'s; what is asserted here
 * is the wiring nothing else can prove: that the deadline reaches the real
 * socket, and that the close it produces arrives as a **loss** — which is the
 * only kind `Reconnect` dials back. The fake host here never answers anything,
 * which is precisely the failure being reproduced.
 */
describe('SessionManager dead link', () => {
  /** Short enough for a test; the shipped fifteen seconds is pinned elsewhere. */
  function silentFor(ms: number): void {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      reconnect: { ...DEFAULT_INTERNAL.tuning.reconnect, silentForMs: ms }
    });
  }

  it('hangs up a command that goes unanswered, as a loss', async () => {
    const { sink, notices, drops } = collect();
    silentFor(60);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await client();

    manager.send('who\r\n');

    await until(() => drops.length > 0);
    // `null`, not a stand-down: nobody typed their way out, the link died.
    expect(drops).toEqual([null]);
    expect(notices.some(composes('session.connection.deadLink'))).toBe(true);
    expect(manager.state.phase).toBe('closed');
    // This client hung up; the far end closed nothing.
    expect(notices).toContain(t('session.connection.hungUp'));
    expect(notices).not.toContain(t('session.connection.closedByRemote'));
  });

  /*
   * 2026-09-18: every line after the close re-armed the clock, and the
   * console repeated the dead-link sentence every 45 seconds for seven hours.
   */
  it('owes nothing for a line sent after the socket has gone', async () => {
    const { sink, notices, drops } = collect();
    silentFor(60);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    // The arbiter takes a card's ask while the socket is up and the character is in the realm…
    expect(manager.ask('rm')).toBe(true);
    manager.send('who\r\n');
    await until(() => drops.length > 0);
    const dead = (): number => notices.filter(composes('session.connection.deadLink')).length;
    expect(dead()).toBe(1);
    // …and refuses one once it has gone, rather than filing it as sent.
    expect(manager.ask('rm')).toBe(false);

    manager.send('\r');
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(dead()).toBe(1);
  });

  it('is answered by the server saying anything at all', async () => {
    const { sink, drops, lines } = collect();
    silentFor(120);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();

    manager.send('who\r\n');
    socket.write('nobody is here\r\n');

    // The positive control: the line landed, so the clock was reset by a byte
    // that arrived rather than by the deadline never having been armed.
    await until(() => lines.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(drops).toEqual([]);
    expect(manager.state.phase).toBe('connected');
  });

  /**
   * The way in, against a realm that stops after echoing the password, as
   * Paradigm did at 00:27:20 on 2026-10-06 and then said nothing for seven
   * hours (`logs/2026-10-06_00-27-14_rayzor.mudcap.jsonl`). The echo answers
   * the bytes, so only the prompt owed after it can notice.
   */
  async function loggingIn(sink: SessionSink): Promise<{ socket: net.Socket; heard: string[] }> {
    manager = build(sink, {
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      login: {
        enabled: true,
        learn: false,
        username: 'vaelor',
        password: 'secret',
        steps: [
          { when: 'Please enter your username', send: '{user}' },
          { when: 'Please enter your password', send: '{password}' }
        ]
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const heard: string[] = [];
    socket.on('data', (chunk: Buffer) => heard.push(...chunk.toString('latin1').split('\r\n')));
    socket.write('Please enter your username or "new": ');
    await until(() => heard.includes('vaelor'));
    socket.write('vaelor\r\nPlease enter your password: ');
    await until(() => heard.includes('secret'));
    return { socket, heard };
  }

  /** Above the quiet period (`IDLE_FLUSH_MS`) a prompt waits before it is read. */
  const WAY_IN_MS = 600;

  it('hangs up a login that gets no further than the echo, as a loss', async () => {
    const { sink, notices, drops } = collect();
    silentFor(WAY_IN_MS);
    const { socket } = await loggingIn(sink);
    socket.write('********\r\n');

    await until(() => drops.length > 0);
    expect(drops).toEqual([null]);
    expect(notices.some(composes('session.connection.loginStalled'))).toBe(true);
    expect(notices.some(composes('session.connection.deadLink'))).toBe(false);
    expect(notices).toContain(t('session.connection.hungUp'));
  });

  it('lets a login that keeps answering into the realm', async () => {
    const { sink, drops } = collect();
    silentFor(WAY_IN_MS);
    const { socket } = await loggingIn(sink);
    socket.write('********\r\n[HP=100/MA=50]:');

    // The positive control: the statline was read, so the way in is over.
    await until(() => manager!.character.phase === 'in-game');
    await new Promise((resolve) => setTimeout(resolve, WAY_IN_MS + 200));
    expect(drops).toEqual([]);
    expect(manager!.state.phase).toBe('connected');
  });

  /*
   * themajorbbs after its nightly restart, 2026-12-27 03:20 UTC
   * (`2026-12-27_03-06-07_yangmajor.mudcap.jsonl`, OCI, t=877158 on): the
   * login's second `Q` reached the TOP menu, where Q is QWK-mail, and yangmajor
   * sat at that menu's prompt for 15 hours. Every prompt had come, so nothing
   * was owed that the link could fail to pay.
   */
  it('hangs up a login that answered its way to a menu with no row, as a loss to dial again', async () => {
    const { sink, notices, drops } = collect();
    const stalled: boolean[] = [];
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      login: { ...DEFAULT_INTERNAL.tuning.login, stalledAfterMs: WAY_IN_MS }
    });
    manager = build(
      {
        ...sink,
        dropped: (why, stalledLogin) => {
          stalled.push(stalledLogin);
          sink.dropped(why, stalledLogin);
        }
      },
      {
        automation: { ...DEFAULT_CONFIG.automation, enabled: true, onEnterRealm: [], rules: [] },
        login: {
          enabled: true,
          learn: false,
          username: 'yang',
          password: 'secret',
          steps: [
            { when: 'Please enter your User-ID', send: '{user}' },
            { when: 'Enter your password:', send: '{password}' },
            { when: '(N)onstop, (Q)uit, or (C)ontinue?', send: 'Q', repeat: true }
          ]
        }
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const heard: string[] = [];
    socket.on('data', (chunk: Buffer) => heard.push(...chunk.toString('latin1').split('\r\n')));
    socket.write('Please enter your User-ID or type "new" to register: ');
    await until(() => heard.includes('yang'));
    socket.write('yang\r\n\r\nEnter your password: ');
    await until(() => heard.includes('secret'));
    socket.write('********\r\n\r\nGreetings, Yang, glad to see you back again.\r\n');
    socket.write('(N)onstop, (Q)uit, or (C)ontinue?');
    await until(() => heard.includes('Q'));
    socket.write('Q\r\n\r\nWelcome to QWK-mail!\r\n   D ... Download YOUR_ID.QWK packet\r\n');
    socket.write('Enter your selection, ? for help, or X to exit: ');

    await until(() => drops.length > 0);
    expect(drops).toEqual([null]);
    expect(stalled).toEqual([true]);
    expect(notices.some(composes('session.connection.loginShortOfRealmAt'))).toBe(true);
    expect(notices).toContain(t('session.connection.hungUpLogin'));
    expect(manager.state.phase).toBe('closed');
  });

  it('does not arm on a half-typed line', async () => {
    const { sink, drops, raw } = collect();
    silentFor(60);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const typed: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => typed.push(chunk));

    // A server doing its own echo answers nothing until Enter, so somebody who
    // started typing and walked away must not be hung up on.
    manager.send('wh');

    await until(() => Buffer.concat(typed).toString('latin1') === 'wh');
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(drops).toEqual([]);
    expect(raw).toEqual([]);
    expect(manager.state.phase).toBe('connected');
  });
});
