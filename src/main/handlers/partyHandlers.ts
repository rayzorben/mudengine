/**
 * What the Navigation card asks of a walk that waits on the party: walk on
 * without the members behind a portal, and the player's answer to a member
 * without an item an exit asks of everyone. Each handler parses what crossed
 * the wire. See `mudengine-automation` › `parts/remotes.md`.
 */
import type { Transport } from '../host/Host';
import type { Travel } from '../session/Travel';
import { Invoke } from '../../shared/ipc';
import { asPartyShortChoice } from '../../shared/walk';

/** The walks of the character a call names, or undefined for no such character. */
type MovesOf = (
  session: string
) => Pick<Travel, 'walkOnWithoutParty' | 'answerPartyShort'> | undefined;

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
}
