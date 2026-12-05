/**
 * Watch's terminal face: the framed lines the server sent, in the colours it
 * chose, read only, with each run of status lines folded to one quiet mark.
 *
 * The real console stays mounted under the shell at its own width, which a
 * phone cannot give 80 columns; this reads the same stream (`view.lines`, the
 * last `lineLogLimit` of it) and wraps it. Scrolling up holds the place, and
 * it follows the newest line only while it is at the bottom.
 */
import { memo, useLayoutEffect, useMemo, useRef } from 'react';

import { STATLINE_TEMPLATE, statlineMatcher } from '@shared/statline';
import type { StreamLine } from '@shared/types';
import { t } from '../../lib/i18n';
import { foldStatlines, runsOf } from '../../lib/phone';

/** The status line the client sets on every character (`SET_STATLINE`). */
const STATLINE = statlineMatcher(STATLINE_TEMPLATE);

/** A line that is the status line and nothing else: one with a command echoed after it stays. */
function isStatline(plain: string): boolean {
  const match = STATLINE?.exec(plain);
  return match !== null && match !== undefined && match[0].length >= plain.trimEnd().length;
}

/** Within this many pixels of the end counts as being at it. */
const AT_END = 24;

const Line = memo(function Line({ text }: { text: string }) {
  const runs = useMemo(() => runsOf(text), [text]);
  return (
    <p>
      {runs.length === 0
        ? ' '
        : runs.map((run, index) => (
            <span
              data-bold={run.bold ? 'true' : undefined}
              data-tone={run.tone ?? undefined}
              key={index}
            >
              {run.text}
            </span>
          ))}
    </p>
  );
});

function PhoneTerminal({ lines }: { lines: readonly StreamLine[] }) {
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const folded = useMemo(() => foldStatlines(lines, isStatline), [lines]);
  useLayoutEffect(() => {
    const node = log.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [lines]);
  return (
    <div
      aria-label={t('phone.terminal.aria')}
      className="phone-terminal"
      onScroll={(event) => {
        const node = event.currentTarget;
        following.current = node.scrollHeight - node.scrollTop - node.clientHeight < AT_END;
      }}
      ref={log}
      role="log"
    >
      {lines.length === 0 ? (
        <p className="phone-quiet">{t('phone.terminal.empty')}</p>
      ) : (
        folded.map((one) =>
          one.kind === 'line' ? (
            <Line key={one.line.seq} text={one.line.text} />
          ) : (
            <p className="phone-fold" key={one.first.seq}>
              {one.count === 1
                ? t('phone.terminal.statline')
                : t('phone.terminal.statlines', { count: one.count })}
            </p>
          )
        )
      )}
    </div>
  );
}

export default memo(PhoneTerminal);
