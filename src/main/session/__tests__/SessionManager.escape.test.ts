import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { SessionManager } from '../SessionManager';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import type { RetreatConfig } from '../../../shared/safety';
import { WorldGraph } from '../../world/WorldGraph';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { NO_REALM_PLAYERS } from '../../../shared/players';
import { NO_RECORD, type CharacterRecord } from '../../../shared/belongings';
import { NOTHING_UNDERWAY, type Underway } from '../../../shared/underway';
import {
  NOT_RUNNING,
  RUNNING,
  build,
  client,
  collect,
  port,
  settled,
  underWay,
  until,
  useSessionServer,
  wire
} from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

/*
 * The panic button, and why it mostly refuses.
 *
 * "Disconnect when health is low" is what every MegaMUD-era client offers, and
 * on this server family an unclean disconnect costs a percentage of *maximum*
 * HP — fatal at exactly the health that makes somebody want it. So the feature
 * exists and the interesting behaviour is the refusal.
 */
describe('hanging up to escape', () => {
  const safety = (
    over: Partial<(typeof DEFAULT_CONFIG)['automation']['safety']['hangUp']> = {}
  ) => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    // Nobody at the keyboard: low health waits for a player who is (todo 79).
    afk: { ...DEFAULT_CONFIG.automation.afk, afterMinutes: 0 },
    onEnterRealm: [],
    rules: [],
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      hangUp: {
        ...DEFAULT_CONFIG.automation.safety.hangUp,
        enabled: true,
        belowHealth: 0.3,
        // The charged realm, which is where the refusals below live.
        penalties: true,
        onPlayerInRoom: false,
        ...over
      }
    }
  });

  /*
   * A maximum, then a status line low enough to trip it.
   *
   * `health` is the one command that reports current and maximum together, so
   * it is the cheapest way to give the tracker a maximum — and without one the
   * fraction is unknown and nothing may fire, which is itself a case below.
   */
  const knowMaximum = (socket: net.Socket): void => {
    socket.write('Health: 100/100 [100%]\r\n');
  };
  /*
   * Something standing here that low health is a reason to hang up on (todo
   * 01). A capitalised name nothing places: the realm data cannot make it a
   * monster it would refuse over, and it is not a player.
   */
  const strangerHere = async (socket: net.Socket): Promise<void> => {
    socket.write('Rat Cellar\r\nAlso here: Gorgo.\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.occupants.length > 0);
  };
  const hurt = async (socket: net.Socket): Promise<void> => {
    await strangerHere(socket);
    knowMaximum(socket);
    socket.write('[HP=100]:\r\n');
    // The fall has to arrive as a *change*, so the healthy line lands first.
    await until(() => manager!.character.vitals.hp === 100);
    socket.write('[HP=10]:\r\n');
  };
  // Every hangup the client chooses says the character stays off, whatever it says first.
  const hangingUp = composes('session.safety.hangUpStaysOff');
  const staysOff = (notice: string): string => t('session.safety.hangUpStaysOff', { notice });
  const notHangingUp = composes([
    'session.safety.hangUpRefused',
    'session.safety.hangUpSwitchedOff'
  ]);
  // Only PvP charges a hangup (todo 131): Vaelor, a player on the roster, opens on the character.
  const playerAttacks = async (socket: net.Socket): Promise<void> => {
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('Vaelor moves to attack you!\r\n');
    await until(() => manager!.character.combat.attackers.length > 0);
  };
  const inPvp = (text: string | undefined): boolean =>
    text?.includes(t('automation.hangUp.reasonPvpNamed', { name: 'Vaelor', minutes: 5 })) === true;

  it('hangs up when health falls and nothing says it would be penalised', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await until(() => notices.some(hangingUp));
    await until(() => manager?.state.phase === 'closing' || manager?.state.phase === 'closed');
  });

  /*
   * Cretin, OCI, 2026-12-06 01:44 and 03:11 (UTC): the client hung up on a
   * thug, and the next Connect walked on to the Village Store. A hangup the
   * client chose ends the lap and the walk, and the record keeps it so a
   * relaunch does not dial (`connectOnLaunch`), until somebody connects.
   */
  it('stops the loop at a hangup, keeps the hangup in the record, and lets a Connect end it', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink, notices } = collect();
    const config = safety({ penalties: false });
    manager = build(sink, {
      automation: {
        ...config,
        safety: { ...config.safety, retreat: { ...config.safety.retreat, enabled: false } }
      }
    });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    knowMaximum(socket);
    socket.write('Home\r\nAlso here: Gorgo.\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    expect(kept.lap).toMatchObject({ running: true });

    socket.write('[HP=10/MA=50]:\r\n');
    await until(() => notices.some(hangingUp));
    await until(() => manager?.state.phase === 'closed');
    expect(manager.loops.progress).toMatchObject({ status: 'stopped' });
    expect(kept.lap).toMatchObject({ running: false, reason: t('session.loop.stoppedHungUp') });
    expect(kept.route).toBeNull();
    expect(kept.hungUp).toMatchObject({ why: expect.any(String) });

    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    (await client(1)).write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(kept.hungUp).toBeNull();
    expect(manager.loops.progress).toMatchObject({ status: 'stopped' });
  });

  /* With nothing running, neither stop publishes, so the hangup writes the record itself. */
  it('keeps the hangup in the record with no loop and no walk under way', async () => {
    let kept: Underway = NOTHING_UNDERWAY;
    const record: CharacterRecord = {
      ...NO_RECORD,
      recallUnderway: () => kept,
      rememberUnderway: (underway) => {
        kept = underway;
      }
    };
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: false }) });
    manager.useRealm(NO_REALM_PLAYERS, record);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());
    await until(() => notices.some(hangingUp));
    await until(() => manager?.state.phase === 'closed');
    expect(kept.hungUp).toMatchObject({ why: expect.any(String) });
    expect(kept.lap).toBeNull();
  });

  /* Unknown is not zero: a maximum that has not arrived must never trip this. */
  it('does not hang up on a health figure with no maximum behind it', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=10]:\r\n');

    await settled(10);
    expect(notices.some(hangingUp)).toBe(false);
    expect(manager?.state.phase).toBe('connected');
  });

  /*
   * The whole point. A hangup in PvP is penalised, and refusing is said out
   * loud — somebody who turned this on is relying on it, and a safety feature
   * that silently declines is worse than one that was never offered.
   */
  it('refuses while a player is fighting it, and says why', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    await playerAttacks(socket);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(notHangingUp));
    const refusal = notices.find(notHangingUp) ?? '';
    expect(inPvp(refusal)).toBe(true);
    // And it stays connected, which is the part that matters.
    expect(manager?.state.phase).toBe('connected');
  });

  /*
   * "Why did the bot run?" has to be answerable from a trace, and hanging up
   * is the one decision with a consequence nothing can undo. A refusal has to
   * be there too: somebody who turned a safety feature on and saw nothing
   * happen needs to see that it *decided* not to.
   */
  it('records the refusal where somebody can read it', async () => {
    const { sink, traces } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    // The attack is what makes the hangup charged, so it lands before the status line.
    await playerAttacks(socket);
    socket.write('[HP=10]:\r\n');

    await until(() => traces.some((trace) => trace.safety.length > 0));
    const decision = traces.at(-1)?.safety[0];
    expect(decision?.action).toBe('hang up');
    expect(decision?.acted).toBe(false);
    expect(inPvp(decision?.refused)).toBe(true);
    expect(decision?.because).toBe(t('session.safety.whyHealth', { percent: '10%' }));
  });

  it('records the hangup itself, which produces no command to record', async () => {
    const { sink, traces } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await until(() => traces.some((trace) => trace.safety.some((entry) => entry.acted)));
    const decision = traces.at(-1)?.safety.find((entry) => entry.acted);
    expect(decision?.action).toBe('hang up');
  });

  it('says it once rather than on every status line', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    await playerAttacks(socket);
    for (const hp of [12, 11, 10, 9, 8]) {
      socket.write(`[HP=${hp}]:\r\n`);
      await until(() => manager!.character.vitals.hp === hp);
    }
    await until(() => notices.some(notHangingUp));
    expect(notices.filter(notHangingUp)).toHaveLength(1);
  });

  /* A realm that charges nothing: below the floor it hangs up, whatever it can see (todo 01). */
  it('hangs up whatever it can see where the settings say the realm charges nothing', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: false }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    socket.write('The orc rogue slashes you for 5 damage!\r\n');
    /*
     * The blow is what makes the hangup unclean, so it has to land before the
     * status line that would otherwise trip it. `blows` and not `attackers`:
     * a monster's attack text is realm data, so nothing in the line says where
     * the name stops, and with no room block to name the occupants the roster
     * of attackers stays empty. The blow was still counted.
     */
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(hangingUp));
    expect(notices.find(hangingUp)).toBe(
      staysOff(
        t('session.safety.hangingUpUnchargedSetting', {
          why: t('session.safety.whyHealth', { percent: '10%' })
        })
      )
    );
  });

  /*
   * Paradigm's realm menu says what a hang-up costs, and what it said outranks
   * the setting both ways (todo 01): the wire's own menu, then the player's `2`.
   */
  const PARADIGM_MENU = [
    '[1] . Paradigm PVE (v1.9.1) [ PvE ]',
    '    . . Character Limit 2',
    '[2] . Paradigm PVP (v1.9.1) [ PvP Enabled ]',
    '    . . PvP Level Range 12',
    '    . . Hang Penalties 25%',
    '',
    'Please select a realm: '
  ].join('\r\n');
  const chooseRealm = async (socket: net.Socket, choice: string): Promise<void> => {
    socket.write(PARADIGM_MENU);
    await until(() => manager!.character.phase === 'authenticating');
    manager!.send(`${choice}\r`);
  };

  it('refuses on the realm the menu says charges, whatever the setting says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: false }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await chooseRealm(socket, '2');
    await until(() =>
      notices.includes(t('session.safety.realmCharges', { realm: 'Paradigm PVP', percent: 25 }))
    );
    knowMaximum(socket);
    await playerAttacks(socket);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(notHangingUp));
    expect(manager.state.phase).toBe('connected');
  });

  /* `PenalizeHangInMobCombat` is false at `GMUDServer.cs:120`: a monster charges nothing (todo 131). */
  it('hangs up beside a monster on the realm the menu says charges', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await chooseRealm(socket, '2');
    await until(() =>
      notices.includes(t('session.safety.realmCharges', { realm: 'Paradigm PVP', percent: 25 }))
    );
    knowMaximum(socket);
    socket.write('The orc rogue slashes you for 5 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(hangingUp));
    expect(notices.some(notHangingUp)).toBe(false);
  });

  it('hangs up on the realm the menu says charges nothing, whatever the setting says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ penalties: true }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await chooseRealm(socket, '1');
    await until(() =>
      notices.includes(t('session.safety.realmChargesNothing', { realm: 'Paradigm PVE' }))
    );
    knowMaximum(socket);
    socket.write('The orc rogue slashes you for 5 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(hangingUp));
    expect(notices.find(hangingUp)).toBe(
      staysOff(
        t('session.safety.hangingUpUncharged', {
          why: t('session.safety.whyHealth', { percent: '10%' }),
          realm: 'Paradigm PVE'
        })
      )
    );
  });

  /*
   * The condition nothing on screen shows. Combat is over, nothing in the room
   * is swinging, the status line looks like any other — and a hangup is still
   * penalised for five minutes after a player's blow either way. The roster is
   * what makes Vaelor a player rather than a monster's realm-data name.
   */
  it('refuses inside the five-minute PvP window after combat has ended', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    knowMaximum(socket);
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('Vaelor moves to attack you!\r\n');
    await until(() => manager!.character.combat.attackers.length > 0);
    socket.write('*Combat Off*\r\n');
    await until(() => !manager!.character.inCombat);
    await strangerHere(socket);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(notHangingUp));
    const refusal = notices.find(notHangingUp) ?? '';
    expect(refusal).toBe(
      t('session.safety.hangUpRefused', {
        why: t('session.safety.whyHealth', { percent: '10%' }),
        reasons: t('automation.hangUp.reasonPvpNamed', { name: 'Vaelor', minutes: 5 })
      })
    );
    expect(manager?.state.phase).toBe('connected');
  });

  it('does nothing at all while it is switched off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: safety({ enabled: false }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await settled(10);
    expect(notices.some((notice) => hangingUp(notice) || notHangingUp(notice))).toBe(false);
    expect(manager?.state.phase).toBe('connected');
  });

  /* The master switch outranks it: with automation off, nothing automated acts. */
  it('does nothing while automation as a whole is off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: { ...safety(), enabled: false } });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await hurt(await client());

    await settled(10);
    expect(notices.some((notice) => hangingUp(notice) || notHangingUp(notice))).toBe(false);
  });
});

