/**
 * Another player's change of gear, kept to one row of the console. The game
 * prints a line a piece, and a full change of set is twenty of them. The
 * first line is painted as sent; from the second on the rest are left out
 * (`folded`) and the first row's mark says who changed what, drawn anew as
 * the pieces and the player's next line come. A change of one line stays as
 * printed. Nothing is held back and every line is still read. See
 * `mudengine-session` › `parts/terminal.md` › *Another player's gear swap is
 * one row*.
 */
import type { Block } from '../../shared/blocks';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { GearSet } from '../../shared/gear';
import {
  ownSetName,
  withPiece,
  wornIn,
  type GearHabits,
  type GearPurpose,
  type SwapPiece,
  type SwapSet
} from '../../shared/gearSwaps';
import { bareName } from '../../shared/items';
import { playerKey } from '../../shared/players';
import type { LineId } from '../../shared/types';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { LineMarks } from './MarkBook';

/** Where a swap's set can be read from, and whether swaps are shortened at all. */
export interface GearSwapSources {
  /** `terminal.gearSwaps`, read at each line so a reload lands. */
  on(): boolean;
  /** The sets of a character this client plays on this realm; none for anybody else. */
  setsOf(player: string): readonly GearSet[];
  /** What everybody else was seen wearing their sets for; absent with no realm loaded. */
  readonly habits?: GearHabits;
}

export interface GearSwapParts extends GearSwapSources {
  readonly book: Pick<LineMarks, 'issue' | 'change'>;
  /** Recorded and not printed (`gear-swap-row`, `gear-habit`). */
  readonly notice: NoticeSink;
}

/** The verbs of `player-seen` that move a piece, and whether it goes on. */
const PIECE_VERBS: Readonly<Record<string, boolean>> = {
  removes: false,
  wears: true,
  wields: true
};

/** One player's swap, open until they start another or their next line is too late to explain it. */
interface OpenSwap {
  readonly id: LineId;
  readonly player: string;
  pieces: SwapPiece[];
  /** Each piece read, and whether it went on. */
  readonly items: Map<string, boolean>;
  lines: number;
  readonly from: number;
  last: number;
  /** What they were last seen doing before it was over, and first after. */
  before: GearPurpose | null;
  after: GearPurpose | null;
}

export class GearSwaps {
  /** By player: at most one each, let go once settled (`settleOld`). */
  private readonly open = new Map<string, OpenSwap>();
  /** The last rest or attack of each player, while it is recent enough to explain a swap. */
  private readonly acts = new Map<string, { purpose: GearPurpose; at: number }>();
  private left: Block | null = null;

  constructor(private readonly parts: GearSwapParts) {}

  /** The id of a swap's first line, which its mark is drawn on; undefined on every other line. */
  markFor(block: Block): LineId | undefined {
    this.left = null;
    switch (block.type) {
      case 'player-rests':
        this.did(block.groups['player'], 'resting', block.at);
        return undefined;
      case 'player-attacks':
        this.did(block.groups['attacker'], 'fighting', block.at);
        return undefined;
      case 'player-seen': {
        const { player, verb, item } = block.groups;
        const worn = verb === undefined ? undefined : PIECE_VERBS[verb];
        if (worn === undefined || player === undefined || item === undefined) return undefined;
        return this.piece(block, player, item, worn);
      }
      default:
        return undefined;
    }
  }

  /** Whether the line just read is a swap's second or later, said by its first row's mark. */
  folded(block: Block): boolean {
    return this.left === block;
  }

  /** A swap's first line was never painted, so there is no row to say it on: the next piece starts one. */
  forget(id: LineId): void {
    for (const [key, swap] of this.open) if (swap.id === id) this.open.delete(key);
  }

  private piece(block: Block, player: string, item: string, worn: boolean): LineId | undefined {
    if (!this.parts.on()) {
      for (const swap of this.open.values()) this.settle(swap);
      this.open.clear();
      return undefined;
    }
    this.settleOld(block.at);
    const key = playerKey(player);
    const name = bareName(item);
    const swap = this.open.get(key);
    // A second of quiet, or a piece going back the way it came, starts another swap.
    if (
      swap === undefined ||
      block.at - swap.last > tuning().session.gearSwapQuietMs ||
      swap.items.get(name) === !worn
    ) {
      if (swap !== undefined) this.settle(swap);
      const id = this.parts.book.issue(undefined);
      const act = this.acts.get(key);
      this.open.set(key, {
        id,
        player,
        pieces: withPiece([], item, worn),
        items: new Map([[name, worn]]),
        lines: 1,
        from: block.at,
        last: block.at,
        before: act?.purpose ?? null,
        after: null
      });
      return id;
    }
    swap.pieces = withPiece(swap.pieces, item, worn);
    swap.items.set(name, worn);
    swap.lines += 1;
    swap.last = block.at;
    // Still changing, so what they just did came before the swap was over.
    swap.before = swap.after ?? swap.before;
    swap.after = null;
    this.left = block;
    this.draw(swap);
    return undefined;
  }

