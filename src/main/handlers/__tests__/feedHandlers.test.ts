import { describe, expect, it } from 'vitest';

import { EMPTY_AUTOMATION } from '../../../shared/automation';
import { Push, Send, type OnScreen } from '../../../shared/ipc';
import { EMPTY_ROOM_VERDICT } from '../../../shared/verdict';
import type { Caller, Handler } from '../../host/Host';
import { WindowRegistry } from '../../windows/WindowRegistry';
import { handleFeeds } from '../feedHandlers';

interface Sent {
  channel: string;
  payload: unknown;
}

const NOW: OnScreen = {
  automation: { ...EMPTY_AUTOMATION, enabled: true },
  verdict: EMPTY_ROOM_VERDICT,
  finds: []
};

/** One window on the real registry, the handlers over it, and what the window was sent. */
function wired(onScreen: (session: string) => OnScreen | null = () => NOW): {
  say(channel: string, ...args: unknown[]): void;
  registry: WindowRegistry;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const registry = new WindowRegistry();
  registry.add({
    id: 1,
    isDestroyed: () => false,
    send: (channel, payload) => sent.push({ channel, payload })
  });
  const handlers = new Map<string, Handler>();
  handleFeeds({
    transport: { on: (channel, handler) => void handlers.set(channel, handler) },
    windows: registry,
    onScreen
  });
  const caller: Caller = { windowId: 1, send: () => undefined };
  return {
    say: (channel, ...args) => void handlers.get(channel)!(caller, ...args),
    registry,
    sent
  };
}

describe('a window saying which characters it has on screen', () => {
  /* What a window holds of a character off screen is as old as the last push it was sent. */
  it('is sent what it missed while the character was off screen, as it stands now', () => {
    const { say, registry, sent } = wired();
    registry.toShowing(Push.automation, { session: 'thorn', payload: 'an old trace' }, false);
    registry.toShowing(Push.verdict, { session: 'thorn', payload: 'an old fight' }, false);
    expect(sent).toHaveLength(0);

    say(Send.showing, 'thorn', true);
    // The finds did not move, so the list is not sent again.
    expect(sent).toEqual([
      { channel: Push.automation, payload: { session: 'thorn', payload: NOW.automation } },
      { channel: Push.verdict, payload: { session: 'thorn', payload: NOW.verdict } }
    ]);
  });

  it('is kept sent them until it takes the character off screen', () => {
    const { say, registry, sent } = wired();
    say(Send.showing, 'thorn', true);
    registry.toShowing(Push.verdict, { session: 'thorn', payload: 'a fight' }, false);
    // Positive control: a push for the shown character arrives.
    expect(sent).toHaveLength(1);

    say(Send.showing, 'thorn', false);
    registry.toShowing(Push.verdict, { session: 'thorn', payload: 'a fight' }, false);
    expect(sent).toHaveLength(1);
  });

  it('is sent nothing made up for a character this client does not run', () => {
    const { say, registry, sent } = wired(() => null);
    registry.toShowing(Push.verdict, { session: 'shared-thorn', payload: 'a fight' }, false);
    say(Send.showing, 'shared-thorn', true);
    expect(sent).toHaveLength(0);
    // Positive control: the window is still counted as showing it.
    registry.toShowing(Push.verdict, { session: 'shared-thorn', payload: 'a fight' }, false);
    expect(sent).toHaveLength(1);
  });

  it('reads a payload that is no character as nothing', () => {
    const { say, registry, sent } = wired();
    say(Send.showing, 7, true);
    say(Send.everyBlock, null, true);
    expect(sent).toHaveLength(0);
    // Positive control: the same window does hear a push once it names a character.
    say(Send.everyBlock, 'thorn', true);
    registry.toBlockReaders(Push.block, { session: 'thorn', payload: 'a blow' }, false);
    expect(sent).toHaveLength(1);
  });

  it('keeps the line feed and the debug view on a flag each', () => {
    const { say, registry, sent } = wired();
    registry.attach(1, 'thorn');
    say(Send.diagnostics, true);
    registry.toDiagnostics(Push.line, { session: 'thorn', payload: 'framed' });
    registry.toDebugging(Push.debug, { session: 'thorn', payload: 'a record' });
    expect(sent.map((each) => each.channel)).toEqual([Push.line]);

    say(Send.debugFeed, true);
    say(Send.diagnostics, false);
    registry.toDiagnostics(Push.line, { session: 'thorn', payload: 'framed' });
    registry.toDebugging(Push.debug, { session: 'thorn', payload: 'a record' });
    expect(sent.map((each) => each.channel)).toEqual([Push.line, Push.debug]);
  });
});