/*
 * Running away is the escape that works: walking out breaks combat and carries
 * none of the penalty an unclean disconnect does, which is exactly why the
 * hangup refusal tells you to do this instead.
 *
 * **What it sends is a direction, and these tests assert the direction.** They
 * used to assert the word `flee`, and passed for four phases while the server
 * answered every one of them `Your command had no effect.` — a test that
 * watches for a token rather than for an effect grades the client on its
 * intentions. Each of these now gives the character a room with exits in it,
 * because a room is where a way out comes from.
 */
describe('running away', () => {
  const escaping = (
    over: Partial<(typeof DEFAULT_CONFIG)['automation']['safety']['retreat']> = {}
  ) => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.3,
        whenOutnumbered: 0,
        cooldownMs: 3000,
        ...over
      } as RetreatConfig
    }
  });

  /**
   * Any sentence the escape says when it acts, and the one it says when it
   * cannot. One matcher, so a test asserting *nothing happened* cannot pass
   * because the wording moved to a different rung.
   */
  const RAN = composes([...RUNNING, ...NOT_RUNNING]);

  /** A room with two ways out of it, which is what an escape needs. */
  const ROOM = 'Rat Cellar\r\nObvious exits: north, south\r\n';

  /**
   * Everything the client committed to the wire, polled for the command under
   * test rather than read after a fixed sleep. The queue paces a send behind
   * `minGapMs` and the escape is proposed in the `emergency` band, so a wait
   * sized for the nominal case is a test being impatient rather than the
   * feature being slow — and one sized to never be impatient is 600ms every
   * run.
   */
  const sent = (socket: net.Socket, pattern: RegExp): Promise<string> => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');
    return until(() => pattern.test(wire())).then(wire);
  };

  it('runs when health falls, in a fight — and it is a move that goes out', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = sent(socket, /\bn\r\n/);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    // The drop has to arrive as a *change*, so the lines that set the maximum
    // and open the fight have to land first. Waiting for the fight itself
    // proves both did — it is the later of the two.
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(RAN));
    // North, because it is the first exit the room printed and nothing here is
    // placed — the bottom rung of the ladder, which is still an exit.
    expect(await seen).toMatch(/\bn\r\n/);
    expect(composes(RUNNING, { direction: 'n' })(notices.find(RAN) ?? '')).toBe(true);
  });

  /*
   * The room said nothing, and there is nothing behind us on the trail. So
   * nothing is sent — and the point is that it *says so*: a refusal reported
   * as an action is how a word that did nothing survived four phases.
   */
  it('refuses out loud rather than inventing a way out', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await until(() => notices.some(composes(NOT_RUNNING)));
    /*
     * No move reached the wire — not a direction, and certainly not a word
     * invented for the purpose.
     *
     * Not *nothing*, which is what this asserted first and is a stronger claim
     * than the feature makes: a refused escape leaves nothing in flight, so
     * everything else that keeps a character alive is free to act, and here
     * `Recovery` sits it down. That is the point of the refusal being a
     * refusal — it used to arm the in-flight window and switch resting,
     * healing and fighting all off while printing *standing and fighting*.
     */
    expect(Buffer.concat(chunks).toString('latin1')).not.toMatch(/\b[nsewud]\r\n/);
    // The trace is published on its own throttle, so it is waited for rather
    // than read off whatever had been pushed when the notice landed.
    await until(() => traces.some((trace) => trace.safety.length > 0));
    const decision = traces.at(-1)?.safety[0];
    expect(decision).toMatchObject({ action: 'retreat', acted: false });
    expect(decision?.refused).toBe(t('session.safety.escapeNoExitReason'));
  });

  /* An escape out of combat is a wasted move that puts the character in a room
     it did not choose. */
  it('does not run when nothing is fighting it', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('[HP=10]:\r\n');

    await settled(10);
    expect(notices.some(RAN)).toBe(false);
  });

  it('does not run above the threshold', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=90]:\r\n');

    await settled(90);
    expect(notices.some(RAN)).toBe(false);
  });

  /*
   * Being swarmed at full health. A health threshold notices too late — by the
   * time the bar is low the next round has already been rolled.
   */
  it('runs when outnumbered, whatever the health says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ whenOutnumbered: 2 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    /*
     * The room, which is two facts at once here. It is where the way out comes
     * from — and it is also the only thing that can say a monster's name ends
     * at `rogue`, because there is nothing in `The orc rogue slashes you for 1
     * damage!` that says where the name stops. Either the room or the realm's
     * monster table has to; this session has no realm, so the room does. That
     * is exactly what the client does on a realm it has no data for.
     */
    socket.write('Rat Cellar\r\n');
    socket.write('Also here: orc rogue, cave rat.\r\n');
    socket.write('Obvious exits: north\r\n');
    socket.write('*Combat Engaged*\r\n');
    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    socket.write('The cave rat bites you for 1 damage!\r\n');
    // Both blows, not just the first: the count is what is under test.
    await until(() => manager!.character.combat.attackers.length >= 2);
    socket.write('[HP=98]:\r\n');

    await until(() => notices.some(RAN));
    expect(
      composes(RUNNING, { why: t('session.safety.whyAttackers', { count: 2 }) })(
        notices.find(RAN) ?? ''
      )
    ).toBe(true);
  });

  /* MegaMUD's ManaRun%: a caster with an empty pool is losing whatever the
     health bar says. The prompt states both figures, and the mana one is the
     trigger here — the health stays full throughout. */
  it('runs when mana falls under its floor, whatever the health says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ belowMana: 0.2 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=100/100,MA=5/50]:\r\n');

    await until(() => notices.some(RAN));
    expect(
      composes(RUNNING, { why: t('session.safety.whyMana', { percent: '10%' }) })(
        notices.find(RAN) ?? ''
      )
    ).toBe(true);
  });

  it('does not count one attacker as being outnumbered', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ whenOutnumbered: 2 }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=98]:\r\n');

    await settled(98);
    expect(notices.some(RAN)).toBe(false);
  });

  /*
   * A status line arrives every few hundred milliseconds under pressure. One
   * queued move, not a queue full of them — coalesced by *intent*, which is the
   * rule the queue exists for. Never by command text: a second `n` is a
   * different move, and a second escape is the same intent.
   */
  it('queues one escape however many status lines arrive', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    for (const hp of [12, 11, 10, 9, 8]) {
      socket.write(`[HP=${hp}]:\r\n`);
      await until(() => manager!.character.vitals.hp === hp);
    }
    await until(() => notices.some(RAN));
    expect(notices.filter(RAN)).toHaveLength(1);
  });

  /* And an escape, which does produce a command, is still recorded as a
     decision: the command says what was sent, and this says why — and, since
     there are four ways to know an exit, which of them answered. */
  it('records why it ran, which way, and how it knew that way', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    // The decision is written on the outcome, not the send (todo 06): the
    // room the move reached is what says the escape acted.
    await until(() => notices.some(RAN));
    socket.write('Rat Warren\r\nObvious exits: south\r\n');

    await until(() => traces.some((trace) => trace.safety.length > 0));
    const decision = traces.at(-1)?.safety[0];
    expect(decision).toMatchObject({ action: 'retreat', acted: true });
    expect(decision?.because).toBe(
      `${t('session.safety.whyHealth', { percent: '10%' })} — n (printed)`
    );
  });

  /*
   * The escape reads what the server said back (todo 06, 2026-09-12). Live,
   * `s` was answered `The door is closed!`, the trace said `acted: true`, and
   * the character rested in the lair it believed it had left. A shut door is
   * the walker's own rung: open it and run again.
   */
  it('opens a shut door on the way out and runs again', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = sent(socket, /open n\r\nn\r\n/);
    /*
     * The move itself, on the wire — not the notice it was decided on. A
     * server cannot refuse a command it has not been sent, and the decision is
     * taken whole prompts before the byte leaves whenever anything else is in
     * flight, which on a real session the entry probes always are.
     */
    const went = sent(socket, /\bn\r\n/);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(RAN));
    await went;
    socket.write('The door is closed!\r\n');
    // And the prompt behind it: the ladder is two commands, and the second
    // waits on the credit the server's own answer carries.
    socket.write('[HP=10]:\r\n');

    expect(await seen).toMatch(/\bn\r\nopen n\r\nn\r\n/);
    expect(
      notices.includes(t('session.safety.escapeOpening', { barrier: 'door', direction: 'n' }))
    ).toBe(true);
    // Not an escape yet: nothing has been recorded as acted.
    expect(traces.flatMap((trace) => trace.safety).some((d) => d.acted)).toBe(false);
  });

  it('falls to the next rung the moment a direction is refused, and records the refusal', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: escaping() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = sent(socket, /\bs\r\n/);
    // The refused move on the wire, for the reason above: the refusal is the
    // server's answer to it, and it cannot answer what it has not received.
    const went = sent(socket, /\bn\r\n/);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(composes(RUNNING, { direction: 'n' })));
    await went;
    socket.write('There is no exit in that direction!\r\n');

    // South, the other printed exit — inside the cooldown, not after it.
    expect(await seen).toMatch(/\bn\r\ns\r\n/);
    // The escape waits no gap behind the refused move, so the trace's push can come after it.
    const refusals = () => traces.flatMap((trace) => trace.safety).filter((d) => !d.acted);
    await until(() => refusals().length > 0);
    const [refused] = refusals();
    expect(refused).toMatchObject({ action: 'retreat', acted: false });
    expect(refused?.refused).toMatch(/no exit in that direction/);
    expect(notices.some(composes(RUNNING, { direction: 's' }))).toBe(true);
  });

  it('does nothing while it is switched off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: escaping({ enabled: false }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');

    await settled(10);
    expect(notices.some(RAN)).toBe(false);
  });
});

