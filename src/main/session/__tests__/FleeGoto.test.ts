import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { setTuning, tuning } from '../../app/tuning';
import type { Intent } from '../../automation/CommandQueue';
import { FleeGoto } from '../FleeGoto';
import { blockOf } from '../../../shared/__tests__/blocks';
import type { BlockType } from '../../../shared/blocks';
import { BREAK } from '../../../shared/commands';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RealmFamily
} from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

/*
 * The wire this reads (todo 813's probe, orohost):
 * - a sysop mid-fight: `sys go 1 297` → `Bank of Godfrey` ~100ms later, then
 *   `*Combat Off*` (`logs/2026-09-04_12-28-42_main.mudcap.jsonl`, +97ms/+287ms);
 * - a player: `Your command had no effect.` (`probe:goto -- --as probe`).
 */
const LAIR = { ...EMPTY_CHARACTER.room, name: 'Black Cave, Glowing Tunnel', map: 1, number: 1765 };
const BANK = { ...EMPTY_CHARACTER.room, name: 'Bank of Godfrey', map: 1, number: 297 };

function fighting(hp: number | null, extra: Partial<CharacterState> = {}): CharacterState {
  return {
    ...EMPTY_CHARACTER,
    phase: 'in-game',
    inCombat: true,
    room: LAIR,
    vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100 },
    combat: { ...EMPTY_CHARACTER.combat, attackers: ['fat cave lizard'] },
    ...extra
  };
}

function settings(
  fleeGoto: Partial<AutomationConfig['safety']['fleeGoto']> = {},
  retreat: Partial<AutomationConfig['safety']['retreat']> = {}
): AutomationConfig {
  const safety = DEFAULT_CONFIG.automation.safety;
  return {
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    safety: {
      ...safety,
      retreat: { ...safety.retreat, ...retreat },
      fleeGoto: {
        enabled: true,
        belowHealth: 0.2,
        command: 'sys go 1 297',
        resume: true,
        inParty: true,
        ...fleeGoto
      }
    }
  };
}

function rig(config: AutomationConfig = settings()) {
  const tracker = {
    current: fighting(15),
    pendingMoves: 0,
    hintTeleport: vi.fn(),
    noteFumbled: vi.fn()
  };
  /** The teleport and the panic call; the `break` ahead of a teleport is in `order` only. */
  const sent: Intent[] = [];
  /** Every command in the order proposed, `break` included. */
  const order: string[] = [];
  const queue = {
    enqueue: vi.fn((intent: Intent) => {
      order.push(intent.command);
      return intent.command === BREAK || sent.push(intent) > 0;
    })
  };
  const travel = {
    escapeUnanswered: false,
    landings: 0,
    leavingHarm: false,
    followedIn: () => false,
    teleportSent: vi.fn(),
    teleportRefused: vi.fn(),
    teleportLanded: vi.fn()
  };
  const noteSafety = vi.fn();
  const grounded = { down: false };
  const harm = { spell: null as string | null };
  /** Whether a monster still here swung lately (`HangUpWatch.swungHere`). */
  const blows = { swung: false };
  const notice = vi.fn();
  /** The lineage the wire has told; unread until a test says. */
  const realm = { family: null as RealmFamily | null };
  let current = config;
  const flee = new FleeGoto(
    {
      ...{ tracker, queue, travel, publisher: { noteSafety }, grounded },
      roomHazards: { hurtsHere: () => harm.spell },
      signs: { monsterSwung: () => blows.swung }
    },
    { config: () => current, family: () => realm.family, notice }
  );
  /** The byte leaves: the queue's own `onSent`. */
  const leave = (): void => sent.findLast((intent) => intent.onSent !== undefined)?.onSent?.();
  /** A line the realm sends, after the echo of the command it answers (default: ours). */
  const answer = (
    type: BlockType,
    text: string,
    room = tracker.current.room,
    echo: string | null = 'sys go 1 297'
  ): void => {
    tracker.current = { ...tracker.current, room };
    flee.settle(blockOf(type, text, {}, Date.now()), echo);
  };
  const reconfigure = (next: AutomationConfig): void => {
    current = next;
  };
  return {
    ...{ flee, tracker, sent, order, queue, travel, noteSafety, grounded, notice, leave, answer },
    ...{ reconfigure, harm, realm, blows }
  };
}

