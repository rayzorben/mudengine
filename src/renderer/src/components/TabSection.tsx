import type { ReactNode } from 'react';

import Icon, { type IconName } from './Icon';
import TabGroup from './TabGroup';

/**
 * Tabs that are not this window's own characters, after the ones that are:
 * shared with this install (`RemoteTabs`) or in a window of their own
 * (`AwayTabs`). Down a side they are under a line that names them; across
 * the top there is no room for a word, so a seam and the icon say it.
 */
export default function TabSection({
  stacked,
  icon,
  name,
  note,
  children
}: {
  stacked: boolean;
  icon: IconName;
  name: string;
  note?: string;
  children: ReactNode;
}) {
  if (stacked) {
    return (
      <TabGroup hue="var(--text-lo-normal)" icon={icon} name={name} note={note}>
        {children}
      </TabGroup>
    );
  }
  return (
    <>
      <div className="remote-tabs-head" role="presentation">
        <Icon name={icon} size={12} />
      </div>
      {children}
    </>
  );
}