/*
 * The realm roster is maintained for free from what the server volunteers --
 * `player-enters` and `player-arrives-room` -- but neither carries an
 * alignment, so a name that arrives this way is unconfirmed until a `who`
 * says otherwise. That `who` is queued rather than sent on the spot: firing
 * one per arrival would be one per adventurer in a busy room, and the idle
 * tick that already exists coalesces a whole burst into the single `who` that
 * answers all of it.
 */
/*
 * Todo 21, festus 2026-10-03 (`2026-10-03_10-53-22_festus.mudcap.jsonl`
 * t=9693846): one round of three monsters took him from 187 to 94 of 319,
 * under the run line (40%) and the hang-up line (35%) at once, and `ne` and
 * the hang-up went in the same millisecond. The run goes first; the hang-up
 * decides on where it lands.
 */
describe('the run goes before the hang-up', () => {
  const both = () => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    afk: { ...DEFAULT_CONFIG.automation.afk, afterMinutes: 0 },
    onEnterRealm: [],
    rules: [],
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.4,
        whenOutnumbered: 0,
        cooldownMs: 3000
      } as RetreatConfig,
      hangUp: {
        ...DEFAULT_CONFIG.automation.safety.hangUp,
        enabled: true,
        belowHealth: 0.35,
        penalties: false,
        onPlayerInRoom: false
      }
    }
  });
  const why = t('session.safety.whyHealth', { percent: '29%' });

  /** The round that crossed both lines, in the capture's own words. */
  const theRound = async (socket: net.Socket): Promise<void> => {
    socket.write('Health: 319/319 [100%]\r\n');
    socket.write('Overgrown Forest Trail\r\n');
    socket.write('Also here: big stitched zombie.\r\n');
    socket.write('Obvious exits: northeast, south\r\n');
    socket.write('*Combat Engaged*\r\n');
    socket.write('The big stitched zombie claws you for 93 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=94]:\r\n');
  };

  it('runs, waits for the room, and does not hang up where nothing attacks', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: both() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    await theRound(socket);

    await until(() => /\bne\r\n/.test(sent()));
    await until(() => notices.includes(t('session.safety.hangUpAfterRun', { why })));
    expect(manager.state.phase).toBe('connected');

    socket.write('Dirt Path\r\nObvious exits: southwest\r\n[HP=94]:\r\n');
    const refused = t('session.safety.runGotOut');
    await until(() => notices.includes(t('session.safety.hangUpNotBut', { why, refused })));
    expect(manager.state.phase).toBe('connected');
    expect(notices.some(composes('session.safety.hangUpStaysOff'))).toBe(false);
  });

  /*
   * Rayzor, 2026-11-16, and Cretin, 2026-11-27: the room printed clear, the
   * monster walked in behind the run, and the client hung up in the second it
   * said the run got out. It runs again first, inside the run's cooldown.
   */
  it('runs again rather than hang up when a monster walks in behind the run', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: both() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    await theRound(socket);
    await until(() => /\bne\r\n/.test(sent()));

    // Neither room is placed, so the run takes the first exit the room lists.
    socket.write('Dirt Path\r\nObvious exits: north, southwest\r\n[HP=94]:\r\n');
    const refused = t('session.safety.runGotOut');
    await until(() => notices.includes(t('session.safety.hangUpNotBut', { why, refused })));
    socket.write('big stitched zombie moves into the room from the southwest.\r\n[HP=94]:\r\n');

    await until(() => /\bn\r\n/.test(sent()));
    await until(() => notices.includes(t('session.safety.hangUpAfterFollowed', { why })));
    expect(manager.state.phase).toBe('connected');
    expect(notices).not.toContain(t('session.safety.hangUpRunCaught', { why }));
    expect(notices.some(composes('session.safety.hangUpStaysOff'))).toBe(false);
  });

  /* Rayzor, 2026-11-12: a monster in the room the run landed in is the run caught. */
  it('hangs up rather than run again when a monster is where the run landed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: both() });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    await theRound(socket);
    await until(() => /\bne\r\n/.test(sent()));

    socket.write('Dirt Path\r\nAlso here: big stitched zombie.\r\n');
    socket.write('Obvious exits: southwest, north\r\n[HP=94]:\r\n');

    await until(() => notices.some(composes('session.safety.hangUpStaysOff')));
    // Caught by the zombie standing there, before it lands a blow.
    expect(notices).toContain(t('session.safety.hangUpRunCaught', { why }));
    expect(sent()).not.toMatch(/\b(sw|n)\r\n/);
    expect(notices.some(composes(RUNNING, { direction: 'sw' }))).toBe(false);
  });
});

