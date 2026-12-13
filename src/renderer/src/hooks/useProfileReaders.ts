/**
 * One character's own resolved settings, read off its profile summary: its
 * remotes, its supplies, auto-drop and auto-sell lists, its tab name, the ceiling it
 * rests to, and its Run and Rest. Per character, never off the options file's
 * global block, since a pinned float and the tab rail report on characters
 * nobody is looking at. Its automation switches ride on its trace
 * (`AutomationSnapshot.file`).
 *
 * Out of `App` (todo 733). See `mudengine-ui` › `parts/cards.md`.
 */
import { useCallback } from 'react';

import { DEFAULT_CONFIG, type RemotesConfig } from '@shared/config';
import { type SellRow, type SupplyItem } from '@shared/packConfig';
import type { ProfileSummary, SessionId } from '@shared/ipc';
import { UNKNOWN_MARKS, type VitalMarks } from '../lib/vitalMarks';

/** A character whose file names no supplies. One list, so a card's props hold still. */
const NO_SUPPLIES: SupplyItem[] = [];
/** A character whose file names nothing to drop, for the same reason. */
const NO_DROPS: string[] = [];
/** A character whose file names nothing to sell, for the same reason. */
const NO_SALES: SellRow[] = [];

export function useProfileReaders(
  profiles: readonly Pick<
    ProfileSummary,
    'id' | 'name' | 'remotes' | 'supplies' | 'drop' | 'sell' | 'restTo' | 'runBelow' | 'restBelow'
  >[]
) {
  /**
   * One character's resolved `automation.remotes`, for the Player flyout and
   * the Gang card.
   *
   * Off the *profile*, not off `config`: a character states this sparsely over
   * the options file, and the global block alone would tell a pinned float that
   * somebody is trusted when the character it belongs to trusts nobody. The
   * float rule — every control on it bound to its own character — is the same
   * reason `theme` is read this way.
   *
   * A character with no summary yet falls back to the shipped default, which
   * trusts nobody: an unknown permission must never read as an allowance.
   */
  const remotesFor = useCallback(
    (id: SessionId): RemotesConfig =>
      profiles.find((profile) => profile.id === id)?.remotes ?? DEFAULT_CONFIG.automation.remotes,
    [profiles]
  );
  /**
   * This character's supplies list, resolved, and its display name — read the
   * way `remotesFor` is and for its reason: a list drawn off the global block
   * would show every character the same one.
   */
  const suppliesFor = useCallback(
    (id: SessionId): SupplyItem[] =>
      profiles.find((profile) => profile.id === id)?.supplies.items ?? NO_SUPPLIES,
    [profiles]
  );
  /** This character's auto-drop list, resolved, read the same way and for the same reason. */
  const dropFor = useCallback(
    (id: SessionId): string[] =>
      profiles.find((profile) => profile.id === id)?.drop.items ?? NO_DROPS,
    [profiles]
  );
  /** This character's auto-sell list, resolved, read the same way and for the same reason. */
  const sellFor = useCallback(
    (id: SessionId): SellRow[] =>
      profiles.find((profile) => profile.id === id)?.sell.items ?? NO_SALES,
    [profiles]
  );
  const profileNameFor = useCallback(
    (id: SessionId): string => profiles.find((profile) => profile.id === id)?.name ?? id,
    [profiles]
  );
  /**
   * The ceiling this character rests to, resolved, for the rail's mark.
   *
   * Read the same way and for the same reason as `remotesFor`: the rail
   * reports on the characters nobody is looking at, so a figure taken from the
   * global block would say the same thing for all four whatever their own
   * files state.
   *
   * A character with no summary yet falls back to **0**, and deliberately not
   * to the shipped default. 0 draws the bare word `resting`, which is the
   * modest claim; the shipped ceiling is 0.7, and drawing `resting to 70%` for
   * a character whose file has not arrived would put a specific figure on a tab
   * on the strength of a guess. Unknown is not the reassuring answer, and here
   * the reassuring answer is the precise one.
   */
  const restToFor = useCallback(
    (id: SessionId): number => profiles.find((profile) => profile.id === id)?.restTo ?? 0,
    [profiles]
  );

  /*
   * Run and Rest for the marks on this character's health, read the same way:
   * the summary itself, which holds still until the next push.
   */
  const marksFor = useCallback(
    (id: SessionId): VitalMarks => profiles.find((profile) => profile.id === id) ?? UNKNOWN_MARKS,
    [profiles]
  );

  return { remotesFor, suppliesFor, dropFor, sellFor, profileNameFor, restToFor, marksFor };
}

/** Every character's own resolved settings, as the card context reads them. */
export type ProfileReaders = ReturnType<typeof useProfileReaders>;
