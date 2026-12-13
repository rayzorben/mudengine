/**
 * What the pack sheds unasked, built together: the drop list's junk dropped
 * where it stands (`AutoDrop`) and the sell list's items sold at a shop
 * in the room (`AutoSell`). Neither acts under a trip the host started: the
 * ganghouse sort holds the drop, any host trip holds the sale. See
 * `mudengine-automation` › `parts/gear.md`.
 */
import { AutoDrop, type AutoDropEvents } from '../automation/AutoDrop';
import { AutoSell } from '../automation/AutoSell';
import type { CommandQueue } from '../automation/CommandQueue';
import type { AutomationConfig } from '../../shared/config';
import type { QuestKeep } from '../../shared/questKeep';
import type { ServerFamily } from '../../shared/realm';
import { sellCounterHere, type CounterWorld } from './counterHere';

export interface PackShedParts {
  queue: CommandQueue;
  kept: QuestKeep;
  realm: ServerFamily;
  world(): CounterWorld | undefined;
  reports: Pick<AutoDropEvents, 'notice' | 'decided'>;
  trips: { readonly busy: boolean; readonly houseSort: { readonly busy: boolean } };
}

export function packSheds(
  automation: AutomationConfig,
  { queue, kept, realm, world, reports, trips }: PackShedParts
): { drop: AutoDrop; sell: AutoSell } {
  const carrying = (): boolean => trips.houseSort.busy;
  const busy = (): boolean => trips.busy;
  return {
    drop: new AutoDrop(automation.drop, automation.enabled, queue, kept, realm, {
      ...reports,
      carrying
    }),
    sell: new AutoSell(automation, queue, sellCounterHere(world), kept, {
      ...reports,
      busy
    })
  };
}