/*
 * Rayzor on MajorBBS, 2027-01-01 20:41:22: under both the run's line and the
 * teleport's, with a hordeling following into each room, the run went four times
 * and `sys go sil` never went.
 */
describe('the teleport goes before another run', () => {
  it('teleports where a run lands under the teleport line with the monster behind it', async () => {
    const { sink, notices } = collect();
    const { safety } = DEFAULT_CONFIG.automation;
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        onEnterRealm: [],
        rules: [],
        safety: {
          ...safety,
          retreat: { ...safety.retreat, enabled: true, belowHealth: 0.45 },
          fleeGoto: { ...safety.fleeGoto, enabled: true, belowHealth: 0.4, command: 'sys go sil' },
          hangUp: { ...safety.hangUp, enabled: false }
        }
      }
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    socket.write('Health: 195/195 [100%]\r\n');
    socket.write('Black Wasteland\r\nAlso here: hordeling.\r\nObvious exits: east, south\r\n');
    socket.write('*Combat Engaged*\r\nThe hordeling rips you for 10 damage!\r\n');
    await until(() => manager!.character.combat.blows > 0);
    socket.write('[HP=85]:\r\n');
    await until(() => /\be\r\n/.test(sent()));

    socket.write('The hordeling rips you for 12 damage!\r\n[HP=73]:\r\n');
    // Another name: two unplaced rooms of one name do not read as a landing.
    socket.write('Blackened Hollow\r\nObvious exits: north, west\r\n');
    socket.write('hordeling moves into the room from the west.\r\n[HP=73]:\r\n');

    await until(() => /\bsys go sil\r\n/.test(sent()));
    expect(sent()).not.toMatch(/\b[nw]\r\n/);
    expect(notices.filter(composes(RUNNING))).toHaveLength(1);
  });
});

