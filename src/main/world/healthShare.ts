/** Hit points taken at once as a share of `health`; null while health is unread, which `hitCost` walls. */
export function healthShare(health: number | null): (points: number) => number | null {
  return (points) => (health === null ? null : points / health);
}
