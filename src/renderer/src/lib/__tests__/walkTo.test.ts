import { describe, expect, it, vi } from 'vitest';

import { walkTo } from '../walkTo';
import type { SessionId } from '@shared/ipc';
import { roomId, type Route } from '@shared/world';

const HERO = 'hero' as SessionId;
const BANK = { map: 1, room: 2, name: 'Bank of Godfrey', exits: [] };

const ROUTE: Route = {
  steps: [
    {
      from: roomId(1, 1),
      to: roomId(1, 2),
      direction: 'n' as const,
      command: 'n',
      name: 'Bank of Godfrey',
      requirement: null,
      dark: false
    }
  ],
  cost: 1,
  blocked: false
};

function deps() {
  const walkRoute = vi.fn(async () => ({ started: true as const }));
  const openRouteOn = vi.fn();
  return {
    walkRoute,
    openRouteOn,
    deps: { api: { routeTo: vi.fn(async () => ROUTE), walkRoute }, session: HERO, openRouteOn }
  };
}

describe('walkTo', () => {
  it('walks a plan with auto-combat left as it is', async () => {
    const made = deps();
    walkTo(BANK, made.deps);
    await vi.waitFor(() => expect(made.walkRoute).toHaveBeenCalledWith(HERO, ROUTE));
    expect(made.openRouteOn).not.toHaveBeenCalled();
  });

  it('opens the route panel on a walk main refused, and not for a follower that stays', async () => {
    const refused = deps();
    const walkRoute = vi.fn(async () => ({ refused: 'no' }));
    walkTo(BANK, { ...refused.deps, api: { ...refused.deps.api, walkRoute } });
    await vi.waitFor(() => expect(refused.openRouteOn).toHaveBeenCalledWith(BANK, null));

    const stayed = deps();
    const answer = Promise.resolve({ refused: 'no', stayed: true as const });
    walkTo(BANK, { ...stayed.deps, api: { ...stayed.deps.api, walkRoute: () => answer } });
    await vi.waitFor(() => expect(stayed.deps.api.routeTo).toHaveBeenCalled());
    // The answer read, and everything chained on it run, before the absence is asserted.
    await answer;
    await new Promise((resolve) => setImmediate(resolve));
    expect(stayed.openRouteOn).not.toHaveBeenCalled();
  });

  it('runs a plan when asked to', async () => {
    const made = deps();
    walkTo(BANK, made.deps, true);
    await vi.waitFor(() => expect(made.walkRoute).toHaveBeenCalledWith(HERO, ROUTE, true));
    expect(made.openRouteOn).not.toHaveBeenCalled();
  });
});
