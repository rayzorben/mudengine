/**
 * Carrying out one of the Adventurer's Board's weekly quests: the giver asked,
 * each person its tasks name asked, its monsters hunted on a loop, and the
 * giver asked again for the reward. The next step is planned from where the
 * character stands each time (`session/weeklyPlan.ts`), and only the server's
 * own lines finish one: `- done.` for a task, `You have completed` for the
 * quest. It publishes the quest run's progress, so the banner and Stop are the
 * same as for a realm quest. `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SafetyDecision } from '../../shared/automation';
import type { HeldSwitchPort } from '../../shared/automationSwitches';
import type { Block } from '../../shared/blocks';
import { fightIsRunning, partyMembers, type CharacterState } from '../../shared/character';
import type { QuestsConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Loop } from '../../shared/loops';
import { rowNameOf } from '../../shared/mobs';
import { playerKey } from '../../shared/players';
import {
  IDLE_QUEST_RUN,
  type QuestRunPhase,
  type QuestRunProgress,
  type QuestRunStep
} from '../../shared/quests';
import {
  weeklyNamed,
  type WeeklyBook,
  type WeeklyPlan,
  type WeeklyStep
} from '../../shared/weeklies';
import { weeklyStepWords } from '../../shared/weeklyWords';
import { mobKey, type RoomId, type Route } from '../../shared/world';
import type { CommandQueue } from './CommandQueue';
import { LentCombat } from './LentCombat';
import type { SessionModule } from './Module';
import { stoppedByPerson } from './personStop';
import { legRoute, spelledHere } from './questLeg';
import { QuestRelay } from './QuestRelay';
import type { Remotes } from './Remotes';
import { Retries } from './Retries';

/** A hunt's loop and what it fights. `key` names the ground, so one that ran dry is passed over. */
export interface WeeklyHunt {
  loop: Loop;
  key: string;
  fights: readonly string[];
}

export type PlannedWeeklyStep = WeeklyStep & { hunt?: WeeklyHunt };

export interface PlannedWeekly extends WeeklyPlan {
  steps: PlannedWeeklyStep[];
  /** The hunting survey is still rating this character: asked again shortly. */
  pending: boolean;
}

/** What a run has learned that the realm data does not say. */
export interface WeeklySpent {
  /** Hunting grounds whose laps brought nothing new, by key. */
  grounds: ReadonlySet<string>;
  /** Tasks this run cannot do now, by their words, with why. */
  tasks: ReadonlyMap<string, string>;
  /**
   * What members taken along have been told, by the task's words and
   * `WEEKLY_START` for the giver's; null for a run alone. Nothing reads a
   * member's own quest, so the giver and everyone named are asked for them
   * even where this character has that part.
   */
  told: ReadonlySet<string> | null;
}

/** The giver's own ask among `WeeklySpent.told`: no task has these words. */
export const WEEKLY_START = '';

export interface WeeklyRunPlanner {
  here(): RoomId | null;
  routeTo(room: RoomId): Route | string;
  walk(route: Route): string | null;
  stopWalking(reason: string): void;
  moveInFlight(): boolean;
  walking(): boolean;
  /** An escape in flight, a haven armed: not now. */
  busy(): boolean;
  /** A lap running, the party's hold on one, and the times it has come round. */
  looping(): boolean;
  partyHolds(): boolean;
  laps(): number;
  runLoop(loop: Loop): string | null;
  /** Stops the lap for good: running, held for the party, or not started yet for the party's sake. */
  stopLoop(reason: string): void;
  fightFor(mob: string): void;
  stopFighting(mob: string): void;
  switches: Pick<HeldSwitchPort, 'on' | 'set'>;
  book(): WeeklyBook;
  plan(name: string, spent: WeeklySpent): PlannedWeekly;
  remotes(): Pick<Remotes, 'ask'>;
}

export interface WeeklyRunEvents {
  notice?: NoticeSink;
  decided?(decision: SafetyDecision): void;
  progress?(progress: QuestRunProgress): void;
}

