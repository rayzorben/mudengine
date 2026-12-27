/**
 * The macro running now (todo 134): a typed line, a key's line or an alias,
 * read into steps (`shared/macroSteps.ts`), its calls flattened, and its
 * commands queued up to the next `{goto}` or `{sneak}`. There it waits: the
 * walk's arrival, or the answer to `sn`, queues the next run; a walk that
 * stops, `sn` refused, a hold, a death or the Talk box's Drop drops the rest
 * and says why. One waits at a time; a new macro drops the one waiting and
 * says so. `alias`, `unalias` and `return` are answered here, before anything
 * splits the line. `mudengine-automation` › *A macro is a list of steps*.
 */
import { aliasCommandOf } from '../../shared/aliasCommand';
import { expandAlias } from '../../shared/aliases';
import type { Block } from '../../shared/blocks';
import { noStealth, type CharacterState } from '../../shared/character';
import { asTyped } from '../../shared/clientCommands';
import type { MovementConfig } from '../../shared/config';
import type { KeyBindings } from '../../shared/keys';
import type { MacroPlaceholder } from '../../shared/macro';
import { macroBook } from '../../shared/macroBook';
import { commandsOf, expandMacros, typedSteps, type MacroStep } from '../../shared/macroSteps';
import type { RoomMatch } from '../../shared/loops';
import { returnCommandOf, type ReturnCommand } from '../../shared/returnCommand';
import { SneakWait } from '../../shared/sneakWait';
import { roomAddress, roomId, type RoomId, type RoomReference } from '../../shared/world';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { SessionModule } from '../automation/Module';
import { repeatCounted } from '../automation/repeatCounted';
import { isSneakAnswer } from '../automation/walk/Sneak';
import { answerAlias, type AliasFile } from './aliasAnswers';
import { anyMove, sneakBeforeMoves, type MoveSneak, type RunStep } from './moveSneaks';
import {
  cancelRun,
  macroFaultText,
  queueStep,
  refused,
  type MacroBatch,
  type MacroParts
} from './macros';

export interface MacroRunnerParts extends MacroParts {
  /** `MacroParts`' slice, and what Auto-Sneak on Move reads before a move (`moveSneaks.ts`). */
  automation(): ReturnType<MacroParts['automation']> & {
    enabled: boolean;
    movement: Pick<MovementConfig, 'sneak'>;
  };
  /** The keys this character binds, as its files state them now, for `{f2}`. */
  keys(): KeyBindings;
  /** The character's own file, where `alias` writes; null where nothing may be written. */
  aliasFile(): AliasFile | null;
  /** `return` typed: listed, or given back (`RecoveredLoot.answer`). */
  giveBack(command: ReturnCommand): void;
  /** Whether a move sent is still unanswered, so a route cannot start from it yet. */
  movesPending(): boolean;
  /** A room the server refuses `sn` in (`cannotSneakHere`). */
  sneakBlocked(state: CharacterState): boolean;
  /** Whether sneaking is given up while the pack holds a heavy Stealth loss (`SneakGiveUp`). */
  sneakGivenUp(state: CharacterState): boolean;
  /** The room a request names (`roomNamed`). */
  roomNamed(request: string): RoomMatch;
  /** The player's own route to `at`, auto-combat on as a walk asked for has it: the refusal, or the walk. */
  walkTo(at: RoomReference): { stepCount: number; room: string } | string;
  /** Whether a detour's walk still owes the route it interrupted (`Travel.owesRoute`). */
  routeOwed(): boolean;
  /** What the room a line moves into wants first: a ward used, a stopper worn (`RoomAhead`). */
  ahead: {
    lineOwes(line: string, state: CharacterState): boolean;
    beforeLine(line: string, state: CharacterState): void;
  };
}

/** What the room a joined line moves into wants first, asked at the line's turn (`join`). */
interface RoomAheadAsk {
  kind: 'room-ahead';
  command: string;
}

type Action = Extract<MacroStep, { kind: 'goto' | 'sneak' }> | MoveSneak | RoomAheadAsk;

