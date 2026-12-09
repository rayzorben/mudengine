import { afterEach, describe, expect, it } from 'vitest';
import type { SessionManager } from '../SessionManager';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { build, collect, quiet, until, useSessionServer } from './sessionHarness';

useSessionServer();

let manager: SessionManager | null = null;
afterEach(() => {
  manager?.dispose();
  manager = null;
});

/*
 * The toolbar draws the file's switches off the trace, since the trace is what
 * crosses to a controller of a shared character, who has no profile of it
 * (2026-12-09: Brakkle's toolbar did not toggle under remote control).
 */
describe("the file's switches on the trace", () => {
  it('are published again when the settings change', async () => {
    const { sink, traces } = collect();
    manager = build(sink, { automation: quiet });
    expect(manager.automation.file?.retaliate).toBe(quiet.combat.retaliate);

    const flipped = !quiet.combat.retaliate;
    manager.configure(
      { ...quiet, combat: { ...quiet.combat, retaliate: flipped } },
      DEFAULT_CONFIG.connection.login
    );
    await until(() => traces.at(-1)?.file?.retaliate === flipped);
  });
});
