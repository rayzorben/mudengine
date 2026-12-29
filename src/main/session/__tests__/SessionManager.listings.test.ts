import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SessionManager, type SessionDeps } from '../SessionManager';
import { MarkBook } from '../MarkBook';
import { Marks } from '../Marks';
import type { TimedChunk } from '../../../shared/stamps';
import type { SessionSink } from '../SessionSink';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { worldOf } from '../../world/__tests__/realmFile';
import { t } from '../../app/i18n';
import { composes } from '../../app/copyMatch';
import { escapeRegExp } from '../../../shared/regex';
import { PlayerBook } from '../../world/PlayerBook';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { stripAnsi } from '../../net/LineTokenizer';
import { ABANDON_MS } from '../TerminalFeed';
import type { CharacterState } from '../../../shared/character';
import { NO_REALM_PLAYERS, type PlayerRegistry } from '../../../shared/players';
import { isCash, type Find, type RealmFinds, type Sighting } from '../../../shared/finds';
import type { RealmShops, Shelf } from '../../../shared/shops';
import type { RewriteDesign } from '../../../shared/rewrites';
import type { RewritesUiConfig } from '../../../shared/config';
import type { ExtensionSessionHost } from '../../extensions/api';
import { NO_RECORD } from '../../../shared/belongings';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import type { SharedSheet } from '../../../shared/peers';
import { afflicted, sharedSheet } from '../../../shared/__tests__/sharedSheets';
import { stashKey, withHidden } from '../../../shared/stash';
import {
  build,
  client,
  collect,
  port,
  quiet,
  until,
  useSessionServer,
  wire
} from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;

describe('the roster catch-up', () => {
  /*
   * Three tests, and they are here for the *wiring* — that a line on the wire
   * reaches `Routines`, and that the `who` it decides on reaches the socket.
   *
   * What the routine decides is settled in `Routines.test.ts`, on fake timers:
   * asks on the arrival itself, coalesces a whole room of arrivals into one
   * `who`, holds off for a minute afterwards, asks nothing when nobody
   * unlisted has arrived, forgets on a new connection. Those ran here too,
   * through a real socket and a real clock, at two and a half seconds each for
   * an assertion the unit test makes in under a millisecond. The one that only
   * restated the unit test — asking nothing when nobody has arrived — is gone;
   * these three each prove a hookup no unit test can see.
   */
  const catchingUp = () => ({
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    /*
     * A quarter-second quiet period. Shorter than any options file may hold —
     * `normalizeConfig` clamps this to 5 — because what is under test is the
     * hookup either side of the tick, not the length of the wait, and the real
     * value would make each of these cost six seconds.
     */
    idle: { enabled: true, afterSeconds: 0.25, command: 'l' },
    onEnterRealm: [],
    onPartyChange: '',
    rules: []
  });

  /**
   * Everything the client has committed to the wire, polled rather than read
   * after one fixed sleep.
   *
   * `who` is not the first thing this tick sends -- the keep-alive goes out
   * first, and `who` follows once `CommandQueue`'s own `minGapMs` pacing gap
   * has passed. A tick's *own* firing time drifts against real timers besides,
   * so a wait sized for the nominal schedule can end a few hundred
   * milliseconds before the pacing gap actually clears it -- which is a test
   * being impatient, not the feature being slow. Polling for the pattern (or
   * giving up at the deadline) is what `until()` already does for a notice;
   * this is the same idea against the raw bytes, because nothing here emits
   * one.
   */
  const untilSent = async (
    socket: net.Socket,
    pattern: RegExp,
    timeoutMs = 4000
  ): Promise<string> => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const text = Buffer.concat(chunks).toString('latin1');
      if (pattern.test(text) || Date.now() > deadline) return text;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  /** In the realm, which is what arms the idle clock, and quiet since. */
  const inTheRealm = async (socket: net.Socket): Promise<void> => {
    socket.write('[HP=10]:\r\n');
    await until(() => manager!.character.phase === 'in-game');
  };

  it('queues `who` for the next idle tick once somebody unlisted is noticed', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: catchingUp() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await inTheRealm(socket);

    const seen = untilSent(socket, /\bwho\b/);
    socket.write('Vaelor just entered the Realm.\r\n');
    expect(await seen).toMatch(/\bwho\b/);
  });

  it('does the same for somebody unlisted walking into the room', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: catchingUp() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await inTheRealm(socket);

    const seen = untilSent(socket, /\bwho\b/);
    socket.write('Vaelor walks into the room from the north.\r\n');
    expect(await seen).toMatch(/\bwho\b/);
  });

  it('does not ask a second time inside the debounce window', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: catchingUp() });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    await inTheRealm(socket);

    /*
     * One collector for the whole exchange, unlike the two tests above:
     * `untilSent` attaches its own listener and sees only what arrives after
     * it, so counting across two waits needs a single running record.
     */
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');
    const settle = async (pattern: RegExp, timeoutMs = 4000): Promise<string> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (pattern.test(wire()) || Date.now() > deadline) return wire();
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    socket.write('Vaelor just entered the Realm.\r\n');
    expect(await settle(/\bwho\b/)).toMatch(/\bwho\b/);

    /*
     * The listing that answers it. A batch completes on the status line that
     * follows it, same as a real `who` reply, so the row alone would never
     * close the batch and `onWhoListing` would never fire.
     */
    socket.write('             Current Adventurers\r\n');
    socket.write('             ===================\r\n');
    socket.write('             Vaelor                -  Apprentice\r\n');
    socket.write('[HP=10]:\r\n');
    await until(() => manager!.character.online.some((entry) => entry.name === 'Vaelor'));

    // A second arrival, seconds later. Real news, and still not worth a second
    // command: the debounce is a minute and the listing just stamped it.
    socket.write('Soul just entered the Realm.\r\n');

    /*
     * Two keep-alives, which is the proof the idle tick fired at all — the
     * catch-up drains on that tick too, so a run where no tick happened would
     * satisfy "no second `who`" without testing anything.
     */
    const seen = await settle(/(^|\n)l\r\n[\s\S]*\nl\r\n/);
    expect(seen).toMatch(/l\r\n/);
    expect(seen.match(/\bwho\b/g) ?? []).toHaveLength(1);
  });
});

