/**
 * What each player on one realm was seen wearing to rest and to fight, on disk
 * at `memory/gear-<key>.json`. One file per realm, like `ShopBook`: another
 * player's sets are the same whichever character saw them, and learning them
 * takes a few sightings that a restart must not lose. Bounded by
 * `records.gearHabitLimit`, the set longest unseen dropped first.
 */
import path from 'node:path';

import {
  habitKey,
  isGearHabit,
  purposeOf,
  type GearHabit,
  type GearHabits,
  type GearPurpose,
  type HabitChange
} from '../../shared/gearSwaps';
import { errorMessage } from '../../shared/values';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { DeferredFile } from './DeferredFile';
import { everyRow, readRecordFile } from './recordFile';

const GEAR_HABITS_VERSION = 1;

export class GearHabitBook implements GearHabits {
  /** In the order last seen, so the first is the one to drop. */
  private readonly habits = new Map<string, GearHabit>();
  private readonly disk: DeferredFile;

  /**
   * @param file Where this realm's habits are kept.
   * @param realm What realm they are kept against, as `RealmLoad.source`.
   * @param onError Reported rather than thrown: a record that cannot be read
   *   must not stop a character connecting.
   */
  constructor(file: string, realm: string, onError?: (message: string) => void) {
    this.disk = new DeferredFile(
      file,
      () => ({ version: GEAR_HABITS_VERSION, realm, habits: [...this.habits.values()] }),
      (error) =>
        onError?.(
          t('notices.world.gearHabits.saveError', {
            fileName: path.basename(file),
            message: errorMessage(error)
          })
        )
    );
    const rows = readRecordFile(
      file,
      realm,
      {
        version: GEAR_HABITS_VERSION,
        field: 'habits',
        rows: everyRow(isGearHabit),
        invalid: (fileName) => t('notices.world.gearHabits.invalidFile', { fileName }),
        readError: (fileName, message) =>
          t('notices.world.gearHabits.readError', { fileName, message })
      },
      onError
    );
    for (const habit of rows) this.habits.set(habitKey(habit.player, habit.worn), habit);
  }

  purpose(player: string, worn: readonly string[]): GearPurpose | null {
    return settled(this.habits.get(habitKey(player, worn)));
  }

  saw(
    player: string,
    worn: readonly string[],
    purpose: GearPurpose,
    at: number
  ): HabitChange | null {
    const key = habitKey(player, worn);
    const known = this.habits.get(key);
    // Two of this client's characters in one room see the same swap.
    if (known !== undefined && Math.abs(at - known.at) <= tuning().session.gearSwapQuietMs) {
      return null;
    }
    const habit: GearHabit = {
      ...(known ?? { player, worn: [...worn], resting: 0, fighting: 0 }),
      at
    };
    habit[purpose] += 1;
    this.habits.delete(key);
    this.habits.set(key, habit);
    for (const oldest of this.habits.keys()) {
      if (this.habits.size <= tuning().records.gearHabitLimit) break;
      this.habits.delete(oldest);
    }
    this.disk.schedule();
    const now = settled(habit);
    return settled(known) === now ? null : { purpose: now };
  }

  /** Writes anything outstanding. Safe to call twice. */
  close(): void {
    this.disk.close();
  }
}

function settled(habit: GearHabit | undefined): GearPurpose | null {
  const { gearHabitSightings, gearHabitShare } = tuning().session;
  return purposeOf(habit, gearHabitSightings, gearHabitShare);
}
