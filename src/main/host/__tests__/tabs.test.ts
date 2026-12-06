import { afterEach, describe, expect, it, vi } from 'vitest';

import { PartJoiner } from '../../../shared/rpcParts';
import { DrawnPictures } from '../web/pictures';
import { TabSessions, type Tab, type TabEvents, type TabSocket } from '../web/tabs';
import { PAGE_CLOSED, PATCH_UNFIT, type RpcCrash, type RpcRequest } from '../../../shared/rpc';

/** A socket that keeps what it was sent and can be told the tab spoke or left. */
class FakeSocket implements TabSocket {
  onMessage: ((text: string) => void) | null = null;
  onClose: ((code: number, reason: string) => void) | null = null;
  onPong: (() => void) | null = null;
  /** Each message it was sent, parsed. */
  readonly got: unknown[] = [];
  closed: { code: number; reason: string } | null = null;
  pings = 0;
  /** Characters handed to it, and how many of them the tab has taken. */
  sent = 0;
  left = 0;
  /** Whether what it is handed leaves at once, as on a socket with no backlog. */
  draining = true;

  send(text: string): void {
    if (this.closed !== null) return;
    this.got.push(JSON.parse(text));
    this.hand(text.length);
  }
  close(code = 1000, reason = ''): void {
    if (this.closed !== null) return;
    this.closed = { code, reason };
    this.onClose?.(code, reason);
  }
  ping(): void {
    this.pings += 1;
    this.hand(2);
  }
  private hand(length: number): void {
    this.sent += length;
    if (this.draining) this.left = this.sent;
  }
  say(message: unknown): void {
    this.onMessage?.(JSON.stringify(message));
  }
  /** The socket dropped under both ends. */
  drop(): void {
    this.close(1006, '');
  }
}

/** Messages go as they are: no picture store behind these tabs. */
const NO_PICTURES = { linked: (text: string): string => text };

const QUIET: TabEvents = {
  opened: () => {},
  request: () => {},
  ended: () => {},
  report: () => {},
  crash: () => {},
  log: () => {}
};

function open() {
  const requests: Array<{ tab: number; request: RpcRequest }> = [];
  const opened: number[] = [];
  const ended: number[] = [];
  const crashes: Array<{ tab: number; crash: RpcCrash }> = [];
  const windows = new Map<number, Tab>();
  const events: TabEvents = {
    opened: (tab) => {
      opened.push(tab.id);
      windows.set(tab.id, tab);
      // As the tab's clientReady does, so pushes go.
      tab.outbox.markReady();
    },
    request: (tab, request) => requests.push({ tab: tab.id, request }),
    ended: (id) => ended.push(id),
    report: () => {},
    crash: (tab, crash) => crashes.push({ tab: tab.id, crash }),
    log: () => {}
  };
  const tabs = new TabSessions(2, events, NO_PICTURES);
  /** The window the tab is to main, as the registry holds it. */
  const tabOf = (id: number): Tab => {
    const tab = windows.get(id);
    if (tab === undefined) throw new Error(`no tab ${id}`);
    return tab;
  };
  return { tabs, requests, opened, ended, crashes, tabOf };
}

/** A socket that has said hello, and the tab it became. */
function join(tabs: TabSessions, hello: unknown): { socket: FakeSocket; welcome: Welcome } {
  const socket = new FakeSocket();
  tabs.connect(socket as never, 'test');
  socket.say(hello);
  return { socket, welcome: socket.got[0] as Welcome };
}

interface Welcome {
  k: 'welcome';
  tab: number;
  key: string;
  resumed: boolean;
  got: number;
}

const FIRST = { k: 'hello', tab: null, key: null, last: 0 };

afterEach(() => {
  vi.useRealTimers();
});