/*
 * An escape *holds* the lap, and then the character is finally allowed to sit
 * down.
 *
 * Diagnosed from the user's own capture
 * (`logs/2026-09-02_09-58-25_festus.mudcap.jsonl`). The escape sent `e` out of
 * a room with a cave worm in it; two seconds after `*Combat Off*` the loop
 * planned its next leg and sent `w` — straight back in. Three round trips, 51
 * HP down to 15, and what ended it was the player typing a direction by hand.
 *
 * And the resting is the other half of the same fault. `mayRest` refuses while
 * a loop is *marching*, so the two seconds between the fight ending and the
 * loop walking off again were the whole window the character had to sit down
 * in — and it spent every one of them under the resting floor, marching.
 *
 * That was first answered by *stopping* the loop, which fixed the corridor and
 * broke the lap: observed on festus the same day, the escape and the rest were
 * both right and then the character simply stood in the corridor for good. A
 * lap ends when the player stops it, when the character dies, or when its
 * stops fail wholesale — never because automation worked. So it is a hold, and
 * a hold that lets go when the reason for it is over.
 */
describe('the lap after an escape', () => {
  const escaping = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    health: {
      ...DEFAULT_CONFIG.automation.health,
      // The floor the character is under for the whole of this test, and the
      // ceiling that keeps it sitting until it is well again.
      restBelow: 0.7,
      restTo: 0.75
    },
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: {
        ...DEFAULT_CONFIG.automation.safety.retreat,
        enabled: true,
        belowHealth: 0.5,
        // The window an escape has to work in. Short, because what is being
        // asserted after it is the *rest*, which waits for the escape to be
        // over.
        cooldownMs: 1,
        strategy: 'step-back'
      }
    }
  });

  /** Into the realm, placed, with a maximum known and a one-stop loop running. */
  async function looping(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The maximum, so a fraction exists at all — an unknown one runs from
    // nothing and rests nothing.
    socket.write('Health: 100/100 [100%]\r\n');
    await until(() => manager!.character.vitals.hpMax === 100);
    /*
     * And a room with exits in it, because the escape sends a **direction** and
     * a direction has to come from somewhere. The room block first and the
     * coordinates after: `user-profile` merges into the room on record, so the
     * exits survive it, where a room block arriving second on a session with no
     * realm would take the placement away again.
     */
    socket.write('Home\r\nObvious exits: north, south\r\n');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager!.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager!.character)
    ).toBeNull();
    expect(manager!.loops.progress.status).toBe('running');
  }

  it('holds the loop, whichever way out was taken, and never ends it', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: escaping() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=40/MA=50]:' + PROMPT_REPAINT);
    // The move goes out mid-fight, so `fight` is the hold the card shows
    // first; `retreated` is what is left of it once the fight is over.
    await until(() => manager!.loops.progress.hold === 'fight');
    socket.write('*Combat Off*\r\n[HP=40/MA=50]:' + PROMPT_REPAINT);
    /*
     * Two holds stand now and the card shows one word. Under the 0.7 floor
     * `health` outranks `retreated`: it is the reason that will still be true
     * longest. (Until todo 106 the runner here held the *default* floor,
     * 0.35, so 40% was not hurt and this read `retreated` — a session built
     * with a config and never configured.) The escape's own hold is what is
     * left once the health is back, which is the positive control below.
     */
    await until(() => manager!.loops.progress.hold === 'health');
    socket.write('[HP=80/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.loops.progress.hold === 'retreated');
    // Still the same lap, on the same stop: running away is not one of the
    // three things that end one.
    expect(manager.loops.progress).toMatchObject({ status: 'running', name: 'lap', stop: 1 });
  });

  /*
   * And the point of holding it: `mayRest` refuses while a loop is running
   * without a hold, so until the loop holds the character cannot sit down
   * however far under `restBelow` it is.
   */
  it('and then rests, which a marching loop had been forbidding', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: escaping() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const seen = (): string => Buffer.concat(chunks).toString('latin1');
    await looping(socket);

    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=40/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\bn\r\n/.test(seen()));
    // The fight ends and the escape lands — a room the move was not sent
    // from. Until it lands nothing rests in the room the character just tried
    // to leave (todo 06); until the fight ends, a hurt character runs again.
    socket.write('*Combat Off*\r\n');
    socket.write('Rat Warren\r\nObvious exits: south\r\n');
    // 40 of 100 is under the resting floor.
    socket.write('[HP=40/MA=50]:' + PROMPT_REPAINT);
    await until(() => /\brest\b/.test(seen()));
  });
});

