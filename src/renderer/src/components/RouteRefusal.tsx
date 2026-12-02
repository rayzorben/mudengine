/**
 * Why a plan was refused, one condition per line, every one of them: a route
 * can be stopped by a level gate and a locked door, and naming one has
 * somebody clear it and be refused again by the other. `Route.reason` is the
 * same answer as a sentence, said where main named no conditions.
 */
import { t } from '../lib/i18n';
import { describeBlock, type Route } from '@shared/world';

export default function RouteRefusal({ route }: { route: Route }) {
  return (
    <ul className="route-blocked">
      {(route.blocks ?? []).length > 0 ? (
        route.blocks!.map((block, index) => (
          <li key={`${block.kind}-${index}`}>{describeBlock(block)}</li>
        ))
      ) : (
        <li>{route.reason ?? t('cards.route.noRouteFallback')}</li>
      )}
    </ul>
  );
}
