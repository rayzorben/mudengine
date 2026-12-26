/**
 * The words of another player's gear swap on its console row, split around the
 * part that is clicked. One piece for another is said with both names, which
 * fit the row; anything longer says the set and how many pieces.
 */
import { wornIn, type GearSwap, type SwapSet } from '@shared/gearSwaps';
import { t } from './i18n';

export interface GearSwapWords {
  before: string;
  /** What opens the pieces; empty where the row already names them. */
  pieces: string;
  after: string;
}

export function gearSwapWords({ player, set, pieces }: GearSwap): GearSwapWords {
  const only = pieces.length === 1 ? pieces[0] : undefined;
  if (only !== undefined && only.off !== null && only.on !== null) {
    const { off, on } = only;
    return { before: t('terminal.gearSwap.replaced', { player, off, on }), pieces: '', after: '' };
  }
  const worn = wornIn(pieces).length;
  const count = worn === 0 ? pieces.length : worn;
  const counted =
    count === 1 ? t('terminal.gearSwap.pieces.one') : t('terminal.gearSwap.pieces.many', { count });
  if (worn === 0) {
    return {
      before: t('terminal.gearSwap.removed.before', { player }),
      pieces: counted,
      after: t('terminal.gearSwap.removed.after')
    };
  }
  return { ...around(player, set), pieces: counted };
}

function around(player: string, set: SwapSet | null): Omit<GearSwapWords, 'pieces'> {
  if (set === null) {
    return {
      before: t('terminal.gearSwap.unknown.before', { player }),
      after: t('terminal.gearSwap.unknown.after')
    };
  }
  if (set.kind === 'named') {
    return {
      before: t('terminal.gearSwap.named.before', { player, set: set.name }),
      after: t('terminal.gearSwap.named.after')
    };
  }
  switch (set.purpose) {
    case 'resting':
      return {
        before: t('terminal.gearSwap.resting.before', { player }),
        after: t('terminal.gearSwap.resting.after')
      };
    case 'fighting':
      return {
        before: t('terminal.gearSwap.fighting.before', { player }),
        after: t('terminal.gearSwap.fighting.after')
      };
    default: {
      const never: never = set.purpose;
      return never;
    }
  }
}