type Phase =
  | { kind: 'deciding'; since: number }
  | { kind: 'held'; since: number }
  | { kind: 'walking'; to: RoomId; since: number; at: RoomId | null }
  /** At who is asked: `sentAt` once the line is on the wire, `greeting` where it was the greeting. */
  | {
      kind: 'asking';
      since: number;
      sentAt: number | null;
      greeting: boolean;
      /** The ask itself went out, and to the members along. */
      acted: boolean;
      /** A line was proposed and its answer is still to come. */
      proposed: boolean;
      asks: Retries;
    }
  /** The step is done and the members were told: they answer before the next walk. */
  | { kind: 'relayed'; since: number }
  | {
      kind: 'hunting';
      hunt: WeeklyHunt;
      since: number;
      begun: boolean;
      kinds: number;
      laps: number;
      count: number;
      movedAt: number;
    };

interface Run {
  name: string;
  members: readonly string[];
  done: QuestRunStep[];
  steps: PlannedWeeklyStep[];
  /** What the last plan could not place, for the ending to name. */
  left: PlannedWeekly['left'];
  spent: { grounds: Set<string>; tasks: Map<string, string>; told: Set<string> | null };
  /** What combat was told to fight for a hunt, until that hunt's last fight is over. */
  fights: readonly string[];
  setbacks: number;
  /** Members were told this step's line. */
  told: boolean;
  phase: Phase;
}

const ACTION = 'quest';
const ACT_KEY = 'weekly:act';

export class WeeklyRunner implements SessionModule {
  private run: Run | null = null;
  private idle: QuestRunProgress = IDLE_QUEST_RUN;
  private lastPublished: string | null = null;
  private readonly combat: LentCombat;
  private readonly relay: QuestRelay;

