import { describe, expect, it } from 'vitest';
import { GearLockWatch } from '../GearLockWatch';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { Loadout } from '../../../shared/gear';
import { lockLoadout } from '../../../shared/gearLocks';

const HOUR = 3_600_000;
const DIED = 1_000_000_000;

/** A character with one slot held since a death at `DIED`, its state moved by the watch as the tracker moves it. */
function watch(hours = 3) {
  const notices: string[] = [];
  const movement = { ...DEFAULT_CONFIG.automation.movement, gearLockHours: hours };
  let now = DIED;
  let loadout: Loadout = [
    { slot: 'Head', item: 'padded helm', at: 1, locked: { at: DIED, from: null } },
    { slot: 'Torso', item: 'padded vest', at: 1, locked: null }
  ];
  let phase: CharacterState['phase'] = 'in-game';
  const state = (): CharacterState => ({ ...structuredClone(EMPTY_CHARACTER), phase, loadout });
  const module = new GearLockWatch(
    movement,
    (change) => {
      const before = loadout;
      loadout = change(loadout);
      return loadout !== before;
    },
    { notice: (message) => notices.push(message) },
    () => now
  );
  return {
    notices,
    held: () => loadout[0]?.locked,
    die: (hoursOn: number) => {
      loadout = lockLoadout(loadout, DIED + hoursOn * HOUR);
    },
    line: (hoursOn: number) => {
      now = DIED + hoursOn * HOUR;
      module.onCharacter(state());
    },
    type: (hoursOn: number, where: CharacterState['phase'] = 'in-game') => {
      now = DIED + hoursOn * HOUR;
      phase = where;
      module.onTyped(state());
      phase = 'in-game';
    }
  };
}

describe('GearLockWatch', () => {
  /* The user, 2026-12-24: "if we are afk it shouldn't time out". */
  it('says the hold once per death, and keeps it however long nobody types', () => {
    const { notices, held, line } = watch();
    line(1);
    line(500);
    expect(notices).toEqual([t('automation.gearLocks.waiting', { slots: 'Head', hours: 3 })]);
    expect(held()).toEqual({ at: DIED, from: null });
  });

  it('counts the hours from the first command typed, says so once, and then lets go', () => {
    const { notices, held, line, type } = watch();
    line(1);
    type(500);
    type(501);
    line(502.9);
    expect(held()).toEqual({ at: DIED, from: DIED + 500 * HOUR });
    line(503);
    expect(held()).toBeNull();
    expect(notices.slice(1)).toEqual([
      t('automation.gearLocks.started', { slots: 'Head', hours: 3 }),
      t('automation.gearLocks.released', { slots: 'Head' })
    ]);
  });

  it('says it is waiting again when a second death stops the hours', () => {
    const { notices, held, line, type, die } = watch();
    line(1);
    type(2);
    line(2.5);
    expect(notices).toHaveLength(2);
    die(4);
    line(4);
    line(900);
    expect(held()).toEqual({ at: DIED, from: null });
    expect(notices.slice(2)).toEqual([
      t('automation.gearLocks.waiting', { slots: 'Head, Torso', hours: 3 })
    ]);
  });

  it('does not count a line typed at a menu', () => {
    const { held, type } = watch();
    type(1, 'authenticating');
    expect(held()).toEqual({ at: DIED, from: null });
    type(2);
    expect(held()?.from).toBe(DIED + 2 * HOUR);
  });

  it('holds nothing at 0 hours, without a word', () => {
    const { notices, held, line } = watch(0);
    line(0);
    expect(held()).toBeNull();
    expect(notices).toEqual([]);
  });
});
