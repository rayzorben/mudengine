/**
 * The writes a card or the route panel makes to one character's settings, one
 * row at a time: the pack lists (`handlePackLists`) and the portals gone
 * through without asking (`handlePortalPasses`, issue 29). Composed here so the
 * composition root wires them as one.
 */
import type { AutomationConfig } from '../../shared/config';
import type { Notice, SessionId } from '../../shared/ipc';
import type { SettingsEditor } from '../config/SettingsEditor';
import type { Transport } from '../host/Host';
import { handlePackLists } from './packListHandlers';
import { handlePortalPasses } from './portalPassHandlers';

export interface CardWriteDeps {
  transport: Pick<Transport, 'handle'>;
  editor(): Pick<
    SettingsEditor,
    'setAutoDrop' | 'setAutoSell' | 'goThroughPortals' | 'setAutomationValues'
  >;
  /** The blocks in effect for a character, which may be the global ones. */
  automation(session: SessionId): AutomationConfig;
  notice(payload: Notice): void;
}

export function handleCardWrites({ transport, editor, automation, notice }: CardWriteDeps): void {
  handlePackLists({
    transport,
    setAutoDrop: (...args) => editor().setAutoDrop(...args),
    setAutoSell: (...args) => editor().setAutoSell(...args),
    automation,
    notice
  });
  handlePortalPasses({
    transport,
    goThroughPortals: (...args) => editor().goThroughPortals(...args),
    passes: (session) => automation(session).movement.portalsWithoutAsking,
    avoidVortexes: (session) =>
      editor().setAutomationValues(session, [[['movement', 'avoidVortex'], true]]),
    notice
  });
}
