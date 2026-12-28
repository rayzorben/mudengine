import { describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import type { Travel } from '../Travel';
import { SessionManager } from '../SessionManager';
import type { SessionSink } from '../SessionSink';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { WorldGraph } from '../../world/WorldGraph';
import { worldOf } from '../../world/__tests__/realmFile';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { NO_REALM_PLAYERS } from '../../../shared/players';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { setTuning } from '../../app/tuning';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import {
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
 * The order `act()` asks its modules in, each ordering stated as what it
 * changes on the wire (todo 702).
 *
 * Every module there reads the same state and proposes to the one queue, so
 * which is asked first decides what the others are told: an escape armed ahead
 * of the fight is one the fight stands down for, and a rest refused ahead of
 * the sitting down is one never proposed. Each case is a tick in which two of
 * them would act, and what goes out of it. `search` has no case: the chain
 * says nothing depends on where it sits.
 */
describe('the per-line order in act()', () => {
  const resting = (restBelow: number): AutomationConfig['health'] => ({
    ...DEFAULT_CONFIG.automation.health,
    restBelow
  });
  /** Quiet, and resting never, so what reaches the arbiter is what the ordering decided. */
  const automation = (over: Partial<AutomationConfig> = {}): AutomationConfig => ({
    ...quiet,
    health: resting(0),
    ...over
  });
  /** Running away at 30%, held in flight for `cooldownMs`. */
  const running = (cooldownMs = 3000): AutomationConfig['safety'] => ({
    ...DEFAULT_CONFIG.automation.safety,
    retreat: {
      ...DEFAULT_CONFIG.automation.safety.retreat,
      enabled: true,
      belowHealth: 0.3,
      whenOutnumbered: 0,
      cooldownMs
    }
  });
  /** `mend` cast bare under half health, with no mana floor to refuse it. */
  const mending: AutomationConfig['spells'] = {
    ...DEFAULT_CONFIG.automation.spells,
    heal: 'mend',
    healBelow: 0.5,
    healMinMana: 0
  };
  /** Auto-combat on and opening on nothing: the only swing is hitting back. */
  const hittingBack = (
    over: Partial<AutomationConfig['combat']> = {}
  ): AutomationConfig['combat'] => ({
    ...DEFAULT_CONFIG.automation.combat,
    engage: 'none',
    ...over
  });

  /**
   * Every command the arbiter has decided on: what it sent, oldest first, then
   * what it still holds, in the order it will send them. A proposal is on this
   * list the moment it is made, so a module that acted in a tick is seen here
   * however long the pacing gap keeps it off the wire.
   */
  const proposed = (): string[] => [
    ...manager!.automation.sent.map((sent) => sent.command).reverse(),
    ...manager!.automation.queue.pending.map((intent) => intent.command)
  ];

  /*
   * Escape before fight. A character hurt and then hit is the tick where both
   * would act: the blow is the escape's reason and auto-combat's. Asked the
   * other way round, the swing back is queued before `retreating` is true and
   * the client strikes on its way out of the room — or, sent behind the
   * escape, opens a fight in the room it fled into.
   */
  it('in the tick where both would act, the escape goes out and no swing back does', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation({ safety: running(), combat: hittingBack() }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nAlso here: orc rogue.\r\nObvious exits: north, south\r\n');
    // Hurt with nothing swinging yet: neither the escape nor the swing back
    // has a reason, so the blow below is the one tick that gives both one.
    socket.write('[HP=10]:\r\n');
    await settled(10);
    expect(proposed().some((command) => command === 'n' || command.includes('orc rogue'))).toBe(
      false
    );

    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    await until(() => notices.some(composes(RUNNING, { direction: 'n' })));
    // Decided inside the same `act()` as the escape, so already on the list.
    expect(proposed()).toContain('n');
    expect(proposed().filter((command) => command.includes('orc rogue'))).toEqual([]);
    await until(() => /\bn\r\n/.test(seen()));
    expect(seen()).not.toContain('orc rogue');
  });

  // The control for the absence above: the same blow, with no escape
  // configured (retreat ships off), is answered with a swing back.
  it('hits back at that blow when no escape is configured', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: automation({ combat: hittingBack() }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nAlso here: orc rogue.\r\nObvious exits: north, south\r\n');
    socket.write('[HP=10]:\r\n');
    await settled(10);
    socket.write('The orc rogue slashes you for 1 damage!\r\n');
    await until(() => proposed().some((command) => command.includes('orc rogue')));
    expect(proposed()).not.toContain('n');
  });

  /*
   * Nothing after a mortal wound. Every threshold reads a figure past zero as
   * *more* urgent, and the realm refuses every command until the character is
   * up (todo 20). Unlike `sends nothing once the character is on the ground`,
   * no escape is in flight to stand the next one down: this is the first low
   * figure the client sees, and it is the return that keeps it quiet.
   */
  it('sends no escape for the first low figure a character on the ground reports', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: automation({ safety: running() }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write('*Combat Engaged*\r\n[HP=100]:\r\n');
    await until(() => manager!.character.inCombat && manager!.character.vitals.hp === 100);

    socket.write('You drop to the ground!\r\n');
    await until(() => notices.includes(t('session.safety.mortallyWounded')));
    socket.write('[HP=-8]:\r\n');
    await settled(-8);

    expect(manager.character.mortallyWounded).toBe(true);
    expect(notices.some((notice) => /Running \w+:|Retreating \w+,/.test(notice))).toBe(false);
    expect(proposed().filter((command) => /^[nsewud]$/.test(command))).toEqual([]);
    expect(seen()).not.toMatch(/\b[nsewud]\r\n/);
  });

  /*
   * Under a timed spell only the walk, the escapes and the quest run act
   * (todo 104): a heal cast in the passage is a round not spent walking out,
   * and the spell is the deadline. The dive fixture is `WorldGraph`'s own —
   * `dive pool` casts *holding breath* over the three Passage rooms.
   */
  it('casts no heal under a timed spell’s passage, and the same figure heals once out', async () => {
    const world = worldOf(
      [
        { m: 1, r: 1, n: 'Pool', x: {}, cmd: [{ say: ['dive pool'], to: '1/2', casts: 512 }] },
        { m: 1, r: 2, n: 'Passage', x: { e: { m: 1, r: 3 } } },
        { m: 1, r: 3, n: 'Passage', x: { e: { m: 1, r: 4 }, w: { m: 1, r: 2 } } },
        {
          m: 1,
          r: 4,
          n: 'Passage',
          x: { u: { m: 1, r: 5, i: 'Cast: pre-681, post-0' }, w: { m: 1, r: 3 } }
        },
        { m: 1, r: 5, n: 'Shore', x: { s: { m: 1, r: 1 } } }
      ],
      {
        v: 43,
        spells: [
          { id: 512, n: 'holding breath', dur: 25, ab: [[151, 513]] },
          {
            id: 513,
            n: 'drowning',
            dur: 5,
            ab: [
              [1, 10],
              [151, 514]
            ]
          },
          { id: 514, n: 'drowned to death', ab: [[1, 9999]] },
          {
            id: 681,
            n: 'stop drowning',
            ab: [
              [153, 512],
              [153, 513]
            ]
          }
        ]
      }
    );
    const { sink, notices } = collect();
    manager = build(sink, { world, automation: automation({ spells: mending }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,2\r\nPassage\r\nObvious exits: east\r\n');
    await until(() =>
      notices.includes(t('session.corridor.entered', { spell: 'holding breath', moves: 3 }))
    );
    socket.write('[HP=10]:\r\n');
    await settled(10);
    expect(proposed()).not.toContain('mend');
    expect(seen()).not.toContain('mend');

    // Positive control: out of the passage, the figure that was refused heals.
    socket.write('Location:            1,5\r\nShore\r\nObvious exits: south\r\n');
    await until(() => notices.includes(t('session.corridor.left', { spell: 'holding breath' })));
    await until(() => proposed().includes('mend'));
  });

  /*
   * No potion or cure while retreating: a move in flight is the escape, and a
   * drink queued behind it is spent in whatever room it lands in, a round
   * after it was wanted. Held, not dropped — the window lapsing is the
   * positive control. The heal is not held (2026-12-15, below).
   */
  it('drinks no potion in the tick an escape goes out, and does once it has lapsed', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: automation({
        safety: running(1000),
        health: {
          ...resting(0),
          potions: [{ name: 'healing potion', when: 'hp', below: 0.5, verb: 'drink' }]
        }
      })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write(
      'You are carrying healing potion.\r\n' +
        'Wealth: 0 copper farthings\r\n' +
        'Encumbrance: 10/4128 - None [0%]\r\n' +
        '[HP=100]:\r\n'
    );
    await until(() =>
      manager!.character.inventory.items.some((item) => item.name === 'healing potion')
    );
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=10]:\r\n');
    await until(() => notices.some(composes(RUNNING, { direction: 'n' })));
    const drinking = (command: string): boolean => command.startsWith('drink ');
    expect(proposed().filter(drinking)).toEqual([]);
    await until(() => /\bn\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bdrink /);

    // The window lapses at `cooldownMs`, and with the wire silent it is the
    // once-a-second re-decision that notices: up to two seconds.
    await until(() => proposed().includes('drink healing potion'), 5000);
  }, 15_000);

  /*
   * Rayzor, 2026-12-15: a round took 273 to 90 of 293, the run went from the
   * middle of the chunk and the godheal never did. The heal goes first, and
   * the run is decided on the health it left (the user).
   */
  it('heals before running at low health, and runs on what the heal left', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      automation: automation({ safety: running(1000), spells: mending })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);

    socket.write('[HP=10]:\r\n');
    await until(() => /\bmend\r\n/.test(seen()));
    expect(seen()).not.toMatch(/\bn\r\n/);
    expect(notices.some(composes(RUNNING, { direction: 'n' }))).toBe(false);

    socket.write('mend\r\nYou cast mend on yourself, healing 5 damage!\r\n[HP=15]:\r\n');
    await until(() => /\bn\r\n/.test(seen()));
    expect(seen().indexOf('mend\r\n')).toBeLessThan(seen().lastIndexOf('n\r\n'));
  }, 15_000);

  /*
   * The teleport goes first (todo 813): it is `emergency`, the heal `combat`.
   * Since 2026-12-15 the heal is not held behind a way out, so it follows the
   * teleport on the wire rather than waiting for the realm's answer.
   */
  it('sends the heal behind the realm teleport, never ahead of it', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: automation({
        safety: {
          ...DEFAULT_CONFIG.automation.safety,
          fleeGoto: {
            enabled: true,
            belowHealth: 0.2,
            command: 'sys go 1 297',
            resume: true,
            inParty: true
          }
        },
        spells: mending
      })
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Rat Cellar\r\nObvious exits: north, south\r\n');
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    await until(() => /sys go 1 297\r\n/.test(seen()) && /\bmend\r\n/.test(seen()));
    expect(seen().indexOf('sys go 1 297\r\n')).toBeLessThan(seen().indexOf('mend\r\n'));
  });

  /*
   * The heal on the chunk's last line. The server writes a round as one chunk
   * and repaints the prompt after every blow, so the first prompt in it holds
   * part of the round (Rayzor, 2026-11-16: `mahe` sent for 11 hp missing at
   * 159, in a chunk that ended at 125). A figure that dips and is back by the
   * end of the chunk casts nothing; the same dip ending a chunk casts.
   */
  it('casts no heal on a prompt in the middle of a chunk, and casts on the one that ends it', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: automation({ spells: mending }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(`[HP=40]:${PROMPT_REPAINT}You feel better.\r\n[HP=90]:`);
    await settled(90);
    expect(proposed()).not.toContain('mend');
    expect(seen()).not.toContain('mend');

    // Positive control: the same figure, the last in its chunk, is healed.
    socket.write(`${PROMPT_REPAINT}[HP=60]:${PROMPT_REPAINT}The rat bites you!\r\n[HP=40]:`);
    await until(() => proposed().includes('mend'));
  });

  /*
   * And a heal put off is still owed when the chunk's last line changes
   * nothing: a sentence the client reads no fact from, with no prompt behind
   * it. The once-a-second tick is set a minute out, so what casts here is the
   * end of the chunk.
   */
  it('casts the heal a chunk put off when its last line says nothing new', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, reconsiderMs: 60_000 }
    });
    const { sink } = collect();
    manager = build(sink, { automation: automation({ spells: mending }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write(`[HP=40]:${PROMPT_REPAINT}A cold wind blows through.\r\n`);
    await until(() => proposed().includes('mend'));
  });

  /*
   * Stealth before rest. `hide` clears `Resting` for every class without
   * `ShadowHome` (`HideCommand.cs:20`), so a hide sent after the rest stands
   * a hurt character back up; sent first, the rest is the command left
   * standing, and a class with `ShadowHome` keeps both.
   */
  it('in the tick where both would act, hides before it sits down', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: automation({
        combat: hittingBack({ opener: 'bs', hideForOpener: true }),
        health: resting(0.5)
      })
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Quiet Ledge\r\nObvious exits: south\r\n');
    // The first status line is the first tick either may act in: it is what
    // puts the character in the realm, seen, and hurt all at once.
    socket.write('[HP=20]:\r\n');

    await until(() => /\bhide\r\n/.test(seen()) && /\brest\r\n/.test(seen()));
    expect(seen().indexOf('hide\r\n')).toBeLessThan(seen().indexOf('rest\r\n'));
  });

  /*
   * Where to rest before whether (todo 08). A room that makes monsters on a
   * five-minute clock is not a resting place while the room next door can be
   * looked into; asked the other way round, the rest is already queued by
   * the time `RestAway` refuses it.
   */
  it('in a lair with a quiet room next door, looks into it and does not sit down', async () => {
    const world = worldOf(
      [
        { m: 1, r: 1, n: 'Troll Den', x: { s: { m: 1, r: 2 } }, lair: '(Max 2): 7,', dl: 5 },
        { m: 1, r: 2, n: 'Quiet Ledge', x: { n: { m: 1, r: 1 } } }
      ],
      { v: 43 }
    );
    const { sink } = collect();
    manager = build(sink, { world, automation: automation({ health: resting(0.5) }) });
    // Stepping out is moving, which only a character the client takes somewhere does.
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const seen = wire(socket);
    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,1\r\nTroll Den\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 1);
    socket.write('[HP=20]:\r\n');

    await until(() => /\bl s\r\n/.test(seen()));
    expect(proposed()).not.toContain('rest');
    expect(seen()).not.toMatch(/\brest\r\n/);
  });
});

