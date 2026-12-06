/**
 * The browser tabs main is serving, each kept across the sockets that carry it.
 *
 * A socket's first message is a hello (`RpcHello`). A tab that names itself
 * with its key and missed no more than `tuning.web.catchUpBytes` is the same
 * window again, sent what it missed (`TabLink`); anything else is a new
 * window, started from the state as it is. When each tab is let go:
 * `mudengine-session` › `parts/hosts.md`. `WebHost` composes this: it
 * answers the requests and owns the window registry, through `TabEvents`.
 */
import type {
  RpcBeat,
  RpcInbound,
  RpcOutbound,
  RpcPart,
  RpcPush,
  RpcReply,
  RpcCrash,
  RpcReport,
  RpcRequest,
  RpcWelcome
} from '../../../shared/rpc';
import { asRpcInbound, PAGE_CLOSED, PATCH_UNFIT, PATCHED_PUSHES } from '../../../shared/rpc';
import { cutForParts } from '../../../shared/rpcParts';
import { BUILD, buildId } from '../../../shared/build';
import { tuning } from '../../app/tuning';
import { serialise } from '../serialise';
import { TabLink } from './link';
import { TabOutbox } from './outbox';
import { PushPatcher } from './patches';
import type { DrawnPictures } from './pictures';
import { Pulse } from './pulse';
import { TabTraffic } from './traffic';
import type { WebSocketConnection } from '../../../node/sockets';

/** What of a socket the tabs use. */
export type TabSocket = Pick<
  WebSocketConnection,
  'onMessage' | 'onClose' | 'onPong' | 'send' | 'close' | 'ping' | 'sent' | 'left'
>;

export interface Tab {
  readonly id: number;
  readonly link: TabLink;
  /** What goes to this tab, and when: ready, and the repeats skipped. See `TabOutbox`. */
  readonly outbox: TabOutbox;
  /** The socket carrying it, or null while it is away. */
  connection: TabSocket | null;
  /** Whether the socket in hand still carries anything; a new one for each socket. */
  pulse: Pulse;
  /** Lets the tab go if it does not come back. */
  away: NodeJS.Timeout | null;
  /** What it was last sent of each patched push (`patches.ts`). */
  readonly patcher: PushPatcher;
  /** What was sent to it since it was last counted, by channel. */
  readonly traffic: TabTraffic;
}

export interface TabEvents {
  /** A new window: register it. */
  opened(tab: Tab): void;
  /** A request, taken once however often a dropped socket made the tab send it. */
  request(tab: Tab, request: RpcRequest): void;
  /** Gone for good: drop everything kept for it. */
  ended(id: number): void;
  /** How the tab says it fared. */
  report(tab: Tab, report: RpcReport): void;
  /** The tab drew its error screen, and what threw. */
  crash(tab: Tab, crash: RpcCrash): void;
  log(line: string): void;
}

export class TabSessions {
  private readonly tabs = new Map<number, Tab>();
  private nextId: number;
  private closing = false;

  constructor(
    firstId: number,
    private readonly events: TabEvents,
    /** A message's pictures go as addresses the tab loads over HTTP. */
    private readonly pictures: Pick<DrawnPictures, 'linked'>
  ) {
    this.nextId = firstId;
  }

  has(id: number): boolean {
    return this.tabs.has(id);
  }

  /** A socket after its handshake. It is nobody's until it says hello. */
  connect(connection: TabSocket, remote: string): void {
    let tab: Tab | null = null;
    // A socket that never says who it is would be held for nobody.
    const silent = setTimeout(() => {
      if (tab === null) connection.close(1008, 'no hello');
    }, tuning().web.helloMs);
    silent.unref?.();
    const heard = (): void => {
      if (tab !== null && tab.connection === connection) tab.pulse.hear();
    };
    connection.onMessage = (text) => {
      // An ack or a request says the tab is there as a pong does (`Pulse`).
      heard();
      const message = parse(text);
      if (message === UNREAD_REPORT) {
        // Only for the log (a report or a crash): a bad one costs the log a
        // line, never the link, whose close would also cost a held request
        // (`webLink.ts`).
        this.events.log(`web: a report or crash from ${remote} did not parse; dropped.`);
        return;
      }
      if (message === null) {
        // Not our bridge: closed with the code that says the message was
        // refused, which the tab reads as not to send it again.
        connection.close(1007, 'malformed message');
        return;
      }
      if (message.k === 'hello') {
        clearTimeout(silent);
        if (tab !== null) connection.close(1008, 'a second hello');
        else tab = this.greet(connection, message, remote);
        return;
      }
      if (tab === null) {
        connection.close(1008, 'no hello');
        return;
      }
      if (message.k === 'ack') {
        tab.link.ack(message.n);
        return;
      }
      if (message.k === 'report') {
        this.events.report(tab, message);
        return;
      }
      if (message.k === 'crash') {
        this.events.crash(tab, message);
        return;
      }
      if (tab.link.takes(message.q)) this.events.request(tab, message);
    };
    connection.onPong = heard;
    connection.onClose = (code, reason) => {
      clearTimeout(silent);
      if (this.closing || tab === null || tab.connection !== connection) return;
      if (code === PAGE_CLOSED) {
        this.end(tab, 'was closed');
        return;
      }
      if (code === PATCH_UNFIT) {
        this.end(tab, `could not apply what it was sent (${reason}), so it starts over`);
        return;
      }
      this.events.log(
        `web: tab ${tab.id} from ${remote} closed (${code}${reason ? ` ${reason}` : ''}); kept for it to come back.`
      );
      this.leave(tab);
    };
  }