  private did(player: string | undefined, purpose: GearPurpose, at: number): void {
    if (player === undefined || !this.parts.on()) return;
    this.settleOld(at);
    const key = playerKey(player);
    this.acts.set(key, { purpose, at });
    const swap = this.open.get(key);
    if (swap === undefined || swap.after !== null) return;
    swap.after = purpose;
    if (swap.lines > 1) this.draw(swap);
  }

  private draw(swap: OpenSwap): void {
    const { player, pieces } = swap;
    const gear = { player, set: this.setOf(swap)?.set ?? null, pieces };
    this.parts.book.change([
      { id: swap.id, mark: { label: t('terminal.gearSwap.label', { player }), gear } }
    ]);
  }

  /** The player's own name for it, what the set was seen worn for, then what they were doing. */
  private setOf(swap: OpenSwap): NamedBy | null {
    const worn = wornIn(swap.pieces);
    if (worn.length === 0) return null;
    const name = ownSetName(this.parts.setsOf(swap.player), worn);
    if (name !== null) return { by: 'profile', set: { kind: 'named', name } };
    const seen = this.parts.habits?.purpose(swap.player, worn) ?? null;
    if (seen !== null) return { by: 'habit', set: { kind: 'purpose', purpose: seen } };
    const purpose = reasonOf(swap);
    return purpose === null ? null : { by: 'line', set: { kind: 'purpose', purpose } };
  }

  /** Swaps too old for the player's next line to explain, and acts too old to explain a swap. */
  private settleOld(now: number): void {
    const { gearSwapQuietMs, gearSwapReasonMs } = tuning().session;
    for (const [key, swap] of this.open) {
      if (now - swap.last <= gearSwapReasonMs) continue;
      this.settle(swap);
      this.open.delete(key);
    }
    for (const [key, act] of this.acts) {
      if (now - act.at > gearSwapQuietMs) this.acts.delete(key);
    }
  }

  /** A swap that is over: recorded, and counted towards what its player wears the set for. */
  private settle(swap: OpenSwap): void {
    if (swap.lines < 2) return;
    const named = this.setOf(swap);
    this.record(swap, named);
    const purpose = reasonOf(swap);
    const worn = wornIn(swap.pieces);
    // A set its player named is read from their profile.
    if (purpose === null || worn.length === 0 || named?.by === 'profile') return;
    const change = this.parts.habits?.saw(swap.player, worn, purpose, swap.from) ?? null;
    if (change === null) return;
    const said = { player: swap.player, items: worn.join(', ') };
    this.parts.notice(
      change.purpose === null
        ? t('notices.session.gearHabit.lost', said)
        : t('notices.session.gearHabit.settled', { ...said, purpose: purposeWord(change.purpose) }),
      'gear-habit'
    );
  }

  /** Why lines are missing from the console: whose, how many, and what named the row. */
  private record(swap: OpenSwap, named: NamedBy | null): void {
    const said = { player: swap.player, lines: swap.lines };
    const words = named === null ? null : { ...said, set: setWord(named.set) };
    const message = ((): string => {
      if (named === null || words === null) return t('notices.session.gearSwap.unnamed', said);
      switch (named.by) {
        case 'profile':
          return t('notices.session.gearSwap.profile', words);
        case 'habit':
          return t('notices.session.gearSwap.habit', words);
        case 'line':
          return t('notices.session.gearSwap.line', words);
        default: {
          const never: never = named.by;
          return never;
        }
      }
    })();
    this.parts.notice(message, 'gear-swap-row');
  }
}

/** A swap's set, and what named it: the player's profile, their habit, or their line around it. */
interface NamedBy {
  readonly by: 'profile' | 'habit' | 'line';
  readonly set: SwapSet;
}

/**
 * What the player did around a swap. What they did after it comes first: where
 * the two differ it was right 37 times of 38 on the OCI captures of
 * 2026-12-23 to 26, and what they did before never was.
 */
function reasonOf(swap: OpenSwap): GearPurpose | null {
  return swap.after ?? swap.before;
}

function setWord(set: SwapSet): string {
  return set.kind === 'named' ? set.name : purposeWord(set.purpose);
}

function purposeWord(purpose: GearPurpose): string {
  switch (purpose) {
    case 'resting':
      return t('notices.session.gearSwap.resting');
    case 'fighting':
      return t('notices.session.gearSwap.fighting');
    default: {
      const never: never = purpose;
      return never;
    }
  }
}