/*
 * The client's own status line in the prompt's place (`ui.statline`): read
 * off the prompt as it arrives, drawn over exactly the prompt's bytes, and
 * refused out loud when it would not fit the row.
 */
describe('the status line the player designed', () => {
  const design: RewriteDesign = {
    name: 'Mine',
    entity: 'statline',
    enabled: true,
    template: 'HP {hp}/{hpMax}{state}'
  };
  const rewrites = (statline: RewriteDesign): RewritesUiConfig => ({
    bands: { hp: [], mana: [] },
    designs: [statline]
  });
  const PROMPT = '\x1b[1;32m[HP=100/150,MA=50/50 (Resting) ]:\x1b[0m';

  it('draws it over the prompt the moment the prompt arrives', async () => {
    const painted: string[] = [];
    const { sink } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    manager.configure(DEFAULT_CONFIG.automation, DEFAULT_CONFIG.connection.login, rewrites(design));
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(PROMPT);
    await until(() => manager!.character.vitals.hp === 100);
    const shown = painted.join('');
    expect(shown).toContain('HP 100/150 (Resting)');
    expect(shown).not.toContain('[HP=100/150');
  });

  /* Ray's phone, 2026-12-06: the Watch page's Terminal painted the realm's prompt. */
  it('hands the line stream the drawn line too, for the phone', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    manager.configure(DEFAULT_CONFIG.automation, DEFAULT_CONFIG.connection.login, rewrites(design));
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('You feel protected!\r\n' + PROMPT + 'se\r\n');
    await until(() => lines.some((line) => line.plain.startsWith('[HP=100/150')));
    const prompt = lines.find((line) => line.plain.startsWith('[HP=100/150'));
    expect(stripAnsi(prompt?.drawn ?? '')).toBe('HP 100/150 (Resting)se\r\n');
    expect(prompt?.text).toContain('[HP=100/150');
    expect(lines.find((line) => line.plain === 'You feel protected!')?.drawn).toBeUndefined();
  });

  it("refuses one wider than the row, once, and draws the realm's own", async () => {
    const painted: string[] = [];
    const { sink, notices } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    manager.configure(
      DEFAULT_CONFIG.automation,
      DEFAULT_CONFIG.connection.login,
      rewrites({ ...design, template: `${'x'.repeat(80)}{hp}` })
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(PROMPT);
    /*
     * Waited on the **paint**, not on the vitals.
     *
     * The two arrive by different paths and the paint is the later one: a
     * prompt still arriving is held (`PARTIAL_DELAY_MS`) while the tracker has
     * already read the figures off it, so `hp === 100` says nothing about
     * whether the row has been written yet. Under a loaded suite this failed
     * about one run in three, on the assertion below rather than on the one it
     * was really about.
     */
    await until(() => painted.join('').includes('[HP=100/150'));
    /*
     * Matched on the sentence, not on the bare figure.
     *
     * 83 is the width the design comes to — and it is also two digits that
     * turn up inside the ephemeral port the kernel handed this test's server,
     * which `connecting` and `connected` both print. A filter on `'83'` alone
     * counted those two notices as refusals on roughly one run in four, and
     * which run failed was decided by the port allocator rather than by
     * anything the client did.
     */
    expect(notices.filter(composes('session.statline.tooWide', { cells: 83 }))).toHaveLength(1);
  });
});

/*
 * Todo 73: a listing's folded rows stay `unknown` until the batch closes, so
 * the sink is told they belong to a listing and the unread tally skips them.
 * The fold is CharacterTracker.*.test.ts's, from captures/065:193.
 */
describe('a listing reaching the sink', () => {
  it("marks a pack row the server folded as the listing's, not a line nothing read", async () => {
    const seen: Array<{ type: string; text: string; collecting: boolean }> = [];
    const { sink } = collect();
    manager = build({
      ...sink,
      block: (block, collecting) => seen.push({ type: block.type, text: block.text, collecting })
    });
    manager.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=709]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 709);
    socket.write(
      'You are carrying 12 platinum pieces, sunstone wristband (Wrist),\r\n' +
        'rope and grapple, magma amulet, vorpal sword, severed head of Irikani\r\n' +
        'Wealth: 120000 copper farthings\r\n' +
        'Encumbrance: 3304/4800 - Heavy [68%]\r\n' +
        '[HP=708]:'
    );
    // The closing prompt is the positive control: the batch has been sent.
    await until(() => manager!.character.vitals.hp === 708);
    const row = seen.find((block) => block.text.startsWith('rope and grapple'));
    expect(row).toMatchObject({ type: 'unknown', collecting: true });
    expect(seen.some((block) => block.type === 'unknown' && !block.collecting)).toBe(false);
  });
});

/*
 * A listing the client draws itself (`ui.rewrites`): the pack's lines are
 * withheld and the table drawn at the prompt that ends them, with the equip
 * gate's glyph beside each row.
 */