type SendStep = Extract<MacroStep, { kind: 'send' }>;

/** One plain line as a step. */
function sendStep(command: string): SendStep {
  return { kind: 'send', command, times: 1, fills: [] };
}

/** What an action's turn is called in the queue. */
function turnWords(step: Action): string {
  switch (step.kind) {
    case 'goto':
      return `{goto ${step.request}}`;
    case 'room-ahead':
      // Braced as `{goto}` is, so the queue never shows the line twice or reads this as a move.
      return `{ahead ${step.command}}`;
    case 'sneak':
    case 'move-sneak':
      return 'sn';
    default: {
      const never: never = step;
      return never;
    }
  }
}

/** What a run waits on before its next steps go. */
type Waiting =
  /** The commands before the action are still going out. */
  | { kind: 'turn' }
  /** A `{goto}` whose turn came while a move was still unanswered. */
  | { kind: 'moves'; step: Extract<Action, { kind: 'goto' }> }
  /** Walking to the room. */
  | { kind: 'walk'; to: RoomId; room: string }
  /** `sn` sent, its answer not yet heard; `move` for Auto-Sneak on Move's, which a refusal does not stop. */
  | { kind: 'sneak'; move: MoveSneak | null };

interface Run {
  readonly batch: MacroBatch;
  rest: Array<RunStep | RoomAheadAsk>;
  waiting: Waiting | null;
  /** One plain typed line, not a macro: a line typed while it waits goes behind it (`queues`). */
  readonly typed: boolean;
}

export class MacroRunner implements SessionModule {
  private runs = 0;
  private running: Run | null = null;
  /** The last player to telepath this character, for `{telepath}`. */
  private telepathFrom: string | null = null;
  /** How long `sn` may go unanswered before the macro is dropped, or the beat before it is asked again. */
  private sneakDeadline: NodeJS.Timeout | null = null;
  /** The move `You may not sneak right now!` is holding in a room with no monster. */
  private readonly refusedHere = new SneakWait<MoveSneak>();
  /** A line is going out as typed or on its turn in the queue, so `wants` leaves it alone. */
  private passing = false;
  /** The queue key of the last line `queueAlone` queued, which later lines go behind. */
  private aloneKey: string | null = null;

  constructor(private readonly parts: MacroRunnerParts) {}

  reset(): void {
    this.clearDeadline();
    this.running = null;
    this.aloneKey = null;
    this.telepathFrom = null;
    this.refusedHere.forget();
  }

  dispose(): void {
    this.clearDeadline();
  }

  /** A line typed in the Talk box or the terminal, or a key's line. */
  run(typed: string): void {
    const parts = this.parts;
    const command = asTyped(typed) === null ? aliasCommandOf(typed) : null;
    if (command !== null) {
      const book = { keys: parts.keys(), aliases: parts.automation().aliases };
      return answerAlias(command, book, parts.aliasFile(), parts.notice);
    }
    const back = asTyped(typed) === null ? returnCommandOf(typed) : null;
    if (back !== null) return parts.giveBack(back);
    const line = expandAlias(typed, parts.automation().aliases) ?? typed;
    const read = typedSteps(line);
    if (read === null) {
      const plain = asTyped(line) ?? line;
      const step = sendStep(plain);
      // A line marked as typed goes as typed; a move goes behind its `sn` and
      // what the room ahead wants first, but never into a held queue or over
      // a macro still waiting, as it never has. Behind a typed line still
      // waiting on its `sn` it is queued, so `n` then `e` go in that order.
      const marked = asTyped(line) !== null;
      const queued = !marked && this.queues(plain);
      if (!queued && ((!marked && this.repeats(plain)) || this.goesBehind(plain))) {
        return this.queueAlone(marked ? { ...step, asTyped: true } : step);
      }
      // Sent as typed over a waiting macro or a held queue: said, since the room ahead wanted something.
      if (!queued) this.sayNothingAhead(plain);
      if (!queued) return this.sendAsTyped(plain);
      const before = this.running;
      return before === null ? this.start(line, [step], true) : this.join(before, step);
    }
    const book = macroBook(parts.keys(), parts.automation().aliases);
    const expanded =
      'fault' in read ? read : expandMacros(read.steps, book, tuning().session.macroCommands);
    if ('fault' in expanded) return parts.notice(macroFaultText(expanded.fault));
    this.start(line, expanded.steps);
  }

