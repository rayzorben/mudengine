/**
 * This character's weekly quests, read off the wire and kept in its record:
 * what the giver listed, each `- done.` line, the board, and the kills counted
 * between them. The folds are `src/shared/weeklies.ts`; what is here is which
 * quest a list belongs to, since `You are not finished yet.` prints one with
 * no title. Commands are never sent from here (`WeeklyRunner` sends them).
 * `mudengine-world` › `parts/quests.md`.
 */
import { tuning } from '../app/tuning';
import type { SessionModule } from '../automation/Module';
import type { BatchBlock } from '../parse/Classifier';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import {
  NO_WEEKLIES,
  NO_WEEKLIES_KEPT,
  weeklyAllMet,
  weeklyBoard,
  weeklyClaimed,
  weeklyCurrent,
  weeklyGone,
  weeklyKill,
  weeklyListed,
  weeklyNoneRunning,
  weeklyOfTasks,
  weeklyRewardSaid,
  weeklyStarted,
  weeklyTask,
  weeklyTaskDone,
  weeklyWord,
  type WeekliesSink,
  type WeeklyBook,
  type WeeklyOffer,
  type WeeklyTask
} from '../../shared/weeklies';
import { mobKey, nameAnswersTo } from '../../shared/world';
import type { SessionSink } from './SessionSink';

export class WeeklyWatch implements SessionModule {
  private held: WeeklyBook = NO_WEEKLIES;
  private store: WeekliesSink = NO_WEEKLIES_KEPT;
  /** The list being printed: its quest, null where nothing has named it, and its tasks so far. */
  private list: { name: string | null; tasks: WeeklyTask[] } | null = null;
  /** The last line that was no task: a title over a list, where the server prints one. */
  private heading = '';
  /** The last `ask <who> <word>` that went out, whoever typed it. */
  private asked = '';
  private lastDeath: { mob: string; at: number } | null = null;

  constructor(
    private readonly state: () => CharacterState,
    private readonly sink: Pick<SessionSink, 'weeklies'>,
    private readonly now: () => number = () => Date.now()
  ) {}

  get book(): WeeklyBook {
    return this.held;
  }

  useStore(store: WeekliesSink): void {
    this.store = store;
    this.reset();
  }

  /** Back to what the character's record kept, less what has ended since. */
  reset(): void {
    this.list = null;
    this.asked = '';
    this.lastDeath = null;
    const kept = this.store.recallWeeklies();
    const silent = !kept.seen && this.held === NO_WEEKLIES;
    this.held = silent ? NO_WEEKLIES : weeklyCurrent(kept, this.now());
    if (!silent) this.sink.weeklies?.(this.held);
  }

  /** A command went out, typed or sent for the player: an ask names the giver and the word. */
  noteSent(command: string): void {
    const words = /^ask\s+(.+)$/i.exec(command.trim())?.[1];
    if (words !== undefined) this.asked = words;
  }

  /**
   * One line, and the listing it closed. `deaths` are the monsters the tracker
   * read as dead on this line, by realm row: the experience line is what says
   * this character was paid for one, so only it counts.
   */
  observe(block: Block | null, batch: BatchBlock | undefined, deaths: readonly string[]): void {
    const before = this.held;
    if (block !== null) this.line(block, deaths);
    if (batch?.type === 'weekly-board') {
      this.held = weeklyBoard(this.held, offersOf(batch, this.now()));
    } else if (batch !== undefined) this.line(batch, []);
    if (this.held === before) return;
    this.held = weeklyCurrent(this.held, this.now());
    this.store.rememberWeeklies(this.held);
    this.sink.weeklies?.(this.held);
  }

  private line(block: Pick<Block, 'type' | 'groups' | 'text'>, deaths: readonly string[]): void {
    const at = this.now();
    switch (block.type) {
      case 'weekly-task':
        this.task(block.groups);
        return;
      case 'weekly-quest':
        this.quest(block.groups, at);
        return;
      case 'status-line':
        this.closeList(at);
        this.heading = '';
        return;
      case 'user-gain-experience': {
        const sentence =
          this.lastDeath !== null && at - this.lastDeath.at <= tuning().quests.sentenceMs
            ? this.lastDeath.mob
            : null;
        this.lastDeath = null;
        const mob = deaths[0] ?? sentence;
        if (mob !== null) this.held = weeklyKill(this.held, mob);
        return;
      }
      case 'room-items':
        // The board stands in the towns, listed with what lies in the room.
        if (!this.held.seen && /\bAdventurer's Board\b/.test(block.groups['items'] ?? '')) {
          this.held = { ...this.held, seen: true };
        }
        return;
      default:
        if (deaths[0] !== undefined) this.lastDeath = { mob: deaths[0], at };
        if (block.text.trim().length > 0) this.heading = block.text;
    }
  }

