import { beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import { SessionManager } from '../SessionManager';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import type { RetreatConfig } from '../../../shared/safety';
import { worldOf } from '../../world/__tests__/realmFile';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning } from '../../app/tuning';
import {
  NOT_RUNNING,
  RUNNING,
  build,
  client,
  collect,
  haven,
  port,
  quiet,
  settled,
  underWay,
  until,
  useSessionServer,
  wire
} from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

/*
 * Which way out, and how the client knew it.
 *
 * Four rungs, and each is strictly better than the one under it, which is why
 * none of them is a setting: retrace the trail, then an exit that doubles back
 * onto it, then an exit the realm can place, then an exit the room printed.
 * `Travel.wayOut` has the argument; these are the rungs.
 *
 * The suite exists because the thing it replaced could not be tested: the old
 * `flee` strategy sent a word, and a word reaching the socket looks identical
 * whether the server has that command or not.
 */
describe('which way out', () => {
  const escaping = (over: Partial<RetreatConfig> = {}): AutomationConfig => ({
    ...quiet,
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.3,
        cooldownMs: 3000,
        ...over
      } as RetreatConfig,
      leaveHarm: { enabled: true }
    }
  });

  /**
   * The strongest rung, and the one the whole change is for.
   *
   * The character walks north into the lair and is then attacked. The escape
   * has to send `s` — the reverse of the move it is *known* to have made,
   * which is the only exit here that names a room this character was standing
   * in, alive, a moment ago.
   *
   * Measured against the failure it fixes
   * (`logs/2026-09-02_21-04-28_festus.mudcap.jsonl` t=418517): a loop sent `n`,
   * combat re-opened 2ms later and stopped the walk, and the room arrived
   * 1,244ms after that. The walker never confirmed that step, so the history it
   * kept still pointed at the room behind — and the escape said *no confirmed
   * step to retrace* while standing in a room it had walked into itself. The
   * trail is the tracker's now and records the move whoever sent it, so this
   * case is answered whether a walker was involved or not: nothing here starts
   * a walk.
   */
  it('retraces the move the character is known to have made', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);

    // The player types it. Nothing about the trail is the walker's.
    manager.send('n\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapeRetrace', { direction: 's' })));
    await until(() => /\bs\r\n/.test(seen()));
  });

  /*
   * Festus at the Crimson Fortress (paramud, 2026-10-09 t=4558): fought in the
   * hallway 15/1073 having come west from 15/1071, he ran east the way he came
   * and three monsters followed him twice. West was the Main Gate, which is in
   * no monster's group, so nothing could have followed him there.
   */
  it('runs into a room no monster can follow into before retracing', async () => {
    const { sink, notices } = collect();
    const world = worldOf([
      { m: 1, r: 10, n: 'Main Gate', nf: 1, x: { e: { m: 1, r: 11 } } },
      { m: 1, r: 11, n: 'West Hallway', x: { w: { m: 1, r: 10 }, e: { m: 1, r: 12 } } },
      { m: 1, r: 12, n: 'East Hallway', x: { w: { m: 1, r: 11 } } }
    ]);
    manager = build(sink, { world, automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,12\r\nEast Hallway\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.number === 12);

    manager.send('w\r\n');
    socket.write('West Hallway\r\nObvious exits: east, west\r\n');
    await until(() => manager!.character.room.number === 11);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() =>
      notices.some(
        composes('session.safety.escapeUnfollowed', { direction: 'w', room: 'Main Gate' })
      )
    );
    await until(() => /\bw\r\n[\s\S]*\bw\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.escapeRetrace'))).toBe(false);
  });

  /*
   * Todo 20261103-0140-01: Vaelor's walk stopped in the Silver River and nothing
   * moved him out; 63 to -4 in five seconds. A room the world database gives no
   * damage counts once the game takes health there twice out of a fight.
   */
  it('leaves a room that hurts every tick, back the way it came, with nothing taking it anywhere', async () => {
    const { sink, notices } = collect();
    const world = worldOf([
      { m: 1, r: 20, n: 'Riverbank', x: { e: { m: 1, r: 21 } } },
      { m: 1, r: 21, n: 'Fast River', x: { w: { m: 1, r: 20 } } }
    ]);
    manager = build(sink, { world, automation: escaping() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,20\r\nRiverbank\r\nObvious exits: east\r\n');
    await until(() => manager!.character.room.number === 20);
    manager.send('e\r\n');
    socket.write('Fast River\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.number === 21);

    socket.write('The river bashes you up against some rocks!\r\n[HP=84]:\r\n');
    await settled(84);
    expect(seen()).not.toMatch(/\bw\r\n/);
    socket.write('The river bashes you up against some rocks!\r\n[HP=66]:\r\n');
    await until(() => /\bw\r\n/.test(seen()));
    expect(
      notices.some(
        composes('session.harm.leavingBack', {
          because: t('session.harm.because', { spell: t('session.harm.unlisted') }),
          direction: 'west'
        })
      )
    ).toBe(true);
  });

  /** At Haven Hall with a two-step route north to the Rat Lair under way. */
  async function walkingToTheLair(): Promise<{ socket: net.Socket; seen: () => string }> {
    const world = haven();
    // Auto-combat on: a route holds only for a fight something is fighting.
    const automation = escaping();
    manager = build(collected.sink, { world, automation });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('[HP=100]:' + PROMPT_REPAINT);
    socket.write('Location:            1,1\r\nHaven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    expect(manager.walker.start(world.route('1/1', '1/3'), manager.character)).toBeNull();
    await until(() => /\bn\r\n/.test(seen()));
    return { socket, seen };
  }
  let collected: ReturnType<typeof collect>;
  beforeEach(() => {
    collected = collect();
  });

  /*
   * Todo 03, verbatim in shape: Festus arrived at the Shimmering Pool to dive
   * it, a scorpion opened, and at 39% the escape stepped him back the way he
   * came. A route that has arrived is where the player wanted to be.
   */
  it('stays where a route arrived, and says so once', async () => {
    const { socket, seen } = await walkingToTheLair();
    socket.write('Middle Road\r\nObvious exits: south, north\r\n');
    await until(() => (seen().match(/\bn\r\n/g) ?? []).length === 2);
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.walker.progress.status === 'arrived');

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => collected.notices.some(composes('session.safety.escapeStaying')));
    expect(seen()).not.toMatch(/\bs\r\n/);
    socket.write('[HP=9]:\r\n');
    await until(() => manager!.character.vitals.hp === 9);
    expect(collected.notices.filter(composes('session.safety.escapeStaying'))).toHaveLength(1);
    await until(() => collected.traces.some((trace) => trace.safety.length > 0));
    expect(collected.traces.at(-1)?.safety[0]).toMatchObject({ action: 'retreat', acted: false });
  });

  /* The other half: a route a fight is holding is still going somewhere. */
  it('runs while a route is still under way', async () => {
    const { socket, seen } = await walkingToTheLair();
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.walker.progress.hold === 'fight');
    socket.write('Middle Road\r\nObvious exits: south, north\r\n');
    await until(() => manager!.character.room.number === 2);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    expect(
      collected.notices.some(composes('session.safety.escapeRetrace', { direction: 's' }))
    ).toBe(true);
  });

  /*
   * The retrace rung answers only for a compass exit. Vaelor climbed `u` out
   * of the sewer into Dark Alley 1/383, whose `d` is `Text: go manhole`, and at
   * 18% the escape sent `d` — *There is no exit in that direction!* — before
   * the next rung ran `w` (2026-09-13, todo 105). The realm knew: a text edge
   * is walked by its own words, so the direction is not an exit there.
   */
  it('does not retrace through a text exit, and takes the next rung at once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,4\r\nSewer\r\nObvious exits: up\r\n');
    await until(() => manager!.character.room.number === 4);

    manager.send('u\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(RUNNING, { direction: 's' })));
    await until(() => /\bs\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bd\r\n/);
    expect(notices.some(composes('session.safety.escapeRetrace', { direction: 'd' }))).toBe(false);
  });

  /*
   * The rung under it, and the reason it exists: a retreat that has already run
   * once is standing where the *escape* put it, not where the last recorded
   * move ended, so the newest step no longer answers. The room before it still
   * does, through the realm data.
   */
  it('doubles back onto the trail when the newest step no longer ends here', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1000 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    // Walked home to lair: 1/1 → 1/2 → 1/3, both moves confirmed.
    socket.write('Location:            1,1\r\nHaven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    manager.send('n\r\n');
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    manager.send('n\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);

    /*
     * And now the character is somewhere the trail never recorded arriving at
     * — dragged, teleported, or moved by a step the client did not see land.
     * `wayBackFrom` goes quiet; the middle road is still behind us, and `s`
     * still reaches it.
     */
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapeDoublesBack')));
  });

  /* Nothing behind us at all, but the realm knows where the room's exit goes. */
  it('takes an exit the realm can place when there is no trail', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapeKnown')));
    await until(() => /\bs\r\n/.test(seen()));
  });

  /*
   * The bottom rung, and it is still an exit: the server printed it. This is
   * the case the old `flee` strategy claimed to cover by asking the realm to
   * choose — except the realm was never asked, because the word was not a
   * command.
   */
  it('takes an exit the room printed when nothing is placed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: east\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes('session.safety.escapePrinted')));
    await until(() => /\be\r\n/.test(seen()));
  });

  /*
   * Yang in the Jungle Cave (OCI, 2026-12-17 20:20:47): `closed door east,
   * west`, run east, and killed at the door with the way west open.
   */
  it('leaves by an open exit before one the room lists as closed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    // Come in by the door, so the way back is the one that shut.
    socket.write('Ledge\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.name === 'Ledge');
    manager.send('w\r\n');
    socket.write('Jungle Cave\r\nObvious exits: closed door east, west\r\n');
    await until(() => manager!.character.room.name === 'Jungle Cave');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(RUNNING, { direction: 'w' })));
    await until(() => /\bw\r\n[\s\S]*\bw\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\be\r\n/);
  });

  /*
   * A three-room world the character can be placed in: the lair at 1/3, the
   * road at 1/2 and the haven at 1/1, in a line. The escape steps south onto
   * the road; the haven walk then plans the one step home.
   */
  it('safe-haven steps out, then walks home once the fight is over', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: escaping({ strategy: 'safe-haven', safeHavenRoom: 'Haven Hall 1/1' })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    // Auto-combat off for now, so the walk home is a run (todo 129).
    manager.switches.set('combat', false);
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));

    /*
     * The fight ends before the new room prints, which is the order the server
     * has: a walk home planned at `*Combat Off*` would be a route from the lair
     * the character has just left. It waits for the room to change, then plans
     * the one step home from the road.
     */
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);
    expect(notices.some(composes('session.safety.retreatPlannedRunning'))).toBe(false);
    expect(notices.some(composes('session.safety.retreatPlanned'))).toBe(false);
    /*
     * The room that answers the step out, resolved the way the client resolves
     * one: by dead reckoning from the lair through the move it just made. No
     * `Location:` line in front of it — the server prints those in a `pro`
     * listing, not ahead of every room, and one here would place the character
     * before the block and leave the reckoning starting from where it landed.
     */
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => notices.some(composes('session.safety.retreatPlannedRunning')));
    // Two souths: the one that got out, and the one that walks home.
    await until(() => /\bs\r\n[\s\S]*\bs\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.retreatPlannedRunning', { stepCount: 1 }))).toBe(
      true
    );
  });

  /*
   * The walk home ends in a fight (`resumeAfterFight: false`) and nothing else
   * is taking the character anywhere. The journey home is re-armed there, so
   * the character still runs from that fight: the reviewer's find on todo 03.
   * No stub for this half; only the first escape is taken on trust.
   */
  it('still runs from a fight that ends the walk home short', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: escaping({
        strategy: 'safe-haven',
        safeHavenRoom: 'Haven Hall 1/1',
        cooldownMs: 1
      })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => /\bs\r\n[\s\S]*\bs\r\n/.test(seen()));
    vi.restoreAllMocks();

    // Met on the step home, which ends the walk; the step lands anyway.
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.walker.progress.status !== 'walking');
    socket.write('Haven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.number === 1);
    socket.write('[HP=9]:\r\n');
    await until(() => /\bs\r\n[\s\S]*\bs\r\n[\s\S]*\bn\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.escapeStaying'))).toBe(false);
  });

  /**
   * The escape must not retrace its own escape.
   *
   * `CharacterTracker.trail` records every confirmed move whoever sent it —
   * which is the whole point of it, and includes the escape's own. So one
   * cooldown after running `s` out of a lair, the newest step on the trail *is*
   * that escape, its reverse is `n`, and the client walks back through the door
   * it just came out of. Out, in, out, in, at cooldown speed, with no
   * `escapeSettleMs` hold to stop it and a 100%-follower monster to guarantee
   * the fight is still there.
   *
   * Two escapes, which is what no other test here runs.
   */
  it('never runs back into a room it has just run out of', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    // Out of the lair, southward, and the room that answers it.
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);

    /*
     * Still in the fight — the server's own flag outlives an escape by a
     * measured median of 3,493ms — and still hurt, so the escape fires again.
     * `n` is the reverse of the move that got out and it is the one direction
     * that must not be sent; `s` to the haven is the answer.
     */
    socket.write('[HP=9]:\r\n');
    await until(() => /\bs\r\n[\s\S]*\bs\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bn\r\n/);
    expect(notices.filter(composes(RUNNING))).toHaveLength(2);
  });

  /**
   * And nothing is sent at all once the character is on the ground.
   *
   * `You drop to the ground!` is the server saying every command from here is
   * refused. The client went on proposing — *Retreating ne, the way we came:
   * health at -8%*, sent, refused — because every threshold is a share of
   * maximum and they all keep saying *act, urgently* the further past zero the
   * figure goes (todo 20).
   *
   * The positive control is the first escape: without it an empty wire would
   * pass for the wrong reason.
   */
  it('sends nothing once the character is on the ground', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    // Positive control: hurt and standing, the escape fires.
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    const before = seen();

    // And then it goes down. Health past zero, which every threshold reads as
    // *more* urgent, and the realm refusing everything.
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    expect(seen()).toBe(before);
  });

  /*
   * The same on MajorMUD, which tells the fallen character the room's sentence:
   * bearfather, 2026-09-18, `Soul drops to the ground!` at `[HP=-1/KAI=0]`,
   * then `swan` and `s` sent and refused until the character died.
   */
  it('reads the realm naming this character as it going down', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('[HP=100]:\r\nName: Soul    Lives/CP: 3/12\r\n[HP=100]:\r\n');
    await until(() => manager!.character.name !== null);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    expect(manager!.character.name).toBe('Soul');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    const before = seen();

    socket.write('Soul drops to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    expect(seen()).toBe(before);
  });

  /*
   * The realm's teleport below the retreat (todo 813). The wire it answers:
   * `sys go 1 297` mid-fight lands in `Bank of Godfrey` ~100ms later
   * (`logs/2026-09-04_12-28-42_main.mudcap.jsonl`). The walked retreat is
   * off, so the tier below it goes.
   */
  const teleporting = () => ({
    ...escaping({ cooldownMs: 1, enabled: false }),
    safety: {
      ...escaping({ cooldownMs: 1, enabled: false }).safety,
      fleeGoto: {
        enabled: true,
        belowHealth: 0.2,
        command: 'sys go 1 297',
        resume: true,
        inParty: true
      }
    }
  });

  it('teleports below its floor when the retreat will not, and reads the landing', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=15]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.teleporting', { command: 'sys go 1 297' }))).toBe(
      true
    );
    socket.write('Bank of Godfrey\r\nObvious exits: north, east, closed gate west\r\n');
    await until(() =>
      traces.some((trace) =>
        trace.safety.some((entry) => entry.action === 'teleport' && entry.acted)
      )
    );
  });

  /*
   * Rayzor on MajorBBS, 2026-12-11 08:57:21: `e` went, the room it landed in
   * printed no monster, and under the teleport's floor `sys go sil` went on
   * the next status line with his attack still on, out of the party with his
   * healer.
   */
  it('does not teleport from a room a run landed in with no monster, until health falls there', async () => {
    const { sink, notices } = collect();
    const both = teleporting();
    // The run's own pause after a landing, as shipped: a second run is not what holds the teleport here.
    const retreat = { ...both.safety.retreat, enabled: true, belowHealth: 0.45, cooldownMs: 3000 };
    const fleeGoto = { ...both.safety.fleeGoto, belowHealth: 0.35 };
    manager = build(sink, {
      world: haven(),
      automation: { ...both, safety: { ...both.safety, retreat, fleeGoto } }
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    manager.send('n\r\n');
    socket.write('Rat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    // Under the run's line and above the teleport's, which goes in place of a run.
    socket.write('[HP=40]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('[HP=27]:\r\nMiddle Road\r\nObvious exits: north, south\r\n[HP=27]:\r\n');
    await until(() =>
      notices.some(
        composes('session.safety.teleportNot', { refused: t('session.safety.runGotOut') })
      )
    );
    expect(seen()).not.toContain('sys go');

    // Positive control: the same room, health lower than it landed with, teleports.
    socket.write('[HP=20]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
  });

  /*
   * yang on the Omniverse BBS, 2026-11-12: following Nito, with no route of
   * its own, at 17% under a 25% floor, refused and dead five seconds later.
   * A follower teleports (the user, 2026-11-12); it still does not run.
   */
  it('teleports a follower that nothing else takes anywhere', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('You are now following Nito\r\n');
    await until(() => manager!.character.party.following === 'Nito');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=15]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.teleporting', { command: 'sys go 1 297' }))).toBe(
      true
    );
  });

  /*
   * Soul on MajorBBS, 2026-11-30: put in Golden Spire, Library beside a
   * rakshasha sage at login, no walk or loop running, refused at 15% ("nothing
   * is moving this character anywhere") and dead five seconds later. The
   * teleport goes for a stopped character (the user, 2026-11-30); the run
   * still does not.
   */
  it('teleports a character that nothing is taking anywhere', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=15]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
    expect(notices.some(composes('session.safety.teleporting', { command: 'sys go 1 297' }))).toBe(
      true
    );
  });

  it('teleports from nobody lying on the ground', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: teleporting() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));
    expect(seen()).not.toMatch(/sys go/);

    // Positive control: up again and still under the floor, it goes.
    socket.write('[HP=5]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()));
  });

  /*
   * And the once-a-second tick answers to the same rule as the line (todo
   * 742): it re-asks the rest, the heal, the potion and the cures while the
   * wire is quiet, and on the ground every one of them is a refusal spent.
   * The ticks are observed before the silence is asserted, and the rest that
   * was owed goes out once a status line has the character standing.
   */
  it('proposes nothing on the tick while the character is on the ground', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 25 }
    });
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 }
      }
    });
    const ticks = vi.spyOn(manager as unknown as { reconsider(): void }, 'reconsider');
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    const from = ticks.mock.calls.length;
    await until(() => ticks.mock.calls.length >= from + 2);
    expect(seen()).not.toMatch(/\brest\r\n/);

    // Up again, and still under the floor: the rest that was owed goes out.
    socket.write('[HP=5]:\r\n');
    await until(() => /\brest\r\n/.test(seen()));
  });

  /*
   * And the blocks the session hands its modules ahead of that gate (todo
   * 760): coins landing beside a character down reached the wire as a `get`
   * the server refuses. The positive control is the same coins once up.
   */
  it('takes nothing off the floor while the character is on the ground', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        loot: { ...DEFAULT_CONFIG.automation.loot, coins: true }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('You drop to the ground!\r\n');
    await until(() => manager!.character.mortallyWounded);
    socket.write('[HP=-8]:\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));

    // The prompt behind the coins is the proof they were read while down.
    socket.write('18 gold drop to the ground.\r\n[HP=-7]:\r\n');
    await until(() => manager!.character.vitals.hp === -7);
    socket.write('[HP=5]:\r\n');
    await until(() => !manager!.character.mortallyWounded);
    expect(seen()).not.toMatch(/\bget gold\r\n/);

    socket.write('18 gold drop to the ground.\r\n[HP=5]:\r\n');
    await until(() => /\bget gold\r\n/.test(seen()));
  });

  /**
   * A refused escape is a refusal, not an escape in flight.
   *
   * Everything that could keep a character alive is gated on *is an escape
   * running* — auto-combat, retaliation, the heal, the potion, the cures, the
   * blessings and `mayRest`. Arming that window when nothing was sent would
   * switch all of them off and print *Standing and fighting* while doing it,
   * which is the notice saying the opposite of what the code does.
   */
  it('lets the character rest when it decided it could not run', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: {
        ...escaping(),
        health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 }
      }
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    // A room that named no exit at all, so there is nothing to send.
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(NOT_RUNNING)));
    await until(() => /\brest\r\n/.test(seen()));
  });

  /*
   * Festus's dead end (todo 00): the room printed `northeast`, and the escape
   * refused it for leading back to the bandit — then said the room named no
   * exit, and that it was standing and fighting with auto-combat off, five
   * times in twenty-five seconds.
   */
  it('names the exit it refused for leading back, says it is not fighting, and says it once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { world: haven(), automation: escaping({ cooldownMs: 1 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    // Auto-combat off for now: nothing here will end the fight.
    manager.switches.set('combat', false);
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 2);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));

    // Into the dead end, and the fight follows.
    socket.write('Haven Hall\r\nObvious exits: north\r\n');
    await until(() => manager!.character.room.name === 'Haven Hall');
    socket.write('*Combat Engaged*\r\n[HP=9]:\r\n');
    const onlyBack = composes('session.safety.escapeOnlyBack.one', {
      directions: 'north',
      then: t('session.safety.escapeNotFighting')
    });
    await until(() => notices.some(onlyBack));
    // Said on the arrival itself or the prompt after it: the figure is either.
    const refusal = notices.filter(composes(NOT_RUNNING));
    expect(refusal).toHaveLength(1);
    expect(onlyBack(refusal[0] ?? '')).toBe(true);
    expect(refusal[0]!.endsWith(t('session.safety.escapeNotFighting'))).toBe(true);

    // Two more prompts under the floor: nothing said again.
    socket.write('[HP=8]:\r\n');
    await settled(8);
    socket.write('[HP=7]:\r\n');
    await settled(7);
    expect(notices.filter(composes(NOT_RUNNING))).toHaveLength(1);
  });

  /* A haven the realm cannot place is refused out loud, and nothing is walked. */
  it('safe-haven refuses a room it cannot place, and says so', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: escaping({ strategy: 'safe-haven', safeHavenRoom: 'Nowhere Hall 9/9' })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /\bs\r\n/.test(seen()));
    socket.write('*Combat Off*\r\n');
    socket.write('Middle Road\r\nObvious exits: north, south\r\n');
    await until(() => notices.some(composes('session.safety.retreatRefused')));
    // The one step out went; no second step followed it.
    expect(seen().replace(/s\r\n/, '')).not.toMatch(/\b[nsew]\r\n/);
  });
});
