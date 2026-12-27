/**
 * What the Inventory card's Left Behind face asks: an item or a whole room off
 * the list, and the last one put back. Each handler parses what crossed the
 * wire. See `LeftBehindRemoval`.
 */
import { t } from '../app/i18n';
import type { Transport } from '../host/Host';
import type { LeftBehindRemoval } from '../session/LeftBehindRemoval';
import { Invoke } from '../../shared/ipc';

type Removal = Pick<LeftBehindRemoval, 'remove' | 'undo'>;

export function handleLeftBehind(
  transport: Pick<Transport, 'handle'>,
  /** The character a call names, or undefined for no such character. */
  removalOf: (session: string) => Removal | undefined
): void {
  const asked = (
    session: unknown,
    key: unknown,
    item: unknown,
    act: (removal: Removal, key: string, item: string | null) => string | null
  ): string | null => {
    const removal = typeof session === 'string' ? removalOf(session) : undefined;
    const readable = typeof key === 'string' && (item === null || typeof item === 'string');
    if (removal === undefined || !readable) return t('app.session.notConnected');
    return act(removal, key, item);
  };
  transport.handle(
    Invoke.removeLeftBehind,
    (_caller, session: unknown, key: unknown, item: unknown) =>
      asked(session, key, item, (removal, ...what) => removal.remove(...what))
  );
  transport.handle(
    Invoke.undoLeftBehind,
    (_caller, session: unknown, key: unknown, item: unknown) =>
      asked(session, key, item, (removal, ...what) => removal.undo(...what))
  );
}