  /**
   * Whether a line typed in the terminal is run here at Enter instead of going
   * out as typed (`takeBackAtEnter`): a plain line `run` would queue, or one
   * it says went ahead of what the room wanted. Never the line `run` is
   * sending as typed or the queue is sending on its turn (`turnCame`), which
   * reaches `SessionManager.send` again.
   */
  wants(line: string): boolean {
    if (this.passing || typedSteps(line) !== null) return false;
    // One marked `AS_TYPED` is taken back too, for its mark to come off.
    const plain = asTyped(line) ?? line;
    if (this.repeats(plain) || this.goesBehind(plain)) return true;
    return this.queues(line) || this.parts.ahead.lineOwes(line, this.parts.state());
  }

  /** Whether a plain line's count is one this server does not take, so it goes as that many commands. */
  private repeats(plain: string): boolean {
    const { queue, realm } = this.parts;
    return queue.holding === null && repeatCounted(plain, realm, this.parts.state()) !== null;
  }

  /**
   * Whether a plain line waits behind a counted one's commands still queued:
   * `n` typed after `drop 6 vial` would leave the room with one dropped. A
   * bare Enter says nothing an order matters to.
   */
  private goesBehind(plain: string): boolean {
    const { queue } = this.parts;
    const key = this.aloneKey;
    if (key === null || queue.holding !== null || plain.trim() === '') return false;
    return queue.queued((intent) => intent.coalesceKey?.startsWith(key) === true);
  }

  /** A line queued on its own, beside a macro still waiting, which it does not replace. */
  private queueAlone(step: SendStep): void {
    this.runs += 1;
    const batch = this.batchFor(step.command, [step]);
    this.aloneKey = batch.key;
    if (queueStep(step, batch, this.parts)) this.parts.published();
  }

  /**
   * Whether a plain line is queued: one the room ahead wants something sent
   * before, a move Auto-Sneak on Move asks `sn` for, or any line while a typed
   * one still waits on its `sn`, so the two go in the order typed.
   */
  private queues(plain: string): boolean {
    const parts = this.parts;
    if (parts.queue.holding !== null) return false;
    if (this.running !== null) return this.running.typed;
    return parts.ahead.lineOwes(plain, parts.state()) || this.sneaksMoves([sendStep(plain)]);
  }

  /** A line that goes out as it was typed, and is not taken back on its way (`wants`). */
  private sendAsTyped(plain: string): void {
    this.passes(() => this.parts.send(`${plain}\r`));
  }

  /**
   * A queued line's turn has come, and `send` writes it: it is not taken back
   * on its way (`wants`). The queue's own send of a typed move's `sn` was
   * taken back and queued again behind the run it belonged to, so nothing
   * typed went out (Cretin, 2026-12-12). A move nothing was asked ahead of (a
   * macro's later move) says so, as one typed over a waiting macro does.
   */
  turnCame(command: string, send: () => void): void {
    this.sayNothingAhead(command);
    this.passes(send);
  }

  /** Said for a move going as typed into a room that wants something first. */
  private sayNothingAhead(plain: string): void {
    const parts = this.parts;
    if (parts.ahead.lineOwes(plain, parts.state())) parts.notice(t('session.macro.nothingAhead'));
  }

  private passes(send: () => void): void {
    const before = this.passing;
    this.passing = true;
    try {
      send();
    } finally {
      this.passing = before;
    }
  }

