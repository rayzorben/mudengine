/**
 * What the Navigation and Party cards ask about the party: walk on without the
 * members behind a portal, the player's answer to a member without an item an
 * exit asks of everyone, and taking a member out of the party or back in. Each
 * handler parses what crossed the wire. See `mudengine-automation` ›
 * `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import type { Transport } from '../host/Host';
import type { PartyRemoval } from '../session/PartyRemoval';
import type { Travel } from '../session/Travel';
import { Invoke } from '../../shared/ipc';
import { asPartyShortChoice } from '../../shared/walk';

/** What the party's calls reach of the character a call names, or undefined for no such character. */
type MovesOf = (session: string) =>
  | (Pick<Travel, 'walkOnWithoutParty' | 'answerPartyShort'> & {
      readonly partyRemoval: Pick<PartyRemoval, 'remove' | 'undo'>;
    })
  | undefined;

export function handlePartyMoves(transport: Pick<Transport, 'handle'>, moves: MovesOf): void {
  const of = (session: unknown): ReturnType<MovesOf> =>
    typeof session === 'string' ? moves(session) : undefined;
  transport.handle(Invoke.walkOnWithoutParty, (_caller, session: unknown) => {
    of(session)?.walkOnWithoutParty();
  });
  transport.handle(Invoke.answerPartyShort, (_caller, session: unknown, payload: unknown) => {
    const choice = asPartyShortChoice(payload);
    if (choice !== null) of(session)?.answerPartyShort(choice);
  });
  const named = (
    session: unknown,
    who: unknown,
    act: (removal: Pick<PartyRemoval, 'remove' | 'undo'>, who: string) => string | null
  ): string | null => {
    const removal = of(session)?.partyRemoval;
    if (removal === undefined || typeof who !== 'string') return t('app.session.notConnected');
    return act(removal, who);
  };
  transport.handle(Invoke.removeFromParty, (_caller, session: unknown, who: unknown) =>
    named(session, who, (removal, name) => removal.remove(name))
  );
  transport.handle(Invoke.undoPartyRemoval, (_caller, session: unknown, who: unknown) =>
    named(session, who, (removal, name) => removal.undo(name))
  );
}
