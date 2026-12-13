/**
 * The item panel's writes to the pack lists, one item at a time: on or off
 * the auto-drop list (`SettingsEditor.setAutoDrop`, from the pack rewrite
 * too), and on the auto-sell list keeping a count or off it
 * (`SettingsEditor.setAutoSell`). Each payload is parsed at the boundary, and
 * the change and any refusal are said in the console, since a press on a
 * rewrite has nowhere else to show it.
 */
import {
  SUPPLY_COUNT_MAX,
  type DropConfig,
  type SellConfig,
  type SuppliesConfig
} from '../../shared/packConfig';
import { Invoke, type Notice, type SessionId } from '../../shared/ipc';
import type { EditResult } from '../config/YamlFile';
import type { Transport } from '../host/Host';
import { t } from '../app/i18n';

/** The blocks in effect for a character: the lists it drops and sells by may be the global ones. */
export interface PackLists {
  drop: DropConfig;
  supplies: SuppliesConfig;
  sell: SellConfig;
}

export interface PackListHandlerDeps {
  transport: Pick<Transport, 'handle'>;
  setAutoDrop(
    session: SessionId,
    item: string,
    on: boolean,
    current: PackLists
  ): EditResult & { switchedOn: boolean };
  setAutoSell(
    session: SessionId,
    item: string,
    keep: number | null,
    current: PackLists
  ): EditResult;
  automation(session: SessionId): PackLists;
  notice(payload: Notice): void;
}

/** A kept count off the wire: a whole number in range, null for off, undefined for neither. */
function asKeep(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= SUPPLY_COUNT_MAX
    ? value
    : undefined;
}

export function handlePackLists({
  transport,
  setAutoDrop,
  setAutoSell,
  automation,
  notice
}: PackListHandlerDeps): void {
  transport.handle(Invoke.setAutoDrop, (_caller, session: unknown, item: unknown, on: unknown) => {
    if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
    if (typeof item !== 'string' || item.trim().length === 0 || typeof on !== 'boolean') {
      notice({ session, message: t('app.drop.invalidItem') });
      return t('app.drop.invalidItem');
    }
    const result = setAutoDrop(session, item, on, automation(session));
    if (!result.ok) {
      notice({ session, message: t('app.drop.notSaved', { item, error: result.error }) });
      return result.error;
    }
    notice({
      session,
      message: on ? t('app.drop.listed', { item }) : t('app.drop.unlisted', { item })
    });
    if (result.switchedOn) notice({ session, message: t('app.drop.switchedOn') });
    return null;
  });

  transport.handle(
    Invoke.setAutoSell,
    (_caller, session: unknown, item: unknown, keep: unknown) => {
      if (typeof session !== 'string') return t('app.profiles.noSuchCharacter');
      const kept = asKeep(keep);
      if (typeof item !== 'string' || item.trim().length === 0 || kept === undefined) {
        notice({ session, message: t('app.sell.invalidItem') });
        return t('app.sell.invalidItem');
      }
      const result = setAutoSell(session, item, kept, automation(session));
      if (!result.ok) {
        notice({ session, message: t('app.sell.notSaved', { item, error: result.error }) });
        return result.error;
      }
      notice({
        session,
        message:
          kept === null
            ? t('app.sell.unlisted', { item })
            : t('app.sell.listed', { item, keep: kept })
      });
      return null;
    }
  );
}
