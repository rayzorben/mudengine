/**
 * The party members a leader takes along on a quest run (Ray, 2026-12-09).
 * Once the leader has an item, and again before the step's ask or phrase, each
 * member is asked whether they carry what the step takes or checks
 * (`PartyStoppers`: `@stoppers` to this client, `@have` to anyone else). A
 * copy is got for each who lacks one and handed over at the asker
 * (`QuestHandover`). The leader's line then goes to the members who carry it:
 * `.@party <line>` where they are the whole party, `/<name> @do <line>` to
 * each where they are some of it. Their own counters say whether they have the
 * step (`QuestMemberCheck`): one who does not is told again, and the run stops
 * for one who still does not, or who lacks an item. Where a counter cannot be
 * read, a member without the item is named and left out of that step.
 * `mudengine-automation` › `parts/errands.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { partyMembers, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { playerKey } from '../../shared/players';
import type { Quest } from '../../shared/quests';
import { partyLine, saidRemote } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';
import type { CarryQuestion, StopperAnswer } from './PartyStoppers';
import { QuestHandover, type Lacking } from './QuestHandover';
import {
  memberRanks,
  QuestMemberCheck,
  stops,
  type CheckedStep,
  type MemberStop
} from './QuestMemberCheck';
import type { Remotes } from './Remotes';

/** What the run needs of the remotes: the carry question, a member's `@do` and their counter. */
export type QuestPartyRemotes = Pick<Remotes, 'ask' | 'counters'> & {
  readonly stoppers: Pick<Remotes['stoppers'], 'settle' | 'used' | 'gave'>;
};

/** What every relayed line's key starts with, so a run that stops can take them back. */
const RELAY_KEY = 'quests:party:';

/** One item as the question each member is asked about it. */
const carryQuestion = (item: { id: number; name: string }): CarryQuestion => ({
  key: `item:${item.id}`,
  name: item.name,
  items: [item]
});

/** Files `who` under an item, by `playerKey`. */
function addTo(sets: Map<number, Set<string>>, item: number, who: readonly string[]): void {
  sets.set(item, new Set([...(sets.get(item) ?? []), ...who.map(playerKey)]));
}

export class QuestParty {
  private members: string[] = [];
  /** The step the sets below are about. */
  private step: number | null = null;
  /** What was asked this step, getting an item or before the act: each asks afresh once. */
  private readonly asked = new Set<string>();
  /** The members told to ask for an item themselves this step, by item and `playerKey`. */
  private readonly toldFor = new Map<number, Set<string>>();
  /** Members asking a script for their own item now; the leader stands there until they have. */
  private telling: { who: readonly string[]; since: number; listed: boolean } | null = null;
  /** The members handed an item this run and still holding it, by item and `playerKey`. */
  private readonly given = new Map<number, Set<string>>();
  /** The items this step takes, which nobody handed one holds after it. */
  private readonly takes = new Set<number>();
  /** What has been said this step, so a notice repeated per status line goes once. */
  private readonly told = new Set<string>();
  private readonly handover: QuestHandover;
  private readonly check: QuestMemberCheck;
  /** The members who had this step's rank before it, by `playerKey`: nothing is got or said for them. */
  private readonly done = new Set<string>();
  /** The members this step is done with; null until `ready` says, which a rank the leader had skips. */
  private doing: readonly string[] | null = null;
  /** The step's line as last sent to members, how often, and when; null for a kill, or before it goes. */
  private act: { command: string; times: number; at: number } | null = null;
  /** When the leader's own step was seen done, where no line was sent to the members. */
  private leaderDone: number | null = null;

  constructor(
    private readonly queue: CommandQueue,
    private readonly remotes: () => QuestPartyRemotes,
    private readonly notice: NoticeSink | undefined,
    private readonly now: () => number,
    printsCounters: () => boolean
  ) {
    this.check = new QuestMemberCheck({
      counters: () => this.remotes().counters,
      printsCounters,
      ask: (id, who, again, state) => this.askCounter(id, who, again, state),
      say: (message) => this.notice?.(message, 'quest-run'),
      now
    });
    this.handover = new QuestHandover(
      queue,
      (who, item) => {
        this.remotes().stoppers.gave(who, item);
        addTo(this.given, item, [who]);
      },
      notice,
      now
    );
  }

