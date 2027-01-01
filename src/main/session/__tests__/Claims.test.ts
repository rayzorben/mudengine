import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { setTuning } from '../../app/tuning';
import { Claims } from '../Claims';
import { CommandQueue, type Intent } from '../../automation/CommandQueue';
import { REREAD_ROOM } from '../../../shared/commands';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

/** The queues a rig built, put down after each case. */
const queues: CommandQueue[] = [];

/**
 * A session's claims over a real queue, wired as the session wires it: the
 * realm's vocabulary answers the queue's `unavailable` (todo 767, so the
 * queue's own refusal is what `askWhereIAm` reports).
 */
function rig(options: { enabled?: boolean; connected?: boolean; unavailable?: boolean } = {}) {
  const vocabulary = { locateWord: 'rm' as string | null };
  const sent: Intent[] = [];
  const queue = new CommandQueue(
    { ...DEFAULT_CONFIG.automation, enabled: options.enabled ?? true },
    {
      send: (_command, intent) => void sent.push(intent),
      connected: () => options.connected ?? true,
      unavailable: () => options.unavailable ?? false
    }
  );
  queues.push(queue);
  const claims = new Claims(
    {
      tracker: {
        takeSettledByLocate: () => [],
        takeLateWords: () => [],
        staleProbe: () => null,
        expireStaleClaims: () => [],
        pendingMoves: 0,
        locateRefused: () => []
      },
      queue,
      combat: { noteMovePending: () => undefined },
      search: { movesSettled: () => undefined },
      vocabulary
    },
    { notice: () => undefined }
  );
  return { claims, queue, sent, vocabulary };
}

describe('Claims.askWhereIAm', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    setTuning(DEFAULT_INTERNAL.tuning);
  });
  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose();
    vi.useRealTimers();
    setTuning(DEFAULT_INTERNAL.tuning);
  });

  it('answers with the word it asked, expiring on the tuning’s clock (todo 762)', () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      session: { ...DEFAULT_INTERNAL.tuning.session, locateExpiresMs: 7_000 }
    });
    const { claims, sent } = rig();
    expect(claims.askWhereIAm()).toEqual({ asked: 'rm' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ command: 'rm', coalesceKey: 'loop-locate' });
    expect(sent[0]?.expiresAt).toBe(1_000_000 + 7_000);
  });

  // Two askers, one question: the second joins the ask still waiting, and it is asked.
  it('answers asked when it joins the same ask still waiting for credit', () => {
    const { claims, queue, sent } = rig();
    for (let spent = 0; spent < DEFAULT_CONFIG.automation.pacing.window; spent += 1) {
      queue.enqueue({ command: 'st', priority: 'probe' });
    }
    expect(claims.askWhereIAm()).toEqual({ asked: 'rm' });
    expect(claims.askWhereIAm()).toEqual({ asked: 'rm' });
    const waiting = queue.snapshot.pending.filter((intent) => intent.command === 'rm');
    expect(waiting).toHaveLength(1);
    expect(sent.every((intent) => intent.command === 'st')).toBe(true);
  });

  /*
   * The master switch holds automation's own locate; a person's press (the
   * Room card's button, play before a Goto) is a command for the realm and goes.
   */
  it('sends a person’s ask with automation off, and refuses the probe’s', () => {
    const { claims, sent } = rig({ enabled: false });
    expect(claims.askWhereIAm()).toEqual({ refused: 'switched-off' });
    expect(claims.askWhereIAm(undefined, 'user')).toEqual({ asked: 'rm' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ command: 'rm', priority: 'user' });
  });

  /*
   * Todo 762: a word the queue refused as one this realm lacks was reported as
   * asked, so `Locating` waited out its window and then said *Asked the realm
   * where you are with “rm”* about a command that never left.
   */
  it('answers unavailable when the queue refused the word as one this realm lacks', () => {
    const { claims, sent } = rig({ unavailable: true });
    expect(claims.askWhereIAm()).toEqual({ refused: 'unavailable' });
    expect(sent).toEqual([]);
  });

  it('answers unavailable, offering nothing, where the realm has no word', () => {
    const { claims, queue, vocabulary } = rig();
    vocabulary.locateWord = null;
    const offer = vi.spyOn(queue, 'offer');
    expect(claims.askWhereIAm()).toEqual({ refused: 'unavailable' });
    expect(offer).not.toHaveBeenCalled();
  });

  /*
   * Todo 767: automation off, a held screen or no socket, and the queue sent
   * nothing, yet the ask answered with the word as if it had gone, so
   * `Locating` waited out its window and the Room card's press said nothing.
   * The first case above is the positive control: the same ask, sent.
   */
  it('answers why the queue sent nothing: switched off, held, or no socket', () => {
    const off = rig({ enabled: false });
    expect(off.claims.askWhereIAm()).toEqual({ refused: 'switched-off' });
    expect(off.sent).toEqual([]);

    const held = rig();
    held.queue.hold('the stat screen');
    expect(held.claims.askWhereIAm()).toEqual({ refused: 'held' });
    expect(held.sent).toEqual([]);

    const offline = rig({ connected: false });
    expect(offline.claims.askWhereIAm()).toEqual({ refused: 'offline' });
    expect(offline.sent).toEqual([]);
  });
});