  /** Sends a push on its channel; held while the tab is away. */
  push(tab: Tab, message: RpcPush): void {
    this.deliver(tab, message, message.c);
  }

  /**
   * Sends the answer to a request made on `channel`, counted as
   * `reply:<channel>` so the traffic log says what each reply answered.
   */
  reply(tab: Tab, channel: string, message: RpcReply): void {
    this.deliver(tab, message, `reply:${channel}`);
  }

  /** Numbers, holds and sends one message, counted under `counted`. */
  private deliver(tab: Tab, message: RpcOutbound, counted: string): void {
    if (this.tabs.get(tab.id) !== tab) return;
    if (!tab.outbox.admits(message)) return;
    if (message.k === 'push' && PATCHED_PUSHES.has(message.c)) {
      this.deliverPatched(tab, message);
      return;
    }
    const { text, error } = serialise(message, `a web message on ${counted}`);
    if (text === null) {
      // A reply the tab is waiting on is answered with the failure.
      if (message.k === 'reply') {
        this.deliver(tab, { k: 'reply', id: message.id, e: error }, counted);
      }
      return;
    }
    // The text is a JSON object, so the number goes in as its first field.
    this.send(tab, this.pictures.linked(text).slice(1), counted, message.k === 'reply');
  }

  /**
   * A whole state sent as what changed since the tab was last sent one. One
   * that changes nothing is the repeat, and is not sent (todo 836).
   */
  private deliverPatched(tab: Tab, message: RpcPush): void {
    const patched = tab.patcher.patch(message);
    switch (patched.k) {
      case 'same':
        return;
      case 'patch':
        this.send(tab, patched.body, message.c, false);
        return;
      case 'whole': {
        const { text } = serialise(message, `a web message on ${message.c}`);
        if (text !== null) this.send(tab, text.slice(1), message.c, false);
        return;
      }
      default: {
        const never: never = patched;
        return never;
      }
    }
  }

  /** `body` numbered after its opening brace, held until acked, counted and sent. */
  private send(tab: Tab, body: string, counted: string, requested: boolean): void {
    const { catchUpBytes, resumeBytes, partChars } = tuning().web;
    // One too long to send whole goes as parts, each numbered and held like any message.
    const framed =
      body.length < partChars
        ? [tab.link.hold((n) => `{"n":${n},${body}`)]
        : cutForParts(`{${body}`, partChars).map((t, index, pieces) =>
            tab.link.hold((n) => {
              const part: RpcPart = { k: 'part', n, t, more: index < pieces.length - 1 };
              return JSON.stringify(part);
            })
          );
    tab.traffic.count(
      counted,
      framed.reduce((chars, text) => chars + text.length, 0)
    );
    // Away, past what a new window costs, what is held would never be sent (`catchUpBytes`).
    if (tab.connection === null && tab.link.overflowing(catchUpBytes)) {
      this.end(tab, 'missed more than starting over costs');
      return;
    }
    if (tab.link.overflowing(resumeBytes)) {
      this.end(tab, 'fell too far behind to be brought up to date');
      return;
    }
    // A reply the tab asked for does not count against the cap (todo 836).
    for (const text of framed) tab.connection?.send(text, requested);
  }