describe('a browser tab kept across its sockets', () => {
  it('welcomes a first hello as a new window', () => {
    const { tabs, opened } = open();
    const { welcome } = join(tabs, FIRST);
    expect(welcome).toMatchObject({ k: 'welcome', tab: 2, resumed: false, got: 0 });
    expect(opened).toEqual([2]);
  });

  it('hands on the error screen a tab drew, with what threw', () => {
    const { tabs, crashes } = open();
    const { socket } = join(tabs, FIRST);
    socket.say({
      k: 'crash',
      message: 'c2 is not a function',
      stack: 'at x',
      components: 'at PhoneShell'
    });
    expect(crashes).toEqual([
      {
        tab: 2,
        crash: {
          k: 'crash',
          message: 'c2 is not a function',
          stack: 'at x',
          components: 'at PhoneShell'
        }
      }
    ]);
    expect(socket.closed).toBeNull();
  });

  it('closes a socket that speaks before its hello', () => {
    const { tabs } = open();
    const socket = new FakeSocket();
    tabs.connect(socket as never, 'test');
    socket.say({ k: 'send', q: 1, c: 'session:input', a: [] });
    expect(socket.closed?.code).toBe(1008);
  });

  it('takes a request once, however often a drop made the tab send it', () => {
    const { tabs, requests } = open();
    const { socket } = join(tabs, FIRST);
    const input = { k: 'send', q: 1, c: 'session:input', a: ['s', 'n'] };
    socket.say(input);
    socket.say(input);
    socket.say({ ...input, q: 2 });
    expect(requests.map((entry) => entry.request.q)).toEqual([1, 2]);
  });

  it('brings a returning tab up to date as the same window', () => {
    const { tabs, opened, ended, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'one' });
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'two' });
    socket.drop();
    // Said while the tab was away, and held for it.
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'three' });

    const back = join(tabs, { k: 'hello', tab: welcome.tab, key: welcome.key, last: 1 });
    expect(back.welcome).toMatchObject({ k: 'welcome', tab: welcome.tab, resumed: true });
    expect(back.socket.got.slice(1)).toEqual([
      { n: 2, k: 'push', c: 'session:data', p: 'two' },
      { n: 3, k: 'push', c: 'session:data', p: 'three' }
    ]);
    expect(opened).toEqual([welcome.tab]);
    expect(ended).toEqual([]);
  });

  it('starts a tab over that missed more than a new window costs, rather than replaying it', () => {
    const { tabs, opened, ended, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    socket.drop();
    const line = 'x'.repeat(100_000);
    for (let i = 0; i < 50; i += 1) tabs.push(tab, { k: 'push', c: 'session:line', p: line });

    const back = join(tabs, { k: 'hello', tab: welcome.tab, key: welcome.key, last: 0 });
    expect(back.welcome).toMatchObject({ k: 'welcome', resumed: false });
    expect(back.welcome.tab).not.toBe(welcome.tab);
    // The welcome alone: none of the 5 MB it missed is sent.
    expect(back.socket.got).toHaveLength(1);
    expect(ended).toEqual([welcome.tab]);
    expect(opened).toEqual([welcome.tab, back.welcome.tab]);
  });

  it('starts over a tab that dials again while still linked and far behind', () => {
    const { tabs, ended, tabOf } = open();
    const { welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    const line = 'x'.repeat(100_000);
    for (let i = 0; i < 50; i += 1) tabs.push(tab, { k: 'push', c: 'session:line', p: line });
    expect(ended).toEqual([]);

    const back = join(tabs, { k: 'hello', tab: welcome.tab, key: welcome.key, last: 0 });
    expect(back.welcome).toMatchObject({ k: 'welcome', resumed: false });
    expect(back.socket.got).toHaveLength(1);
    expect(ended).toEqual([welcome.tab]);
  });

  it('keeps a linked tab that is behind by as much, which a slow phone still reads', () => {
    const { tabs, ended, tabOf } = open();
    const { welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    const line = 'x'.repeat(100_000);
    for (let i = 0; i < 50; i += 1) tabs.push(tab, { k: 'push', c: 'session:line', p: line });
    expect(tab.link.heldChars).toBeGreaterThan(5_000_000);
    expect(ended).toEqual([]);
  });

  it('counts a reply under the channel it answered, and a push under its own', () => {
    const { tabs, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    tabs.reply(tab, 'world:map', { k: 'reply', id: 7, r: { cells: [] } });
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'one' });
    expect(socket.got.at(-2)).toEqual({ n: 1, k: 'reply', id: 7, r: { cells: [] } });
    expect(Object.keys(tab.traffic.take()).sort()).toEqual(['reply:world:map', 'session:data']);
  });

  it('sends nothing again that the tab acknowledged', () => {
    const { tabs, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'one' });
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'two' });
    socket.say({ k: 'ack', n: 2 });
    socket.drop();
    const back = join(tabs, { k: 'hello', tab: welcome.tab, key: welcome.key, last: 2 });
    expect(back.socket.got).toHaveLength(1);
  });

  it('keeps a returning tab when the socket it gave up on closes late', () => {
    const { tabs, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    const back = join(tabs, { k: 'hello', tab: welcome.tab, key: welcome.key, last: 0 });
    expect(socket.closed?.reason).toBe('replaced');
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'after' });
    expect(back.socket.got.at(-1)).toMatchObject({ n: 1, p: 'after' });
  });

  it('makes a new window of a hello with the wrong key', () => {
    const { tabs, opened } = open();
    const { socket, welcome } = join(tabs, FIRST);
    socket.drop();
    const stranger = join(tabs, { k: 'hello', tab: welcome.tab, key: 'guessed', last: 0 });
    expect(stranger.welcome).toMatchObject({ resumed: false });
    expect(stranger.welcome.tab).not.toBe(welcome.tab);
    expect(opened).toHaveLength(2);
  });

  it('lets a tab go that does not come back in time', () => {
    vi.useFakeTimers();
    const { tabs, ended } = open();
    const { socket, welcome } = join(tabs, FIRST);
    socket.drop();
    vi.advanceTimersByTime(14_399_000);
    expect(ended).toEqual([]);
    vi.advanceTimersByTime(2_000);
    expect(ended).toEqual([welcome.tab]);
    expect(tabs.has(welcome.tab)).toBe(false);
  });

  it('makes a new window of a tab it can no longer bring up to date', () => {
    const { tabs, ended } = open();
    const { socket, welcome } = join(tabs, FIRST);
    socket.drop();
    // The tab claims more than was ever sent to it.
    const back = join(tabs, { k: 'hello', tab: welcome.tab, key: welcome.key, last: 9 });
    expect(back.welcome).toMatchObject({ resumed: false });
    expect(ended).toEqual([welcome.tab]);
  });

  it('lets a linked tab go that fell further behind than it can be held for', () => {
    const { tabs, ended, tabOf } = open();
    const { welcome } = join(tabs, FIRST);
    const half = 'x'.repeat(17_000_000);
    tabs.push(tabOf(welcome.tab), { k: 'push', c: 'session:data', p: half });
    expect(ended).toEqual([]);
    tabs.push(tabOf(welcome.tab), { k: 'push', c: 'session:data', p: half });
    expect(ended).toEqual([welcome.tab]);
  });

  it('lets a tab go at once when its page closed', () => {
    const { tabs, ended } = open();
    const { socket, welcome } = join(tabs, FIRST);
    socket.close(PAGE_CLOSED, '');
    expect(ended).toEqual([welcome.tab]);
  });

  it('lets a tab go at once that could not apply a patch, so its next hello starts over', () => {
    const { tabs, ended } = open();
    const { socket, welcome } = join(tabs, FIRST);
    socket.close(PATCH_UNFIT, 'A patch keeps 3 items of tally.samples');
    expect(ended).toEqual([welcome.tab]);
  });

  it('closes a socket that never says hello', () => {
    vi.useFakeTimers();
    const { tabs } = open();
    const socket = new FakeSocket();
    tabs.connect(socket as never, 'test');
    vi.advanceTimersByTime(9_000);
    expect(socket.closed).toBeNull();
    vi.advanceTimersByTime(2_000);
    expect(socket.closed).toEqual({ code: 1008, reason: 'no hello' });
  });

  it('lets a connected tab go that is not taking what it is sent', () => {
    const { tabs, ended, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const half = 'x'.repeat(17_000_000);
    tabs.push(tabOf(welcome.tab), { k: 'push', c: 'session:data', p: half });
    tabs.push(tabOf(welcome.tab), { k: 'push', c: 'session:data', p: half });
    expect(ended).toEqual([welcome.tab]);
    expect(socket.closed?.code).toBe(1008);
  });

  it('drops a report it cannot read and keeps the link', () => {
    const logged: string[] = [];
    const tabs = new TabSessions(2, { ...QUIET, log: (line) => logged.push(line) }, NO_PICTURES);
    const { socket } = join(tabs, FIRST);
    socket.say({ k: 'report', periodMs: -5 });
    expect(socket.closed).toBeNull();
    expect(logged.some((line) => line.includes('did not parse'))).toBe(true);
  });

  it('sends a long message as numbered parts that join to it, and a short one whole', () => {
    const { tabs, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    const tab = tabOf(welcome.tab);
    const backscroll = 'a "line"\n'.repeat(30_000);
    tabs.reply(tab, 'sessions:attach', { k: 'reply', id: 1, r: { backscroll } });
    tabs.push(tab, { k: 'push', c: 'session:data', p: 'after' });
    const sent = socket.got.slice(1) as Array<{ k: string; n: number; t: string; more: boolean }>;
    const parts = sent.slice(0, -1);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.every((part) => part.k === 'part')).toBe(true);
    expect(parts.map((part) => part.n)).toEqual(parts.map((_part, index) => index + 1));
    expect(parts.map((part) => part.more)).toEqual(
      parts.map((_part, index) => index < parts.length - 1)
    );
    const joiner = new PartJoiner();
    const whole = parts.map((part) => joiner.take(part)).at(-1);
    expect(JSON.parse(whole!)).toEqual({ k: 'reply', id: 1, r: { backscroll } });
    // The message took the last part's number.
    expect(sent.at(-1)).toMatchObject({ k: 'push', n: parts.length + 1, p: 'after' });
    expect(tab.traffic.take()['reply:sessions:attach']).toMatch(/\/1$/);
  });

  it('sends a picture as the address the tab loads it from', () => {
    const pictures = new DrawnPictures(() => ({ linkChars: 64, bytes: 4096 }));
    const tabs = new TabSessions(
      2,
      { ...QUIET, opened: (tab) => tab.outbox.markReady() },
      pictures
    );
    const { socket, welcome } = join(tabs, FIRST);
    const tab = [...tabs.each()].find((each) => each.id === welcome.tab)!;
    const picture = `data:image/png;base64,${Buffer.alloc(300, 7).toString('base64')}`;
    tabs.reply(tab, 'art:portrait', { k: 'reply', id: 1, r: { picture } });
    tabs.push(tab, { k: 'push', c: 'art:portrait-changed', p: { payload: { picture } } });
    const [reply, push] = socket.got.slice(-2) as [
      { r: { picture: string } },
      { p: { payload: { picture: string } } }
    ];
    expect(reply.r.picture).toMatch(/^\/drawn\/[0-9a-f]{40}\.png$/);
    expect(push.p.payload.picture).toBe(reply.r.picture);
    expect(pictures.bytesOf(reply.r.picture.slice('/drawn/'.length))?.length).toBe(300);
  });
});

