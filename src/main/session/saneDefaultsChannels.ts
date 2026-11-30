/**
 * Compare Recommended Settings' two channels: what the shipped tree would change for
 * a character, and the write of the settings the player kept. The values
 * written are the tree's own; only the names of settings cross the wire.
 */
import { Invoke } from '../../shared/ipc';
import { asSanePaths, type SaneOffer } from '../../shared/saneDefaults';
import { t } from '../app/i18n';
import type { Host } from '../host/Host';
import type { SaneDefaultsWatch } from './SaneDefaultsWatch';

export interface SaneDefaultsChannelsDeps {
  host: Pick<Host, 'transport'>;
  defaults(): Pick<SaneDefaultsWatch, 'offer' | 'adopt'>;
}

export function handleSaneDefaults({ host, defaults }: SaneDefaultsChannelsDeps): void {
  const { transport } = host;
  transport.handle(Invoke.saneDefaults, (_caller, session: unknown): SaneOffer =>
    typeof session === 'string' ? defaults().offer(session) : { known: false, why: 'file' }
  );
  transport.handle(Invoke.adoptSaneDefaults, (_caller, session: unknown, paths: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    // Parsed: a list that is not all names is refused there, and the refusal recorded.
    return defaults().adopt(session, asSanePaths(paths));
  });
}
