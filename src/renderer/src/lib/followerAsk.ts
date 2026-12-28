/**
 * A character following a party leader is asked about before it walks off on
 * its own (Ray, 2026-12-27): a loop or a route started on a follower takes it
 * away from the party. Every window call that starts one is asked here, where
 * the bridge is made (`main.tsx`), so no button, menu or palette row starts
 * one unasked. Who leads is main's own reading at the click. `FollowerPrompt`
 * draws the question.
 */
import { t } from './i18n';
import type { IpcApi, SessionId } from '@shared/ipc';

export interface FollowerQuestion {
  session: SessionId;
  /** Who the character follows, as the server printed the name. */
  leader: string;
}

export interface FollowerQuestions {
  /** Puts a question; resolves true to go. One already open for the character answers for both. */
  ask(question: FollowerQuestion): Promise<boolean>;
  /** The question on screen, oldest first, or null. */
  asked(): FollowerQuestion | null;
  answer(goes: boolean): void;
  subscribe(listener: () => void): () => void;
}

interface OpenQuestion {
  question: FollowerQuestion;
  answered: Promise<boolean>;
  resolve(goes: boolean): void;
}

export function createFollowerQuestions(): FollowerQuestions {
  let open: readonly OpenQuestion[] = [];
  const listeners = new Set<() => void>();
  const put = (next: readonly OpenQuestion[]): void => {
    open = next;
    for (const listener of listeners) listener();
  };
  return {
    ask(question) {
      const held = open.find((each) => each.question.session === question.session);
      if (held !== undefined) return held.answered;
      let resolve: (goes: boolean) => void = () => undefined;
      const answered = new Promise<boolean>((settle) => {
        resolve = settle;
      });
      put([...open, { question, answered, resolve }]);
      return answered;
    },
    asked: () => open[0]?.question ?? null,
    answer(goes) {
      const [first, ...rest] = open;
      if (first === undefined) return;
      put(rest);
      first.resolve(goes);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

/** The window's questions: the bridge puts them, `FollowerPrompt` answers them. */
export const followerQuestions = createFollowerQuestions();

/** `api` with every call that starts a loop or a route asked about first for a follower. */
export function askingFollowers(api: IpcApi, questions: FollowerQuestions): IpcApi {
  /** Null to go, or what to say for a character that stays. */
  const staying = async (session: SessionId): Promise<string | null> => {
    const leader = (await api.getCharacter(session)).party.following;
    if (leader === null) return null;
    const goes = await questions.ask({ session, leader });
    api.followerAnswer(session, leader, goes);
    return goes ? null : t('movement.followerStayed', { leader });
  };
  /** A call answered with its refusal, or null. */
  const refusing =
    <A extends unknown[]>(move: (session: SessionId, ...args: A) => Promise<string | null>) =>
    async (session: SessionId, ...args: A): Promise<string | null> =>
      (await staying(session)) ?? move(session, ...args);
  /** Play and Back, pressed again with the distance agreed to: this question was answered then. */
  const agreed = <A>(confirmed: number | null, session: SessionId, move: () => Promise<A>) =>
    confirmed === null ? starting(session, move) : move();
  const starting = async <A>(
    session: SessionId,
    move: () => Promise<A>
  ): Promise<A | { refused: string; stayed: true }> => {
    const refused = await staying(session);
    return refused === null ? move() : { refused, stayed: true };
  };
  return {
    ...api,
    walkRoute: (session, route, run) => starting(session, () => api.walkRoute(session, route, run)),
    startMoving: (session, loop, confirmed) =>
      agreed(confirmed, session, () => api.startMoving(session, loop, confirmed)),
    stepBack: (session, confirmed) =>
      agreed(confirmed, session, () => api.stepBack(session, confirmed)),
    startLoop: refusing(api.startLoop),
    runLoop: refusing(api.runLoop),
    collectThenWalk: refusing(api.collectThenWalk),
    acquireItem: refusing(api.acquireItem),
    searchArea: refusing(api.searchArea),
    findMob: refusing(api.findMob),
    listGangShops: refusing(api.listGangShops),
    sortGanghouse: refusing(api.sortGanghouse),
    startCashRun: refusing(api.startCashRun),
    questRun: refusing(api.questRun),
    weeklyRun: refusing(api.weeklyRun),
    gearTrip: refusing(api.gearTrip),
    sellRun: refusing(api.sellRun),
    // Of the Automations card's tasks, the house sort is the one that walks.
    setTask: (session, task, on) =>
      on && task === 'house-sort'
        ? refusing(api.setTask)(session, task, on)
        : api.setTask(session, task, on)
  };
}