/*
 * Todo 19 (2026-10-03_10-53-22_festus.mudcap.jsonl t=9448825): Festus ran from
 * a fat blood skeleton in 17/20 on the leg 7000 → 18 of the Overgrown Forest
 * Trail loop, and for fifteen minutes every lap went round 17/20 by the hidden
 * `go path` exits, off the loop, into wandering monsters. A lap's leg is the
 * same every lap; only a trip goes round a room run from.
 */
describe('a lap keeps its way after a run', () => {
  /** 7000 se 20 s 19 w 18 is the loop's way; 7000 n 51 w 50 n 49 w 16 sw 18 goes round. */
  const trail = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-trail-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const to = (r: number): { m: number; r: number } => ({ m: 17, r });
    const rooms = [
      { m: 17, r: 7000, n: 'Trail Bend', x: { se: to(20), n: to(51) } },
      { m: 17, r: 20, n: 'Overgrown Forest Trail', x: { nw: to(7000), s: to(19) } },
      { m: 17, r: 19, n: 'Overgrown Trail', x: { n: to(20), w: to(18) } },
      { m: 17, r: 18, n: 'Trail End', x: { e: to(19), ne: to(16) } },
      { m: 17, r: 51, n: 'Forest Trail', x: { s: to(7000), w: to(50) } },
      { m: 17, r: 50, n: 'Dirt Path', x: { e: to(51), n: to(49) } },
      { m: 17, r: 49, n: 'Forest Path', x: { s: to(50), w: to(16) } },
      { m: 17, r: 16, n: 'Forest Edge', x: { e: to(49), sw: to(18) } }
    ];
    const header = { v: 32, source: 'test', rooms: rooms.length, generatedAt: 'x', mobs: [] };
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

  it('walks its own leg through the room run from, while a trip goes round it', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: trail(),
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
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');
    socket.write('Health: 20/20 [100%]\r\n');
    socket.write('[HP=20]:' + PROMPT_REPAINT);
    socket.write(
      'Location:            17,7000\r\nTrail Bend\r\nObvious exits: north, southeast\r\n'
    );
    await until(() => manager!.character.room.number === 7000);
    const errands = manager['errands'];
    errands.shun('17/20');

    // Positive control: the run is live, and a trip goes round 17/20 and says so.
    const trip = errands.planFromHere('17/18', {}, 'trip');
    expect(typeof trip === 'string' ? trip : trip.steps.map((step) => step.command)).toEqual([
      'n',
      'w',
      'n',
      'w',
      'sw'
    ]);
    expect(notices.some((notice) => notice.includes('Overgrown Forest Trail'))).toBe(true);

    expect(
      manager.loops.start(
        { name: 'trail', stops: [{ room: 'Trail End' }, { room: 'Trail Bend' }] },
        manager.character
      )
    ).toBeNull();
    await until(() => /\b(se|n)\r\n/.test(wire()));
    expect(wire()).toMatch(/\bse\r\n/);
    expect(wire()).not.toMatch(/\bn\r\n/);
  });
});