describe('a listing the player has the client draw', () => {
  /**
   * The pack drawn by the client, with automation off: its own `rm` on
   * arrival opens a quiet window this host never answers, and a listing
   * inside one is withheld as that answer.
   */
  const drawPack = (session: SessionManager): void =>
    session.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      {
        ...DEFAULT_CONFIG.ui.rewrites,
        designs: DEFAULT_CONFIG.ui.rewrites.designs.map((design) =>
          design.entity === 'inventory' ? { ...design, enabled: true } : design
        )
      }
    );

  it('draws the pack as a table in place of the listing, at the prompt', async () => {
    const painted: TimedChunk[] = [];
    const { sink } = collect();
    const book = new MarkBook({ lines: 100 });
    manager = build({ ...sink, data: (chunk) => painted.push(chunk) }, { marks: book });
    drawPack(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=148/MA=5]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 148);
    socket.write(
      'i\r\n' +
        'You are carrying rope and grapple, 6 torch.\r\n' +
        'You have the following keys: bone key.\r\n' +
        'Wealth: 47000 copper farthings\r\n' +
        'Encumbrance: 1744/4128 - Medium [42%]\r\n' +
        '[HP=148/MA=5]:'
    );
    await until(() => manager!.character.inventory.keys.length === 1);
    await until(() => painted.some((chunk) => chunk.text.includes('Keys:')));
    const shown = painted.map((chunk) => chunk.text).join('');
    const plain = shown.replace(/\x1b\[[0-9;]*m/g, '');
    expect(plain).not.toContain('You are carrying');
    expect(plain).toContain('Keys: bone key');
    expect(plain).toContain(`4 ${t('rewrites.coins.platinum')}, 70 ${t('rewrites.coins.gold')}`);
    expect(plain).toContain('6 torch');
    // The header names the columns; the rows line up under them.
    expect(plain).toMatch(
      new RegExp(
        `${escapeRegExp(t('rewrites.labels.item'))}\\s+${escapeRegExp(t('rewrites.labels.weight'))}`
      )
    );
    expect(plain.indexOf('Keys:')).toBeGreaterThan(plain.indexOf('6 torch'));
    expect(plain.lastIndexOf('[HP=148/MA=5]:')).toBeGreaterThan(plain.indexOf('Keys:'));
    // Every carried thing carries the pack card's control, sent as the realm's verb.
    const marks = book.painted(
      painted.flatMap((chunk) => chunk.lines ?? []).map((line) => line.id)
    );
    const actions = marks.flatMap((entry) => entry.mark?.inline ?? []).filter((g) => g.commands);
    expect(actions.map((g) => g.commands?.[0])).toEqual(['wear rope and grapple', 'wear torch']);
  });

  /* Soul's wire, themajorbbs 2026-11-27: the header's first words came 9ms ahead of the rest. */
  it('draws the pack when the header comes in a packet of its own', async () => {
    const painted: TimedChunk[] = [];
    const { sink } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk) });
    drawPack(manager);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=310/310,MA=64/64]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 310);
    socket.write('\x1b[0;37;40m\x1b[79D\x1b[KYou are carrying 55 platinum pieces,');
    // The first packet is read on its own before the second is sent.
    await new Promise((resolve) => setTimeout(resolve, 30));
    socket.write(
      ' 47 gold crowns, rope and\r\ngrapple, 6 brass lamp\r\n' +
        '\x1b[79D\x1b[K\x1b[0;37;40mYou have no keys.\r\n' +
        '\x1b[0;32mWealth: \x1b[36m554700 copper farthings\r\n' +
        '\x1b[0;32mEncumbrance: \x1b[36m5562/8412 - \x1b[33mMedium [66%]\x1b[0m\r\n' +
        '\x1b[79D\x1b[K\x1b[0;36m[HP=310/310,MA=64/64]:'
    );
    await until(() => painted.some((chunk) => chunk.text.includes('Keys:')));
    const plain = painted
      .map((chunk) => chunk.text)
      .join('')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    expect(plain).not.toContain('You are carrying');
    expect(plain).toContain('6 brass lamp');
  });

  /* Festus's wire, 2026-11-03: the folded `southwest` was painted alone, uncoloured. */
  it('draws an exit list the server wrapped as one line, every exit in it', async () => {
    const painted: TimedChunk[] = [];
    const { sink } = collect();
    // Placed, or the design draws nothing: a room the client has not placed is printed as sent.
    const ways = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    const world = worldOf([
      {
        m: 1,
        r: 1,
        n: 'Blackwood Forest, Webbed Lair',
        x: Object.fromEntries(ways.map((way, at) => [way, { m: 1, r: at + 2 }]))
      },
      ...ways.map((_, at) => ({ m: 1, r: at + 2, n: 'Blackwood Forest', x: {} }))
    ]);
    manager = build({ ...sink, data: (chunk) => painted.push(chunk) }, { world });
    manager.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      {
        ...DEFAULT_CONFIG.ui.rewrites,
        designs: DEFAULT_CONFIG.ui.rewrites.designs.map((design) =>
          design.entity === 'room' ? { ...design, enabled: true } : design
        )
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(
      'Blackwood Forest, Webbed Lair\r\n' +
        '\x1b[0;32mObvious exits: north, south, east, west, northeast, northwest, southeast,\r\n' +
        'southwest\r\n' +
        '[HP=633/633,MA=141/155]:' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.room.number === 1);
    expect(manager.character.room.exits).toHaveLength(8);
    await until(() => painted.some((chunk) => chunk.text.includes('[HP=633')));
    const plain = painted
      .map((chunk) => chunk.text)
      .join('')
      .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    expect(plain).toContain(
      'Obvious exits: north, south, east, west, northeast, northwest, southeast, southwest\r\n'
    );
    expect(plain).not.toContain('\r\nsouthwest\r\n');
  });
});

