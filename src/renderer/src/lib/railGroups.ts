/**
 * The character rail's groups: tabs next to each other on the same BBS
 * (user, 2026-11-28). The order alone decides them, so a tab dragged away from
 * its BBS stands on its own, and nothing about a group is saved.
 */

/** How many group colours there are (`--rail-group-0` to `-2` in `tokens.css`). */
export const RAIL_GROUP_HUES = 3;

export interface RailGroup<T> {
  /** The BBS the members share; a tab with no BBS named is always alone. */
  server: string;
  /** The first member's index in the rail, for the drag's drop gap. */
  from: number;
  members: readonly T[];
  /**
   * Which colour, for two or more members; null for a tab alone. Handed out in
   * the order the BBSes first appear, so the first groups down the rail never
   * share one, and a BBS split by a drag keeps its colour in both places.
   */
  hue: number | null;
}

export function railGroups<T extends { server: string }>(tabs: readonly T[]): RailGroup<T>[] {
  const runs: { server: string; from: number; members: T[] }[] = [];
  tabs.forEach((tab, at) => {
    const last = runs[runs.length - 1];
    if (last !== undefined && tab.server !== '' && last.server === tab.server)
      last.members.push(tab);
    else runs.push({ server: tab.server, from: at, members: [tab] });
  });
  const hues = new Map<string, number>();
  return runs.map((run) => {
    if (run.members.length < 2) return { ...run, hue: null };
    const hue = hues.get(run.server) ?? hues.size % RAIL_GROUP_HUES;
    hues.set(run.server, hue);
    return { ...run, hue };
  });
}
