import { describe, expect, it } from 'vitest';

import { attaches } from '../restore';
import { askInTurn, turnQueue } from '../turns';

/*
 * One restored backscroll at a time, the shown console's first (todo 02,
 * 2026-09-23): four written at once parsed side by side and the console on
 * screen finished last among equals.
 */
describe('the consoles taking turns', () => {
  function job(name: string, shown: boolean, ran: string[], finish: Map<string, () => void>) {
    return {
      shown: () => shown,
      run: (done: () => void) => {
        ran.push(name);
        finish.set(name, done);
      }
    };
  }

  it('runs one at a time, the shown console first among those waiting', () => {
    const queue = turnQueue();
    const ran: string[] = [];
    const finish = new Map<string, () => void>();
    queue.add(job('a', false, ran, finish));
    queue.add(job('b', false, ran, finish));
    queue.add(job('c', true, ran, finish));
    // `a` took the free slot; nothing else runs beside it.
    expect(ran).toEqual(['a']);
    finish.get('a')!();
    expect(ran).toEqual(['a', 'c']);
    finish.get('c')!();
    expect(ran).toEqual(['a', 'c', 'b']);
  });

  it('takes a waiting job back, and frees the slot of a running one', () => {
    const queue = turnQueue();
    const ran: string[] = [];
    const finish = new Map<string, () => void>();
    const takeA = queue.add(job('a', false, ran, finish));
    const takeB = queue.add(job('b', false, ran, finish));
    queue.add(job('c', false, ran, finish));
    takeB();
    // A console disposed mid-restore never calls back; the next one runs.
    takeA();
    expect(ran).toEqual(['a', 'c']);
    // A late callback from the taken-back job moves nothing.
    finish.get('a')!();
    expect(ran).toEqual(['a', 'c']);
  });

  it('keeps the slot for a shown console whose attach has not arrived', () => {
    const queue = turnQueue();
    const ran: string[] = [];
    const finish = new Map<string, () => void>();
    const letGo = queue.hold();
    queue.add(job('hidden', false, ran, finish));
    expect(ran).toEqual([]);
    queue.add(job('shown', true, ran, finish));
    letGo();
    letGo();
    expect(ran).toEqual(['shown']);
    finish.get('shown')!();
    expect(ran).toEqual(['shown', 'hidden']);
  });

  it('chooses among every turn added before the slot is given out', () => {
    const settled: Array<() => void> = [];
    const queue = turnQueue((choose) => settled.push(choose));
    const ran: string[] = [];
    const finish = new Map<string, () => void>();
    queue.add(job('first hidden', false, ran, finish));
    queue.add(job('shown', true, ran, finish));
    queue.add(job('last hidden', false, ran, finish));
    expect(ran).toEqual([]);
    for (const choose of settled) choose();
    // One at a time still: the two hidden ones wait for the shown one's `done`.
    expect(ran).toEqual(['shown']);
    finish.get('shown')!();
    finish.get('first hidden')!();
    expect(ran).toEqual(['shown', 'first hidden', 'last hidden']);
  });
});

/*
 * Every console asked for its attach in mount order, so the shown one, last on
 * the rail, was answered behind the seven before it (`profile:ui
 * -- --characters=7`, 2026-12-05).
 */
describe("the window's attach queue", () => {
  it('asks for the shown console first when every console is added in one commit', async () => {
    const asked: string[] = [];
    const answer = new Map<string, () => void>();
    const console_ = (name: string, shown: boolean) => ({
      shown: () => shown,
      run: (done: () => void) => {
        asked.push(name);
        answer.set(name, done);
      }
    });
    const leave = ['alpha', 'beta'].map((name) => attaches.add(console_(name, false)));
    leave.push(attaches.add(console_('shown', true)));
    await Promise.resolve();
    expect(asked).toEqual(['shown']);
    answer.get('shown')!();
    // The next asks only once the one before it has answered.
    expect(asked).toEqual(['shown', 'alpha']);
    answer.get('alpha')!();
    expect(asked).toEqual(['shown', 'alpha', 'beta']);
    for (const done of leave) done();
  });
});

describe('a request made in its turn', () => {
  /** A request the test answers. */
  function request(): { ask(): Promise<string>; asked(): number; answer(value: string): void } {
    let count = 0;
    let give: (value: string) => void = () => {};
    return {
      ask: () => {
        count += 1;
        return new Promise<string>((resolve) => (give = resolve));
      },
      asked: () => count,
      answer: (value) => give(value)
    };
  }

  it('is made when the turn comes and hands the slot on once answered', async () => {
    const queue = turnQueue();
    const first = request();
    const second = request();
    const one = askInTurn(queue, () => false, first.ask);
    const two = askInTurn(queue, () => false, second.ask);
    expect([first.asked(), second.asked()]).toEqual([1, 0]);
    first.answer('one');
    await expect(one.answered).resolves.toBe('one');
    expect(second.asked()).toBe(1);
    // Made, so there is something to undo.
    expect(two.leave()).toBe(true);
  });

  it('is never made by a console that left before its turn', async () => {
    const queue = turnQueue();
    const first = request();
    const gone = request();
    const last = request();
    const one = askInTurn(queue, () => false, first.ask);
    const left = askInTurn(queue, () => false, gone.ask);
    askInTurn(queue, () => false, last.ask);
    expect(left.leave()).toBe(false);
    first.answer('one');
    await one.answered;
    // The control: the slot was handed on, to the console that stayed.
    expect(last.asked()).toBe(1);
    expect(gone.asked()).toBe(0);
  });

  it('is not made by consoles that all leave in one commit, as when the window starts over', async () => {
    const requests = [request(), request(), request()];
    const stays = request();
    const leaving = requests.map((one) => askInTurn(attaches, () => false, one.ask));
    await Promise.resolve();
    expect(requests.map((one) => one.asked())).toEqual([1, 0, 0]);
    // Each leaving frees the slot the one before held; none of the rest is given it.
    expect(leaving.map((turn) => turn.leave())).toEqual([true, false, false]);
    const staying = askInTurn(attaches, () => false, stays.ask);
    await Promise.resolve();
    expect(requests.map((one) => one.asked())).toEqual([1, 0, 0]);
    // The control: the slot was free, and the console mounted after them is asked.
    expect(stays.asked()).toBe(1);
    staying.leave();
  });

  it('hands the slot on when the request is refused', async () => {
    const queue = turnQueue();
    const next = request();
    const refused = askInTurn(
      queue,
      () => false,
      () => Promise.reject(new Error('no'))
    );
    askInTurn(queue, () => false, next.ask);
    await expect(refused.answered).rejects.toThrow('no');
    expect(next.asked()).toBe(1);
  });
});
