/**
 * Text blocks a realm's export left out of `TBInfo`, shipped as
 * `resources/world/block-corrections.csv` and added before any reader sees the
 * table. The Paradigm exports drop a block named only by a `failspell`, so the
 * desert's heat was missing. A row applies only where the block is absent and
 * the block that names it reads exactly as the row has it, so it is inert in
 * another realm and in an export that holds the block. Each row names its
 * evidence (`mudengine-world` › parts/realm.md, *A block the export left out*).
 */
import { parseCsv } from '../../shared/spell-messages';
import { t } from '../app/i18n';
import { withTable, type RealmSource, type RealmTable } from './RealmSource';
import { loadRoomTable } from './roomTable';
import { number, text } from './values';

export interface BlockCorrection {
  block: number;
  action: string;
  /** The block that names it, and its text as the export has it. */
  caller: number;
  callerAction: string;
}

export const BLOCK_CORRECTIONS_FILE = 'block-corrections.csv';

/** Line endings and the column's padding aside, a block's text as both sides of a match read it. */
const blockText = (raw: string): string =>
  raw.replaceAll('\u0000', '').replaceAll('\r\n', '\n').trim();

/** `block,caller,caller_action,action,evidence`; a row missing any of the first four is skipped. */
export function parseBlockCorrections(csv: string): readonly BlockCorrection[] {
  return parseCsv(csv)
    .slice(1)
    .flatMap((row) => {
      const [block, caller, callerAction, action] = row.map(blockText);
      const id = Number(block);
      const from = Number(caller);
      if (!block || !caller || !Number.isInteger(id) || !Number.isInteger(from)) return [];
      return callerAction && action ? [{ block: id, action, caller: from, callerAction }] : [];
    });
}

/** `blocks` with each missing block added; the table is copied, never written. */
export function completeBlocks(
  blocks: RealmTable,
  corrections: readonly BlockCorrection[]
): RealmTable {
  if (corrections.length === 0) return blocks;
  const actions = new Map(
    blocks.rows.map((row) => [number(row['Number']), blockText(text(row['Action']))])
  );
  const missing = corrections.filter(
    (fix) => !actions.has(fix.block) && actions.get(fix.caller) === fix.callerAction
  );
  if (missing.length === 0) return blocks;
  return {
    ...blocks,
    rows: [
      ...blocks.rows,
      ...missing.map((fix) => ({ Number: fix.block, LinkTo: 0, Action: fix.action }))
    ]
  };
}

/** `source` with its `TBInfo` table read through `corrections`. */
export function withMissingBlocks(
  source: RealmSource,
  corrections: readonly BlockCorrection[]
): RealmSource {
  return withTable(source, 'TBInfo', (table) => completeBlocks(table, corrections));
}

/** The shipped table from `dir`, or none with the reason said. */
export function loadBlockCorrections(
  dir: string,
  notify?: (message: string) => void
): readonly BlockCorrection[] {
  return loadRoomTable<readonly BlockCorrection[]>(
    dir,
    BLOCK_CORRECTIONS_FILE,
    (file, message) => t('notices.world.blockCorrections.readError', { file, message }),
    [],
    parseBlockCorrections,
    notify
  );
}