  /**
   * A line typed while a typed one still waits on its `sn`: it goes behind
   * it, a move behind its own `sn`. What the room ahead wants is asked at the
   * line's turn, since the room it leaves is not known until the lines before it have gone.
   */
  private join(run: Run, step: SendStep): void {
    const steps = this.sneaksMoves([step]) ? sneakBeforeMoves([step]) : [step];
    run.rest.push({ kind: 'room-ahead', command: step.command }, ...steps);
    this.parts.published();
  }

  /**
   * Auto-Sneak on Move, with the master switch on, for a line that moves a
   * character not already sneaking, where the server would take `sn` (the
   * walk's own refusals: `SneakBeforeStep.ask`). `sn` is a send the switch holds.
   */
  private sneaksMoves(steps: readonly MacroStep[]): boolean {
    const { enabled, movement } = this.parts.automation();
    const state = this.parts.state();
    return (
      enabled &&
      movement.sneak &&
      state.stealth !== 'sneaking' &&
      !this.moveSneakRefused(state) &&
      anyMove(steps)
    );
  }

  /** Where Auto-Sneak on Move's `sn` would be refused or is no longer asked. */
  private moveSneakRefused(state: CharacterState): boolean {
    const { parts } = this;
    return parts.sneakBlocked(state) || noStealth(state.progress) || parts.sneakGivenUp(state);
  }

  private start(line: string, steps: readonly MacroStep[], typed = false): void {
    const parts = this.parts;
    const holding = parts.queue.holding;
    if (holding !== null || !parts.connected()) {
      return parts.notice(
        holding !== null ? t('session.macro.held', { reason: holding }) : t('session.macro.offline')
      );
    }
    const before = this.running;
    // One a value stopped has said so already.
    if (before !== null && !before.batch.stopped()) {
      this.stop(before, t('session.macro.replaced', { line: before.batch.line }));
    }
    this.runs += 1;
    // Only the first command leaves the room stood in; a later move's room is not known yet.
    const first = steps[0];
    if (first?.kind === 'send') parts.ahead.beforeLine(first.command, parts.state());
    const rest = this.sneaksMoves(steps) ? sneakBeforeMoves(steps) : [...steps];
    const run: Run = { batch: this.batchFor(line, steps), rest, waiting: null, typed };
    this.running = run;
    this.advance(run);
  }

  /** A walk ended: the one a `{goto}` started, arrived where it was going, lets the rest go. */
  onWalkEnded(arrived: boolean, reason: string | null, state: CharacterState): void {
    const run = this.running;
    if (run?.waiting?.kind !== 'walk') return;
    const { to, room } = run.waiting;
    if (!arrived) {
      return this.stop(
        run,
        reason === null
          ? t('session.macro.walkEnded', { room })
          : t('session.macro.walkStopped', { room, reason })
      );
    }
    if (roomAddress(state.room) !== to) {
      // A shop on the way (`Travel.walkRoute`) ends a leg short of the room: the route is owed on.
      if (this.parts.routeOwed()) return;
      // Anywhere else, or a room nothing has placed, is not the room the next lines were written for.
      return this.stop(run, t('session.macro.walkElsewhere', { room }));
    }
    run.waiting = null;
    this.advance(run);
  }

  onBlock(block: Block): void {
    // The receipt of one sent carries no message; only one received names its sender.
    if (block.type === 'conversation-telepath' && block.groups['message'] !== undefined) {
      this.telepathFrom = block.groups['player'] ?? this.telepathFrom;
    }
    // An `sn` the game took, whoever sent it: the next refusal is waited out again.
    if (isSneakAnswer(block.type) && block.type !== 'user-cant-sneak') this.refusedHere.forget();
    const run = this.running;
    const waiting = run?.waiting;
    if (run === null || waiting === null || waiting === undefined) return;
    if (waiting.kind === 'moves' && !this.parts.movesPending()) return this.walk(run, waiting.step);
    if (waiting.kind !== 'sneak' || !isSneakAnswer(block.type)) return;
    if (waiting.move !== null && block.type !== 'user-sneak-initiate') {
      return this.moveRefused(run, waiting.move, block.type === 'user-sneak-failed');
    }
    if (block.type !== 'user-sneak-initiate') {
      return this.stop(run, t('session.macro.notSneaking'));
    }
    this.clearDeadline();
    run.waiting = null;
    this.advance(run);
  }