  constructor(
    private config: QuestsConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly planner: WeeklyRunPlanner,
    private readonly events: WeeklyRunEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {
    this.relay = new QuestRelay(queue, () => planner.remotes(), events.notice);
    this.combat = new LentCombat({
      switches: planner.switches,
      notice: (message) => events.notice?.(message, 'quest-run')
    });
  }

  configure(config: QuestsConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  reset(): void {
    this.combat.forget();
    if (this.run !== null) this.abandon(t('automation.quests.whyReset'));
  }

  /** A hunt's lap is the one running. */
  get onHunt(): boolean {
    return this.run?.phase.kind === 'hunting';
  }

  get running(): boolean {
    return this.run !== null;
  }

  get progress(): QuestRunProgress {
    return this.run === null ? this.idle : this.progressOf(this.run);
  }

  /** Begin on the quest of this name. The refusal for the press, or null once it is under way. */
  start(name: string, state: CharacterState, members: readonly string[] | null): string | null {
    const refusal = this.refusalNow(name, state, members);
    if (refusal !== null || members === null) return this.refuseStart(name, refusal ?? '');
    // One held for the party walks on by itself once they are ready.
    const lap = this.planner.looping() || this.planner.partyHolds();
    this.run = {
      name,
      members,
      done: [],
      steps: [],
      left: [],
      spent: {
        ...{ grounds: new Set(), tasks: new Map() },
        told: members.length > 0 ? new Set() : null
      },
      fights: [],
      setbacks: 0,
      told: false,
      phase: this.deciding()
    };
    // The hunts are laps of their own, so the player's cannot be held for the run.
    if (lap) this.planner.stopLoop(t('automation.weekly.lapStopped', { quest: name }));
    this.say(t('automation.weekly.started', { quest: name }));
    if (members.length > 0) {
      this.say(t('automation.weekly.along', { who: members.join(', ') }));
    }
    this.record(true);
    this.decide(state);
    return null;
  }

  private refusalNow(
    name: string,
    state: CharacterState,
    members: readonly string[] | null
  ): string | null {
    if (members === null) return t('automation.quests.party.refusalNames');
    if (!this.enabled || !this.config.enabled) return t('automation.quests.refusalSwitchedOff');
    if (this.run !== null) return t('automation.quests.refusalBusy');
    if (state.phase !== 'in-game') return t('automation.quests.refusalNotInRealm');
    if (this.planner.walking() && !this.planner.looping()) {
      return t('automation.quests.refusalWalking');
    }
    if (this.planner.busy()) return t('automation.quests.refusalEscaping');
    if (members.length > 0 && state.party.following !== null) {
      return t('automation.quests.party.refusalFollowing');
    }
    const plan = this.planner.plan(name, { grounds: new Set(), tasks: new Map(), told: null });
    if (plan.refusal !== null) return plan.refusal;
    return plan.steps.length === 0 && !plan.pending ? leftWords(plan.left) : null;
  }

  /** The player's Stop. Put down before the walker is, which reports its ending at once. */
  stop(reason: string): void {
    this.abandon(reason);
  }

  abandon(reason: string): void {
    if (this.run === null) return;
    this.end('stopped', t('automation.quests.abandoned', { why: reason }));
  }

  notePlayerMoved(): void {
    this.abandon(t('automation.quests.whyPlayerMoved'));
  }

  /** The realm refused the fight: a boss this character killed lately, with the time left. */
  observe(block: Block): void {
    const run = this.run;
    if (run === null || block.type !== 'attack-forbidden' || run.phase.kind !== 'hunting') return;
    const step = run.steps[0];
    const target = block.groups['target'];
    if (step?.task == null || target === undefined) return;
    const { mobs } = step;
    const mob = rowNameOf(mobKey(target), (name) => mobs.some((each) => mobKey(each) === name));
    // One of several kinds is no loss: the others still count.
    if (mobs.length !== 1 || mobKey(mobs[0]!) !== mobKey(mob)) return;
    const why = t('automation.weekly.whyFlagged', { mob, left: block.groups['left'] ?? '?' });
    run.spent.tasks.set(step.task, why);
    this.say(why);
    this.putDownHunt(run, why);
    run.phase = this.deciding();
  }

  onWalkEnded(arrived: boolean, reason: string | null, state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    if (stoppedByPerson(reason)) {
      this.abandon(reason);
      return;
    }
    if (run.phase.kind !== 'walking') return;
    if (arrived && this.planner.here() === run.phase.to) run.setbacks = 0;
    else if (!fightIsRunning(state)) {
      const at = run.steps[0]?.at;
      const why = reason ?? t('automation.quests.whyWalkStopped');
      this.setback(
        t('automation.quests.refusalNotReached', { room: at?.place ?? run.phase.to, why })
      );
      return;
    }
    run.phase = this.deciding();
    this.decide(state);
  }

  onCharacter(state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    if (state.phase !== 'in-game') {
      this.abandon(t('automation.quests.whyLeftRealm'));
      return;
    }
    if (!this.enabled || !this.config.enabled) {
      this.abandon(t('automation.quests.whySwitchedOff'));
      return;
    }
    const { phase } = run;
    const waited = this.now() - phase.since;
    switch (phase.kind) {
      case 'deciding':
        if (waited > tuning().quests.waitForMs) {
          this.setback(t('automation.quests.whyNothingMoved'));
        } else this.decide(state);
        return;
      case 'held':
        if (waited < tuning().quests.retryMs) return;
        run.phase = this.deciding();
        this.decide(state);
        return;
      case 'walking':
        this.walking(phase, state);
        return;
      case 'asking':
        this.asking(run, phase, state);
        return;
      case 'relayed':
        if (this.relay.relaying || waited < tuning().quests.replyMs) return;
        run.phase = this.deciding();
        this.decide(state);
        return;
      case 'hunting':
        this.hunting(run, phase, state);
        return;
      default:
        phase satisfies never;
    }
  }

  // ---------------------------------------------------------------- deciding

  private decide(state: CharacterState): void {
    const run = this.run;
    if (run === null) return;
    if (this.planner.moveInFlight() || fightIsRunning(state)) return;
    this.giveBackCombat(run);
    if (weeklyNamed(this.planner.book(), run.name)?.claimed === true) {
      this.end('done', t('automation.weekly.finished', { quest: run.name }));
      return;
    }
    const plan = this.planner.plan(run.name, run.spent);
    run.steps = plan.steps;
    run.left = plan.left;
    if (plan.refusal !== null) {
      this.setback(plan.refusal);
      return;
    }
    const step = plan.steps[0];
    if (step === undefined) {
      // The survey is still at it: planned again after `retryMs`, not on every line.
      if (plan.pending) this.setback(t('automation.weekly.whyPending'));
      else this.refuse(leftWords(plan.left));
      return;
    }
    if (step.hunt !== undefined) {
      this.hunt(run, step, step.hunt);
      return;
    }
    if (step.at !== null && this.planner.here() !== step.at.room) {
      this.leg(run, step.at);
      return;
    }
    run.phase = {
      ...{ kind: 'asking', since: this.now(), sentAt: null, greeting: false },
      ...{ acted: false, proposed: false },
      asks: new Retries(tuning().quests.listingAsks)
    };
    run.told = false;
    this.asking(run, run.phase, state);
  }

  private leg(run: Run, at: { room: RoomId; place: string }): void {
    if (this.planner.busy()) {
      this.setback(t('automation.quests.refusalEscaping'));
      return;
    }
    const route = legRoute(this.planner, at.room);
    const refused = typeof route === 'string' ? route : this.planner.walk(route);
    if (refused !== null) {
      this.setback(t('automation.quests.refusalNoRoute', { room: at.place, why: refused }));
      return;
    }
    run.phase = { kind: 'walking', to: at.room, since: this.now(), at: this.planner.here() };
    this.publish();
  }

  private walking(phase: Extract<Phase, { kind: 'walking' }>, state: CharacterState): void {
    if (!this.planner.walking()) {
      this.onWalkEnded(this.planner.here() === phase.to, null, state);
      return;
    }
    // From the last room reached, and not while a walk held for health sits down.
    if (this.planner.here() !== phase.at || state.vitals.resting || state.vitals.meditating) {
      phase.at = this.planner.here();
      phase.since = this.now();
      return;
    }
    if (this.now() - phase.since <= tuning().quests.waitForMs) return;
    const why = t('automation.quests.whyLegStalled');
    this.setback(why);
    this.planner.stopWalking(why);
  }

  // ------------------------------------------------------------------ asking

  private asking(run: Run, phase: Extract<Phase, { kind: 'asking' }>, state: CharacterState): void {
    const step = run.steps[0];
    if (step === undefined || step.who === null) return;
    if (this.answered(run, step) && (run.spent.told === null || phase.acted)) {
      this.stepDone(run, step);
      return;
    }
    if (this.queue.queued((intent) => intent.coalesceKey === ACT_KEY)) return;
    if (phase.proposed) {
      // The greeting is what states the word, and the board or the giver may have since.
      const heard = phase.greeting && this.wordOf(run, step) !== null;
      if (!heard) {
        // A line that lapsed in the queue has no answer to wait for.
        if (phase.sentAt !== null && this.now() - phase.sentAt < tuning().quests.replyMs) return;
        // Asked again it would answer the same: a setback would only repeat it.
        if (phase.asks.fail() === 'spent') {
          this.refuse(t('automation.weekly.refusalNoAnswer', { who: step.who }));
          return;
        }
      }
      phase.proposed = false;
      phase.sentAt = null;
      phase.since = this.now();
    }
    const spelled = spelledHere(state, step.who);
    if (spelled === null || fightIsRunning(state) || this.planner.moveInFlight()) {
      if (this.now() - phase.since <= tuning().quests.waitForMs) return;
      this.setback(
        spelled === null
          ? t('automation.weekly.refusalNotHere', { who: step.who })
          : t('automation.quests.whyNothingMoved')
      );
      return;
    }
    const about = this.wordOf(run, step);
    const command = about === null ? `greet ${spelled}` : `ask ${spelled} ${about}`;
    const taken = this.queue.enqueue({
      command,
      decision: 'quest-run',
      priority: 'probe',
      coalesceKey: ACT_KEY,
      expiresAt: this.now() + tuning().quests.expiresMs,
      reason: t('automation.weekly.reasonAct', { quest: run.name }),
      onSent: () => {
        phase.sentAt = this.now();
        phase.acted = about !== null;
        // Each member has a quest of their own, so each asks once, after the leader.
        const joined = new Set(partyMembers(state).map(playerKey));
        const along = run.members.filter((who) => joined.has(playerKey(who)));
        if (about === null || run.told || along.length === 0) return;
        run.told = true;
        this.relay.relay(command, along, state);
      }
    });
    if (!taken) {
      this.setback(t('automation.quests.refusalNotQueued', { command }));
      return;
    }
    phase.greeting = about === null;
    phase.proposed = true;
    this.say(t('automation.weekly.acting', { command }));
    this.publish();
  }

  /** The word a giver is asked, read afresh: a greeting may have stated it since the plan. */
  private wordOf(run: Run, step: PlannedWeeklyStep): string | null {
    if (step.about !== null || step.kind === 'ask') return step.about;
    const book = this.planner.book();
    const offer = book.offers.find((each) => each.name === run.name);
    return weeklyNamed(book, run.name)?.about ?? offer?.about ?? null;
  }

  /** Whether the server has said this step's act took. */
  private answered(run: Run, step: PlannedWeeklyStep): boolean {
    const quest = weeklyNamed(this.planner.book(), run.name);
    switch (step.kind) {
      case 'start':
        return (quest?.tasks.length ?? 0) > 0;
      case 'claim':
        return quest?.claimed === true;
      case 'ask':
      case 'hunt':
        return quest?.tasks.some((task) => task.text === step.task && task.done) === true;
      default:
        return step.kind satisfies never;
    }
  }

  private stepDone(run: Run, step: PlannedWeeklyStep): void {
    run.done.push({ block: run.done.length, state: 'done', words: weeklyStepWords(step, t) });
    run.steps = run.steps.slice(1);
    run.setbacks = 0;
    if (step.kind !== 'hunt') run.spent.told?.add(step.task ?? WEEKLY_START);
    this.say(t('automation.weekly.stepDone', { step: weeklyStepWords(step, t) }));
    const told = run.told;
    run.told = false;
    run.phase = told ? { kind: 'relayed', since: this.now() } : this.deciding();
    this.publish();
  }

  // ----------------------------------------------------------------- hunting

  private hunt(run: Run, step: PlannedWeeklyStep, hunt: WeeklyHunt): void {
    const what = step.mobs.length > 0 ? step.mobs.join(', ') : hunt.fights.join(', ');
    this.giveBackCombat(run);
    this.combat.lend(t('automation.weekly.combatOn', { what }));
    run.fights = hunt.fights;
    for (const mob of hunt.fights) this.planner.fightFor(mob);
    run.phase = {
      ...{ kind: 'hunting', hunt, since: this.now(), begun: false },
      ...{ kinds: this.kinds(run), laps: this.planner.laps() },
      ...{ count: this.countOf(run, step), movedAt: this.now() }
    };
    const refused = this.planner.runLoop(hunt.loop);
    if (refused !== null) {
      this.putDownHunt(run, refused);
      this.setback(refused);
      return;
    }
    this.say(t('automation.weekly.hunting', { what, room: step.at?.place ?? '?' }));
    this.publish();
  }

  private hunting(
    run: Run,
    phase: Extract<Phase, { kind: 'hunting' }>,
    state: CharacterState
  ): void {
    const step = run.steps[0];
    if (step === undefined) return;
    if (this.answered(run, step)) {
      this.putDownHunt(run, t('automation.weekly.huntDone', { step: weeklyStepWords(step, t) }));
      this.stepDone(run, step);
      this.decide(state);
      return;
    }
    if (!this.planner.switches.on('combat')) {
      this.refuse(t('automation.weekly.refusalCombatOff'));
      return;
    }
    if (this.planner.looping()) phase.begun = true;
    else if (!this.planner.partyHolds()) {
      // A lap is held at its start while the party is asked for what its way needs.
      const waiting = !phase.begun && this.now() - phase.since <= tuning().quests.waitForMs;
      if (!waiting) this.refuse(t('automation.weekly.refusalHuntStopped'));
      return;
    }
    const count = this.countOf(run, step);
    if (count !== phase.count) {
      phase.count = count;
      phase.movedAt = this.now();
    } else if (this.now() - phase.movedAt > tuning().quests.huntIdleMs) {
      // Left alone by a rule, claimed by somebody else, or never back: laps alone would go on for good.
      const minutes = Math.round(tuning().quests.huntIdleMs / 60_000);
      const why = t('automation.weekly.whyIdle', { minutes });
      if (step.task !== null) run.spent.tasks.set(step.task, why);
      this.putDownHunt(run, why);
      this.decide(state);
      return;
    }
    if (this.ranDry(run, step, phase)) {
      run.spent.grounds.add(phase.hunt.key);
      this.putDownHunt(run, t('automation.weekly.groundDry', { room: step.at?.place ?? '?' }));
      run.phase = this.deciding();
      this.decide(state);
      return;
    }
    this.publish();
  }

  /** Every kind here is killed already, or two laps brought no new one: another ground is next. */
  private ranDry(
    run: Run,
    step: PlannedWeeklyStep,
    phase: Extract<Phase, { kind: 'hunting' }>
  ): boolean {
    const quest = weeklyNamed(this.planner.book(), run.name);
    const task = quest?.tasks.find((each) => each.text === step.task);
    if (quest === undefined || task?.act.kind !== 'different') return false;
    const killed = new Set(quest.killed.map(mobKey));
    if (step.mobs.every((mob) => killed.has(mobKey(mob)))) return true;
    const kinds = this.kinds(run);
    if (kinds !== phase.kinds) {
      phase.kinds = kinds;
      phase.laps = this.planner.laps();
      return false;
    }
    return this.planner.laps() - phase.laps >= tuning().quests.dryLaps;
  }

  private kinds(run: Run): number {
    return weeklyNamed(this.planner.book(), run.name)?.killed.length ?? 0;
  }

  /** How far along the step's task is, by the server's figure and the kills seen since. */
  private countOf(run: Run, step: PlannedWeeklyStep): number {
    const quest = weeklyNamed(this.planner.book(), run.name);
    return quest?.tasks.find((task) => task.text === step.task)?.have ?? 0;
  }

  /**
   * The hunt's lap stopped. What it fights and auto-combat stay on until the
   * fight under way is over (`giveBackCombat`): others may still be attacking.
   */
  private putDownHunt(run: Run, why: string): void {
    if (run.phase.kind !== 'hunting') return;
    run.phase = this.deciding();
    // Whether or not it is moving now: a lap held for the party would start again without the run.
    this.planner.stopLoop(why);
  }

  private giveBackCombat(run: Run): void {
    for (const mob of run.fights) this.planner.stopFighting(mob);
    run.fights = [];
    this.combat.giveBack(t('automation.quests.combatOffAfter'));
  }

  // ------------------------------------------------------------------ ending

  private deciding(): Extract<Phase, { kind: 'deciding' }> {
    return { kind: 'deciding', since: this.now() };
  }

  private setback(why: string): void {
    const run = this.run;
    if (run === null) return;
    run.setbacks += 1;
    this.takeBack();
    this.giveBackCombat(run);
    const { setbacks: max, retryMs } = tuning().quests;
    const said = why.replace(/\.$/, '');
    if (run.setbacks > max) {
      this.refuse(t('automation.quests.refusalGaveUp', { why: said, tries: max }));
      return;
    }
    run.phase = { kind: 'held', since: this.now() };
    const seconds = Math.round(retryMs / 1000);
    this.say(t('automation.quests.heldUp', { why: said, tries: run.setbacks, max, seconds }));
    this.record(false, why);
    this.publish();
  }

  private refuse(why: string): void {
    this.record(false, why);
    this.end('stopped', t('automation.quests.refused', { why }));
  }

  private refuseStart(name: string, why: string): string {
    this.say(why);
    this.events.decided?.({
      at: this.now(),
      action: ACTION,
      because: t('automation.weekly.because', { quest: name }),
      acted: false,
      refused: why
    });
    return why;
  }

  private end(status: 'done' | 'stopped', reason: string): void {
    const run = this.run;
    if (run === null) return;
    this.run = null;
    const walking = run.phase.kind === 'walking';
    this.idle = { ...this.progressOf(run), status, phase: null, detail: null, reason };
    this.takeBack();
    this.putDownHunt(run, reason);
    this.giveBackCombat(run);
    if (walking && this.planner.walking()) this.planner.stopWalking(reason);
    this.say(reason);
    this.lastPublished = null;
    this.events.progress?.(this.idle);
  }

  private takeBack(): void {
    this.relay.takeBack();
    this.queue.cancel((intent) => intent.coalesceKey === ACT_KEY);
  }

  // ----------------------------------------------------------------- telling

  private say(message: string): void {
    this.events.notice?.(message, 'quest-run');
  }

  private record(acted: boolean, refused?: string): void {
    const because = t('automation.weekly.because', { quest: this.run?.name ?? '' });
    this.events.decided?.({
      ...{ at: this.now(), action: ACTION, because, acted },
      ...(refused === undefined ? {} : { refused })
    });
  }

  private publish(): void {
    if (this.run === null) return;
    const progress = this.progressOf(this.run);
    const key = JSON.stringify(progress);
    if (key === this.lastPublished) return;
    this.lastPublished = key;
    this.events.progress?.(progress);
  }

  private progressOf(run: Run): QuestRunProgress {
    const { phase, detail } = this.phaseOf(run);
    return {
      status: 'running',
      block: null,
      name: run.name,
      to: null,
      steps: [
        ...run.done,
        ...run.steps.map((step, index) => ({
          block: run.done.length + index,
          state: index === 0 ? ('now' as const) : ('left' as const),
          words: weeklyStepWords(step, t)
        }))
      ],
      phase,
      detail,
      reason: null,
      tries: 0,
      party: [...run.members]
    };
  }

  private phaseOf(run: Run): { phase: QuestRunPhase | null; detail: string | null } {
    const step = run.steps[0];
    switch (run.phase.kind) {
      case 'deciding':
        return { phase: null, detail: null };
      case 'held':
        return { phase: 'held', detail: null };
      case 'walking':
        return { phase: 'walking', detail: step?.at?.place ?? null };
      case 'asking':
        return { phase: 'acting', detail: step?.who ?? null };
      case 'relayed':
        return { phase: 'confirming', detail: run.members.join(', ') };
      case 'hunting': {
        const quest = weeklyNamed(this.planner.book(), run.name);
        const task = quest?.tasks.find((each) => each.text === step?.task);
        const count = task === undefined ? null : `${task.have}/${task.want}`;
        return { phase: 'acting', detail: count };
      }
      default:
        return run.phase satisfies never;
    }
  }
}

/** The tasks nothing can be done about, each with why, as one sentence. */
function leftWords(left: PlannedWeekly['left']): string {
  const tasks = left.map(({ task, why }) => `${task} (${why})`).join('; ');
  return t('automation.weekly.refusalLeft', { tasks });
}
