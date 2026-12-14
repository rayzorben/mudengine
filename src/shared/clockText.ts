/**
 * A clock, in the shortest reading that rounds no real difference away.
 *
 * The realm states `Rooms.Delay` in whole minutes (1–120 across both shipped
 * worlds) and `Monsters.RegenTime` in whole hours, so minutes and hours are
 * what a reader recognises. But GreaterMUD's thirty-second offset lands a
 * two-minute lair on 90 seconds, and `2m` there would be the client rounding
 * away the half of the clock the player is standing about waiting for.
 *
 * Read by the Room card's lair list, the item rarity rows, the monster card's
 * regen row and the boss alert's sentence (`bossNotices`), so it lives here.
 *
 * Bare unit letters rather than dictionary keys, as the Hunting card's own
 * figures are: a suffix on a numeral is not a word the chrome is saying.
 */
export function clockText(seconds: number): string {
  // Rounded once, to the unit each reading ends in, so a part never rounds
  // up to a whole of the unit above: 17,999.9 seconds is `5h`, not `4h 60m`.
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) {
    const rest = whole % 60;
    return rest === 0 ? `${whole / 60}m` : `${Math.floor(whole / 60)}m ${rest}s`;
  }
  const minutes = Math.round(seconds / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${minutes / 60}h` : `${Math.floor(minutes / 60)}h ${rest}m`;
}
