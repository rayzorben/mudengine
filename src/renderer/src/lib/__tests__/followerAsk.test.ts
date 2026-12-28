import { describe, expect, it, vi } from 'vitest';

import { askingFollowers, createFollowerQuestions } from '../followerAsk';
import { EMPTY_CHARACTER } from '@shared/character';
import type { IpcApi, SessionId } from '@shared/ipc';
import type { Route } from '@shared/world';

const SOUL = 'soul' as SessionId;
const YANG = 'yang' as SessionId;
const ROUTE: Route = { steps: [], cost: 0, blocked: false };

/** The bridge for characters that each follow `following`, every other call a spy. */
function bridge(following: string | null) {
  const calls = {
    getCharacter: vi.fn(async () => ({
      ...EMPTY_CHARACTER,
      party: { ...EMPTY_CHARACTER.party, following }
    })),
    followerAnswer: vi.fn(),
    startLoop: vi.fn(async (): Promise<string | null> => null),
    walkRoute: vi.fn(async () => ({ started: true as const })),
    startMoving: vi.fn(async () => ({ started: true as const })),
    setTask: vi.fn(async (): Promise<string | null> => null)
  };
  const questions = createFollowerQuestions();
  return { calls, questions, api: askingFollowers(calls as unknown as IpcApi, questions) };
}

const opened = (questions: ReturnType<typeof bridge>['questions']) =>
  vi.waitFor(() => expect(questions.asked()).not.toBeNull());

describe('starting a loop or a route on a character', () => {
  it('asks nothing of one that follows nobody', async () => {
    const { api, calls, questions } = bridge(null);
    expect(await api.startLoop(SOUL, 'Orcs')).toBeNull();
    expect(calls.startLoop).toHaveBeenCalledWith(SOUL, 'Orcs');
    expect(questions.asked()).toBeNull();
    expect(calls.followerAnswer).not.toHaveBeenCalled();
  });

  it('waits for the answer on a follower, then starts it', async () => {
    const { api, calls, questions } = bridge('Rayzor');
    const started = api.startLoop(SOUL, 'Orcs');
    await opened(questions);
    expect(questions.asked()).toEqual({ session: SOUL, leader: 'Rayzor' });
    expect(calls.startLoop).not.toHaveBeenCalled();
    questions.answer(true);
    expect(await started).toBeNull();
    expect(calls.startLoop).toHaveBeenCalledOnce();
    expect(calls.followerAnswer).toHaveBeenCalledWith(SOUL, 'Rayzor', true);
  });

  it('starts nothing for a follower that stays, and records the answer', async () => {
    const { api, calls, questions } = bridge('Rayzor');
    const walked = api.walkRoute(SOUL, ROUTE);
    await opened(questions);
    questions.answer(false);
    expect(await walked).toMatchObject({ stayed: true });
    expect(calls.walkRoute).not.toHaveBeenCalled();
    expect(calls.followerAnswer).toHaveBeenCalledWith(SOUL, 'Rayzor', false);
  });

  it('does not ask again when play is pressed with the distance agreed to', async () => {
    const { api, calls, questions } = bridge('Rayzor');
    expect(await api.startMoving(SOUL, null, 40)).toEqual({ started: true });
    expect(calls.startMoving).toHaveBeenCalledWith(SOUL, null, 40);
    expect(questions.asked()).toBeNull();
  });

  it('asks about the house sort, and not about a task that stays in the room', async () => {
    const { api, calls, questions } = bridge('Rayzor');
    await api.setTask(SOUL, 'treasure-dig', true);
    await api.setTask(SOUL, 'house-sort', false);
    expect(calls.setTask).toHaveBeenCalledTimes(2);
    const sorting = api.setTask(SOUL, 'house-sort', true);
    await opened(questions);
    questions.answer(false);
    expect(await sorting).not.toBeNull();
    expect(calls.setTask).toHaveBeenCalledTimes(2);
  });

  it('holds one question a character, asked oldest first', async () => {
    const questions = createFollowerQuestions();
    const first = questions.ask({ session: SOUL, leader: 'Rayzor' });
    const again = questions.ask({ session: SOUL, leader: 'Rayzor' });
    const other = questions.ask({ session: YANG, leader: 'Rayzor' });
    questions.answer(true);
    expect(await Promise.all([first, again])).toEqual([true, true]);
    expect(questions.asked()?.session).toBe(YANG);
    questions.answer(false);
    expect(await other).toBe(false);
    expect(questions.asked()).toBeNull();
  });
});
