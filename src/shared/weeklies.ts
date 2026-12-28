/**
 * The Adventurer's Board's weekly quests (The Experiment, a Paradigm realm):
 * what the server printed about each one this character has, and the board's
 * list. None of it is in the world database, so a quest here lasts from its
 * first line to its end date. A task is done when the server says so; the
 * kills counted between two of its statements are this client's own count.
 * Rests on the OCI logs of 2026-12-28 and, where said, the realm's handoff
 * to client developers. `mudengine-world` › `parts/quests.md`.
 */
import { DAY_MS, isRecord } from './values';
import { mobKey, type RoomId } from './world';

/** What one task asks for, read from the server's own words. */
export type WeeklyAct =
  /** `Ask Skali about "godfrey"`. */
  | { kind: 'ask'; who: string; about: string }
  /** `Kill skeleton or zombie or shade`: any of them counts. */
  | { kind: 'kill'; mobs: string[] }
  /** `Kill different monsters`: each kind of monster counts once. */
  | { kind: 'different' }
  /** `Kill monsters`: any kill counts. */
  | { kind: 'any' }
  /** Anything else: a made-up item gathered or found, or words nobody has seen yet. */
  | { kind: 'other' };

export interface WeeklyTask {
  /** The server's words, which its `- done.` line repeats. */
  text: string;
  act: WeeklyAct;
  /** How many of `want`: the server's last figure and the kills seen since. */
  have: number;
  want: number;
  /** The server said it is done. */
  done: boolean;
}

export interface WeeklyQuest {
  name: string;
  /** Who gives it and takes it back, and the word asked; null until a line named them. */
  giver: string | null;
  about: string | null;
  /** Empty until the server has listed them. */
  tasks: WeeklyTask[];
  reward: string | null;
  /** The day it ends as the server prints it, `Jan 03`. */
  ends: string | null;
  /** The reward was taken. */
  claimed: boolean;
  /** The monsters killed since it started, by realm row: a kind counts once. */
  killed: string[];
  /** When it was last heard of. */
  at: number;
}

/** A quest on the board. */
export interface WeeklyOffer {
  name: string;
  /** Null where the board leaves it out, as it does for a quest above this character's level. */
  giver: string | null;
  /** The word to ask, once a greeting stated it. */
  about: string | null;
  /** `Utility: +10 Quickness, +5 Encum%`. */
  reward: string | null;
  level: number | null;
  /** The day it starts, while it has not, and the day it ends once it has. */
  starts: string | null;
  ends: string | null;
  at: number;
}

export interface WeeklyBook {
  /** An Adventurer's Board was seen, or anything it gives: this realm has weekly quests. */
  seen: boolean;
  quests: readonly WeeklyQuest[];
  offers: readonly WeeklyOffer[];
}

export const NO_WEEKLIES: WeeklyBook = { seen: false, quests: [], offers: [] };

/** Where the book is kept between sessions (`Belongings`). */
export interface WeekliesSink {
  recallWeeklies(): WeeklyBook;
  rememberWeeklies(book: WeeklyBook): void;
}

export const NO_WEEKLIES_KEPT: WeekliesSink = {
  recallWeeklies: () => NO_WEEKLIES,
  rememberWeeklies: () => {}
};

// ------------------------------------------------------------------ the plan

/** One thing a run does, in the order it does them. */
export interface WeeklyStep {
  /** `start` and `claim` are the giver asked; `ask` and `hunt` are a task each. */
  kind: 'start' | 'ask' | 'hunt' | 'claim';
  /** Who is asked, and the word; the word is null until the giver is greeted. */
  who: string | null;
  about: string | null;
  /** What is hunted; empty where any monster counts. */
  mobs: string[];
  /** The task it is for, in the server's words; null for `start` and `claim`. */
  task: string | null;
  at: { room: RoomId; place: string } | null;
  /** Moves from the step before; null where that is decided on the way. */
  moves: number | null;
}

export interface WeeklyPlan {
  steps: WeeklyStep[];
  /** The tasks no step does, each with why. */
  left: Array<{ task: string; why: string }>;
  /** Why there is nothing to run, or null. */
  refusal: string | null;
}

// ------------------------------------------------------------------- reading

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What a task asks for. `Kill monsters` with words after it is not one of the kinds seen. */
export function weeklyAct(text: string): WeeklyAct {
  const ask = /^Ask (?<who>.+) about "(?<about>.+)"$/.exec(text)?.groups;
  if (ask) return { kind: 'ask', who: ask['who'] ?? '', about: ask['about'] ?? '' };
  const kill = /^Kill (?<what>.+)$/.exec(text)?.groups?.['what'];
  if (kill === undefined) return { kind: 'other' };
  if (kill === 'monsters') return { kind: 'any' };
  if (kill === 'different monsters') return { kind: 'different' };
  if (/^(?:different )?monsters\b/.test(kill)) return { kind: 'other' };
  return { kind: 'kill', mobs: kill.split(' or ').map((mob) => mob.trim()) };
}

