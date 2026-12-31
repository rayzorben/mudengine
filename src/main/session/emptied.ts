/**
 * What the session does when something is emptied into the pack, composed in
 * one call as `afterDeath` is: the gear put back on after `recover corpse`
 * (`RecoveredCorpse`) and a boss's lootbox collected (`Lootboxes`). Both read
 * the same lines of the wire, ahead of the tracker.
 */
import type { CommandQueue } from '../automation/CommandQueue';
import { Lootboxes } from '../automation/Lootboxes';
import type { SessionModule } from '../automation/Module';
import { RecoveredCorpse } from '../automation/RecoveredCorpse';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { RealmMenu } from './RealmMenu';
import type { Vocabulary } from './Vocabulary';

/** The session's own units this reads: the character, the queue it proposes to, and the realm menu's word. */
export interface EmptiedParts {
  tracker: Pick<CharacterTracker, 'current' | 'pendingMoves'>;
  queue: CommandQueue;
  realmMenu: Pick<RealmMenu, 'options'>;
}

export class Emptied implements SessionModule {
  constructor(
    private readonly corpse: RecoveredCorpse,
    private readonly lootboxes: Lootboxes
  ) {}

  configure(automation: AutomationConfig): void {
    this.corpse.configure(automation);
    this.lootboxes.configure(automation);
  }

  reset(): void {
    this.corpse.reset();
    this.lootboxes.reset();
  }

  onBlock(block: Block): void {
    this.corpse.onBlock(block);
    this.lootboxes.onBlock(block);
  }
}

export function emptied(
  automation: AutomationConfig,
  events: { notice?: NoticeSink },
  parts: EmptiedParts,
  vocabulary: Pick<Vocabulary, 'lootboxes'>
): Emptied {
  const character = (): CharacterState => parts.tracker.current;
  // The realm menu's `Lootboxes On` under the realm chosen, or the realm's own setting.
  const lootboxesHere = (): boolean =>
    parts.realmMenu.options.includes('Lootboxes') || vocabulary.lootboxes;
  return new Emptied(
    new RecoveredCorpse(automation, parts.queue, character, events),
    new Lootboxes(automation, parts.queue, character, lootboxesHere, {
      ...events,
      moveInFlight: () => parts.tracker.pendingMoves > 0
    })
  );
}
