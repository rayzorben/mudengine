/**
 * The exp pill of one tab, from the state the rail holds for its character, own
 * or shared (Ray, 2026-12-30: every character's, not only one in trouble).
 */
import ExpRatePill from './ExpRatePill';
import type { AutomationSnapshot } from '@shared/automation';
import type { CharacterState } from '@shared/character';
import type { CombatTally } from '@shared/tally';
import { connectionDown, type ConnectionState } from '@shared/types';

/** What a rate is read from. */
export interface ExpView {
  readonly character: Pick<CharacterState, 'tally'>;
  readonly state: Pick<ConnectionState, 'phase'>;
  /** The Stats card's baseline, so the tab's exp/hr is the card's figure. */
  readonly statsBase: CombatTally | null;
  /** Its exp against its usual pace (`AutomationSnapshot.pace`). */
  readonly automation: Pick<AutomationSnapshot, 'pace'>;
}

export default function TabExpPill({ name, view }: { name: string; view: ExpView }) {
  const { phase } = view.state;
  return (
    <ExpRatePill
      baseline={view.statsBase}
      down={connectionDown(phase)}
      name={name}
      pace={view.automation.pace}
      tally={view.character.tally}
      ticking={phase === 'connected'}
    />
  );
}