describe('FleeGoto', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    setTuning(DEFAULT_INTERNAL.tuning);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the realm’s command, literally, in the emergency band below its floor', () => {
    const { flee, tracker, sent, travel, notice } = rig();
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      command: 'sys go 1 297',
      priority: 'emergency',
      decision: 'teleport'
    });
    // Broken off as the walked escape breaks it off.
    expect(travel.teleportSent).toHaveBeenCalledWith(Date.now());
    expect(notice).toHaveBeenCalledWith(
      t('session.safety.teleporting', {
        command: 'sys go 1 297',
        why: t('session.safety.whyHealth', { percent: '15%' })
      }),
      'teleport'
    );
    // Once: the next status line does not send it again while it is unanswered.
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
  });

  /* Todo 20261103-0140-01: Vaelor went from 63 to -4 in the Silver River after the fight. */
  it('goes below its floor out of a fight in a room that hurts, and not in one that does not', () => {
    const { flee, tracker, sent, harm, travel } = rig();
    tracker.current = { ...fighting(15), inCombat: false, combat: EMPTY_CHARACTER.combat };
    flee.consider(tracker.current);
    expect(sent).toEqual([]);
    harm.spell = 'river damage';
    // Not across a step out of the room, which is answered first.
    travel.leavingHarm = true;
    flee.consider(tracker.current);
    expect(sent).toEqual([]);
    travel.leavingHarm = false;
    flee.consider(tracker.current);
    expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
  });

  /*
   * Yang on OmniverseBBS, 2026-12-16 15:59:05: a run with auto-combat off,
   * bitten to 86 of 285 by a silver cobra that followed into the next room.
   * Each room cleared the attackers and the cobra only walked in, so the state
   * showed no fight, and the walker's step was on the wire on every line.
   */
  describe('a run with auto-combat off', () => {
    const bitten = (): CharacterState => ({
      ...fighting(15),
      inCombat: false,
      combat: EMPTY_CHARACTER.combat
    });

    it('goes under a monster here that swung lately, and not without one', () => {
      const { flee, tracker, sent, blows } = rig();
      tracker.current = bitten();
      flee.consider(tracker.current);
      expect(sent).toEqual([]);
      blows.swung = true;
      flee.consider(tracker.current);
      expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
    });

    it('is due across a step on the wire, so the step can wait for it', () => {
      const { flee, tracker, sent, blows } = rig();
      tracker.current = bitten();
      expect(flee.due(tracker.current)).toBe(false);
      blows.swung = true;
      tracker.pendingMoves = 1;
      expect(flee.due(tracker.current)).toBe(true);
      // The move is answered first: nothing goes across it.
      flee.consider(tracker.current);
      expect(sent).toEqual([]);
      tracker.pendingMoves = 0;
      flee.consider(tracker.current);
      expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
      // And stays due while it flies, so no step is sent behind it.
      expect(flee.due(tracker.current)).toBe(true);
    });

    it('is not due above its floor, or where it would be refused', () => {
      const { flee, tracker, blows, reconfigure } = rig();
      blows.swung = true;
      tracker.current = { ...bitten(), vitals: { ...bitten().vitals, hp: 30 } };
      expect(flee.due(tracker.current)).toBe(false);
      tracker.current = bitten();
      reconfigure(settings({ command: '' }));
      expect(flee.due(tracker.current)).toBe(false);
      reconfigure(settings({ enabled: false }));
      expect(flee.due(tracker.current)).toBe(false);
    });
  });

  /* Todo 61: MegaMUD's `@panic!`, the leader's word to the party it is leaving. */
  describe('leading a party', () => {
    const member = partyMember('Brakkle', { health: 0.8 });
    const leading = (): CharacterState =>
      fighting(15, {
        name: 'Rayzor',
        party: { ...EMPTY_CHARACTER.party, following: null, members: [member] }
      });

    it('says @panic! to the party in the same band, before the teleport', () => {
      const { flee, sent } = rig();
      flee.consider(leading());
      expect(sent.map((intent) => [intent.command, intent.priority])).toEqual([
        ['.@panic!', 'emergency'],
        ['sys go 1 297', 'emergency'],
        ['party', 'probe']
      ]);
    });

    it('says nothing with Say @panic off, or with only an invitation out', () => {
      const off = settings();
      const quiet = rig({ ...off, party: { ...off.party, sayPanic: false } });
      quiet.flee.consider(leading());
      const invited = rig();
      invited.flee.consider(
        fighting(15, {
          name: 'Rayzor',
          party: { ...EMPTY_CHARACTER.party, members: [{ ...member, invited: true }] }
        })
      );
      // Positive control: each sent its teleport, and the party list where somebody is led.
      expect(quiet.sent.map((intent) => intent.command)).toEqual(['sys go 1 297', 'party']);
      expect(invited.sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
    });
  });

  /*
   * The user, 2026-11-30: Soul, standing in Golden Spire, Library with no walk
   * or loop running, was refused at 15% and died. Only a party keeps it, and
   * only with Teleport in a Party off.
   */
  describe('with Teleport in a Party off', () => {
    const off = settings({ inParty: false });
    const refusal = t('session.safety.teleportNot', {
      why: t('session.safety.whyHealth', { percent: '15%' }),
      refused: t('session.safety.teleportInParty')
    });
    const party = (following: string | null): CharacterState['party'] => ({
      ...EMPTY_CHARACTER.party,
      following,
      members: following === null ? [partyMember('Brakkle', { health: 0.8 })] : []
    });

    it.each([
      ['leading', null],
      ['following', 'Nito']
    ])('sends nothing while %s a party, and says why once', (_, following) => {
      const { flee, sent, notice, noteSafety } = rig(off);
      const state = fighting(15, { name: 'Rayzor', party: party(following) });
      flee.consider(state);
      flee.consider(state);
      expect(sent).toEqual([]);
      expect(notice).toHaveBeenCalledTimes(1);
      expect(notice).toHaveBeenCalledWith(refusal, 'teleport');
      expect(noteSafety).toHaveBeenCalledTimes(1);
    });

    it('still teleports a character alone', () => {
      const { flee, tracker, sent } = rig(off);
      flee.consider(tracker.current);
      expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
    });
  });

  it('sends nothing above its floor, nor on an unknown figure, nor out of a fight', () => {
    const { flee, sent } = rig();
    flee.consider(fighting(25));
    flee.consider(fighting(null));
    flee.consider(fighting(15, { inCombat: false, combat: EMPTY_CHARACTER.combat }));
    expect(sent).toHaveLength(0);
    // Positive control: the same rig below its floor in a fight sends.
    flee.consider(fighting(15));
    expect(sent).toHaveLength(1);
  });

  it('is the tier below the retreat: never above its floor, never across its move', () => {
    const { flee, sent, travel, tracker } = rig(
      settings({ belowHealth: 0.5 }, { enabled: true, belowHealth: 0.3 })
    );
    flee.consider(fighting(40));
    travel.escapeUnanswered = true;
    flee.consider(fighting(15));
    travel.escapeUnanswered = false;
    tracker.pendingMoves = 1;
    flee.consider(fighting(15));
    expect(sent).toHaveLength(0);
    // Positive control: the retreat answered, the move landed, still below both floors.
    tracker.pendingMoves = 0;
    flee.consider(fighting(15));
    expect(sent).toHaveLength(1);
  });

  it('never acts on a character lying mortally wounded', () => {
    const { flee, sent, grounded } = rig();
    grounded.down = true;
    flee.consider(fighting(-3));
    grounded.down = false;
    flee.consider(fighting(-3, { mortallyWounded: true }));
    expect(sent).toHaveLength(0);
    // Positive control: up again, it goes.
    flee.consider(fighting(5));
    expect(sent).toHaveLength(1);
  });

  it('records the landing as acted when a new room answers', () => {
    const { flee, tracker, noteSafety, leave, answer, notice, travel } = rig();
    flee.consider(tracker.current);
    leave();
    answer('room-name', 'Bank of Godfrey', BANK);
    expect(noteSafety).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'teleport', acted: true })
    );
    // The fight left behind is fled, by the walked escape's own bookkeeping.
    expect(travel.teleportLanded).toHaveBeenCalledWith(LAIR, Date.now(), []);
    expect(travel.teleportRefused).not.toHaveBeenCalled();
    // Settled: nothing further is said when the deadline would have passed.
    vi.advanceTimersByTime(tuning().session.retreatPatienceMs + 1);
    answer('status-line', '[HP=15]:', BANK);
    expect(notice).toHaveBeenCalledTimes(1);
  });

  /*
   * Rayzor's wire, MajorBBS 2026-12-22 16:39: following Soul, `sys go sil`
   * landed him in the Halls of the Dead out of the party with no line saying so.
   */
  it('asks for the party list when a follower lands', () => {
    const { flee, tracker, sent, leave, answer, notice } = rig();
    tracker.current = fighting(15, {
      party: { ...EMPTY_CHARACTER.party, following: 'Soul', members: [partyMember('Soul')] }
    });
    flee.consider(tracker.current);
    leave();
    expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
    answer('room-name', 'Bank of Godfrey', BANK);
    expect(sent.at(-1)).toMatchObject({
      command: DEFAULT_CONFIG.automation.onPartyChange,
      decision: 'party-change'
    });
    expect(notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportLeftParty', { leader: 'Soul' }),
      'teleport'
    );
  });

  it('asks for no party list when a character following nobody lands', () => {
    const { flee, tracker, sent, leave, answer, noteSafety } = rig();
    flee.consider(tracker.current);
    leave();
    answer('room-name', 'Bank of Godfrey', BANK);
    // Positive control: the landing was read.
    expect(noteSafety).toHaveBeenLastCalledWith(expect.objectContaining({ acted: true }));
    expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
  });

  it('reads a refusal only after the byte left, and keeps it for the connection', () => {
    const { flee, tracker, sent, leave, answer, notice, noteSafety, travel } = rig();
    flee.consider(tracker.current);
    // Before the send: somebody else's answer.
    answer('command-no-effect', 'Your command had no effect.');
    expect(noteSafety).not.toHaveBeenCalled();
    leave();
    // After it, echoed against another command: that command's refusal.
    answer('command-no-effect', 'Your command had no effect.', undefined, 'c mend');
    expect(noteSafety).not.toHaveBeenCalled();
    answer('command-no-effect', 'Your command had no effect.');
    // The fight is not stood down for a teleport that is not happening.
    expect(travel.teleportRefused).toHaveBeenCalledWith(Date.now());
    expect(notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportRefused', {
        command: 'sys go 1 297',
        answer: 'Your command had no effect.'
      }),
      'teleport'
    );
    expect(noteSafety).toHaveBeenLastCalledWith(
      expect.objectContaining({ acted: false, refused: 'Your command had no effect.' })
    );
    // Not sent again: said once this fight instead.
    vi.advanceTimersByTime(DEFAULT_CONFIG.automation.safety.retreat.cooldownMs);
    flee.consider(tracker.current);
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
    expect(notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportNot', {
        why: t('session.safety.whyHealth', { percent: '15%' }),
        refused: t('session.safety.teleportRefusedBefore', { command: 'sys go 1 297' })
      }),
      'teleport'
    );
    // Positive control: a reconnect forgets it, and it is tried again.
    flee.reset();
    flee.consider(tracker.current);
    expect(sent).toHaveLength(2);
  });

  it('drops out loud on a death, and gives up out loud on silence', () => {
    const killed = rig();
    killed.flee.consider(killed.tracker.current);
    killed.leave();
    killed.answer('user-dies', 'You die.');
    expect(killed.notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportDropped', { command: 'sys go 1 297' }),
      'teleport'
    );

    const silent = rig();
    silent.flee.consider(silent.tracker.current);
    silent.leave();
    vi.advanceTimersByTime(tuning().session.retreatPatienceMs);
    silent.answer('status-line', '[HP=15]:');
    // Positive control: still waiting at the deadline itself; past it, said.
    expect(silent.notice).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    silent.answer('status-line', '[HP=15]:');
    expect(silent.notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportGaveUp', {
        command: 'sys go 1 297',
        seconds: Math.round(tuning().session.retreatPatienceMs / 1000)
      }),
      'teleport'
    );
  });

  it('goes instead of a run, and lets one go once the realm has not answered it', () => {
    const { flee, tracker, leave } = rig(settings({}, { cooldownMs: 3000 }));
    expect(flee.insteadOfRun(tracker.current)).toBe(true);
    flee.consider(tracker.current);
    leave();
    expect(flee.insteadOfRun(tracker.current)).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(flee.insteadOfRun(tracker.current)).toBe(false);
    // Given up, the run keeps its turn for the cooldown before the teleport goes again.
    vi.advanceTimersByTime(tuning().session.retreatPatienceMs);
    flee.consider(tracker.current);
    expect(flee.insteadOfRun(tracker.current)).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(flee.insteadOfRun(tracker.current)).toBe(true);
  });

  /*
   * A room that does not exist (todo 766), in the shapes the wire gives it.
   * The realm may repaint a bare prompt between the echo and its answer
   * (`logs/2026-08-30_20-57-36_main.mudcap.jsonl`, `Map and/or Room not
   * found`), which clears `SessionManager.answering`; and it may glue the
   * answer to the prompt, where the tail reads as the echo
   * (`2026-09-19_00-44-05_vaelor2.mudcap.jsonl`, `Command not allowed in live
   * realm.`). Each `answer` is handed `answering` as it stood before the block.
   */
  it('reads a bad room at once across a bare prompt, and keeps it for the connection', () => {
    const { flee, tracker, sent, leave, answer, notice, noteSafety, travel } = rig();
    flee.consider(tracker.current);
    leave();
    // Positive control: echoed against another command, it is that command's.
    answer('command-echo', 'c mend', undefined, null);
    answer('status-line', '[HP=15]:', undefined, 'c mend');
    answer('sys-refused', 'Map and/or Room not found', undefined, null);
    expect(travel.teleportRefused).not.toHaveBeenCalled();
    answer('command-echo', 'sys go 1 297', undefined, null);
    answer('status-line', '[HP=15]:', undefined, 'sys go 1 297');
    answer('sys-refused', 'Map and/or Room not found', undefined, null);
    // At once, not at the give-up: no time has passed.
    expect(travel.teleportRefused).toHaveBeenCalledWith(Date.now());
    expect(notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportRefused', {
        command: 'sys go 1 297',
        answer: 'Map and/or Room not found'
      }),
      'teleport'
    );
    expect(noteSafety).toHaveBeenLastCalledWith(
      expect.objectContaining({ acted: false, refused: 'Map and/or Room not found' })
    );
    vi.advanceTimersByTime(DEFAULT_CONFIG.automation.safety.retreat.cooldownMs);
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
    expect(notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportNot', {
        why: t('session.safety.whyHealth', { percent: '15%' }),
        refused: t('session.safety.teleportRefusedBefore', { command: 'sys go 1 297' })
      }),
      'teleport'
    );
    // Positive control: a reconnect forgets it.
    flee.reset();
    flee.consider(tracker.current);
    expect(sent).toHaveLength(2);
  });

  it('reads a refusal glued to the prompt as this teleport’s, not as an echo of itself', () => {
    const { flee, tracker, sent, leave, answer, travel } = rig();
    flee.consider(tracker.current);
    leave();
    const refusal = 'Command not allowed in live realm.';
    answer('command-echo', 'sys go 1 297', undefined, null);
    answer('status-line', `[HP=15]:${refusal}`, undefined, 'sys go 1 297');
    // Positive control: still waiting on the prompt the refusal is glued to.
    expect(travel.teleportRefused).not.toHaveBeenCalled();
    answer('sys-refused', refusal, undefined, refusal);
    expect(travel.teleportRefused).toHaveBeenCalledWith(Date.now());
    vi.advanceTimersByTime(DEFAULT_CONFIG.automation.safety.retreat.cooldownMs);
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
  });

  it('takes an unechoed refusal as this attempt’s, without keeping it for the connection', () => {
    const { flee, tracker, sent, leave, answer } = rig();
    flee.consider(tracker.current);
    leave();
    answer('command-no-effect', 'Your command had no effect.', undefined, null);
    vi.advanceTimersByTime(DEFAULT_CONFIG.automation.safety.retreat.cooldownMs);
    flee.consider(tracker.current);
    expect(sent).toHaveLength(2);
  });

  /*
   * yang on OmniverseBBS (stock MajorMUD), OCI
   * `logs/2026-11-25_00-18-38_yang.log:13215`: `sys go s` one room on from the
   * wyverns, answered `You may not be in autocombat when you do that.` in the
   * same second, unread; the next round came four seconds later and killed him.
   */
  describe('an attack still on', () => {
    const REFUSAL = 'You may not be in autocombat when you do that.';
    const config = settings({ command: 'sys go s' });
    /** In a room that hurts with no fight the client has seen, so no `break` goes ahead. */
    const unseenFight = (tracker: { current: CharacterState }): void => {
      tracker.current = { ...fighting(15), inCombat: false, combat: EMPTY_CHARACTER.combat };
    };

    it('is sent behind break in a fight, in the same band', () => {
      const { flee, tracker, order, queue } = rig(config);
      flee.consider(tracker.current);
      expect(order).toEqual(['break', 'sys go s']);
      expect(queue.enqueue.mock.calls[0]?.[0]).toMatchObject({
        command: 'break',
        priority: 'emergency',
        decision: 'teleport'
      });
    });

    it('is sent behind break once the attack is started, before a round shows the fight', () => {
      const { flee, tracker, order } = rig(config);
      tracker.current = {
        ...fighting(15),
        inCombat: false,
        combat: { ...EMPTY_CHARACTER.combat, target: 'orc' }
      };
      flee.consider(tracker.current);
      expect(order).toEqual(['break', 'sys go s']);
    });

    it('is sent without break out of a fight', () => {
      const { flee, tracker, order, harm } = rig(config);
      unseenFight(tracker);
      harm.spell = 'Desert Heat';
      flee.consider(tracker.current);
      expect(order).toEqual(['sys go s']);
    });

    it('is sent again behind break when refused for a fight the client had not seen, on the same sent clock', () => {
      const { flee, tracker, order, leave, answer, travel, notice, harm } = rig(config);
      unseenFight(tracker);
      harm.spell = 'Desert Heat';
      flee.consider(tracker.current);
      leave();
      answer('command-echo', 'sys go s', undefined, null);
      answer('autocombat-refused', REFUSAL, undefined, 'sys go s');
      expect(order).toEqual(['sys go s', 'break', 'sys go s']);
      // The heal and the swing stay stood down: the teleport is still on its way.
      expect(travel.teleportRefused).not.toHaveBeenCalled();
      expect(notice).toHaveBeenLastCalledWith(
        t('session.safety.teleportBreaking', { command: 'sys go s' }),
        'teleport'
      );
      leave();
      answer('command-echo', 'sys go s', undefined, 'break');
      answer('room-exits', 'Obvious exits: north', BANK, 'sys go s');
      expect(travel.teleportLanded).toHaveBeenCalledWith(LAIR, Date.now(), []);
    });

    it('is refused as any other once break went ahead of it, and tried again after the cooldown', () => {
      const { flee, tracker, order, leave, answer, travel, notice } = rig(config);
      flee.consider(tracker.current);
      leave();
      answer('autocombat-refused', REFUSAL, undefined, 'sys go s');
      expect(order).toEqual(['break', 'sys go s']);
      expect(travel.teleportRefused).toHaveBeenCalledWith(Date.now());
      expect(notice).toHaveBeenLastCalledWith(
        t('session.safety.teleportRefused', { command: 'sys go s', answer: REFUSAL }),
        'teleport'
      );
      vi.advanceTimersByTime(DEFAULT_CONFIG.automation.safety.retreat.cooldownMs);
      flee.consider(tracker.current);
      expect(order.slice(2)).toEqual(['break', 'sys go s']);
    });

    it('leaves the sentence echoed against another command to that command', () => {
      const { flee, tracker, order, leave, answer, travel } = rig(config);
      flee.consider(tracker.current);
      leave();
      answer('command-echo', 'sys go khaz', undefined, null);
      answer('autocombat-refused', REFUSAL, undefined, 'sys go khaz');
      expect(travel.teleportRefused).not.toHaveBeenCalled();
      // Positive control: echoed against the teleport, it is answered.
      answer('command-echo', 'sys go s', undefined, null);
      answer('autocombat-refused', REFUSAL, undefined, 'sys go s');
      expect(travel.teleportRefused).toHaveBeenCalled();
      expect(order).toEqual(['break', 'sys go s']);
    });
  });

  it('is not sent once dropped, nor from the ground, however long the queue held it', () => {
    const { flee, tracker, sent, answer, grounded } = rig();
    flee.consider(tracker.current);
    // Positive control: wanted while it waits for its turn.
    expect(sent[0]?.stillWanted?.()).toBe(true);
    grounded.down = true;
    expect(sent[0]?.stillWanted?.()).toBe(false);
    grounded.down = false;
    answer('user-dies', 'You die.');
    expect(sent[0]?.stillWanted?.()).toBe(false);
  });

  it('drops out loud when the character leaves the realm with it unanswered', () => {
    const { flee, tracker, notice } = rig();
    flee.consider(tracker.current);
    flee.reset();
    expect(notice).toHaveBeenLastCalledWith(
      t('session.safety.teleportDropped', { command: 'sys go 1 297' }),
      'teleport'
    );
  });

  it('says once a fight that no realm or character states a command', () => {
    const { flee, tracker, sent, notice, reconfigure } = rig(settings({ command: '' }));
    flee.consider(tracker.current);
    vi.advanceTimersByTime(5_000);
    flee.consider(tracker.current);
    expect(sent).toHaveLength(0);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledWith(
      t('session.safety.teleportNot', {
        why: t('session.safety.whyHealth', { percent: '15%' }),
        refused: t('session.safety.teleportUnstated')
      }),
      'teleport'
    );
    // Positive control: a command stated, it goes.
    reconfigure(settings());
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
  });

  // Rayzor and Yang, MajorBBS, 2026-12-01: Auto-Teleport on, no command in either file.
  it('sends stock MajorMUD’s sys go sil where no realm or character states a command', () => {
    const { flee, tracker, order, notice, realm } = rig(settings({ command: '' }));
    realm.family = 'majormud';
    flee.consider(tracker.current);
    expect(order).toEqual([BREAK, 'sys go sil']);
    // Said as the client's pick, which a stated command is not.
    expect(notice).toHaveBeenCalledWith(
      t('session.safety.teleportingTown', {
        command: 'sys go sil',
        why: t('session.safety.whyHealth', { percent: '15%' })
      }),
      'teleport'
    );
  });

  it('sends a stated command on stock MajorMUD, never the town teleport', () => {
    const { flee, tracker, order, realm } = rig();
    realm.family = 'majormud';
    flee.consider(tracker.current);
    expect(order).toEqual([BREAK, 'sys go 1 297']);
    // Not one of the family's towns: the tracker is promised no landing.
    expect(tracker.hintTeleport).not.toHaveBeenCalled();
  });

  /*
   * Stock MajorMUD prints no room for `sys go sil`, only its echo and a bare
   * prompt (`2026-12-02_03-38-11_yang.mudcap.jsonl` t=2589179 to t=2589358),
   * so the tracker is told where the town is before the command goes.
   */
  it('tells the tracker where a town teleport lands, stated or the client’s pick', () => {
    const picked = rig(settings({ command: '' }));
    picked.realm.family = 'majormud';
    picked.flee.consider(picked.tracker.current);
    expect(picked.tracker.hintTeleport).toHaveBeenCalledWith('sys go sil', 1, 2189);

    const stated = rig(settings({ command: 'sys go khaz' }));
    stated.realm.family = 'majormud';
    stated.flee.consider(stated.tracker.current);
    expect(stated.tracker.hintTeleport).toHaveBeenCalledWith('sys go khaz', 6, 1249);
  });

  it('takes the promised landing back when the realm refuses the teleport', () => {
    const { flee, tracker, leave, answer, realm } = rig(settings({ command: '' }));
    realm.family = 'majormud';
    flee.consider(tracker.current);
    leave();
    // Another command's refusal is not this teleport's, and takes nothing back.
    answer('command-no-effect', 'Your command had no effect.', tracker.current.room, 'kic monk');
    expect(tracker.noteFumbled).not.toHaveBeenCalled();
    answer('command-no-effect', 'Your command had no effect.', tracker.current.room, 'sys go sil');
    expect(tracker.noteFumbled).toHaveBeenCalledWith('sys go sil');
  });

  it('takes the landing back and promises it again when it is sent again behind break', () => {
    const { flee, tracker, order, leave, answer, harm, realm } = rig(settings({ command: '' }));
    realm.family = 'majormud';
    // A room that hurts, with no fight the client has seen: no `break` goes ahead.
    tracker.current = { ...fighting(15), inCombat: false, combat: EMPTY_CHARACTER.combat };
    harm.spell = 'acid rain';
    flee.consider(tracker.current);
    expect(order).toEqual(['sys go sil']);
    leave();
    const refusal = 'You may not be in autocombat when you do that.';
    answer('autocombat-refused', refusal, tracker.current.room, 'sys go sil');
    expect(order).toEqual(['sys go sil', BREAK, 'sys go sil']);
    expect(tracker.noteFumbled).toHaveBeenCalledWith('sys go sil');
    expect(tracker.hintTeleport).toHaveBeenCalledTimes(2);
    // Taken back before it is promised again, or the second promise is the one taken.
    expect(tracker.noteFumbled.mock.invocationCallOrder[0]).toBeLessThan(
      tracker.hintTeleport.mock.invocationCallOrder[1]!
    );
  });

  it('still says no command is stated on a family with no town teleport', () => {
    const { flee, tracker, sent, notice, realm } = rig(settings({ command: '' }));
    realm.family = 'greatermud';
    flee.consider(tracker.current);
    expect(sent).toHaveLength(0);
    expect(notice).toHaveBeenCalledTimes(1);
  });

  it('sends nothing switched off, or with automation off', () => {
    const { flee, tracker, sent, reconfigure } = rig(settings({ enabled: false }));
    flee.consider(tracker.current);
    reconfigure({ ...settings(), enabled: false });
    flee.consider(tracker.current);
    expect(sent).toHaveLength(0);
    reconfigure(settings());
    flee.consider(tracker.current);
    expect(sent).toHaveLength(1);
  });

  /*
   * Rayzor on MajorBBS, 2026-12-11 08:57:22: 27 of 104 hp, ran east into a
   * White Marble Corridor room that printed no monster, Yang walking in behind
   * him, his own attack still on; `sys go sil` went on the next status line
   * and the realm dropped the party.
   */
  describe('after a run that landed', () => {
    const NEXT = { ...EMPTY_CHARACTER.room, name: 'White Marble Corridor', map: 6, number: 946 };
    const spirit = {
      ...{ name: 'tortured spirit', kind: 'mob' as const, disposition: null, uncertain: false },
      ...{ costly: 'never' as const, charmed: false, petrified: false, hidden: false, free: false }
    };
    /** In the landing room with the attack still on and nothing attacking. */
    const landedAt = (hp: number, occupants = NEXT.occupants): CharacterState =>
      fighting(hp, {
        room: { ...NEXT, occupants },
        combat: { ...EMPTY_CHARACTER.combat, attackers: [] }
      });
    const refusal = (percent: string): string =>
      t('session.safety.teleportNot', {
        why: t('session.safety.whyHealth', { percent }),
        refused: t('session.safety.runGotOut')
      });

    it('stays off while no monster is in the room it landed in, said once, and goes when health falls', () => {
      const { flee, travel, sent, notice, noteSafety } = rig();
      travel.landings = 1;
      flee.consider(landedAt(15));
      flee.consider(landedAt(15));
      expect(sent).toEqual([]);
      expect(notice.mock.calls).toEqual([[refusal('15%'), 'teleport']]);
      expect(noteSafety).toHaveBeenCalledTimes(1);
      expect(noteSafety).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'teleport', acted: false })
      );
      flee.consider(landedAt(12));
      expect(sent.map((intent) => intent.command)).toEqual(['sys go 1 297']);
    });

    it('goes when a monster stood where it landed, walks in afterwards, or the character has moved on', () => {
      const beside = rig();
      beside.travel.landings = 1;
      beside.flee.consider(landedAt(15, [spirit]));
      expect(beside.sent).toHaveLength(1);

      const followed = rig();
      followed.travel.landings = 1;
      followed.flee.consider(landedAt(15));
      expect(followed.sent).toEqual([]);
      followed.flee.consider(landedAt(15, [spirit]));
      expect(followed.sent).toHaveLength(1);

      const moved = rig();
      moved.travel.landings = 1;
      moved.flee.consider(landedAt(15));
      expect(moved.sent).toEqual([]);
      moved.flee.consider(fighting(15, { combat: { ...EMPTY_CHARACTER.combat, attackers: [] } }));
      expect(moved.sent).toHaveLength(1);
    });

    it('goes from a room that hurts every tick, wherever the run landed', () => {
      const { flee, travel, sent, harm } = rig();
      travel.landings = 1;
      harm.spell = 'toxic fumes';
      flee.consider(landedAt(15));
      expect(sent).toHaveLength(1);
    });
  });

  it('hands the landing the members it led, and nobody while following', () => {
    const member = partyMember('Yang', { health: 0.6 });
    const party = { ...EMPTY_CHARACTER.party, members: [partyMember('Rayzor'), member] };
    const led = rig();
    led.tracker.current = fighting(15, { name: 'Rayzor', party });
    led.flee.consider(led.tracker.current);
    led.leave();
    led.answer('room-name', 'Bank of Godfrey', BANK);
    expect(led.travel.teleportLanded).toHaveBeenCalledWith(LAIR, Date.now(), ['Yang']);

    const following = rig();
    following.tracker.current = fighting(15, {
      name: 'Yang',
      party: { ...party, following: 'Rayzor' }
    });
    following.flee.consider(following.tracker.current);
    following.leave();
    following.answer('room-name', 'Bank of Godfrey', BANK);
    expect(following.travel.teleportLanded).toHaveBeenCalledWith(LAIR, Date.now(), []);
  });

  /* Rayzor, MajorBBS, 2027-01-02 01:00:36 UTC: blind, no room was read where `sys go sil` landed him. */
  it('reads the party gone as the landing where no room is read, and a full party list as none', () => {
    const party = {
      ...EMPTY_CHARACTER.party,
      members: [partyMember('Rayzor'), partyMember('Yang', { health: 0.7 })]
    };
    const blind = rig();
    blind.tracker.current = fighting(15, { name: 'Rayzor', party });
    blind.flee.consider(blind.tracker.current);
    blind.leave();
    expect(blind.order.at(-1)).toBe('party');
    const unread = { ...LAIR, name: null, map: null, number: null };
    // A list answered before the teleport's echo is about the room being left.
    blind.answer('party-alone', 'You are not in a party at the present time.', unread, 'party');
    expect(blind.travel.teleportLanded).not.toHaveBeenCalled();
    blind.answer('party-roster', 'The following people are in your travel party:', unread);
    expect(blind.travel.teleportLanded).not.toHaveBeenCalled();
    blind.answer('party-alone', 'You are not in a party at the present time.', unread);
    expect(blind.travel.teleportLanded).toHaveBeenCalledWith(LAIR, Date.now(), ['Yang']);
  });

  /* MegaMUD's manual: the leader says `@panic!` so *party followers* can *do the same*. */
  describe('asked by the leader’s @panic!', () => {
    const why = 'Rayzor sent @panic!';
    const following = (hp: number): CharacterState =>
      fighting(hp, { name: 'Yang', party: { ...EMPTY_CHARACTER.party, following: 'Rayzor' } });

    it('teleports at any health behind break, with Teleport in a Party off too', () => {
      const { flee, tracker, order, notice } = rig(settings({ inParty: false }));
      tracker.current = following(67);
      expect(flee.asked(why)).toBe(true);
      expect(order).toEqual([BREAK, 'sys go 1 297']);
      expect(notice).toHaveBeenCalledWith(
        t('session.safety.teleporting', { command: 'sys go 1 297', why }),
        'teleport'
      );
      // One teleport: a second ask while it flies sends nothing more.
      expect(flee.asked(why)).toBe(true);
      expect(order).toEqual([BREAK, 'sys go 1 297']);
    });

    it('answers false, said and traced, where no teleport can go: switched off, no command, or on the ground', () => {
      const off = rig(settings({ enabled: false }));
      off.tracker.current = following(67);
      const unstated = rig(settings({ command: '' }));
      unstated.tracker.current = following(67);
      const down = rig();
      down.tracker.current = following(67);
      down.grounded.down = true;
      const cases = [
        [off, t('session.safety.teleportSwitchedOff')],
        [unstated, t('session.safety.teleportUnstated')],
        [down, t('session.safety.teleportOnTheGround')]
      ] as const;
      for (const [{ flee, order, notice, noteSafety }, refused] of cases) {
        expect(flee.asked(why)).toBe(false);
        expect(order).toEqual([]);
        expect(notice.mock.calls).toEqual([
          [t('session.safety.teleportNot', { why, refused }), 'teleport']
        ]);
        expect(noteSafety).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'teleport', acted: false, refused })
        );
      }
      // Positive control: the same follower standing teleports.
      down.grounded.down = false;
      expect(down.flee.asked(why)).toBe(true);
      expect(down.order).toEqual([BREAK, 'sys go 1 297']);
    });
  });
});
