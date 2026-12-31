/**
 * The palette's walks through a list of rooms: finding a monster in its
 * lairs (`MobFinder`), the name parsed at the boundary with blank as no
 * name, listing every ganghouse shop (`ShopCatalog`) and sorting the
 * ganghouse stood in (`HouseSort`). Each answers why it could not start, or
 * null. And the sort's report of the house, for the Automations card.
 */
import type { HouseSort } from '../automation/HouseSort';
import type { MobFinder } from '../automation/MobFinder';
import type { ShopCatalog } from '../automation/ShopCatalog';
import type { Transport } from '../host/Host';
import type { CharacterState } from '../../shared/character';
import type { HouseReport } from '../../shared/houseReport';
import { Invoke, type SessionId } from '../../shared/ipc';
import type { MobFindPreview } from '../../shared/mobFind';
import { str } from '../../shared/values';
import { t } from '../app/i18n';

/** The loaded character's two walks, and how it stands as each is asked. */
export interface FindSession {
  character(): CharacterState;
  find: Pick<MobFinder, 'preview' | 'start'>;
  catalog: Pick<ShopCatalog, 'start'>;
  houseSort: Pick<HouseSort, 'start'>;
  /** The ganghouse as the last sort read it, or null before one. */
  houseReport(): HouseReport | null;
}

export interface FindHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  /** The character's walks, or undefined where the session is not loaded. */
  session(id: SessionId): FindSession | undefined;
}

export function handleFinds({ transport, session }: FindHandlerDeps): void {
  const { handle } = transport;

  handle(Invoke.previewMobFind, (_caller, id: SessionId, name: unknown): MobFindPreview => {
    const loaded = session(id);
    if (loaded === undefined) return { refused: t('app.session.notConnected') };
    const asked = str(name, '');
    return asked === '' ? { refused: t('app.mobFind.invalid') } : loaded.find.preview(asked);
  });
  handle(
    Invoke.findMob,
    (_caller, id: SessionId, name: unknown, lookFirst: unknown): string | null => {
      const loaded = session(id);
      if (loaded === undefined) return t('app.session.notConnected');
      const asked = str(name, '');
      return asked === ''
        ? t('app.mobFind.invalid')
        : loaded.find.start(asked, loaded.character(), lookFirst === true);
    }
  );
  handle(Invoke.listGangShops, (_caller, id: SessionId): string | null => {
    const loaded = session(id);
    if (loaded === undefined) return t('app.session.notConnected');
    return loaded.catalog.start(loaded.character());
  });
  handle(Invoke.sortGanghouse, (_caller, id: SessionId): string | null => {
    const loaded = session(id);
    if (loaded === undefined) return t('app.session.notConnected');
    return loaded.houseSort.start(loaded.character());
  });
  handle(Invoke.houseReport, (_caller, id: SessionId): HouseReport | null => {
    return session(id)?.houseReport() ?? null;
  });
}