/*
 * Todo 818: a monster whose row says `escape` — MegaMUD's *Flee* — is run from
 * while it is here, in a fight or not, through the same escape and under the
 * same switch as every other reason. The fork ran with the switch off.
 */
describe('running from a monster its row names', () => {
  const dreading = (enabled: boolean): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: [],
    combat: {
      ...DEFAULT_CONFIG.automation.combat,
      mobRules: [{ mob: 'black ooze', treat: 'escape' }]
    },
    safety: {
      ...DEFAULT_CONFIG.automation.safety,
      retreat: { ...DEFAULT_CONFIG.automation.safety.retreat, enabled, cooldownMs: 3000 }
    }
  });
  const ROOM = 'Rat Cellar\r\nAlso here: black ooze.\r\nObvious exits: north, south\r\n';

  async function standingBeside(enabled: boolean) {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: dreading(enabled) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(ROOM);
    socket.write('[HP=100]:\r\n');
    return { notices, traces, wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  it('runs from it with Auto-Retreat on, before any fight', async () => {
    const { notices, wire } = await standingBeside(true);
    await until(() => /\bn\r\n/.test(wire()));
    expect(
      notices.some(
        composes(RUNNING, {
          direction: 'n',
          why: t('session.safety.whyDreaded', { mob: 'black ooze' })
        })
      )
    ).toBe(true);
  });

  it('stays with Auto-Retreat off, and says so', async () => {
    const { notices, traces, wire } = await standingBeside(false);
    const reason = t('session.safety.retreatOffReason');
    const switchedOff = t('session.safety.escapeSwitchedOff', {
      why: t('session.safety.whyDreaded', { mob: 'black ooze' }),
      reason
    });
    await until(() => notices.includes(switchedOff));
    expect(notices.filter(composes(NOT_RUNNING))).toEqual([switchedOff]);
    expect(wire()).not.toMatch(/\b[nsewud]\r\n/);
    await until(() => traces.some((trace) => trace.safety.length > 0));
    expect(traces.at(-1)?.safety[0]).toMatchObject({
      action: 'retreat',
      acted: false,
      refused: reason
    });
  });
});