  /**
   * Find the tabs that have gone without saying so. A tab that has said
   * nothing since a ping that reached the wire a sweep ago, or that stopped
   * taking what is queued ahead of its ping, is closed and kept for it to
   * come back. One still taking a backlog is left to it (`Pulse`): on
   * 2026-12-06 a new window's first 18 MB sat ahead of the ping, and the tab
   * was closed and started over four times in 80 seconds. Every other tab is
   * pinged again and sent a beat the page itself can hear (`RpcBeat`).
   */
  sweep(next: number): void {
    for (const tab of this.tabs.values()) {
      const connection = tab.connection;
      if (connection === null) continue;
      const verdict = tab.pulse.judge(connection);
      switch (verdict) {
        case 'wait':
          // Said each sweep, so the log shows how fast the tab took its backlog.
          this.events.log(
            `web: tab ${tab.id} has ${connection.sent - connection.left} bytes still to take; its ping waits.`
          );
          continue;
        case 'silent':
          connection.close(1001, 'no answer to ping');
          continue;
        case 'stalled':
          connection.close(1001, 'stopped taking what it is sent');
          continue;
        case 'ping': {
          connection.ping();
          const beat: RpcBeat = { k: 'beat', next, got: tab.link.got };
          connection.send(JSON.stringify(beat));
          // After the beat: the tab hears it only once it too has left main.
          tab.pulse.pinged(connection);
          continue;
        }
        default: {
          const never: never = verdict;
          return never;
        }
      }
    }
  }

  /** Each tab, for what is said of it (`TabTraffic`, held characters). */
  each(): Iterable<Tab> {
    return this.tabs.values();
  }

  close(): void {
    this.closing = true;
    for (const tab of this.tabs.values()) {
      if (tab.away !== null) clearTimeout(tab.away);
      tab.connection?.close(1001, 'the client is shutting down');
    }
    this.tabs.clear();
  }

  private greet(
    connection: TabSocket,
    hello: Extract<RpcInbound, { k: 'hello' }>,
    remote: string
  ): Tab {
    const known = hello.tab === null ? undefined : this.tabs.get(hello.tab);
    if (known !== undefined && known.link.key === hello.key) {
      const owed = known.link.owed(hello.last);
      // `owed` is all that is held, so the link's own count is its size (`catchUpBytes`).
      const tooFar = known.link.overflowing(tuning().web.catchUpBytes);
      if (owed !== null && !tooFar) {
        this.rejoin(known, connection, owed);
        this.events.log(`web: tab ${known.id} came back from ${remote}, ${owed.length} owed.`);
        return known;
      }
      this.end(
        known,
        owed === null
          ? 'could not be brought up to date'
          : `missed ${owed.length} messages (${known.link.heldChars} characters), more than starting over costs`
      );
    }
    const tab: Tab = {
      id: this.nextId,
      link: new TabLink(),
      outbox: new TabOutbox(),
      connection,
      pulse: new Pulse(),
      away: null,
      patcher: new PushPatcher(),
      traffic: new TabTraffic()
    };
    this.nextId += 1;
    this.tabs.set(tab.id, tab);
    this.welcome(connection, tab, false);
    this.events.opened(tab);
    this.events.log(`web: tab ${tab.id} connected from ${remote}.`);
    return tab;
  }

  private rejoin(tab: Tab, connection: TabSocket, owed: readonly string[]): void {
    if (tab.away !== null) clearTimeout(tab.away);
    tab.away = null;
    const before = tab.connection;
    tab.connection = connection;
    tab.pulse = new Pulse();
    // A socket the tab gave up on while it still looked open.
    if (before !== null && before !== connection) before.close(1000, 'replaced');
    this.welcome(connection, tab, true);
    // Sent as asked for: what a tab missed is its own, however large (todo 836).
    for (const text of owed) connection.send(text, true);
  }

  private welcome(connection: TabSocket, tab: Tab, resumed: boolean): void {
    const welcome: RpcWelcome = {
      k: 'welcome',
      tab: tab.id,
      key: tab.link.key,
      resumed,
      got: tab.link.got,
      build: buildId(BUILD)
    };
    connection.send(JSON.stringify(welcome), true);
  }

  private leave(tab: Tab): void {
    tab.connection = null;
    if (tab.away !== null) clearTimeout(tab.away);
    tab.away = setTimeout(() => this.end(tab, 'did not come back'), tuning().web.resumeMs);
    tab.away.unref?.();
  }

  private end(tab: Tab, why: string): void {
    if (this.tabs.get(tab.id) !== tab) return;
    this.tabs.delete(tab.id);
    if (tab.away !== null) clearTimeout(tab.away);
    tab.away = null;
    const connection = tab.connection;
    tab.connection = null;
    connection?.close(1008, why);
    this.events.ended(tab.id);
    if (!this.closing) this.events.log(`web: tab ${tab.id} let go: it ${why}.`);
  }
}

/** A tab's report that did not parse, told apart from a message that is not ours. */
const UNREAD_REPORT = Symbol('unread report');

function parse(text: string): RpcInbound | typeof UNREAD_REPORT | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const message = asRpcInbound(value);
  if (message !== null) return message;
  const kind = typeof value === 'object' && value !== null ? (value as { k?: unknown }).k : null;
  return kind === 'report' || kind === 'crash' ? UNREAD_REPORT : null;
}
