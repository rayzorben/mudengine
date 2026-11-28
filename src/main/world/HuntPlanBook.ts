/**
 * The hunting planner's saved characters for one realm played, on disk at
 * `memory/hunt-<key>.json` beside the realm's finds and shops. One file a
 * realm and not one a character: any character's card may rate any saved
 * one, and a party is made of them. Kept like `FloorBook`: written whole a
 * while after a save, a damaged file kept aside and started empty, a file
 * stamped with another realm kept and left out.
 */
import path from 'node:path';

import { asHuntSaved, NO_HUNT_SAVED, type HuntSaved } from '../../shared/huntSaved';
import { errorMessage, isRecord } from '../../shared/values';
import { t } from '../app/i18n';
import { DeferredFile } from './DeferredFile';
import { readJsonRecord } from './readJsonRecord';
import { keepDamaged, keepUnparsed } from './recordFile';

const HUNT_PLANS_VERSION = 1;

interface HuntPlansFile {
  version: typeof HUNT_PLANS_VERSION;
  /** The realm these were saved in; a file for another realm is kept and ignored. */
  realm: string;
  saved: HuntSaved;
}

export class HuntPlanBook {
  private held: HuntSaved = NO_HUNT_SAVED;
  private readonly disk: DeferredFile;

  constructor(
    file: string,
    private readonly realm: string,
    private readonly onError?: (message: string) => void
  ) {
    this.disk = new DeferredFile(
      file,
      (): HuntPlansFile => ({ version: HUNT_PLANS_VERSION, realm, saved: this.held }),
      (error) =>
        this.onError?.(
          t('notices.world.huntPlans.saveError', {
            fileName: path.basename(file),
            message: errorMessage(error)
          })
        )
    );
    this.load();
  }

  get saved(): HuntSaved {
    return this.held;
  }

  /** Keeps the document and writes it; the same document again writes nothing. */
  save(saved: HuntSaved): void {
    if (saved === this.held) return;
    this.held = saved;
    this.disk.schedule();
  }

  /** Writes anything outstanding. Safe to call twice. */
  close(): void {
    this.disk.close();
  }

  private load(): void {
    const { file } = this.disk;
    const fileName = path.basename(file);
    const read = readJsonRecord(file);
    if (read.kind === 'absent') return;
    if (read.kind === 'unreadable') {
      this.onError?.(
        t('notices.world.huntPlans.readError', { fileName, message: errorMessage(read.error) })
      );
      keepUnparsed(file, read.error, this.onError);
      return;
    }
    const envelope = isRecord(read.value) ? read.value : null;
    const saved =
      envelope !== null &&
      envelope['version'] === HUNT_PLANS_VERSION &&
      typeof envelope['realm'] === 'string'
        ? asHuntSaved(envelope['saved'])
        : null;
    if (envelope === null || saved === null) {
      this.onError?.(t('notices.world.huntPlans.invalidFile', { fileName }));
      keepDamaged(file, this.onError);
      return;
    }
    if (envelope['realm'] === this.realm) this.held = saved;
  }
}