/** A task and its count: `not done`, `done` or `12/40`. Null where the count is none of them. */
export function weeklyTask(text: string, count: string): WeeklyTask | null {
  const act = weeklyAct(text);
  if (count === 'done') return { text, act, have: 1, want: 1, done: true };
  if (count === 'not done') return { text, act, have: 0, want: 1, done: false };
  const figures = /^(\d+)\/(\d+)$/.exec(count);
  if (figures === null) return null;
  const have = Number(figures[1]);
  const want = Number(figures[2]);
  return { text, act, have, want, done: want > 0 && have >= want };
}

/** The tasks the server has not said are done. */
export function weeklyOwed(quest: WeeklyQuest): WeeklyTask[] {
  return quest.tasks.filter((task) => !task.done);
}

/** Whether everything is done and the reward is still to be taken. */
export function weeklyReady(quest: WeeklyQuest): boolean {
  return !quest.claimed && quest.tasks.length > 0 && weeklyOwed(quest).length === 0;
}

export function weeklyNamed(book: WeeklyBook, name: string): WeeklyQuest | undefined {
  return book.quests.find((quest) => same(quest.name, name));
}

export function offerNamed(book: WeeklyBook, name: string): WeeklyOffer | undefined {
  return book.offers.find((offer) => same(offer.name, name));
}

/** The board's current quests this character has not started. */
export function weeklyOpen(book: WeeklyBook): WeeklyOffer[] {
  return book.offers.filter(
    (offer) => offer.starts === null && weeklyNamed(book, offer.name) === undefined
  );
}

// --------------------------------------------------------------------- folds

const changed = (
  book: WeeklyBook,
  name: string,
  change: (quest: WeeklyQuest) => WeeklyQuest
): WeeklyBook => ({
  ...book,
  quests: book.quests.map((quest) => (same(quest.name, name) ? change(quest) : quest))
});

/** The server started this quest. What an earlier one of the name had counted is gone. */
export function weeklyStarted(
  book: WeeklyBook,
  name: string,
  asked: { giver: string | null; about: string | null },
  at: number
): WeeklyBook {
  const offer = offerNamed(book, name);
  const quest: WeeklyQuest = {
    name,
    giver: offer?.giver ?? asked.giver,
    // A greeting's own word first: a word of two is cut short in the ask.
    about: offer?.about ?? asked.about,
    tasks: [],
    reward: offer?.reward ?? null,
    ends: offer?.ends ?? null,
    claimed: false,
    killed: [],
    at
  };
  const others = book.quests.filter((each) => !same(each.name, name));
  return { ...book, seen: true, quests: [...others, quest] };
}

/**
 * Which quest a list with no title is: the one whose tasks it repeats. The
 * giver's `You are not finished yet.` prints the list alone, and two quests
 * can both ask for `Kill monsters`, so the most tasks shared wins and a tie
 * is nobody's.
 */
