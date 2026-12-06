/**
 * The control sheet the tab bar's middle button opens: Stop or Go on and Step
 * back, the Auto switch, the pinned switches as tiles, every switch by group,
 * then the Pack and the character switcher. The buttons are the desktop
 * toolbar's (`toolbarButtons`), so a press here does what it does there; the
 * pinned set is this client's toolbar row (`useToolbarPins`), and Edit changes it.
 */
import { useState } from 'react';

import { asAutomationSwitch, type AutomationSwitch } from '@shared/automationSwitches';
import type { PinnedToolbar } from '../../hooks/useToolbarPins';
import { t } from '../../lib/i18n';
import { groupOf, SWITCH_GROUPS, warnsOff, type SwitchGroup } from '../../lib/phone';
import { toolbarButtons, type ToolbarButton, type ToolbarSubject } from '../../lib/toolbar';
import Icon, { type IconName } from '../Icon';

export interface PhoneControlProps {
  toolbar: ToolbarSubject;
  pins: PinnedToolbar;
  openPack(): void;
  pickCharacter(): void;
  onClose(): void;
}

interface SwitchRow {
  name: AutomationSwitch;
  button: ToolbarButton;
}

/** One glyph per group; drawn, so it stays in code. */
const GROUP_ICONS: Record<SwitchGroup, IconName> = {
  fighting: 'sword',
  safety: 'shield',
  resting: 'bed',
  moving: 'door',
  loot: 'coins',
  party: 'users',
  other: 'at'
};

function groupLabel(group: SwitchGroup): string {
  switch (group) {
    case 'fighting':
      return t('phone.control.group.fighting');
    case 'safety':
      return t('phone.control.group.safety');
    case 'resting':
      return t('phone.control.group.resting');
    case 'moving':
      return t('phone.control.group.moving');
    case 'loot':
      return t('phone.control.group.loot');
    case 'party':
      return t('phone.control.group.party');
    case 'other':
      return t('phone.control.group.other');
    default: {
      const never: never = group;
      return never;
    }
  }
}

/** A pinned switch; while the pins are edited, `lit` is whether it is pinned and nothing warns. */
function Tile({
  row,
  lit,
  editing,
  run
}: {
  row: SwitchRow;
  lit: boolean;
  editing: boolean;
  run(): void;
}) {
  return (
    <button
      aria-pressed={lit}
      className="phone-tile"
      data-warn={!editing && warnsOff(row.name, row.button.on) ? 'true' : undefined}
      onClick={run}
      type="button"
    >
      <Icon name={row.button.icon} size={18} />
      <span>{row.button.label}</span>
    </button>
  );
}

function PhoneControl({ toolbar, pins, openPack, pickCharacter, onClose }: PhoneControlProps) {
  const [editing, setEditing] = useState(false);
  const buttons = toolbarButtons(toolbar);
  const rows = buttons.flatMap((button): SwitchRow[] => {
    const name = asAutomationSwitch(button.id);
    return name === null ? [] : [{ name, button }];
  });
  const master = rows.find((row) => row.name === 'automation');
  const listed = rows.filter((row) => groupOf(row.name) !== null);
  const pinned = listed.filter((row) => pins.pinned.has(row.name));
  const move = buttons.find((button) => button.id === 'move:toggle');
  const back = buttons.find((button) => button.id === 'move:back');
  const then = (act: () => void) => () => {
    onClose();
    act();
  };
  return (
    <div className="phone-sheet-scrim phone-control-scrim" onClick={onClose} role="presentation">
      <section
        aria-label={t('phone.control.aria')}
        className="phone-control phone-glass"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="phone-control-moves">
          {move !== undefined && (
            <button
              className={move.on ? 'phone-danger' : undefined}
              disabled={move.disabled}
              onClick={move.run}
              type="button"
            >
              <Icon name={move.icon} size={18} />
              <span>{move.label}</span>
            </button>
          )}
          {back !== undefined && (
            <button disabled={back.disabled} onClick={back.run} type="button">
              <Icon name={back.icon} size={18} />
              <span>{back.label}</span>
            </button>
          )}
        </div>
        {master !== undefined && (
          <button
            aria-checked={master.button.on}
            className="phone-control-master"
            onClick={master.button.run}
            role="switch"
            type="button"
          >
            <Icon name={master.button.icon} size={20} />
            <span>
              <b>{t('phone.control.auto')}</b>
              <small>
                {master.button.on ? t('phone.control.autoOn') : t('phone.control.autoOff')}
              </small>
            </span>
            <i aria-hidden="true" className="phone-knob" />
          </button>
        )}
        <div className="phone-control-label">
          <span>{t('phone.control.pinned')}</span>
          <button onClick={() => setEditing(!editing)} type="button">
            {editing ? t('phone.control.done') : t('phone.control.edit')}
          </button>
        </div>
        {editing && <p className="phone-quiet">{t('phone.control.editHint')}</p>}
        {!editing && pinned.length === 0 && (
          <p className="phone-quiet">{t('phone.control.nonePinned')}</p>
        )}
        <div className="phone-tiles">
          {editing
            ? listed.map((row) => (
                <Tile
                  editing
                  key={row.name}
                  lit={pins.pinned.has(row.name)}
                  row={row}
                  run={() => pins.toggle(row.name)}
                />
              ))
            : pinned.map((row) => (
                <Tile
                  editing={false}
                  key={row.name}
                  lit={row.button.on}
                  row={row}
                  run={row.button.run}
                />
              ))}
        </div>
        <div className="phone-control-label">
          <span>{t('phone.control.all')}</span>
          <span>
            {t('phone.control.onCount', {
              on: rows.filter((row) => row.button.on).length,
              all: rows.length
            })}
          </span>
        </div>
        {SWITCH_GROUPS.map((group) => {
          const members = listed.filter((row) => groupOf(row.name) === group);
          return (
            <details className="phone-control-group" key={group}>
              <summary>
                <Icon name={GROUP_ICONS[group]} size={16} />
                <b>{groupLabel(group)}</b>
                <small>
                  {t('phone.control.groupCount', {
                    on: members.filter((row) => row.button.on).length,
                    all: members.length
                  })}
                </small>
              </summary>
              {members.map(({ name, button }) => (
                <button
                  aria-checked={button.on}
                  data-warn={warnsOff(name, button.on) ? 'true' : undefined}
                  key={name}
                  onClick={button.run}
                  role="switch"
                  type="button"
                >
                  <Icon name={button.icon} size={16} />
                  <span>{button.label}</span>
                  <i aria-hidden="true" className="phone-knob" />
                </button>
              ))}
            </details>
          );
        })}
        <div className="phone-control-foot">
          <button onClick={then(openPack)} type="button">
            <span aria-hidden="true">🎒</span>
            <span>{t('phone.tab.pack')}</span>
          </button>
          <button onClick={then(pickCharacter)} type="button">
            <span aria-hidden="true">⇄</span>
            <span>{t('phone.pick')}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

// Not memoised: the toolbar subject embeds live state and is rebuilt per render, as `ToolbarCard`'s is.
export default PhoneControl;