describe('the ping sweep', () => {
  const NEXT = 10_000;

  it('pings a tab and closes one that said nothing by the next sweep', () => {
    const { tabs } = open();
    const { socket } = join(tabs, FIRST);
    tabs.sweep(NEXT);
    expect(socket.pings).toBe(1);
    expect(socket.got.at(-1)).toMatchObject({ k: 'beat', next: NEXT });
    tabs.sweep(NEXT);
    expect(socket.closed).toEqual({ code: 1001, reason: 'no answer to ping' });
  });

  it('keeps a tab that answered the ping, acked or asked for something', () => {
    for (const say of [
      (socket: FakeSocket) => socket.onPong?.(),
      (socket: FakeSocket) => socket.say({ k: 'ack', n: 0 }),
      (socket: FakeSocket) => socket.say({ k: 'send', q: 1, c: 'session:input', a: [] })
    ]) {
      const { tabs } = open();
      const { socket } = join(tabs, FIRST);
      tabs.sweep(NEXT);
      say(socket);
      tabs.sweep(NEXT);
      expect(socket.closed).toBeNull();
      expect(socket.pings).toBe(2);
    }
  });

  it('leaves a tab to a backlog it is still taking, and judges it once the ping has left', () => {
    const { tabs, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    // A new window's first replies: more than leaves main at once.
    socket.draining = false;
    tabs.reply(tabOf(welcome.tab), 'sessions:attach', { k: 'reply', id: 1, r: 'x'.repeat(5000) });
    tabs.sweep(NEXT);
    expect(socket.pings).toBe(1);
    // The ping is behind the reply. The tab takes some of it each sweep and says nothing.
    for (let sweeps = 0; sweeps < 4; sweeps += 1) {
      socket.left += 1000;
      tabs.sweep(NEXT);
      expect(socket.closed).toBeNull();
    }
    expect(socket.pings).toBe(1);
    // Everything has left, the ping with it: it is owed one whole sweep, and no more.
    socket.left = socket.sent;
    tabs.sweep(NEXT);
    expect(socket.closed).toBeNull();
    tabs.sweep(NEXT);
    expect(socket.closed).toEqual({ code: 1001, reason: 'no answer to ping' });
  });

  it('closes a tab that stopped taking what is ahead of its ping', () => {
    const { tabs, tabOf } = open();
    const { socket, welcome } = join(tabs, FIRST);
    socket.draining = false;
    tabs.reply(tabOf(welcome.tab), 'sessions:attach', { k: 'reply', id: 1, r: 'x'.repeat(5000) });
    tabs.sweep(NEXT);
    socket.left += 1000;
    tabs.sweep(NEXT);
    expect(socket.closed).toBeNull();
    tabs.sweep(NEXT);
    expect(socket.closed).toEqual({ code: 1001, reason: 'stopped taking what it is sent' });
  });

  it('judges a tab that came back on its new socket alone', () => {
    const { tabs } = open();
    const first = join(tabs, FIRST);
    tabs.sweep(NEXT);
    first.socket.drop();
    const back = join(tabs, {
      k: 'hello',
      tab: first.welcome.tab,
      key: first.welcome.key,
      last: 0
    });
    tabs.sweep(NEXT);
    expect(back.socket.closed).toBeNull();
    expect(back.socket.pings).toBe(1);
  });
});