/*
 * `Marks` reads a name line's arrivals off the first state it is handed once
 * the line's `Obvious exits:` is marked, so that state must already be the
 * room block applied: the exits line is marked and then acted on in the same
 * pass, with no other line's state between (todo 20261029-1347-01).
 */
describe('the console marks around a step', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('see the step applied in the first state after the exits line is marked', async () => {
    const order: string[] = [];
    const markFor = Marks.prototype.markFor;
    vi.spyOn(Marks.prototype, 'markFor').mockImplementation(function (this: Marks, block) {
      order.push(`mark ${block.type}`);
      return markFor.call(this, block);
    });
    const onCharacter = Marks.prototype.onCharacter;
    vi.spyOn(Marks.prototype, 'onCharacter').mockImplementation(function (this: Marks, state) {
      order.push(`state ${state.room.name} ${state.room.arrival}`);
      onCharacter.call(this, state);
    });
    const { sink } = collect();
    manager = build(sink, { marks: new MarkBook({ lines: 100 }) });
    manager.configure(
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      DEFAULT_CONFIG.ui.rewrites
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    socket.write('Sewer Tunnel\r\nObvious exits: north\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    manager.send('n\r');
    await until(() => Buffer.concat(received).toString('latin1').includes('n\r\n'));
    order.length = 0;
    socket.write('Sewer Tunnel\r\nObvious exits: south\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    // The positive control: the step reached the character.
    await until(() => manager!.character.room.arrival === 1);
    const exits = order.indexOf('mark room-exits');
    expect(exits).toBeGreaterThan(-1);
    expect(order.slice(exits + 1).find((entry) => entry.startsWith('state'))).toBe(
      'state Sewer Tunnel 1'
    );
  });
});

describe('a quiet command asked from a card', () => {
  /*
   * The smoke run's sequence, at the process boundary the harness reads: the
   * entry probes go out and only `rm` is answered; the player pastes half a
   * line and then types a `look` the host never answers; seconds pass; the
   * Room card asks `rm`. The answer must reach the line record — that is the
   * positive control — and never the console. Written while the harness's
   * version of this check was failing on a clean tree and this replica was
   * not, so that whichever half moves next is caught by name.
   */
  it('reaches the record and never the console, even behind an unanswered look', async () => {
    const painted: string[] = [];
    const { sink, lines } = collect();
    manager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => {
      received.push(chunk);
      // The one command this host answers, the way the realm answers it.
      if (/(^|\n)rm\r?\n/.test(chunk.toString('latin1'))) {
        socket.write(
          Buffer.from(
            'rm\r\nLocation: 1,2140\r\n\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m' + PROMPT_REPAINT,
            'latin1'
          )
        );
      }
    });
    socket.write(
      '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
        '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0m\r\n' +
        '\x1b[1;32m[HP=100/MA=50]:\x1b[0m' +
        PROMPT_REPAINT
    );
    await until(() => manager!.character.phase === 'in-game');
    const sentRm = (): number =>
      (
        Buffer.concat(received)
          .toString('latin1')
          .match(/rm\r\n/g) ?? []
      ).length;
    await until(() => sentRm() === 1);
    // Acknowledge the other probes, then end on an unterminated prompt and GA.
    socket.write(
      ('\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n'.repeat(5) +
        '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ') as string
    );
    socket.write(Buffer.from([0xff, 0xf9]));
    await until(() => lines.some((line) => line.plain === 'Location: 1,2140'));
    expect(painted.join('')).not.toContain('Location: 1,2140');

    manager.send('smoke-paste-123');
    manager.send('look\r');
    await until(() => Buffer.concat(received).toString('latin1').includes('look\r\n'));
    // Longer than the feed writes an unacknowledged command off after.
    await new Promise((resolve) => setTimeout(resolve, ABANDON_MS + 200));

    expect(manager.ask('rm')).toBe(true);
    // Behind the probes the host never answers, each written off at `ackTimeoutMs`: a
    // prompt counts only for what went before its read (`QueueEvents.afterRead`).
    await until(() => sentRm() === 2, 12000);
    await until(() => lines.filter((line) => line.plain === 'Location: 1,2140').length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));

    const fed = painted.join('');
    expect(fed).not.toContain('Location: 1,2140');
    expect(fed).not.toMatch(/(?:\n|\[K)rm\r\n/);
    expect(fed).toContain('Obvious exits: ');
  }, 25000);
});

/*
 * The queue's credit is the prompt (todo 07). The `session` domain also holds
 * `command-echo` — the server repeating a command it has *not* finished with —
 * and crediting the whole domain made every command pay for the next one:
 * fifteen went out between two prompts and GreaterMUD answered *Why don't you
 * slow down for a few seconds?*, which `GMUDInGameState.Process` sends at
 * exactly fifteen queued.
 */
describe('what counts as the server being ready for the next command', () => {
  it('spends one credit per prompt, and an echo of our own command is not one', async () => {
    const { sink, lines } = collect();
    manager = build(sink);
    /*
     * Automation on — `ask` is refused without it — but with nothing asked on
     * the way in, so the entry batch is not competing for the window with what
     * this case sends. A window of one makes every credit visible, and a long
     * acknowledgement timeout keeps the stall reclaim out of the measurement:
     * what is being asserted is which *line* releases a command.
     */
    manager.configure(
      {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        onEnterRealm: [],
        pacing: { window: 1, minGapMs: 10, ackTimeoutMs: 30_000 }
      },
      DEFAULT_CONFIG.connection.login
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.write('[HP=98/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.vitals.hp === 98);

    const typed = (): string[] =>
      Buffer.concat(chunks)
        .toString('latin1')
        .split('\r\n')
        .filter((line) => line.length > 0);
    /*
     * Three more asked for behind whatever the realm-entry routines want. Which
     * of them goes first is those modules' business and not this case's: what
     * is asserted is that the wire holds **one** until the server answers.
     */
    for (const command of ['rm', 'exp', 'gb']) expect(manager.ask(command)).toBe(true);
    await until(() => typed().length === 1);
    const first = typed()[0]!;

    /*
     * The server echoing what it was given, on its own line. This is the line
     * that used to hand the credit straight back — with it counted, every
     * command paid for the next and fifteen went out between two prompts.
     *
     * A positive control on the negative: the echo really was read (it reaches
     * the classifier, which types it `command-echo`), and the queue still did
     * not send. Without the control, a framing regression that swallowed the
     * line would pass this as though the rule worked.
     */
    socket.write(`${first}\r\n`);
    await until(() => lines.some((line) => line.plain.trim() === first));
    expect(typed()).toEqual([first]);

    // A prompt is the credit, and it releases exactly one.
    socket.write('[HP=98/MA=50]:' + PROMPT_REPAINT);
    await until(() => typed().length === 2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(typed()).toHaveLength(2);
  }, 15000);
});

describe('asking another player from the palette', () => {
  it('telepaths the question at them, once in the realm, and refuses at a menu', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));

    // Not in the realm yet: a telepath typed at a menu is a menu answer.
    expect(manager.askRemote('Soul', 'health')).toBe(false);

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    expect(manager.askRemote('Soul', 'health')).toBe(true);
    await until(() => Buffer.concat(received).toString('latin1').includes('/Soul @health\r\n'));
  });

  /* The arbiter's answer, not the session's: a repeat of a question still
     waiting is coalesced into it, and the palette is told nothing went out. */
  it('reports a repeat of a question still waiting as not sent', async () => {
    const { sink } = collect();
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // Hold the queue the way a half-typed line does, so the first ask waits.
    manager.send('l');
    expect(manager.askRemote('Soul', 'health')).toBe(true);
    expect(manager.askRemote('Soul', 'health')).toBe(false);
  });
});

/* `party.askHealth` asks the player a party join names. */
describe('asking the party for its numbers', () => {
  it('asks a member who just joined and not one who just left', async () => {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const wire = (): string => Buffer.concat(received).toString('latin1');
    const askedSoul = (): number => wire().split('/Soul @health\r\n').length - 1;

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => askedSoul() === 1);

    socket.write('Soul is no longer following you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.length === 0);
    // The positive control: a question queued after the leave reaches the wire.
    expect(manager.askRemote('Yang', 'health')).toBe(true);
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => wire().includes('/Yang @health\r\n'));
    expect(askedSoul()).toBe(1);
  });
});