describe('Claims.settle', () => {
  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose();
  });

  it('asks the search again when a write-off clears the last move (rayzormajor, 2026-11-28)', () => {
    const tracker = {
      takeSettledByLocate: () => [],
      takeLateWords: () => [],
      staleProbe: () => null,
      expireStaleClaims: () => [] as { command: string; moved: boolean }[],
      pendingMoves: 2,
      locateRefused: () => []
    };
    const queue = new CommandQueue(DEFAULT_CONFIG.automation, {
      send: () => undefined,
      connected: () => true
    });
    queues.push(queue);
    const movesSettled = vi.fn();
    const claims = new Claims(
      {
        tracker,
        queue,
        combat: { noteMovePending: () => undefined },
        search: { movesSettled },
        vocabulary: { locateWord: null }
      },
      { notice: () => undefined }
    );

    // Moves still owed: nothing to ask yet.
    claims.settle('tick');
    expect(movesSettled).not.toHaveBeenCalled();

    tracker.expireStaleClaims = () => {
      tracker.pendingMoves = 0;
      return [
        { command: 'e', moved: true },
        { command: 's', moved: true }
      ];
    };
    claims.settle('tick');
    expect(movesSettled).toHaveBeenCalledTimes(1);

    // Nothing owed and nothing written off: the settle asks nothing.
    tracker.expireStaleClaims = () => [];
    claims.settle('tick');
    expect(movesSettled).toHaveBeenCalledTimes(1);
  });

  it('reads neither clock behind a block, which may be the answer (yang, 2026-12-11)', () => {
    const probed = vi.fn(() => ({ command: 'e', afterMs: 3000 }));
    const expired = vi.fn(() => [{ command: 'e', moved: true }]);
    const notices: string[] = [];
    const sent: Intent[] = [];
    const timed = new Claims(
      {
        tracker: {
          takeSettledByLocate: () => [],
          takeLateWords: () => [],
          staleProbe: probed,
          expireStaleClaims: expired,
          pendingMoves: 1,
          locateRefused: () => []
        },
        queue: { offer: (intent) => (sent.push(intent as Intent), 'queued') },
        combat: { noteMovePending: () => undefined },
        search: { movesSettled: () => undefined },
        vocabulary: { locateWord: 'rm' }
      },
      { notice: (message) => void notices.push(message) }
    );

    timed.settle('block');
    expect(probed).not.toHaveBeenCalled();
    expect(expired).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);

    // The same claims on the reconsider: the probe goes and the write-off is said.
    timed.settle('tick');
    expect(sent.map((intent) => intent.command)).toEqual(['rm']);
    expect(notices).toHaveLength(2);
  });

  it('says a teleport nobody asked the room of ran, never that nothing answered it', () => {
    const notices: string[] = [];
    const claims = new Claims(
      {
        tracker: {
          takeSettledByLocate: () => [],
          takeLateWords: () => [],
          staleProbe: () => null,
          expireStaleClaims: () => [{ command: 'sys go sil', moved: true, landed: true }],
          pendingMoves: 0,
          locateRefused: () => []
        },
        queue: { offer: () => 'queued' },
        combat: { noteMovePending: () => undefined },
        search: { movesSettled: () => undefined },
        vocabulary: { locateWord: null }
      },
      { notice: (message) => void notices.push(message) }
    );
    claims.settle('tick');
    expect(notices).toEqual([t('session.walk.landedUnasked', { command: 'sys go sil' })]);
  });

  /*
   * MajorBBS answers `touch crystal` with a sentence and no room, and from a
   * dark room nothing asked for one: Rayzor sent it again from the landing for
   * five hours (`2027-01-01_03-27-29_rayzormajor.log`, 10:12:19).
   */
  it('asks for the room with one Enter when a move is written off', () => {
    const sent: Intent[] = [];
    const lapsed = [{ command: 'touch crystal', moved: true }];
    const claims = new Claims(
      {
        tracker: {
          takeSettledByLocate: () => [],
          takeLateWords: () => [],
          staleProbe: () => null,
          expireStaleClaims: () => lapsed.splice(0),
          pendingMoves: 0,
          locateRefused: () => []
        },
        queue: { offer: (intent) => (sent.push(intent as Intent), 'queued') },
        combat: { noteMovePending: () => undefined },
        search: { movesSettled: () => undefined },
        vocabulary: { locateWord: null }
      },
      { notice: () => undefined }
    );
    claims.settle('tick');
    claims.settle('tick');
    expect(sent.map((intent) => intent.command)).toEqual([REREAD_ROOM]);
  });

  it('says a room came too late to be the way a typed word led', () => {
    const notices: string[] = [];
    const late = [{ command: 'pull rope', afterMs: 24_240 }];
    const claims = new Claims(
      {
        tracker: {
          takeSettledByLocate: () => [],
          takeLateWords: () => late.splice(0),
          staleProbe: () => null,
          expireStaleClaims: () => [],
          pendingMoves: 0,
          locateRefused: () => []
        },
        queue: { offer: () => 'queued' },
        combat: { noteMovePending: () => undefined },
        search: { movesSettled: () => undefined },
        vocabulary: { locateWord: 'rm' }
      },
      { notice: (message) => void notices.push(message) }
    );
    claims.settle('block');
    claims.settle('block');
    expect(notices).toEqual([
      t('session.walk.roomTooLateForWord', { command: 'pull rope', seconds: 24 })
    ]);
  });
});
