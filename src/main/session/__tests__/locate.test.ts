import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { setTuning } from '../../app/tuning';
import { CommandQueue, type Intent } from '../../automation/CommandQueue';
import { Claims } from '../Claims';
import { Locating } from '../Locating';
import { Vocabulary } from '../Vocabulary';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { StaleProbe } from '../../parse/expectations';
import type { Block } from '../../../shared/blocks';
import type { LocateWord } from '../../../shared/locate';

/**
 * The realm's word for where am I, read through (todo 811): the three units
 * that ask — `Vocabulary` choosing the word, `Claims` sending it, `Locating`
 * waiting on it and answering the Room card's button — wired as the session
 * wires them over a real queue, with only the tracker faked.
 */
const UNPLACED: CharacterState = {
  ...EMPTY_CHARACTER,
  phase: 'in-game',
  room: { ...EMPTY_CHARACTER.room, name: 'Dark Corridor', map: null, number: null }
};

/** The queues a rig built, put down after each case. */
const queues: CommandQueue[] = [];

function rig(initial: LocateWord, enabled = true) {
  let word = initial;
  const sent: Intent[] = [];
  const notice = vi.fn();
  // Past the flat clock on purpose: the notice quotes the clock the claim was named on.
  const staleProbe = vi.fn((_now: number): StaleProbe | null => ({ command: 'n', afterMs: 4030 }));
  const tracker = {
    current: UNPLACED,
    useFamily: vi.fn(),
    takeSettledByLocate: () => [],
    takeLateWords: () => [],
    staleProbe,
    expireStaleClaims: () => [],
    pendingMoves: 0,
    locateRefused: () => []
  };
  let claims: Claims | null = null;
  const vocabulary = new Vocabulary(
    {
      tracker,
      errands: { forgetFitness: vi.fn() },
      world: undefined,
      words: () => ({ locate: word, coins: {}, lootboxes: false })
    },
    { locateRefused: () => claims?.locateRefused(), notice }
  );
  // The session's wiring: the vocabulary answers the queue's `unavailable`.
  const queue = new CommandQueue(
    { ...DEFAULT_CONFIG.automation, enabled },
    {
      send: (_command, intent) => void sent.push(intent),
      unavailable: (command) => vocabulary.wordUnavailable(command)
    }
  );
  queues.push(queue);
  claims = new Claims(
    {
      tracker,
      queue,
      combat: { noteMovePending: vi.fn() },
      search: { movesSettled: vi.fn() },
      vocabulary
    },
    { notice }
  );
  const locating = new Locating({ tracker, claims }, { notice });
  const set = (next: LocateWord): void => {
    word = next;
  };
  return { vocabulary, claims, locating, sent, notice, staleProbe, set };
}