  private task(groups: Readonly<Record<string, string>>): void {
    const task = weeklyTask(groups['task'] ?? '', groups['count'] ?? '');
    if (task === null) return;
    // A heading naming a quest starts that quest's list, wherever the last one stood.
    const titled = this.titled();
    if (this.list === null || (titled !== null && titled !== this.list.name)) {
      this.closeList(this.now());
      this.list = { name: titled, tasks: [] };
    }
    this.heading = '';
    this.list.tasks.push(task);
  }

  /** The quest the line above a list names, among those this client has heard of. */
  private titled(): string | null {
    const line = this.heading.toLowerCase();
    if (line.length === 0) return null;
    const known = [...this.held.quests, ...this.held.offers].map(({ name }) => name);
    return known.find((name) => line.includes(name.toLowerCase())) ?? null;
  }

  private closeList(at: number): void {
    const list = this.list;
    this.list = null;
    if (list === null) return;
    const name = list.name ?? weeklyOfTasks(this.held, list.tasks) ?? this.askedOf();
    if (name !== null) this.held = weeklyListed(this.held, name, list.tasks, at);
  }

  /** The board's quest whose giver was just asked: one started before this client was reading. */
  private askedOf(): string | null {
    const giver = this.giverAsked();
    if (giver === null) return null;
    const theirs = this.held.offers.filter(
      (offer) => offer.starts === null && offer.giver?.toLowerCase() === giver.toLowerCase()
    );
    return theirs.length === 1 ? theirs[0]!.name : null;
  }

  /** Who the last ask was addressed to, by the room's own list: `mayor` is `Mayor Godfrey`. */
  private giverAsked(): string | null {
    const word = this.asked.split(/\s+/)[0] ?? '';
    if (word.length === 0) return null;
    const present = this.state().room.occupants.filter(
      (who) => who.kind !== 'player' && nameAnswersTo(mobKey(who.name), mobKey(word))
    );
    return present.length === 1 ? present[0]!.name : null;
  }

  private quest(groups: Readonly<Record<string, string>>, at: number): void {
    const {
      started,
      completed,
      ended,
      quest,
      task,
      met,
      none,
      giver,
      abouts,
      reward,
      ends
    }: Partial<Record<string, string>> = groups;
    if (started !== undefined) {
      const words = this.asked.split(/\s+/);
      this.held = weeklyStarted(
        this.held,
        started,
        { giver: this.giverAsked(), about: words.length > 1 ? words.at(-1)! : null },
        at
      );
      this.list = { name: started, tasks: [] };
      this.heading = '';
    } else if (completed !== undefined) this.held = weeklyClaimed(this.held, completed, at);
    else if (ended !== undefined) this.held = weeklyGone(this.held, ended);
    else if (none !== undefined) this.held = weeklyNoneRunning(this.held);
    else if (abouts !== undefined && giver !== undefined) {
      const words = abouts.split(',').map((word) => word.trim());
      this.held = weeklyWord(this.held, giver, words);
    } else if (reward !== undefined && ends !== undefined) {
      const name = this.list?.name ?? null;
      this.closeList(at);
      if (name !== null) this.held = weeklyRewardSaid(this.held, name, { reward, ends }, at);
    } else if (quest !== undefined && met !== undefined && giver !== undefined) {
      this.held = weeklyAllMet(this.held, quest, giver, at);
    } else if (quest !== undefined && task !== undefined) {
      this.held = weeklyTaskDone(this.held, quest, task, at);
    }
  }
}

/** The board's rows as its quests: a reward row is about the quest row above it. */
function offersOf(board: BatchBlock, at: number): WeeklyOffer[] {
  const offers: WeeklyOffer[] = [];
  for (const row of board.rows) {
    const { quest, giver, level, when, day, buff, reward } = row as Partial<Record<string, string>>;
    if (quest !== undefined) {
      offers.push({
        name: quest,
        giver: giver ?? null,
        about: null,
        reward: null,
        level: level === undefined ? null : Number(level),
        starts: when === 'Starts' ? (day ?? null) : null,
        ends: when === 'Ends' ? (day ?? null) : null,
        at
      });
      continue;
    }
    const last = offers.at(-1);
    if (last === undefined || reward === undefined) continue;
    last.reward = `${buff ?? ''}: ${reward}`;
    if (level !== undefined) last.level = Number(level);
  }
  return offers;
}
