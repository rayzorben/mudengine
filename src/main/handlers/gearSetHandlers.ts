/**
 * The Gear page's channel: what a character's equipment sets can name. The
 * inventory is null until it is listed, and the saved sets' items are placed
 * by the pack or the realm (`gearSetChoicesFor`).
 */
import type { Transport } from '../host/Host';
import type { CharacterState } from '../../shared/character';
import type { AppConfig } from '../../shared/config';
import type { SlotRealm } from '../../shared/gear';
import { gearSetChoicesFor, type GearSetChoices } from '../../shared/gearSetChoices';
import { Invoke, type SessionId } from '../../shared/ipc';

export function handleGearSets(
  transport: Pick<Transport, 'handle'>,
  /** The character's session, or undefined where it is not loaded. */
  manager: (session: SessionId) => { character: Pick<CharacterState, 'inventory'> } | undefined,
  configFor: (session: SessionId) => AppConfig,
  realmFor: (session: SessionId) => SlotRealm | undefined
): void {
  transport.handle(Invoke.gearSetChoices, (_caller, session: SessionId): GearSetChoices => {
    const inventory = manager(session)?.character.inventory;
    return gearSetChoicesFor(
      inventory === undefined || inventory.listedAt === null ? null : inventory.items,
      configFor(session).automation.gear.sets.flatMap((set) => set.wear),
      realmFor(session)
    );
  });
}