  /**
   * Auto-Sneak on Move's `sn` refused: asked again until it is not
   * refused, unless the room or the sheet now refuses `sn`
   * (`moveSneakRefused`), and then the move goes. `rolled` is the failed
   * roll, asked again at once; `You may not sneak right now!` with no monster
   * here is asked again after a beat (`SneakWait`).
   */
  private moveRefused(run: Run, move: MoveSneak, rolled: boolean): void {
    this.clearDeadline();
    const blocked = this.moveSneakRefused(this.parts.state());
    if (rolled) {
      run.waiting = null;
      return blocked ? this.advance(run) : this.queueTurn(run, move);
    }
    const { sneakAgainMs, sneakRefusedMs } = tuning().walk;
    const refusal = this.refusedHere.refused(move, blocked, Date.now(), sneakRefusedMs);
    switch (refusal) {
      case 'go':
        this.parts.notice(t('session.macro.movingRefused'));
        break;
      case 'spent':
        this.parts.notice(
          t('session.macro.moveSneakSpent', { seconds: Math.round(sneakRefusedMs / 1000) })
        );
        break;
      case 'first':
        this.parts.notice(t('session.macro.moveSneakAgain'));
        return this.sneakAgainAfter(sneakAgainMs, run, move);
      case 'again':
        return this.sneakAgainAfter(sneakAgainMs, run, move);
      default: {
        const never: never = refusal;
        return never;
      }
    }
    run.waiting = null;
    this.advance(run);
  }

  /** `sn` once more after `ms`. The run still waits on the sneak, so an answer before then is read. */
  private sneakAgainAfter(ms: number, run: Run, move: MoveSneak): void {
    this.sneakDeadline = setTimeout(() => {
      this.sneakDeadline = null;
      if (this.running !== run || run.waiting?.kind !== 'sneak') return;
      this.queueTurn(run, move);
    }, ms);
  }

  /** The Talk box's Drop, a death or a closed connection: the rest of a waiting macro goes too. */
  drop(): void {
    const run = this.running;
    if (run !== null) this.stop(run, t('session.macro.droppedRest', { line: run.batch.line }));
  }

  /** The commands up to the next action, queued; then the action's turn, queued behind them. */
  private advance(run: Run): void {
    while (this.running === run) {
      const step = run.batch.stopped() ? undefined : run.rest.shift();
      if (step === undefined) {
        this.running = null;
        break;
      }
      switch (step.kind) {
        case 'send':
        case 'client':
          if (!queueStep(step, run.batch, this.parts)) this.running = null;
          continue;
        case 'goto':
        case 'sneak':
        case 'move-sneak':
        case 'room-ahead':
          return this.queueTurn(run, step);
        case 'call':
          // Flattened when the macro started (`expandMacros`).
          throw new Error(`macro step ${step.name} was never expanded`);
        default: {
          const never: never = step;
          throw new Error(`no macro step ${String(never)}`);
        }
      }
    }
    this.parts.published();
  }

  /**
   * The action goes when its turn in the queue comes, after every command
   * before it has gone: `{sneak}` as its `sn` (or nothing, already sneaking),
   * `{goto}` as the route's first step.
   */
  private queueTurn(run: Run, step: Action): void {
    run.waiting = { kind: 'turn' };
    const command = turnWords(step);
    const taken = this.parts.queue.enqueue({
      command,
      priority: 'user',
      typed: true,
      coalesceKey: `${run.batch.key}${run.batch.next()}`,
      reason: t('session.macro.reason', { line: run.batch.line }),
      stillWanted: () => this.running === run && !run.batch.stopped(),
      resolve: () => this.turn(run, step)
    });
    if (taken) return this.parts.published();
    refused(command, run.batch, this.parts);
    this.running = null;
  }

