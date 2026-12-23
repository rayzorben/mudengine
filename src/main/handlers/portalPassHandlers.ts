/**
 * The route panel's *Don't ask again* (issue 29): portals added to this
 * character's `automation.movement.portalsWithoutAsking`
 * (`SettingsEditor.goThroughPortals`). The payload is parsed at the boundary,
 * and the change and any refusal are said in the console.
 */
import { portalPasses, type PortalPass } from '../../shared/portals';
import { joinNames } from '../../shared/values';
import { Invoke, type Notice, type SessionId } from '../../shared/ipc';
import type { EditResult } from '../config/YamlFile';
import type { Transport } from '../host/Host';
import { t } from '../app/i18n';

export interface PortalPassHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  goThroughPortals(
    session: SessionId,
    portals: readonly PortalPass[],
    current: readonly PortalPass[]
  ): EditResult;
  /** The list in effect for a character, which may be the global one. */
  passes(session: SessionId): readonly PortalPass[];
  notice(payload: Notice): void;
}

export function handlePortalPasses({
  transport,
  goThroughPortals,
  passes,
  notice
}: PortalPassHandlerDeps): void {
  transport.handle(Invoke.goThroughPortals, (_caller, session: unknown, portals: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    const given = portalPasses(portals);
    // One bad row refuses the lot: a portal silently dropped would be asked about again.
    if (!Array.isArray(portals) || given.length === 0 || given.length !== portals.length) {
      notice({ session, message: t('app.portals.invalid') });
      return t('app.portals.invalid');
    }
    const result = goThroughPortals(session, given, passes(session));
    const portalList = joinNames(given.map(({ say }) => t('app.portals.one', { say })));
    if (!result.ok) {
      notice({ session, message: t('app.portals.notSaved', { portalList, error: result.error }) });
      return result.error;
    }
    notice({ session, message: t('app.portals.passed', { portalList }) });
    return null;
  });
}