/*
 * A death is a teleport, and the realm chooses the destination.
 *
 * Everything that was on its way somewhere was planned from a room the
 * character is no longer in, several maps away — so carrying on with any of it
 * walks a one-life-lighter character back towards whatever killed it. Nothing
 * here is a setting: the loop is stopped, not unconfigured.
 */
describe('a death stops everything that was going somewhere', () => {
  /*
   * Without this the loop does not merely continue — it books the walk the
   * death ended as a *failed leg*, skips the stop it could not reach, and
   * plans the next one out of the temple, with nothing on screen saying a
   * death was what happened.
   */
  it('stops a running loop, and says the death was why', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The one exact statement of position this server makes, so a stop can be
    // held without realm data.
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character)
    ).toBeNull();
    expect(manager.loops.progress.status).toBe('running');

    socket.write('You have been killed!\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');
    expect(manager.loops.progress.reason).toBe(t('session.loop.stoppedDied'));
  });

  /*
   * A lap already stopped is left stopped, with its place: a stop keeps what it
   * stopped, and a death does not make that a lie. What it must not do is walk
   * — the character is in a temple nobody chose, and the only thing that walks
   * it out is somebody pressing play, which asks first because the temple is a
   * long way from the lap (`startMoving`).
   */
  it('leaves a lap that was already stopped stopped, and walks nothing', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    manager.loops.start({ name: 'lap', stops: [{ room: 'Home 1/2140' }] }, manager.character);
    manager.stopMoving();
    expect(manager.loops.progress).toMatchObject({ status: 'stopped', name: 'lap' });

    /*
     * The temple placing the character is the positive control: the death line
     * demonstrably went through the parser and the room after it landed, so
     * the lap standing untouched a moment later is a decision rather than a
     * test that got there first.
     */
    socket.write('You have been killed!\r\n');
    socket.write('Location: 1,2999\r\n[HP=10/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2999);
    expect(manager.loops.progress).toMatchObject({ status: 'stopped', name: 'lap' });
    expect(manager.walker.progress.status).not.toBe('walking');
  });

  /*
   * A `safe-haven` retreat is armed by the escape and spent when the fight ends
   * — and a death *is* the fight ending. Without this the first status line
   * after the temple plans a route to a haven chosen for a fight that is over,
   * which is the client walking a dead character's replacement out of the one
   * room it is safe in.
   */
  it('drops an armed safe-haven retreat, out loud', async () => {
    const { sink, notices } = collect();
    manager = build(sink, {
      world: haven(),
      automation: {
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
            cooldownMs: 3000,
            strategy: 'safe-haven',
            safeHavenRoom: 'Haven Hall 1/1'
          }
        }
      }
    });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const seen = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('Health: 100/100 [100%]\r\n');
    socket.write('Location:            1,3\r\nRat Lair\r\nObvious exits: south\r\n');
    await until(() => manager!.character.room.number === 3);
    socket.write('*Combat Engaged*\r\n');
    await until(() => manager!.character.inCombat);
    socket.write('[HP=10]:\r\n');
    // The step out goes, which is what arms the retreat: the assertion below is
    // about a retreat that genuinely existed to be dropped.
    await until(() => /\bs\r\n/.test(seen()));

    socket.write('You have been killed!\r\n');
    await until(() => notices.some(composes('session.safety.retreatDropped')));

    /*
     * And the room the realm moved the character into resolves without the
     * retreat waking up. Asserted after the refusal has been *observed*, so
     * this is the absence of a decision rather than the absence of a chance to
     * make one.
     */
    socket.write('Location:            1,2\r\nMiddle Road\r\nObvious exits: north, south\r\n');
    await until(() => manager!.character.room.number === 2);
    expect(notices.some(composes('session.safety.retreatPlannedRunning'))).toBe(false);
    expect(notices.some(composes('session.safety.retreatPlanned'))).toBe(false);
    // The one step out went; nothing followed it.
    expect(seen().replace(/s\r\n/, '')).not.toMatch(/\b[nsew]\r\n/);
  });
});