  /** The members chosen for this run, in the order the player listed them. */
  get along(): readonly string[] {
    return this.members;
  }

  start(members: readonly string[], quest: Quest): void {
    this.members = [...members];
    this.onStep(null);
    this.given.clear();
    this.check.start(quest, members);
  }

  /**
   * Whether step `step` can be done for the members, before anything is got for
   * it: null while a counter is being asked, or why it cannot.
   */
  standing(step: number, checked: CheckedStep, state: CharacterState): 'ready' | MemberStop | null {
    this.onStep(step);
    if (this.relaying()) return null;
    const present = this.present(state);
    const left = this.check.before(checked, present, state);
    if (left === null || stops(left)) return left;
    for (const who of present) {
      if (left.includes(who)) continue;
      this.done.add(playerKey(who));
      const words = { who, quest: checked.quest.name, nth: checked.nth };
      this.say(`done:${who}`, t('automation.quests.party.already', words));
    }
    return 'ready';
  }

  /**
   * The members a copy of `item` is still to be got for on step `step` (the
   * plan's index), or null while one is being asked. Only one who said they
   * carry none: a silent member is told the step anyway (`ready`). Null too
   * while members told to ask for their own are still doing it.
   */
  wanting(
    step: number,
    item: { id: number; name: string },
    state: CharacterState
  ): string[] | null {
    this.onStep(step);
    if (this.stillTelling(state)) return null;
    const answers = this.settle('get', carryQuestion(item), this.due(state));
    if (answers === null) return null;
    const told = this.toldFor.get(item.id);
    const wanting = [...answers].flatMap(([who, answer]) =>
      answer.kind === 'lacks' && told?.has(playerKey(who)) !== true ? [who] : []
    );
    if (wanting.length > 0) {
      const words = { who: wanting.join(', '), item: item.name };
      this.say(`getting:${item.id}`, t('automation.quests.party.getting', words));
    }
    return wanting;
  }

  /** No copy could be got for these members; `ready` says what that means for the step. */
  gaveUp(item: string, who: readonly string[]): void {
    this.notice?.(t('automation.quests.party.notGot', { who: who.join(', '), item }), 'quest-run');
  }

  /**
   * A script hands `item` to whoever says `command`: these members say it for
   * their own, once a step. Whether they got it is asked before the act.
   */
  tellToGet(command: string, item: number, who: readonly string[], state: CharacterState): void {
    addTo(this.toldFor, item, who);
    this.telling = { who, since: this.now(), listed: false };
    this.relay(command, who, state);
  }

  /**
   * Whether members are still asking a script for their own item: held for the
   * longest delay a script has, then for the listing they are told to ask for,
   * since a script's item is named by nothing else and `@have` answers off it.
   */
  private stillTelling(state: CharacterState): boolean {
    const telling = this.telling;
    if (telling === null) return false;
    const holds = telling.listed ? tuning().quests.replyMs : tuning().walk.handoverDelayMs;
    if (this.now() - telling.since < holds) return true;
    if (telling.listed) {
      this.telling = null;
      return false;
    }
    this.telling = { ...telling, since: this.now(), listed: true };
    this.relay('i', telling.who, state);
    return true;
  }

