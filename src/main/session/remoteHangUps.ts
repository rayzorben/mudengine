/**
 * Another player's `@hangup`, granted, and `@panic!` and `@relog`, let through
 * by `remotes.allowRelogAndPanic` (todo 118): the session's own hang-up, under
 * its charge refusals (`Safety.hangUpAsked`), and for `@relog` the realm
 * dialled back once the socket has closed (`SessionSink.redial`). `@panic!` is
 * the leader teleporting out, so this character's own teleport goes
 * (`FleeGoto.asked`), and the hang-up only where no teleport can.
 */
import type { RemoteEvents } from '../automation/Remotes';
import type { FleeGoto } from './FleeGoto';
import type { Safety } from './Safety';
import type { SessionSink } from './SessionSink';

/** The two ways out a remote can ask for, read when asked: both are built after the remotes. */
export interface RemoteWaysOut {
  readonly safety: Pick<Safety, 'hangUpAsked'>;
  readonly teleport: Pick<FleeGoto, 'asked'>;
}

export function remoteHangUps(
  out: () => RemoteWaysOut,
  sink: Pick<SessionSink, 'redial'>
): Required<Pick<RemoteEvents, 'hangUp' | 'relog' | 'panic'>> {
  return {
    hangUp: (why) => out().safety.hangUpAsked(why),
    relog: (why) => {
      if (!out().safety.hangUpAsked(why, true)) return false;
      sink.redial();
      return true;
    },
    panic: (why) => out().teleport.asked(why) || out().safety.hangUpAsked(why)
  };
}