describe('the realm’s word for where am I', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setTuning(DEFAULT_INTERNAL.tuning);
  });
  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose();
    vi.useRealTimers();
  });

  it('asks with `rm` where the realm says `rm`, under the one locate key', () => {
    const { claims, sent } = rig('rm');
    expect(claims.askWhereIAm()).toEqual({ asked: 'rm' });
    expect(sent).toContainEqual(
      expect.objectContaining({ command: 'rm', coalesceKey: 'loop-locate' })
    );
  });

  it('asks nothing, and sends nothing, where the realm says `none`', () => {
    const { claims, sent } = rig('none');
    expect(claims.askWhereIAm()).toEqual({ refused: 'unavailable' });
    expect(sent).toEqual([]);
  });

  /*
   * The queue's one gate for a word the realm lacks refuses the entry list's
   * `rm` too, since `onEnterRealm` ships with it (811, review); the player's
   * own typing is not gated there.
   */
  it('refuses any automated `rm` under `none`, and none under `rm`', () => {
    expect(rig('none').vocabulary.wordUnavailable('rm')).toBe(true);
    expect(rig('rm').vocabulary.wordUnavailable('rm')).toBe(false);
    expect(rig('none').vocabulary.wordUnavailable('st')).toBe(false);
  });

  it('probes a stale step with the word, and not at all under `none`', () => {
    const positive = rig('rm');
    vi.advanceTimersByTime(1);
    positive.claims.settle('tick');
    expect(positive.sent).toContainEqual(
      expect.objectContaining({ command: 'rm', coalesceKey: 'stale-probe' })
    );
    expect(positive.notice).toHaveBeenCalledWith(
      t('session.walk.claimProbed', { command: 'n', seconds: 4 })
    );

    const { claims, sent, staleProbe } = rig('none');
    claims.settle('tick');
    expect(sent).toEqual([]);
    // Not even marked probed: a probe that cannot be sent is not one owed.
    expect(staleProbe).not.toHaveBeenCalled();
  });

  it('lets a Goto or a Loop plan at once under `none`, with nothing asked or waited on', async () => {
    const { locating, sent, notice } = rig('none');
    expect(await locating.placed()).toBe(false);
    expect(sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(notice).not.toHaveBeenCalled();
  });

  it('follows the setting as it is reloaded, never a copy taken at the start', () => {
    const { claims, sent, set } = rig('none');
    expect(claims.askWhereIAm()).toEqual({ refused: 'unavailable' });
    set('rm');
    expect(claims.askWhereIAm()).toEqual({ asked: 'rm' });
    expect(sent).toHaveLength(1);
  });

  describe('the Room card’s button', () => {
    it('asks through the one locate ask, as a card asking', () => {
      const { locating, sent, notice } = rig('rm');
      expect(locating.ask()).toBe(true);
      expect(sent).toContainEqual(
        expect.objectContaining({
          command: 'rm',
          coalesceKey: 'loop-locate',
          reason: t('session.probe.askedFromCard')
        })
      );
      expect(notice).not.toHaveBeenCalled();
    });

    it('is refused out loud where the realm says `none`', () => {
      const { locating, sent, notice } = rig('none');
      expect(locating.ask()).toBe(false);
      expect(sent).toEqual([]);
      expect(notice).toHaveBeenCalledWith(t('session.loop.locateNone'));
    });

    it('is refused out loud where the realm refused the word', () => {
      const { vocabulary, locating, sent, notice } = rig('rm');
      vocabulary.noteWordMissing('rm');
      notice.mockClear();
      expect(locating.ask()).toBe(false);
      expect(sent).toEqual([]);
      expect(notice).toHaveBeenCalledWith(t('session.loop.locateNone'));
    });

    /*
     * The press is a person's command, so Automation off does not hold it
     * (2026-10-20): it goes at `user`, which the master switch exempts. Todo
     * 767's refusal path still answers the queue's other refusals above.
     */
    it('sends the press with Automation switched off, as the person’s own command', () => {
      const { locating, sent, notice } = rig('rm', false);
      expect(locating.ask()).toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ command: 'rm', priority: 'user' });
      expect(notice).not.toHaveBeenCalled();
    });
  });
});

/*
 * The quest run asks `lacks` before reading a counter (Yang, 2026-11-13):
 * the same answer the queue gives, with nothing retired and nothing said.
 */
describe('a word the server lineage lacks', () => {
  beforeEach(() => setTuning(DEFAULT_INTERNAL.tuning));
  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose();
  });

  const MAJORMUD_MENU: Block = {
    seq: 1,
    at: 0,
    type: 'prompt-menu',
    domain: 'session',
    groups: { realm: 'MAJORMUD' },
    text: '',
    terminator: 'newline',
    confidence: 1
  };

  it('says a MajorMUD server lacks `death` without retiring it or saying so', () => {
    const { vocabulary, notice } = rig('rm');
    expect(vocabulary.lacks('death')).toBe(false);
    vocabulary.noteFamily(MAJORMUD_MENU);
    notice.mockClear();
    expect(vocabulary.lacks('death')).toBe(true);
    expect(vocabulary.lacks('st')).toBe(false);
    expect(notice).not.toHaveBeenCalled();
    expect(vocabulary.wordUnavailable('death')).toBe(true);
    expect(notice).toHaveBeenCalledTimes(1);
  });

  /*
   * OmniverseBBS answers `abil` (Yang, 2026-12-24) and MajorBBS says `Your
   * command had no effect.` (yangmajor, 2026-12-18): both print `[MAJORMUD]:`.
   */
  it('lets a MajorMUD server be asked `abil`, until it refuses the bare word', () => {
    const { vocabulary, notice } = rig('rm');
    vocabulary.noteFamily(MAJORMUD_MENU);
    expect(vocabulary.wordUnavailable('abil')).toBe(false);
    // One id with no answer says nothing about the word.
    vocabulary.noteNoEffectMissing('abil 999');
    expect(vocabulary.wordUnavailable('abil 126')).toBe(false);
    expect(notice).not.toHaveBeenCalled();
    vocabulary.noteNoEffectMissing('abil');
    expect(vocabulary.wordUnavailable('abil 126')).toBe(true);
    expect(notice).toHaveBeenCalledTimes(1);
  });
});