describe('a follower pacing the loop', () => {
  /** A manager whose remotes answer Soul and Yang the pacing pair. */
  function pacedManager(sink: SessionSink): SessionManager {
    return build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        remotes: {
          ...DEFAULT_CONFIG.automation.remotes,
          enabled: true,
          gangpath: false,
          autoJoin: false,
          gang: [],
          // Named rather than left to the shipped party list: this case is about
          // the pacing pair reaching the loop, not about who was granted it.
          party: [],
          players: {
            soul: {
              allow: ['wait', 'ok'],
              deny: [],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            },
            yang: {
              allow: ['wait', 'ok'],
              deny: [],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            }
          }
        }
      }
    });
  }

  /** Into the realm, placed, and running a one-stop loop held where it stands. */
  async function looping(socket: net.Socket): Promise<void> {
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // The one exact statement of position this server makes, so the loop can
    // hold a stop the character is already standing in without realm data.
    socket.write('Location: 1,2140\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2140);
    expect(
      manager!.loops.start({ name: 'pace', stops: [{ room: 'Home 1/2140' }] }, manager!.character)
    ).toBeNull();
    expect(manager!.loops.progress.status).toBe('running');
  }

  /*
   * `@wait` used to end the lap — the `@ok` callback read `if (ready)
   * return;` — so one fallen-behind follower ended it for good and the leader
   * stood at a stop until somebody noticed. It is a stop and a resume now,
   * and a stop keeps the lap's place; the resume waits for the last of several
   * waiting followers, because the loop walks away from whoever is behind.
   */
  it('stops on @wait and resumes when the last waiting follower says @ok', async () => {
    const { sink } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    socket.write('Soul telepaths: @wait\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');
    socket.write('Yang telepaths: @wait\r\n');

    // The first @ok is not enough: Yang is still catching up. The stop has
    // been observed, so the absence a moment later is a real decision.
    socket.write('Soul telepaths: @ok\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(manager.loops.progress.status).toBe('stopped');

    socket.write('Yang telepaths: @ok\r\n');
    await until(() => manager!.loops.progress.status === 'running');
  });

  /*
   * `@ok` may only resume what `@wait` stopped. A stop the player chose from
   * the Navigation card is theirs to end, and a follower's `@ok` walking a
   * hand-stopped loop away would be somebody else's typing moving this
   * character.
   */
  it('leaves a stop the player chose alone', async () => {
    const { sink, notices } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    // The player stops from the card (the IPC handler's own call)...
    manager.stopMoving();
    expect(manager.loops.progress.status).toBe('stopped');

    // ...and a follower's @ok is read, reported, and resumes nothing. The
    // follower-ready notice is the positive control: the line demonstrably
    // reached the remotes, and the stop still stood.
    const said = notices.length;
    socket.write('Soul telepaths: @ok\r\n');
    await until(() => notices.length > said);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.loops.progress.status).toBe('stopped');
  });

  /*
   * A weekly quest's hunt is a lap of the run's own: with the run stopped while
   * a member's `@wait` holds it, the member's `@ok` must not walk it on. The
   * control is the first case above, where the same `@ok` does.
   */
  it('leaves a lap its run ended during a wait where it is', async () => {
    const { sink, notices } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);
    socket.write('Soul telepaths: @wait\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');

    (manager.moves as Travel).endLap('the quest run ended');
    const said = notices.length;
    socket.write('Soul telepaths: @ok\r\n');
    await until(() => notices.length > said);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(manager.loops.progress.status).toBe('stopped');
  });

  /*
   * A death spends the claim, and it says so.
   *
   * Folding `pause` into `stop` made this the one path that still meant "ended
   * for good": `stopGoingAnywhere` skipped a lap that was not running, so
   * nothing published, so `pausedForFollowers` was never cleared — and a
   * follower's `@ok` then walked the character out of the temple past both
   * guards and past the wander check, which `startMoving` owns and
   * `LoopRunner.resume` does not.
   */
  it('spends the wait claim on a death, and restates why the lap is not moving', async () => {
    const { sink, notices } = collect();
    manager = pacedManager(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await looping(socket);

    socket.write('Soul telepaths: @wait\r\n');
    await until(() => manager!.loops.progress.status === 'stopped');

    socket.write('You have been killed!\r\n');
    socket.write('Location: 1,2999\r\n[HP=10/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.room.number === 2999);
    // The card's one sentence about the lap is about the death, not about a
    // follower who asked the party to wait ten minutes ago.
    expect(manager.loops.progress.reason).toBe(t('session.loop.stoppedDied'));

    const said = notices.length;
    socket.write('Soul telepaths: @ok\r\n');
    await until(() => notices.length > said);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(manager.loops.progress.status).toBe('stopped');
    expect(manager.walker.progress.status).not.toBe('walking');
  });
});

