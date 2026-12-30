import type { CSSProperties, ReactNode } from 'react';

import Icon, { type IconName } from './Icon';

/** A name for two short lines, which may break between its words: `Omniverse`, `BBS Stock`. */
function shortName(name: string): string {
  return name.replace(' - ', ' ').replace(/(\p{Ll})(?=\p{Lu})/gu, '$1\u200b');
}

/**
 * A run of tabs down a side, under one line that names it: a BBS's
 * characters (`TabGroups`), or the ones that are not this window's own
 * (`TabSection`).
 */
export default function TabGroup({
  name,
  hue,
  icon,
  note,
  children
}: {
  name: string;
  /** The colour of the line and of the tiles under it, as a CSS value. */
  hue: string;
  icon?: IconName;
  /** After the name: how many characters it holds, or whom they are reached through. */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="tab-group" style={{ '--group-hue': hue } as CSSProperties}>
      <div className="tab-group-head" role="presentation">
        <span className="tab-group-line">
          <span className="tab-group-name">{name}</span>
          {icon !== undefined && <Icon name={icon} size={12} />}
          {note !== undefined && <span className="tab-group-note">{note}</span>}
        </span>
        {/* Over the pictures while the rail is closed to them: two short lines. */}
        <span aria-hidden="true" className="tab-group-short column-only">
          <span>{shortName(name)}</span>
        </span>
      </div>
      {children}
    </div>
  );
}