/*
 * Todo 20261031-1156-01: a member's shared sheet reaches the cures the
 * session runs, through the `peerSheets` port, on a realm that prints no `P`.
 */
describe('a shared sheet on the party', () => {
  it('cures the member its own client says is poisoned, once the sheet says so', async () => {
    let sheets: SharedSheet[] = [];
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        spells: {
          ...DEFAULT_CONFIG.automation.spells,
          minMana: 0,
          healParty: true,
          cures: { ...DEFAULT_CONFIG.automation.spells.cures, poison: 'cure poison' }
        }
      },
      peerSheets: () => sheets
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const wire = (): string => Buffer.concat(received).toString('latin1');

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('Soul started to follow you.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.party.members.some((m) => m.name === 'Soul'));
    sheets = [sharedSheet('Soul', { afflictions: afflicted('poisoned') })];
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => wire().includes('cure poison Soul\r\n'));
  });
});

/*
 * Walking out to the character menu is a character *leaving*, and what comes
 * back through that menu may be somebody else — a reroll, or another
 * character on the same account. Found the expensive way (2026-08-31): a
 * character was rerolled and renamed, walked back in, and every card went on
 * naming the one before it, because nothing was forgotten and the realm-entry
 * probe had already fired for the connection and would not fire again.
 */
describe('leaving the realm for the menu', () => {
  const probing: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    onEnterRealm: ['st'],
    rules: []
  };

  async function inAndOut(): Promise<{ socket: net.Socket; wire: () => string }> {
    const { sink } = collect();
    manager = build(sink, { automation: probing });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    const wire = (): string => Buffer.concat(chunks).toString('latin1');

    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    await until(() => wire().includes('st\r\n'));
    socket.write('Name: Claude    Lives/CP: 3/12\r\n');
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.name !== null);
    expect(manager!.character.name).toBe('Claude');
    return { socket, wire };
  }

  it('forgets the character and asks again on the way back in', async () => {
    const { socket, wire } = await inAndOut();
    const before = wire().split('st\r\n').length - 1;

    // Out to the menu, the way the server actually reports it.
    socket.write('You will exit after a period of silent meditation.\r\n');
    socket.write('[PARADIGM]:');
    await until(() => manager!.character.phase !== 'in-game');
    expect(manager!.character.name).toBeNull();

    // And back in as somebody else. The entry probe fires a second time,
    // which is what puts the new name on the card.
    socket.write('[HP=40]:' + PROMPT_REPAINT);
    await until(() => wire().split('st\r\n').length - 1 > before);
  });

  it('says so, once', async () => {
    const { sink, notices } = collect();
    manager = build(sink, { automation: probing });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    socket.write('You will exit after a period of silent meditation.\r\n');
    socket.write('[PARADIGM]:');
    await until(() => notices.some((notice) => notice === t('session.realm.left')));
    expect(notices.filter((notice) => notice === t('session.realm.left'))).toHaveLength(1);
  });
});