  /** The action's turn: what it sends now, if anything. */
  private turn(run: Run, step: Action): readonly string[] {
    if (step.kind === 'goto') {
      if (this.parts.movesPending()) run.waiting = { kind: 'moves', step };
      else this.walk(run, step);
      return [];
    }
    const state = this.parts.state();
    if (step.kind === 'room-ahead') {
      // Queued here, so it goes ahead of the line, which `advance` queues next.
      this.parts.ahead.beforeLine(step.command, state);
      run.waiting = null;
      this.advance(run);
      return [];
    }
    const move = step.kind === 'move-sneak' ? step : null;
    /*
     * Auto-Sneak on Move's `sn` gives way where the server refuses it (a
     * monster here, a fight, no Stealth) or has been given up (`SneakGiveUp`),
     * as the walk's does; `AutoStealth` says the Stealth 0 case once. The move
     * is what the player asked for.
     */
    if (state.stealth === 'sneaking' || (move !== null && this.moveSneakRefused(state))) {
      run.waiting = null;
      this.advance(run);
      return [];
    }
    if (this.parts.sneakBlocked(state)) {
      this.stop(run, t('session.macro.cannotSneak'));
      return [];
    }
    run.waiting = { kind: 'sneak', move };
    // An answer that never comes leaves the character not known to be sneaking: the unsafe case.
    this.sneakDeadline = setTimeout(() => {
      this.sneakDeadline = null;
      if (this.running !== run || run.waiting?.kind !== 'sneak') return;
      if (move === null) return this.stop(run, t('session.macro.sneakUnanswered'));
      this.parts.notice(t('session.macro.moveSneakUnanswered'));
      run.waiting = null;
      this.advance(run);
    }, tuning().walk.sneakAnswerMs);
    return ['sn'];
  }

  private walk(run: Run, step: Extract<Action, { kind: 'goto' }>): void {
    const { request } = step;
    const match = this.parts.roomNamed(request);
    switch (match.kind) {
      case 'none':
        return this.stop(run, t('session.macro.gotoNone', { request }));
      case 'several': {
        const addresses = match.rooms.map(({ map, room }) => roomId(map, room)).join(', ');
        return this.stop(run, t('session.macro.gotoSeveral', { request, addresses }));
      }
      case 'one': {
        const walk = this.parts.walkTo(match.at);
        if (typeof walk === 'string') {
          return this.stop(run, t('session.macro.gotoRefused', { request, reason: walk }));
        }
        run.waiting = { kind: 'walk', to: roomId(match.at.map, match.at.room), room: walk.room };
        this.parts.published();
        return;
      }
      default: {
        const never: never = match;
        return never;
      }
    }
  }

  /** Drops what is left of `run`, queued or not, and says why. */
  private stop(run: Run, message: string): void {
    this.clearDeadline();
    cancelRun(run.batch, this.parts.queue);
    if (this.running === run) this.running = null;
    this.parts.notice(message);
    this.parts.published();
  }

  private clearDeadline(): void {
    if (this.sneakDeadline !== null) clearTimeout(this.sneakDeadline);
    this.sneakDeadline = null;
  }

  private batchFor(line: string, steps: readonly MacroStep[]): MacroBatch {
    let stopped = false;
    let n = 0;
    let commands = steps.reduce((sum, step) => sum + commandsOf(step), 0);
    return {
      line,
      key: `macro:${this.runs}:`,
      next: () => (n += 1),
      grow: (extra) => (commands += extra),
      stopped: () => stopped,
      stop: () => {
        stopped = true;
      },
      value: (name, state) => this.value(name, state)
    };
  }

  private value(name: MacroPlaceholder, state: CharacterState): string | null {
    switch (name) {
      case 'mob':
        return this.parts.mob(state);
      case 'leader':
        return state.party.following;
      case 'telepath':
        return this.telepathFrom;
      case 'item':
        return state.room.items[0]?.name ?? null;
      default: {
        const never: never = name;
        return never;
      }
    }
  }
}
