import { describe, expect, it } from 'vitest';

import { WindowRegistry, type WindowLike } from '../WindowRegistry';

interface Fake extends WindowLike {
  sent: { channel: string; payload: unknown }[];
  destroyed: boolean;
}

function fakeWindow(id: number): Fake {
  const window: Fake = {
    id,
    sent: [],
    destroyed: false,
    isDestroyed: () => window.destroyed,
    send: (channel, payload) => window.sent.push({ channel, payload })
  };
  return window;
}

describe('WindowRegistry', () => {
  it('sends the byte stream only to windows showing that session', () => {
    const registry = new WindowRegistry();
    const showing = fakeWindow(1);
    const other = fakeWindow(2);
    registry.add(showing);
    registry.add(other);
    registry.attach(showing.id, 'thorn');
    registry.attach(other.id, 'mara');

    registry.toAttached('session:data', { session: 'thorn', payload: 'bytes' });

    expect(showing.sent).toHaveLength(1);
    // The whole point: at four characters in combat, a window that is not
    // drawing a session must not pay to serialise its stream.
    expect(other.sent).toHaveLength(0);
  });

  it('sends coalesced facts to every window, attached or not', () => {
    const registry = new WindowRegistry();
    const showing = fakeWindow(1);
    const other = fakeWindow(2);
    registry.add(showing);
    registry.add(other);
    registry.attach(showing.id, 'thorn');

    // A tab rail renders vitals for characters whose terminals it is not
    // showing, so these cannot be gated on attachment.
    registry.toAll('session:character', { session: 'thorn', payload: {} });

    expect(showing.sent).toHaveLength(1);
    expect(other.sent).toHaveLength(1);
  });

  it('sends the line feed only to attached windows that asked for it', () => {
    const registry = new WindowRegistry();
    const reading = fakeWindow(1);
    const quiet = fakeWindow(2);
    registry.add(reading);
    registry.add(quiet);
    registry.attach(reading.id, 'thorn');
    registry.attach(quiet.id, 'thorn');
    registry.setDiagnostics(reading.id, true);

    registry.toDiagnostics('session:line', { session: 'thorn', payload: 'framed' });

    expect(reading.sent).toHaveLength(1);
    // The common case: the Stream card is hidden, so a window showing the
    // session must still not pay a serialisation per framed line.
    expect(quiet.sent).toHaveLength(0);

    // Interest without attachment is not enough either — the feed is still
    // the byte stream, addressed to windows drawing that session.
    registry.setDiagnostics(quiet.id, true);
    registry.detach(quiet.id, 'thorn');
    registry.toDiagnostics('session:line', { session: 'thorn', payload: 'framed' });
    expect(quiet.sent).toHaveLength(0);

    // And closing the feed closes it.
    registry.setDiagnostics(reading.id, false);
    registry.toDiagnostics('session:line', { session: 'thorn', payload: 'framed' });
    expect(reading.sent).toHaveLength(2);
  });

  /* A tab was sent every block of nine characters and read one in twenty (2026-12-14). */
  it('sends a block to every window where each reads it, else to those reading them all', () => {
    const registry = new WindowRegistry();
    const gameView = fakeWindow(1);
    const console = fakeWindow(2);
    registry.add(gameView);
    registry.add(console);
    registry.setEveryBlock(gameView.id, 'thorn', true);

    registry.toBlockReaders('session:block', { session: 'thorn', payload: 'a blow' }, false);
    registry.toBlockReaders('session:block', { session: 'mara', payload: 'a blow' }, false);
    // Positive control: the window reading every block of thorn got thorn's, and nobody mara's.
    expect(gameView.sent).toEqual([
      { channel: 'session:block', payload: { session: 'thorn', payload: 'a blow' } }
    ]);
    expect(console.sent).toHaveLength(0);

    // Talk, and what may raise a notice, is every window's.
    registry.toBlockReaders('session:block', { session: 'mara', payload: 'gossip' }, true);
    expect(gameView.sent).toHaveLength(2);
    expect(console.sent).toHaveLength(1);

    // And a view put away stops the rest.
    registry.setEveryBlock(gameView.id, 'thorn', false);
    registry.toBlockReaders('session:block', { session: 'thorn', payload: 'a blow' }, false);
    expect(gameView.sent).toHaveLength(2);
  });

  /* A tab was sent nine characters' traces, fight results and finds and draws one's (2026-12-15). */
  it('sends what a character’s cards draw to the windows with it on screen', () => {
    const registry = new WindowRegistry();
    const showing = fakeWindow(1);
    const elsewhere = fakeWindow(2);
    registry.add(showing);
    registry.add(elsewhere);
    registry.setShowing(showing.id, 'thorn', true);

    registry.toShowing('session:verdict', { session: 'thorn', payload: 'a fight' }, false);
    registry.toShowing('session:verdict', { session: 'mara', payload: 'a fight' }, false);
    // Positive control: the window with thorn on screen got thorn's, and nobody mara's.
    expect(showing.sent).toEqual([
      { channel: 'session:verdict', payload: { session: 'thorn', payload: 'a fight' } }
    ]);
    expect(elsewhere.sent).toHaveLength(0);

    // A trace that moves what the tab rail reads is every window's.
    registry.toShowing('automation:trace', { session: 'mara', payload: 'slow' }, true);
    expect(showing.sent).toHaveLength(2);
    expect(elsewhere.sent).toHaveLength(1);

    // A window reading every block of a character does not have it on screen by that.
    registry.setEveryBlock(elsewhere.id, 'thorn', true);
    registry.toShowing('session:verdict', { session: 'thorn', payload: 'a fight' }, false);
    expect(showing.sent).toHaveLength(3);
    expect(elsewhere.sent).toHaveLength(1);

    // And a character taken off screen stops them.
    registry.setShowing(showing.id, 'thorn', false);
    registry.toShowing('session:verdict', { session: 'thorn', payload: 'a fight' }, false);
    expect(showing.sent).toHaveLength(3);
  });

  /* Festus's finds are 500 KB: sent on every change of tab they would cost more than they did. */
  it('answers a window putting a character on screen only the channels it missed', () => {
    const registry = new WindowRegistry();
    const window = fakeWindow(1);
    registry.add(window);

    // Nothing was pushed while thorn was off screen, so nothing is owed.
    expect(registry.setShowing(window.id, 'thorn', true)).toEqual([]);
    registry.setShowing(window.id, 'thorn', false);

    registry.toShowing('session:verdict', { session: 'thorn', payload: 'a fight' }, false);
    registry.toShowing('session:verdict', { session: 'thorn', payload: 'another' }, false);
    registry.toShowing('automation:trace', { session: 'thorn', payload: 'a cast' }, false);
    registry.toShowing('world:finds', { session: 'mara', payload: [] }, false);
    // A trace sent to every window is one this window holds.
    registry.toShowing('automation:trace', { session: 'thorn', payload: 'slow' }, true);
    expect(window.sent).toHaveLength(1);
    expect(registry.setShowing(window.id, 'thorn', true)).toEqual(['session:verdict']);
    // Owed once: on screen it is sent each as it comes.
    registry.setShowing(window.id, 'thorn', false);
    expect(registry.setShowing(window.id, 'thorn', true)).toEqual([]);

    // An attach hands everything over as it stands, and a detach drops the view.
    expect(registry.setShowing(window.id, 'mara', false)).toEqual([]);
    registry.attach(window.id, 'mara');
    expect(registry.setShowing(window.id, 'mara', true)).toEqual([]);
    // And a window that is gone is owed nothing.
    expect(registry.setShowing(99, 'thorn', true)).toEqual([]);
  });

  it('stops delivering once a window detaches', () => {
    const registry = new WindowRegistry();
    const window = fakeWindow(1);
    registry.add(window);
    registry.attach(window.id, 'thorn');
    registry.detach(window.id, 'thorn');

    registry.toAttached('session:data', { session: 'thorn', payload: 'bytes' });

    expect(window.sent).toHaveLength(0);
    expect(registry.viewers('thorn')).toEqual([]);
  });

  it('drops a destroyed window rather than sending to it', () => {
    const registry = new WindowRegistry();
    const window = fakeWindow(1);
    registry.add(window);
    registry.attach(window.id, 'thorn');

    // `closed` is not guaranteed to have fired before the next push, and
    // sending to a destroyed webContents throws.
    window.destroyed = true;
    registry.toAttached('session:data', { session: 'thorn', payload: 'bytes' });
    registry.toAll('config:changed', {});

    expect(window.sent).toHaveLength(0);
    expect(registry.size).toBe(0);
  });

  it('reports every window showing a session', () => {
    const registry = new WindowRegistry();
    const a = fakeWindow(1);
    const b = fakeWindow(2);
    registry.add(a);
    registry.add(b);
    registry.attach(a.id, 'thorn');
    registry.attach(b.id, 'thorn');

    expect(registry.viewers('thorn').sort()).toEqual([1, 2]);
    expect(registry.attachments(a.id)).toEqual(['thorn']);
  });
});