describe('what the realm knows about a player, between characters', () => {
  it('shows one character what another saw somebody wearing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-players-'));
    const book = new PlayerBook({ file: path.join(dir, 'players.json'), saveDelayMs: 0 });
    const vaelor = collect();
    const rand = collect();
    const pushed: PlayerRegistry[] = [];
    rand.sink.players = (registry) => pushed.push(registry);

    manager = build(vaelor.sink, { players: book.forRealm('test:1') });
    const other = build(rand.sink, { players: book.forRealm('test:1') });
    try {
      await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
      await other.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
      const socket = await client(0);
      socket.write(
        [
          '[ Soul Guardian ](Valor)',
          'He is equipped with:',
          '',
          'silk gloves                    (Hands)',
          '[HP=334/KAI=27]:',
          ''
        ].join('\r\n')
      );

      await until(() => other.players['soul']?.equipment != null);
      expect(other.players['soul']).toMatchObject({
        equipment: [{ name: 'silk gloves', slot: 'Hands' }],
        gang: 'Valor',
        // The book says what Soul wears, not whether Rand has seen them.
        online: false
      });
      // And the window with Rand's tab was told.
      expect(pushed.at(-1)?.['soul']?.equipment).toEqual([{ name: 'silk gloves', slot: 'Hands' }]);

      // Written down, so a restart starts from it.
      book.flush();
      const written = JSON.parse(fs.readFileSync(path.join(dir, 'players.json'), 'utf8')) as {
        realms: Record<string, Record<string, { equipment: unknown }>>;
      };
      expect(written.realms['test-1']?.['soul']?.equipment).toEqual([
        { name: 'silk gloves', slot: 'Hands' }
      ]);
    } finally {
      other.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the registry, pushed on its own', () => {
  /*
   * Todo 730: the registry left `Push.character`. Somebody else speaking moves
   * it and nothing about this character, so it is pushed and the character is
   * not. The registry's push is the positive control; both happen in one `act`.
   */
  it('pushes the registry and not the character when only the registry moved', async () => {
    const { sink } = collect();
    const characters: CharacterState[] = [];
    const registries: PlayerRegistry[] = [];
    sink.character = (state) => characters.push(state);
    sink.players = (registry) => registries.push(registry);
    manager = build(sink);
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write('[HP=34]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    const [characterPushes, registryPushes] = [characters.length, registries.length];
    socket.write('Soul gossips: anyone selling a rope?\r\n');
    await until(() => registries.length > registryPushes);
    expect(registries.at(-1)?.['soul']?.online).toBe(true);
    expect(registries.at(-1)).toBe(manager.players);
    expect(characters).toHaveLength(characterPushes);
  });
});

/*
 * `@abil` is answered off the `abil` list its own ask brought back. The answer
 * is composed after the tracker has applied that list; composed before it,
 * Brakkle answered nothing until a second `abil`, and then gave the first
 * one's figures (Rayzor, 2026-11-08).
 */
describe('@abil answered off the list it asked for', () => {
  const listing = (ac: number): string =>
    [
      'Race',
      `AC(2)                      ${ac}`,
      '',
      'GrantedAbilities',
      '',
      '[HP=100/MA=50]:',
      ''
    ].join('\r\n');

  /** A session that answers Soul's `@abil`, dialled. */
  async function allowing(): Promise<net.Socket> {
    const { sink } = collect();
    manager = build(sink, {
      automation: {
        ...quiet,
        remotes: {
          ...DEFAULT_CONFIG.automation.remotes,
          enabled: true,
          gangpath: false,
          autoJoin: false,
          gang: [],
          party: [],
          players: {
            soul: {
              allow: ['abil'],
              deny: [],
              allowAll: false,
              autoInvite: false,
              ...NO_PEER_GRANT
            }
          }
        }
      }
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    return client();
  }

  /*
   * OmniverseBBS runs MajorMUD and has `abil`: Miserable's `@abil 126` was
   * refused as a word the realm lacks (Yang, 2026-12-24 19:36:35 UTC). The
   * answer is that session's, 19:36:18.
   */
  it('asks a MajorMUD board, and answers with the total it prints over its sources', async () => {
    const socket = await allowing();
    const written = wire(socket);
    // MajorMUD echoes each line as it reads it, and the queue waits for that.
    socket.on('data', (sent: Buffer) => socket.write(sent));
    socket.write('[MAJORMUD]: ');
    socket.write('\r\n[HP=313/KAI=18]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');

    socket.write('Soul telepaths: @abil 126\r\n');
    await until(() => /(^|\n)abil 126\r/.test(written()));
    socket.write(
      PROMPT_REPAINT +
        [
          'GoodQuest (126)    Total: 13',
          '  Race:           0',
          '  Class:          0',
          '  Worn Items:     0',
          '  Spell Effects:  0',
          '  Granted:        13',
          ''
        ].join('\r\n') +
        PROMPT_REPAINT +
        '[HP=313/KAI=18]:'
    );
    await until(() => written().includes('/Soul {'));
    expect(written()).toContain('/Soul {GoodQuest(126) - 13}');

    // Its id 200 is Coin Handling, and GreaterMUD's name for 200 is a quest.
    socket.write('\r\nSoul telepaths: @abil 200\r\n');
    await until(() => /(^|\n)abil 200\r/.test(written()));
    socket.write(
      PROMPT_REPAINT +
        'Coin Handling (200)    Total: 99\r\n  Spell Effects:  0\r\n  Granted:        99\r\n' +
        PROMPT_REPAINT +
        '[HP=313/KAI=18]:'
    );
    await until(() => written().includes('(200) - 99'));
    expect(written()).toContain('/Soul {(200) - 99}');
  });

  it('answers with the figures of the list that followed the ask', async () => {
    const socket = await allowing();
    const written = wire(socket);
    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.phase === 'in-game');
    // A list from before the ask, which the answer must not use.
    socket.write(listing(50));
    await until(() => manager!.character.abilities?.sums[2] === 50);

    // One id is asked by `abil <id>`, which answers with its total alone (Ray, 2026-12-22).
    socket.write('Soul telepaths: @abil 2\r\n');
    await until(() => /(^|\n)abil 2\r/.test(written()));
    socket.write('abil 2\r\n\r\nAC(2)                      60\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => written().includes('/Soul {'));
    expect(written()).toContain('/Soul {AC(2) - 60}');
  });
});

/**
 * What a `search` turns up, written down against the room it was in.
 *
 * Driven through the real socket like everything else here, because the fact
 * being asserted is a *sequence*: the room has to resolve before the search
 * answers, or the find has no room to be written against — and that ordering is
 * exactly what a mocked tracker would paper over.
 */
describe('SessionManager finds', () => {
  /** A find log with nothing in it, and a record of what reached it. */
  function log(): {
    finds: RealmFinds;
    rows: Array<Sighting & { room: string }>;
    searches: string[];
  } {
    const rows: Array<Sighting & { room: string }> = [];
    const searches: string[] = [];
    const row = (sighting: Sighting & { room: string }): Find => ({
      ...sighting,
      seen: 1,
      hits: 1,
      searched: searches.filter((room) => room === sighting.room).length,
      rarity: isCash(sighting) ? null : { rarity: 'unknown', hours: null }
    });
    return {
      rows,
      searches,
      finds: {
        search: (room, found) => {
          searches.push(room);
          const fresh = found.map((sighting) => ({ ...sighting, room }));
          rows.push(...fresh);
          return fresh.map(row);
        },
        forget: () => false,
        get all() {
          return rows.map(row);
        }
      }
    };
  }

  /** Puts the character in a room the realm can place, with the world loaded. */
  async function standing(sink: SessionSink, finds: RealmFinds): Promise<net.Socket> {
    manager = build(sink, {
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      finds
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(
      'Newhaven, Village Entrance\r\n' +
        'Obvious exits: north\r\n' +
        '[HP=100/MA=50]:rm\r\n' +
        'Location: 1,2140\r\n' +
        '[HP=100/MA=50]:'
    );
    await until(() => manager!.character.room.map !== null);
    return socket;
  }

  it('writes down what a search turned up, in the room it was in', async () => {
    const { sink, notices } = collect();
    const { finds, rows } = log();
    const socket = await standing(sink, finds);

    manager!.send('search\r');
    socket.write('You notice 4 copper farthings, scroll of minor healing here.\r\n[HP=100/MA=50]:');

    await until(() => rows.length >= 2);
    expect(rows.map((row) => row.name)).toContain('scroll of minor healing');
    // Cash carries its worth in copper and a thing does not: that is the field
    // the alert asks about and the one the card draws money with.
    const cash = rows.find((row) => row.copper !== null);
    expect(cash?.copper).toBe(4);
    // The coins as the search counted them, which is what the card draws.
    expect(cash?.coins).toEqual({ runic: 0, platinum: 0, gold: 0, silver: 0, copper: 4 });
    expect(rows.every((row) => row.room === '1/2140')).toBe(true);
    // Recorded, not announced: the rows above are the positive control, written
    // in the same call that once raised a notice per find.
    expect(notices.some((notice) => notice.includes('scroll of minor healing'))).toBe(false);
  });

  it('counts a search that found nothing, and not one asked of an exit', async () => {
    const { sink, lines } = collect();
    const { finds, rows, searches } = log();
    const socket = await standing(sink, finds);
    const heard: Buffer[] = [];
    socket.on('data', (chunk) => heard.push(chunk));
    /*
     * One exchange at a time, as the realm has them: the slot a bare search
     * arms is armed by the send, so an answer written before its command is on
     * the wire, or a command sent before the last answer is read, is a search
     * the classifier cannot pair.
     */
    const ask = async (command: string, answer: string): Promise<void> => {
      const before = Buffer.concat(heard).length;
      manager!.send(`${command}\r`);
      await until(() => Buffer.concat(heard).subarray(before).toString('latin1').includes(command));
      socket.write(`${answer}\r\n[HP=100/MA=50]:`);
      await until(() => lines.some((line) => line.text.startsWith(answer)));
    };

    await ask('search north', 'You notice nothing different to the north.');
    await ask('search', 'Your search revealed nothing.');
    await ask('search', 'You notice a rusty key here.');

    // The find is the positive control: once it is written, both answers
    // before it have been read, and only the bare search's was counted.
    await until(() => rows.length >= 1);
    expect(searches).toEqual(['1/2140', '1/2140']);
  });

  it('writes nothing down for a room it cannot place', async () => {
    const { sink } = collect();
    const { finds, rows } = log();
    manager = build(sink, {
      automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
      finds
    });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // A room, but no `Location:` — so the client is standing somewhere it is
    // guessing at, and a row nobody can walk back to is worse than none.
    socket.write('Somewhere\r\nObvious exits: north\r\n[HP=100/MA=50]:');
    await until(() => manager!.character.phase === 'in-game');

    manager.send('search\r');
    socket.write('You notice a rusty key here.\r\n[HP=100/MA=50]:');

    /*
     * The positive control: the find *was* read, and the room *was* refused.
     * Asserting the absence alone would pass equally well on a search the
     * client never classified.
     */
    await until(() => manager!.character.room.hidden.length > 0);
    expect(manager.character.room.map).toBeNull();
    expect(rows).toEqual([]);
  });
});

/**
 * One play button and one stop button.
 *
 * A character is routing, looping or stopped (`src/shared/movement.ts`), and
 * the three things this asserts are the three the shape was changed for: stop
 * keeps what it stopped, play picks it back up from wherever the character now
 * is, and play asks first when "wherever it now is" is a long way off.
 */
describe('SessionManager shops', () => {
  it("writes down a counter's list against the room it was typed in", async () => {
    const { sink } = collect();
    const kept: Shelf[] = [];
    const pushed: Shelf[][] = [];
    const shops: RealmShops = {
      stock: (shelf) => kept.push(shelf),
      get all() {
        return kept;
      }
    };
    manager = build(
      { ...sink, shops: (shelves) => pushed.push(shelves) },
      {
        automation: { ...DEFAULT_CONFIG.automation, enabled: false, onEnterRealm: [], rules: [] },
        shops
      }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(
      'Newhaven, Village Entrance\r\n' +
        'Obvious exits: north\r\n' +
        '[HP=100/MA=50]:rm\r\n' +
        'Location: 1,2140\r\n' +
        '[HP=100/MA=50]:'
    );
    await until(() => manager!.character.room.map !== null);

    manager.send('list\r');
    socket.write(
      'The following items are for sale here:\r\n\r\n' +
        'Item                          Quantity    Price\r\n' +
        '------------------------------------------------------\r\n' +
        "shortbow                      25          20 gold crowns (You can't use)\r\n" +
        'quarterstaff                  31           Free\r\n' +
        '[HP=100/MA=50]:'
    );

    await until(() => kept.length > 0);
    const shelf = kept[kept.length - 1]!;
    expect(shelf.room).toBe('1/2140');
    expect(shelf.items.map((item) => [item.name, item.quantity, item.price, item.note])).toEqual([
      ['shortbow', 25, '20 gold crowns', "You can't use"],
      ['quarterstaff', 31, 'Free', null]
    ]);
    // Once per list: the header line is not a second write.
    expect(kept).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });
});

/*
 * 2026-10-02: an extension was configured with its own layer already over the
 * character's settings, so a floor it raised from the character's value was
 * raised from its own last value instead, every reload.
 */
describe('an extension configured', () => {
  it("is handed the character's own settings, its layer left off", () => {
    const seen: string[] = [];
    let lay: ((writes: Array<readonly [readonly string[], unknown]> | null) => void) | null = null;
    const { sink } = collect();
    manager = build(sink, {
      extensions: {
        extensions: [
          {
            manifest: { name: 'probe', title: 'Probe', main: 'main.mjs' },
            dir: '/nowhere',
            module: {
              session: (host: ExtensionSessionHost) => {
                lay = (writes) => host.layer(writes);
                return {
                  view: () => null,
                  configure: (config: AutomationConfig) => void seen.push(config.combat.attack)
                };
              }
            }
          }
        ],
        home: '/nowhere',
        records: () => '/nowhere',
        keep: () => null,
        backscroll: () => Promise.resolve('')
      }
    } as unknown as SessionDeps);
    const own = {
      ...DEFAULT_CONFIG.automation,
      combat: { ...DEFAULT_CONFIG.automation.combat, attack: 'a' }
    };
    manager.configure(own, DEFAULT_CONFIG.connection.login);
    lay!([[['combat', 'attack'], 'kic']]);
    expect(seen.at(-1)).toBe('a');
    expect(seen.length).toBeGreaterThan(1);
  });
});

/*
 * Todo 24: the player answered the reset question after `spells` had listed
 * the new character's book, and the forget put the book back to never read.
 * Nothing asked again, so a scroll read into it appended nothing, and a
 * planner reading the book bought the same scroll 40 times.
 */
describe('forgetting the character that was here before', () => {
  it('ends the undo of a Left Behind removal, there and at another realm’s record', () => {
    const { sink } = collect();
    manager = build(sink, { automation: quiet });
    const place = { map: 1, room: 334, name: 'General Store' };
    const stash = withHidden([], place, 'torch', 3, 1);
    const record = { ...NO_RECORD, recallStash: () => stash, forget: () => true };
    const key = stashKey(place);
    const { leftBehind } = manager;
    manager.useRealm(NO_REALM_PLAYERS, record);
    // The control: with nothing in between, the undo is taken.
    expect(leftBehind.remove(key, null)).toBeNull();
    expect(leftBehind.undo(key, null)).toBeNull();
    expect(leftBehind.remove(key, null)).toBeNull();
    expect(manager.forgetCharacter()).toBe(true);
    expect(leftBehind.undo(key, null)).not.toBeNull();
    expect(leftBehind.remove(key, null)).toBeNull();
    manager.useRealm(NO_REALM_PLAYERS, { ...record });
    expect(leftBehind.undo(key, null)).not.toBeNull();
  });

  it('lists the book again, so the new character has one', async () => {
    const { sink } = collect();
    manager = build(sink, { automation: quiet });
    manager.useRealm(NO_REALM_PLAYERS, { ...NO_RECORD, forget: () => true });
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    const received: Buffer[] = [];
    socket.on('data', (chunk) => received.push(chunk));
    const asked = (): number =>
      Buffer.concat(received).toString('latin1').split('spells\r\n').length - 1;

    socket.write('[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => asked() === 1);
    socket.write('You have no spells.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.spellbook !== null);
    expect(manager.character.spellbook).toEqual([]);

    expect(manager.forgetCharacter()).toBe(true);
    expect(manager.character.spellbook).toBeNull();
    await until(() => asked() === 2);
    socket.write('You have no spells.\r\n[HP=100/MA=50]:' + PROMPT_REPAINT);
    await until(() => manager!.character.spellbook !== null);
    expect(manager.character.spellbook).toEqual([]);
  });
});
