import { Fragment, type CSSProperties, type ReactNode } from 'react';

import type { SessionSummary } from '@shared/ipc';
import { railGroups } from '../lib/railGroups';

/**
 * The rail's tabs, with neighbours on one BBS drawn as a group under a band
 * that names it (user, 2026-11-28), and the drag's drop gap among them. Only
 * down a side: across the top there is no room for a band. `tabs` is one
 * element per session, in the same order.
 *
 * The gap is drawn where the held tab will land. At a group's edge that
 * depends on the held tab's BBS: on the same BBS it joins the group, so the
 * gap is inside the box; on another it stands alone, so the gap is outside.
 */
export default function TabGroups({
  sessions,
  grouped,
  slot,
  dropAt,
  heldServer,
  children: tabs
}: {
  sessions: readonly SessionSummary[];
  grouped: boolean;
  /** The drop gap, or null while nothing is dragged. */
  slot: ReactNode;
  /** Where the held tab would land, as an index into `sessions`. */
  dropAt: number | null;
  heldServer: string | null;
  children: readonly ReactNode[];
}) {
  let placed = false;
  const gapAt = (at: number, here = true): ReactNode => {
    if (placed || dropAt !== at || !here) return null;
    placed = true;
    return <Fragment key="drop-gap">{slot}</Fragment>;
  };
  const row = (at: number, inside: boolean): ReactNode[] => [gapAt(at, inside), tabs[at]];

  const out: ReactNode[] = [];
  for (const group of railGroups(sessions)) {
    const end = group.from + group.members.length;
    if (!grouped || group.hue === null) {
      for (let at = group.from; at < end; at += 1) out.push(...row(at, true));
      continue;
    }
    const joins = heldServer === group.server;
    out.push(
      gapAt(group.from, !joins),
      <div
        className="tab-group"
        key={`group-${group.members[0]?.id}`}
        style={{ '--group-hue': `var(--rail-group-${group.hue})` } as CSSProperties}
      >
        <div
          aria-hidden="true"
          className="tab-group-head"
          // The count again, for the capsule the column draws while the rail is closed.
          data-count={group.members.length}
        >
          <span className="tab-group-name">{group.server}</span>
          <span className="tab-group-count">{group.members.length}</span>
        </div>
        {Array.from({ length: end - group.from }, (_, k) => k).flatMap((k) =>
          row(group.from + k, k > 0 || joins)
        )}
        {gapAt(end, joins)}
      </div>
    );
  }
  // Past the last tab: dropping below the rail means the end.
  out.push(gapAt(sessions.length));
  return <>{out}</>;
}