  /**
   * Who of the chosen members goes along on step `step`, null while a member
   * is still being asked about an item or handed one, or why it cannot be done
   * for all of them: one whose counter is read and who lacks an item stops it
   * before the leader hands over their own.
   */
  ready(
    step: number,
    brings: ReadonlyArray<{ id: number; name?: string; hand: boolean }>,
    state: CharacterState
  ): readonly string[] | MemberStop | null {
    this.onStep(step);
    const present = this.due(state);
    if (present.length === 0) return (this.doing = []);
    let waiting = false;
    const lacking: Lacking[] = [];
    for (const { id, name, hand } of brings) {
      if (hand) this.takes.add(id);
      if (name === undefined) {
        // `@have` asks by name, and the realm gave this row none.
        this.say(`unnamed:${id}`, t('automation.quests.party.unnamed', { id }));
        continue;
      }
      const answers = this.settle('act', carryQuestion({ id, name }), present);
      if (answers === null) {
        waiting = true;
        continue;
      }
      for (const [who, answer] of answers) {
        if (answer.kind === 'lacks') lacking.push({ who, item: { id, name } });
        else if (answer.kind === 'silent') {
          const words = { who, item: name };
          this.say(`silent:${who}:${id}`, t('automation.quests.party.silent', words));
        }
      }
    }
    if (waiting || this.handover.handing(lacking, state)) return null;
    for (const { who, item } of lacking) {
      const words = { who, item: item.name };
      if (this.check.checks(who)) return { stop: t('automation.quests.party.without', words) };
      this.say(`lacks:${who}:${item.id}`, t('automation.quests.party.lacks', words));
    }
    const without = new Set(lacking.map(({ who }) => who));
    return (this.doing = present.filter((who) => !without.has(who)));
  }

  /** The leader's step sent on to `along`, whose counters are read after it (`settled`). */
  tell(command: string, along: readonly string[], state: CharacterState): void {
    if (along.length === 0) return;
    const act = { command, times: (this.act?.times ?? 0) + 1, at: this.now() };
    this.act = act;
    this.check.fresh();
    this.relay(command, along, state, () => void (act.at = this.now()));
  }

  /**
   * The leader has the step: whether every member along has it too. One whose
   * counter did not move is told again, `times` in all; null while that is
   * being read, and why the run stops when one still has not got it. The run
   * stands in the room until then, so nobody is walked or teleported off
   * before they have done it (Soul at Chancellor Annora, 2026-12-27). A step
   * the leader already had is told to nobody, and every member needs it.
   */
  settled(
    step: number,
    checked: CheckedStep,
    times: number,
    state: CharacterState
  ): 'done' | MemberStop | null {
    this.onStep(step);
    if (this.relaying()) return null;
    const left = this.present(state);
    const along = this.doing?.filter((who) => left.includes(who)) ?? left;
    this.leaderDone ??= this.now();
    const since = (this.act?.at ?? this.leaderDone) + (checked.step.delaySeconds ?? 0) * 1000;
    const short = this.check.after(checked, along, since, state);
    if (short === null || stops(short)) return short;
    const { quest, nth } = checked;
    const to = checked.step.to ?? '?';
    if (short.size === 0) {
      const read = along.filter((who) => this.check.checks(who));
      if (read.length > 0) {
        const words = { who: read.join(', '), quest: quest.name, rank: to };
        this.say('settled', t('automation.quests.party.settled', words));
      }
      return 'done';
    }
    if (this.act !== null && this.act.times < times) {
      this.tell(this.act.command, [...short.keys()], state);
      return null;
    }
    const words = { who: memberRanks(short), quest: quest.name, nth, to };
    return { stop: t('automation.quests.party.unmoved', words) };
  }

  /** The leader's line, sent on to `along`: one `.@party` where they are the whole party, else an `@do` each. */
  private relay(
    command: string,
    along: readonly string[],
    state: CharacterState,
    onSent?: () => void
  ): void {
    if (along.length === 0) return;
    if (this.everyone(along, state)) {
      const taken = this.queue.enqueue({
        command: partyLine(command),
        priority: 'probe',
        // By the line, so an item's ask still queued is not lost to the step's own.
        coalesceKey: `${RELAY_KEY}${command}`,
        reason: t('automation.quests.party.reasonRelay', { command }),
        decision: 'quest-run',
        onSent
      });
      this.notice?.(
        taken
          ? t('automation.quests.party.relayedParty', { command, who: along.join(', ') })
          : t('automation.quests.party.relayRefused', { command, who: along.join(', ') }),
        'quest-run'
      );
      return;
    }
    const told = along.filter((who) => this.remotes().ask(who, 'do', state, command, 'quest-run'));
    const refused = along.filter((who) => !told.includes(who));
    if (told.length > 0) {
      this.notice?.(
        t('automation.quests.party.relayedDo', { command, who: told.join(', ') }),
        'quest-run'
      );
    }
    if (refused.length > 0) {
      this.notice?.(
        t('automation.quests.party.relayRefused', { command, who: refused.join(', ') }),
        'quest-run'
      );
    }
  }

