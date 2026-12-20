/**
 * Whether a room on a loop's leg is worth stopping in (`Loop.passBelow`): what
 * each monster pays an hour of the rounds it takes to kill. A room whose every
 * monster pays under the line is walked past; one whose pay is unknown is
 * fought, since fighting is what auto-combat does with it otherwise. Where the
 * rounds are unknown the kill is counted as one round, the fastest it can be,
 * so the figure is the most it could pay: on a stock realm the swing is priced
 * only from a `stat all` sheet the server never prints (`prowess.swing`), and
 * every room on Soul's way out was fought for it (2026-12-20, OCI). The rest a
 * fight costs is not counted: stock MajorMUD has no `stat all` to read a rest
 * rate from (`regeneration`). `mudengine-automation` › `parts/loops.md`.
 */

/** One monster that could be fought here, with what it pays and the rounds it takes. */
export interface FightFigures {
  name: string;
  /** What a kill pays, `EXP × ExpMulti`; null where the realm states none. */
  exp: number | null;
  /** Rounds to kill it (`Verdict.rounds`); null where not knowable, then priced as one. */
  rounds: number | null;
}

/**
 * Experience an hour of fighting it, whole rounds of `roundSeconds`: at most
 * this where the rounds are unknown, counted as one. Null where the pay is.
 */
export function fightExpPerHour(fight: FightFigures, roundSeconds: number): number | null {
  if (fight.exp === null || !(roundSeconds > 0)) return null;
  const rounds = Math.max(1, Math.ceil(fight.rounds ?? 1));
  return (fight.exp * 3600) / (rounds * roundSeconds);
}

/** A monster walked past, with what it pays an hour: the most it could, `atMost`, where its rounds are unknown. */
export interface PaidUnder {
  name: string;
  perHour: number;
  atMost: boolean;
}

/**
 * The monsters here that pay under `line` an hour where every one does, the
 * room to walk past; null where any pays at or above it, any pay is unknown,
 * the room holds none, or there is no line.
 */
export function payingUnder(
  fights: readonly FightFigures[],
  line: number,
  roundSeconds: number
): readonly PaidUnder[] | null {
  if (!(line > 0) || fights.length === 0) return null;
  const paid: PaidUnder[] = [];
  for (const fight of fights) {
    const perHour = fightExpPerHour(fight, roundSeconds);
    if (perHour === null || perHour >= line) return null;
    paid.push({ name: fight.name, perHour, atMost: fight.rounds === null });
  }
  return paid;
}
