/**
 * A number from a piece of text, the same for the same text on every run: for
 * picking one of a few things by name (a character's accent, an area's hue,
 * which rooms the map draws first), so the pick does not move when the list
 * around it changes.
 */
export function textHash(text: string): number {
  let hash = 0;
  for (let at = 0; at < text.length; at += 1) hash = (hash * 31 + text.charCodeAt(at)) >>> 0;
  return hash;
}