  /** Whether `who` are the whole joined party, so one line said aloud reaches them all. */
  private everyone(who: readonly string[], state: CharacterState): boolean {
    return partyMembers(state).every((member) =>
      who.some((each) => playerKey(each) === playerKey(member))
    );
  }

  /** `.@abil <id>` where these members are the whole party, else, or asked again, a telepath each. */
  private askCounter(
    id: number,
    who: readonly string[],
    again: boolean,
    state: CharacterState
  ): readonly string[] {
    if (again || !this.everyone(who, state)) {
      return who.filter((each) => this.remotes().ask(each, 'abil', state, String(id), 'quest-run'));
    }
    const names = who.join(', ');
    const taken = this.queue.enqueue({
      command: saidRemote('abil', String(id)),
      priority: 'probe',
      coalesceKey: `${RELAY_KEY}abil`,
      reason: t('automation.quests.party.reasonAbil', { who: names, id }),
      decision: 'quest-run',
      onSent: () => this.check.wentOut()
    });
    return taken ? who : [];
  }

  /** Whether a line for the members is still in the queue: nobody can have answered it. */
  private relaying(): boolean {
    return this.queue.queued((intent) => intent.coalesceKey?.startsWith(RELAY_KEY) === true);
  }

  /** A run that stops takes back the `.@party` line and the give it had not sent yet. */
  takeBack(): void {
    this.handover.takeBack();
    this.queue.cancel((intent) => intent.coalesceKey?.startsWith(RELAY_KEY) === true);
  }

  /** What was asked and said is one step's: the last one may have taken the item. */
  private onStep(step: number | null): void {
    if (this.step === step) return;
    this.step = step;
    this.asked.clear();
    this.toldFor.clear();
    this.telling = null;
    for (const item of this.takes) this.given.delete(item);
    this.takes.clear();
    this.told.clear();
    this.done.clear();
    this.doing = null;
    this.act = null;
    this.leaderDone = null;
    this.check.fresh();
    this.handover.start();
  }

  /** The members still in the party this step is not already done for. */
  private due(state: CharacterState): readonly string[] {
    return this.present(state).filter((who) => !this.done.has(playerKey(who)));
  }

  /** The chosen members still in the party. One who left is named, and out for the rest of the run. */
  private present(state: CharacterState): readonly string[] {
    const joined = new Set(partyMembers(state).map(playerKey));
    const gone = this.members.filter((who) => !joined.has(playerKey(who)));
    if (gone.length > 0) {
      this.members = this.members.filter((who) => !gone.includes(who));
      this.notice?.(t('automation.quests.party.notInParty', { who: gone.join(', ') }), 'quest-run');
    }
    return this.members;
  }

  /**
   * Each member's answer about an item, or null while one is still to come.
   * One handed it this run and not yet asked for it by a step is not asked:
   * MegaMUD answers `@have` off its last `i`.
   */
  private settle(
    stage: 'get' | 'act',
    question: CarryQuestion,
    members: readonly string[]
  ): ReadonlyMap<string, StopperAnswer> | null {
    const { stoppers } = this.remotes();
    const given = this.given.get(question.items[0]!.id);
    const asking = members.filter((who) => given?.has(playerKey(who)) !== true);
    const key = `${stage}:${question.key}`;
    if (!this.asked.has(key)) {
      this.asked.add(key);
      for (const who of asking) stoppers.used(who, question);
    }
    const settled = stoppers.settle(question, asking);
    return settled.asking.length > 0 ? null : settled.answers;
  }

  private say(key: string, message: string): void {
    if (this.told.has(key)) return;
    this.told.add(key);
    this.notice?.(message, 'quest-run');
  }
}
