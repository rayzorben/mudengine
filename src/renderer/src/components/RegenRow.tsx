/**
 * A boss's regen time as one row: a ring of how much of it has run, the large
 * figure, the line under it and the alert's bell. The monster card's head
 * (`MobClock`) and the Bosses card's (`BossesCard`).
 */
import type { ReactNode } from 'react';

import MobBell from './MobBell';
import Ring from './viz/Ring';
import type { BossBell } from '../lib/bossBell';

export default function RegenRow({
  share,
  children,
  what,
  bell,
  title
}: {
  /** How much of the regen time has run, 0 to 1; null draws no ring. */
  share: number | null;
  /** The large figure in a `<b>` and its words in an `<em>`. */
  children: ReactNode;
  what: string;
  bell: BossBell | null;
  title?: string | undefined;
}) {
  return (
    <div className="mob-clock" title={title}>
      {share !== null && (
        <span className="mob-clock-ring" data-share={share.toFixed(2)}>
          <Ring arcs={[{ fraction: share, tone: 'accent' }]}>{Math.floor(share * 100)}%</Ring>
        </span>
      )}
      <div className="mob-clock-main">
        <div className="mob-clock-due">{children}</div>
        <div className="mob-clock-what">{what}</div>
      </div>
      {bell !== null && <MobBell bell={bell} />}
    </div>
  );
}
