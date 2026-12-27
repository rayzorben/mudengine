import type { PillFace } from '../lib/update';

export interface UpdatePillProps {
  face: PillFace;
  /** The one word the face has room for. */
  word: string;
  /** Pulse every ten seconds: the offered build's panel has not been opened yet. */
  pulse: boolean;
}

/**
 * The update pill, laid over the lower edge of the client's mark (`AppMark`)
 * while a build is offered. The mark is the button and carries the name and
 * the tooltip, so the pill is a picture of one word.
 */
export default function UpdatePill({ face, word, pulse }: UpdatePillProps): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="update-pill"
      data-pulse={pulse ? 'true' : undefined}
      data-update-pill={face}
    >
      {word}
    </span>
  );
}
