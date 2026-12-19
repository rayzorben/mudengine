/**
 * Whether a room on a loop's leg is worth stopping in (`Loop.passBelow`): what
 * each monster pays an hour of the rounds it takes to kill. A room whose every
 * monster pays under the line is walked past; one the client cannot price is
 * fought, since fighting is what auto-combat does with it otherwise. The rest a
 * fight costs is not counted: stock MajorMUD has no `stat all` to read a rest
 * rate from (`regeneration`). `mudengine-automation` › `parts/loops.md`.
 */

/** One monster that could be fought here, with what it pays and the rounds it takes. */
export interface FightFigures {
  name: string;
  /** What a kill pays, `EXP × ExpMulti`; null where the realm states none. */
  exp: number | null;
  /** Rounds to kill it (`Verdict.rounds`); null where not knowable. */
  rounds: number | null;
}

/** Experience an hour of fighting it, whole rounds of `roundSeconds`; null where either half is unknown. */
export function fightExpPerHour(fight: FightFigures, roundSeconds: number): number | null {
  if (fight.exp === null || fight.rounds === null || !(roundSeconds > 0)) return null;
  const rounds = Math.max(1, Math.ceil(fight.rounds));
  return (fight.exp * 3600) / (rounds * roundSeconds);
}

/**
 * The monsters here that pay under `line` an hour where every one does, the
 * room to walk past; null where any pays at or above it, any is unpriced, the
 * room holds none, or there is no line.
 */
export function payingUnder(
  fights: readonly FightFigures[],
  line: number,
  roundSeconds: number
): readonly { name: string; perHour: number }[] | null {
  if (!(line > 0) || fights.length === 0) return null;
  const paid: { name: string; perHour: number }[] = [];
  for (const fight of fights) {
    const perHour = fightExpPerHour(fight, roundSeconds);
    if (perHour === null || perHour >= line) return null;
    paid.push({ name: fight.name, perHour });
  }
  return paid;
}