export function weeklyOfTasks(book: WeeklyBook, tasks: readonly WeeklyTask[]): string | null {
  const shared = book.quests
    .filter((quest) => !quest.claimed)
    .map((quest) => ({
      name: quest.name,
      count: tasks.filter((task) => quest.tasks.some((own) => same(own.text, task.text))).length
    }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count);
  const [first, second] = shared;
  return first === undefined || first.count === second?.count ? null : first.name;
}

/** The server listed a quest's tasks: its figures stand over this client's count. */
export function weeklyListed(
  book: WeeklyBook,
  name: string,
  tasks: readonly WeeklyTask[],
  at: number
): WeeklyBook {
  const held = weeklyNamed(book, name) === undefined ? unnamed(book, name, at) : book;
  return changed(held, name, (quest) => ({ ...quest, tasks: [...tasks], at }));
}

/** A quest first heard of through its list, started before this client was reading. */
function unnamed(book: WeeklyBook, name: string, at: number): WeeklyBook {
  return weeklyStarted(book, name, { giver: null, about: null }, at);
}

export function weeklyRewardSaid(
  book: WeeklyBook,
  name: string,
  said: { reward: string; ends: string },
  at: number
): WeeklyBook {
  return changed(book, name, (quest) => ({
    ...quest,
    // `A boon from bishop (Utility)` says less than the board's own row.
    reward: quest.reward ?? said.reward,
    ends: said.ends,
    at
  }));
}

/** `Weekly quest "X": <task> - done.` The one line that finishes a task. */
export function weeklyTaskDone(
  book: WeeklyBook,
  name: string,
  text: string,
  at: number
): WeeklyBook {
  const held = weeklyNamed(book, name) === undefined ? unnamed(book, name, at) : book;
  return changed(held, name, (quest) => {
    const known = quest.tasks.some((task) => same(task.text, text));
    const tasks = known
      ? quest.tasks
      : [...quest.tasks, { text, act: weeklyAct(text), have: 1, want: 1, done: true }];
    return {
      ...quest,
      tasks: tasks.map((task) =>
        same(task.text, text) ? { ...task, have: task.want, done: true } : task
      ),
      at
    };
  });
}

/** `all requirements met. Return to <giver>.`: every task is done, whatever was counted. */
export function weeklyAllMet(
  book: WeeklyBook,
  name: string,
  giver: string,
  at: number
): WeeklyBook {
  const held = weeklyNamed(book, name) === undefined ? unnamed(book, name, at) : book;
  return changed(held, name, (quest) => ({
    ...quest,
    giver,
    tasks: quest.tasks.map((task) => ({ ...task, have: task.want, done: true })),
    at
  }));
}

export function weeklyClaimed(book: WeeklyBook, name: string, at: number): WeeklyBook {
  const held = weeklyNamed(book, name) === undefined ? unnamed(book, name, at) : book;
  return changed(held, name, (quest) => ({ ...quest, claimed: true, at }));
}

export function weeklyGone(book: WeeklyBook, name: string): WeeklyBook {
  return {
    ...book,
    quests: book.quests.filter((quest) => !same(quest.name, name)),
    offers: book.offers.filter((offer) => !same(offer.name, name))
  };
}

/** `You have no weekly quests in progress.`: what was finished is kept, the rest is not running. */
export function weeklyNoneRunning(book: WeeklyBook): WeeklyBook {
  return { ...book, quests: book.quests.filter((quest) => quest.claimed) };
}

/**
 * `bishop may have a task for you (graves, relics)`: the words that start what
 * this giver has. A word goes to a quest only where one of each is left
 * unmatched, since the line does not say which word is whose.
 */
export function weeklyWord(book: WeeklyBook, giver: string, abouts: readonly string[]): WeeklyBook {
  const theirs = [
    ...book.quests.filter((quest) => !quest.claimed),
    ...book.offers.filter((offer) => offer.starts === null)
  ].filter((entry) => isBy(entry, giver));
  const known = new Map<string, string>();
  for (const { name, about } of theirs) if (about !== null) known.set(name.toLowerCase(), about);
  const words = abouts.filter((word) => ![...known.values()].some((about) => same(about, word)));
  const names = new Set(theirs.map(({ name }) => name.toLowerCase()));
  const unread = [...names].filter((name) => !known.has(name));
  const [about, name] = [words[0], unread[0]];
  if (about === undefined || name === undefined || words.length > 1 || unread.length > 1) {
    return book;
  }
  const word = <T extends WeeklyOffer | WeeklyQuest>(entry: T): T =>
    entry.name.toLowerCase() === name ? { ...entry, about } : entry;
  return { ...book, quests: book.quests.map(word), offers: book.offers.map(word) };
}

const isBy = (entry: { giver: string | null }, giver: string): boolean =>
  entry.giver !== null && same(entry.giver, giver);

/** The board was read: it lists every quest there is, so it replaces what was kept. */
export function weeklyBoard(book: WeeklyBook, offers: readonly WeeklyOffer[]): WeeklyBook {
  return {
    seen: true,
    offers: offers.map((offer) => ({
      ...offer,
      about: offer.about ?? offerNamed(book, offer.name)?.about ?? null
    })),
    quests: book.quests.map((quest) => {
      const offer = offers.find((each) => same(each.name, quest.name));
      if (offer === undefined) return quest;
      return {
        ...quest,
        giver: quest.giver ?? offer.giver,
        reward: offer.reward ?? quest.reward,
        ends: offer.ends ?? quest.ends
      };
    })
  };
}

/**
 * A kill this character was paid for, `mob` being the realm's row. The count
 * is held one short of a task's figure: reaching it is the server's to say.
 */
export function weeklyKill(book: WeeklyBook, mob: string): WeeklyBook {
  let moved = false;
  const quests = book.quests.map((quest) => {
    if (quest.claimed || weeklyOwed(quest).length === 0) return quest;
    const fresh = !quest.killed.includes(mob);
    const tasks = quest.tasks.map((task) =>
      !task.done && task.have < task.want - 1 && counts(task.act, mob, fresh)
        ? { ...task, have: task.have + 1 }
        : task
    );
    if (!fresh && tasks.every((task, index) => task === quest.tasks[index])) return quest;
    moved = true;
    return { ...quest, tasks, killed: fresh ? [...quest.killed, mob] : quest.killed };
  });
  return moved ? { ...book, quests } : book;
}

function counts(act: WeeklyAct, mob: string, fresh: boolean): boolean {
  switch (act.kind) {
    case 'any':
      return true;
    case 'different':
      return fresh;
    case 'kill':
      return act.mobs.some((each) => mobKey(each) === mobKey(mob));
    case 'ask':
    case 'other':
      return false;
    default:
      return act satisfies never;
  }
}

// --------------------------------------------------------------------- dates

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** `Jan 03` as the day nearest `near`: the server prints no year. Null where it is no date. */
export function weeklyDay(date: string, near: number): number | null {
  const parts = /^([A-Za-z]{3}) (\d{1,2})$/.exec(date.trim());
  const month = MONTHS.indexOf((parts?.[1] ?? '').toLowerCase());
  if (parts === null || month === -1) return null;
  const year = new Date(near).getUTCFullYear();
  const days = [year - 1, year, year + 1].map((each) => Date.UTC(each, month, Number(parts[2])));
  return days.reduce((best, day) => (Math.abs(day - near) < Math.abs(best - near) ? day : best));
}

/**
 * The book without what has ended. A quest ends at midnight on the server's
 * clock, which nothing states, so a day printed is kept through the next one.
 */
export function weeklyCurrent(book: WeeklyBook, now: number): WeeklyBook {
  const over = (entry: { ends: string | null; at: number }): boolean => {
    const day = entry.ends === null ? null : weeklyDay(entry.ends, entry.at);
    return now > (day === null ? entry.at + 14 * DAY_MS : day + 2 * DAY_MS);
  };
  // A quest that had not started when the board was read has by its day.
  const offers = book.offers.map((offer) => {
    const day = offer.starts === null ? null : weeklyDay(offer.starts, offer.at);
    return day !== null && now > day + DAY_MS ? { ...offer, starts: null } : offer;
  });
  const kept = {
    ...book,
    quests: book.quests.filter((quest) => !over(quest)),
    offers: offers.filter((offer) => !over(offer))
  };
  const still =
    kept.quests.length === book.quests.length &&
    kept.offers.length === book.offers.length &&
    kept.offers.every((offer, index) => offer === book.offers[index]);
  return still ? book : kept;
}

// ------------------------------------------------------------------ the file

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const figure = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function asTask(value: unknown): WeeklyTask[] {
  if (!isRecord(value)) return [];
  const words = text(value['text']);
  const have = figure(value['have']);
  const want = figure(value['want']);
  if (words === null || have === null || want === null) return [];
  // The act is the words read again, so a kind learned later reads an old file.
  return [{ text: words, act: weeklyAct(words), have, want, done: value['done'] === true }];
}

/** The book as the character's record holds it. A row that does not read is left out. */
export function asWeeklies(value: unknown): WeeklyBook {
  if (!isRecord(value)) return NO_WEEKLIES;
  const rows = (key: string): Array<Record<string, unknown>> => {
    const list = value[key];
    return Array.isArray(list) ? list.filter(isRecord) : [];
  };
  return {
    seen: value['seen'] === true,
    quests: rows('quests').flatMap((row) => {
      const name = text(row['name']);
      const at = figure(row['at']);
      if (name === null || at === null) return [];
      const { tasks, killed } = row;
      return [
        {
          name,
          giver: text(row['giver']),
          about: text(row['about']),
          tasks: Array.isArray(tasks) ? tasks.flatMap(asTask) : [],
          reward: text(row['reward']),
          ends: text(row['ends']),
          claimed: row['claimed'] === true,
          killed: Array.isArray(killed)
            ? killed.filter((mob): mob is string => typeof mob === 'string')
            : [],
          at
        }
      ];
    }),
    offers: rows('offers').flatMap((row) => {
      const name = text(row['name']);
      const at = figure(row['at']);
      if (name === null || at === null) return [];
      return [
        {
          name,
          giver: text(row['giver']),
          about: text(row['about']),
          reward: text(row['reward']),
          level: figure(row['level']),
          starts: text(row['starts']),
          ends: text(row['ends']),
          at
        }
      ];
    })
  };
}