/*
 * The reaction to a player opening on this character — MegaMUD's NotifyGang,
 * from the evidence the client already reads: `<Name> moves to attack you!`
 * puts the attacker in `attackers` and starts the five-minute clock, and the
 * pvp block is what acts on the same moment. The roster is what makes Vaelor
 * a player rather than a monster's realm-data name.
 */
describe('a player opening on this character', () => {
  const pvpConfig = (over: Partial<(typeof DEFAULT_CONFIG)['automation']['safety']['pvp']> = {}) =>
    ({
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      onEnterRealm: [],
      rules: [],
      safety: {
        ...DEFAULT_CONFIG.automation.safety,
        pvp: { notifyGang: false, action: 'none' as const, ...over }
      }
    }) as AutomationConfig;

  async function attacked(socket: net.Socket): Promise<void> {
    socket.write('[HP=62]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
    // A room with a way out of it: the pvp reaction runs the same escape the
    // health floor does, and that escape sends a direction or nothing.
    socket.write('Town Square\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.exits.length > 0);
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('Vaelor moves to attack you!\r\n');
    await until(() => manager!.character.combat.attackers.length > 0);
  }

  it('tells the gang once per attacker, with the health riding along', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig({ notifyGang: true }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await until(() => Buffer.concat(received).toString('latin1').includes('bg attacked by Vaelor'));
    const wire = Buffer.concat(received).toString('latin1');
    expect(wire).toContain('[HP=62]');
    expect(notices.some(composes('session.safety.pvpAlerted'))).toBe(true);

    // A blow line per round is one broadcast per window, not one per line.
    socket.write('Vaelor moves to attack you!\r\n');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const sends = Buffer.concat(received)
      .toString('latin1')
      .match(/bg attacked by Vaelor/g);
    expect(sends?.length).toBe(1);
  });

  it('runs when told to, whatever the retreat threshold says', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig({ action: 'retreat' }) });
    underWay(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await until(() => Buffer.concat(received).toString('latin1').includes('w\r\n'));
    expect(notices.some(composes(RUNNING, { direction: 'w' }))).toBe(true);
  });

  /* The user, 2026-10-03: no run of any sort while nothing takes the character anywhere. */
  it('stays put when a player opens on a character going nowhere, and says so', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig({ action: 'retreat' }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await until(() => notices.some(composes('session.safety.escapeStaying')));
    expect(Buffer.concat(received).toString('latin1')).not.toMatch(/\bw\r\n/);
  });

  /*
   * A player finishing a kill goes on hitting a character on the ground, and
   * the blow reaches this ahead of the session's gate (todo 760): the step
   * would be refused (`MoveCommand`). The gang alert still goes, answered
   * there and the way help is called, and it is the proof the blow was read.
   */
  it('calls the gang but does not run from the ground', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: pvpConfig({ notifyGang: true, action: 'retreat' }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const seen = (): string => Buffer.concat(received).toString('latin1');

    socket.write('[HP=62]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Town Square\r\nObvious exits: west\r\n');
    await until(() => manager!.character.room.exits.length > 0);
    socket.write('Vaelor just entered the Realm.\r\n');
    await until(() => manager!.character.online.some((who) => who.name === 'Vaelor'));
    socket.write('You drop to the ground!\r\n[HP=-3]:\r\n');
    await until(() => manager!.character.mortallyWounded && manager!.character.vitals.hp === -3);

    socket.write('Vaelor moves to attack you!\r\n[HP=-4]:\r\n');
    await until(() => seen().includes('bg attacked by Vaelor'));
    await until(() => manager!.character.vitals.hp === -4);
    expect(seen()).not.toMatch(/\bw\r\n/);
  });

  /* Todo 20261103-0930-01: a player the who list has never named is not a monster. */
  it('tells the gang about an attacker no listing names, and records why', async () => {
    const { sink, notices, traces } = collect();
    manager = build(sink, { automation: pvpConfig({ notifyGang: true }) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    socket.write('[HP=62]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Zed slashes you for 9 damage!\r\n');
    await until(() => Buffer.concat(received).toString('latin1').includes('bg attacked by Zed'));
    expect(manager.character.online).toEqual([]);
    expect(notices.some(composes('session.safety.pvpUnlisted'))).toBe(true);
    const timer = () =>
      traces.flatMap((trace) => trace.safety).find((d) => d.action === 'pvp timer');
    await until(() => timer() !== undefined);
    expect(timer()).toMatchObject({
      acted: true,
      because: t('session.safety.whyPvpUnlisted', { attacker: 'Zed' })
    });
  });

  it('does nothing at all while both halves are off', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: pvpConfig() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    await attacked(socket);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const wire = Buffer.concat(received).toString('latin1');
    expect(wire).not.toContain('bg ');
    expect(wire).not.toMatch(/\bw\r\n/);
    expect(notices.some(composes(['session.safety.pvpAlerted', ...RUNNING]))).toBe(false);
  });
});

/**
 * The clock behind the modules that decide on a number and own none of their
 * own.
 *
 * Everything automated here hangs off a state change, and a state change needs
 * a status line — which a standing, idle character gets only when the server's
 * own regeneration moves a vital, once every thirty seconds. So a decision that
 * became right while the wire said nothing was not taken until the wire spoke,
 * or until the player pressed Enter. Measured 2026-09-02
 * (`logs/2026-09-02_09-08-19_festus.mudcap.jsonl`): a heal came off its
 * six-second cooldown at 97.6s and went out at 120.5s, on the player's own
 * keystroke — twenty-three seconds of *should have cast, did not*.
 *
 * A settings change is the same shape and the fastest way to state it: the
 * threshold that arrives is new, the character it applies to has not moved, and
 * nothing is coming from the server to notice it on.
 */
describe('re-deciding with nothing new from the wire', () => {
  const health = (restBelow: number): AutomationConfig => ({
    ...quiet,
    health: { ...DEFAULT_CONFIG.automation.health, restBelow }
  });

  /** In the realm, hurt, with the rest threshold off and a reader for the wire. */
  async function hurtAndStanding(): Promise<{ wire: () => string }> {
    const { sink } = collect();
    manager = build(sink, { automation: health(0) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Health: 80/80 [100%]\r\n');
    await until(() => manager!.character.vitals.hpMax === 80);
    socket.write('[HP=30]:' + PROMPT_REPAINT);
    // The trigger really was read: the figure and its maximum both reached the
    // tracker, so what follows is a decision rather than a line nobody saw.
    await until(
      () => manager!.character.vitals.hp === 30 && manager!.character.vitals.hpMax === 80
    );
    return { wire: () => Buffer.concat(chunks).toString('latin1') };
  }

  it('acts on a threshold that arrives while the server is silent', async () => {
    const { wire } = await hurtAndStanding();
    expect(wire()).not.toContain('rest\r\n');
    // No further server output from here: the only thing that changed is the
    // setting, and the tick is the only thing that can notice it.
    manager!.configure(health(0.5), DEFAULT_CONFIG.connection.login);
    await until(() => wire().includes('rest\r\n'));
  });

  /*
   * And not before the character is in the realm, where there is nothing to
   * decide about.
   *
   * The positive control is the phase reaching `authenticating`: `unknown` is
   * what a freshly connected session already is, so waiting for "not in-game"
   * would have passed just as well on a menu prompt the client never framed —
   * and the assertion below is an absence, which is exactly the shape that
   * needs the trigger to have been *observed*.
   *
   * Nothing feeds it a health figure first, deliberately: walking out to a menu
   * is a character *leaving*, so `noteRealmPhase` clears the vitals on the way
   * past and there is no number left for a threshold to act on either way. What
   * this states is that the tick does not run at a menu at all.
   */
  it('decides nothing at a login menu', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: health(0.5) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('Please select a character: ');
    await until(() => manager!.character.phase === 'authenticating');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(Buffer.concat(chunks).toString('latin1')).not.toContain('rest\r\n');
  });

  /*
   * One clock for the life of the session, whatever the host does.
   *
   * `useRealm` is called from the constructor *and* again on every dial, so a
   * timer armed there left one live interval per connection with only the last
   * handle kept — and `dispose` then cleared one of them. An unref'd timer
   * still fires, into a queue whose own `enqueue` re-arms its timer, so a
   * closed tab went on deciding once a second and held its whole object graph
   * open.
   */
  it('arms one clock however many realms it is handed, and drops it on dispose', () => {
    vi.useFakeTimers();
    try {
      const { sink } = collect();
      const session = build(sink);
      const armed = vi.getTimerCount();
      expect(armed).toBeGreaterThan(0);
      session.useRealm(NO_REALM_PLAYERS);
      session.useRealm(NO_REALM_PLAYERS);
      expect(vi.getTimerCount()).toBe(armed);
      session.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

/*
 * Auto-combat off is off (the user, 2026-10-02): hit round after round with
 * the switch off, nothing is swung and the switch is never turned on. The
 * switch is the session's (todo 20261102-1830-01), and a dial turns it back on.
 */
describe('auto-combat off while being hit', () => {
  const config = (): AutomationConfig => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: [],
    rules: []
  });

  it('never turns it on and never hits back', async () => {
    const collected = collect();
    const flips: string[] = [];
    const sink: SessionSink = {
      ...collected.sink,
      switchAutomationNow: (name, on) => {
        flips.push(`${name}:${String(on)}`);
        return true;
      }
    };
    manager = build(sink, { automation: config() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    manager.switches.set('combat', false);
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write(
      'Guild Street\r\nAlso here: slime beast.\r\nObvious exits: north, south\r\n[HP=56/MA=12]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.room.occupants.length === 1);
    for (const hp of [53, 50, 47]) {
      socket.write(
        `The slime beast slashes you for 3 damage!\r\n[HP=${hp}/MA=12]:` + PROMPT_REPAINT
      );
      // Positive control: each blow is read before the absence is asserted.
      await settled(hp);
    }
    expect(flips).toEqual([]);
    expect(manager.switches.on('combat')).toBe(false);
    expect(wire()).not.toContain('slime beast');
  });

  /* Todo 20261102-1830-01: a switch turned off for now is back on at the next dial. */
  it('is turned back on at a reconnect, and says so', async () => {
    const collected = collect();
    manager = build(collected.sink, { automation: config() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    await client();
    manager.switches.set('combat', false);
    // Positive control: off, and nothing has said it is back on.
    expect(manager.switches.on('combat')).toBe(false);
    expect(collected.notices).not.toContain(t('automation.combat.onAtDial'));
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    expect(manager.switches.on('combat')).toBe(true);
    expect(collected.notices.filter((n) => n === t('automation.combat.onAtDial'))).toHaveLength(1);
    // The trace carries it to the toolbar.
    expect(manager.automation.held).toEqual({ combat: true });
  });
});

/*
 * Todo 22 (2026-10-03_17-51-16_festus.mudcap.jsonl t=874079): Festus stepped
 * `se` at 319/319 into Overgrown Forest Trail as an angry blood skeleton walked
 * in. `Also here:` came while the step was unanswered and was refused; the
 * `Obvious exits:` line in the same read answered the step. The fight was then
 * turned down on the odds, and the skeleton swung first 1,490 ms later. Now the
 * exits line opens it, with no wait for a later line.
 */
describe('a monster in the room a step arrives in', () => {
  const trail = (): WorldGraph =>
    worldOf(
      [
        { m: 17, r: 54, n: 'Dirt Path', x: { se: { m: 17, r: 55 } } },
        { m: 17, r: 55, n: 'Overgrown Forest Trail', x: { e: { m: 17, r: 56 } } },
        { m: 17, r: 56, n: 'Thick Brush', x: {} }
      ],
      {
        v: 32,
        mobs: [
          {
            n: 'angry blood skeleton',
            hp: 300,
            i: [1212],
            d: 'h',
            ac: 40,
            xp: 900,
            pf: [{ a: [[1, 1, 200, 40, 110, 250, 0]], c: [] }]
          }
        ]
      }
    );

  it('is attacked on the exits line that answers the step', async () => {
    const { sink } = collect();
    manager = build(sink, {
      world: trail(),
      automation: {
        ...quiet,
        combat: {
          ...DEFAULT_CONFIG.automation.combat,
          engage: 'hostile',
          attack: 'aa'
        }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const sent = wire(socket);
    socket.write('Health: 319/319 [100%]\r\n[HP=319/319]:' + PROMPT_REPAINT);
    socket.write('Location:            17,54\r\nDirt Path\r\nObvious exits: southeast\r\n');
    await until(() => manager!.character.room.number === 54);

    manager.send('se\r');
    await until(() => /\bse\r\n/.test(sent()));
    // One read, as the capture has it: no prompt behind the exits line.
    socket.write(
      'Overgrown Forest Trail\r\nAlso here: angry blood skeleton.\r\nObvious exits: east\r\n'
    );
    await until(() => /aa angry blood skeleton\r\n/.test(sent()));
    expect(manager.character.vitals.hp).toBe(319);
    expect(manager.character.combat.blows).toBe(0);
  });
});
