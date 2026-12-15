/** One command to this process's inspector and its answer, awaited: its failure is the caller's. */
import type { Session } from 'node:inspector';

export function ask<T = void>(session: Session, method: string, params?: object): Promise<T> {
  return new Promise((resolve, reject) => {
    session.post(method, params, (error, answer) => (error ? reject(error) : resolve(answer as T)));
  });
}
