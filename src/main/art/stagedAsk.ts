/**
 * One later stage of a drawing, as the gateway serves them (todo
 * 20261209-1200-01 for portraits, 20261209-1800-01 for rooms): read from its
 * store, else asked of the server, kept and recorded. What each answer keeps,
 * and why one was not drawn, are said the same way for both.
 */
import type { LivingResult, PortraitResult } from '../../shared/portrait';
import { clockOf } from '../../shared/values';
import type { Drawn, DrawnCache, Loop, Picture } from './pictureCache';

/** Any answer to a stage: a drawing's, a still's or a loop's. */
export type StageAnswer = PortraitResult | LivingResult;

export const pictureIn = (result: StageAnswer): Picture | null =>
  result.kind === 'picture' ? { bytes: result.bytes, type: result.type } : null;

export const loopIn = (result: StageAnswer): Loop | null =>
  result.kind === 'loop' ? { bytes: result.bytes, type: result.type } : null;

/** The activity log's reason a stage named `said` was not drawn. */
export function whyNot(result: StageAnswer, said: string): string {
  switch (result.kind) {
    case 'unavailable':
      return 'this build cannot ask the art server';
    case 'refused':
    case 'unreachable':
      return result.reason;
    case 'limited':
      return `${result.reason}; held until ${clockOf(result.until)}`;
    case 'picture':
    case 'loop':
      return `the art server sent a ${result.type} for the ${said}`;
    default: {
      const never: never = result;
      return never;
    }
  }
}

/**
 * Asks for a stage not in its store and keeps it: the drawing, or the answer
 * it was not drawn for. "asked for" and "not drawn" lines go to `record`.
 */
export async function askAndKeep<T extends string>(ask: {
  said: string;
  key: string;
  cache: DrawnCache<T>;
  fetch: () => Promise<StageAnswer>;
  keep: (result: StageAnswer) => Drawn<T> | null;
  record: (text: string) => void;
}): Promise<{ drawn: Drawn<T> } | { drawn: null; result: StageAnswer }> {
  ask.record(`${ask.said} ${ask.key} asked for`);
  const result = await ask.fetch();
  const drawn = ask.keep(result);
  if (drawn !== null) {
    await ask.cache.put(ask.key, drawn);
    return { drawn };
  }
  ask.record(`${ask.said} ${ask.key} not drawn: ${whyNot(result, ask.said)}`);
  return { drawn: null, result };
}
