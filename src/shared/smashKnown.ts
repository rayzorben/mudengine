/**
 * That a character has smashed, kept in its record, and the port it is kept
 * through. Smash is learned in play, so no class or race row says who has it,
 * and a MajorMUD realm prints no `st a` and may list no `abil` flag for it.
 */
export interface SmashSink {
  recallSmash(): boolean;
  /** A smash was seen to land. */
  rememberSmash(): void;
}

/** The sink for a session with nowhere to write. */
export const NO_SMASH_KEPT: SmashSink = {
  recallSmash: () => false,
  rememberSmash: () => {}
};
