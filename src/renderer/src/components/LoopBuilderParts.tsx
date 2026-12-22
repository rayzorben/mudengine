/*
 * The loop builder's own controls beside its map (issue 11, mockup A): the
 * option tiles on each stop, the list a loop is opened from, and the drawer
 * under the stops holding the character's items to stash and the loop's
 * avoided rooms. Kept out of `LoopBuilderCard.tsx`, which is the map, the
 * picks and the save.
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import Icon, { type IconName } from './Icon';
import { CountInput } from './SupplyControls';
import {
  commandsLine,
  flagOn,
  flagsOn,
  STOP_FLAGS,
  withCommands,
  withFlag,
  type StopFlag
} from '../lib/builder';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { LoopScope, ScopedLoop, StopOptions } from '@shared/loops';
import { STASH_ITEMS_MAX, type StashConfig, type StashItem } from '@shared/packConfig';
import { errorMessage } from '@shared/values';

/* Literal calls, which is what the i18n coverage test reads. */
const FLAG_LABEL: Record<StopFlag, () => string> = {
  stash: () => t('cards.builder.flags.stash'),
  restFull: () => t('cards.builder.flags.restFull'),
  restNever: () => t('cards.builder.flags.restNever'),
  noAttack: () => t('cards.builder.flags.noAttack'),
  stopBefore: () => t('cards.builder.flags.stopBefore')
};
const FLAG_TITLE: Record<StopFlag, () => string> = {
  stash: () => t('cards.builder.flags.stashTitle'),
  restFull: () => t('cards.builder.flags.restFullTitle'),
  restNever: () => t('cards.builder.flags.restNeverTitle'),
  noAttack: () => t('cards.builder.flags.noAttackTitle'),
  stopBefore: () => t('cards.builder.flags.stopBeforeTitle')
};
const FLAG_ICON: Record<StopFlag, IconName> = {
  stash: 'bag',
  restFull: 'bed',
  restNever: 'footsteps',
  noAttack: 'shield',
  stopBefore: 'stop'
};
const SCOPE_HEADING: Record<LoopScope, () => string> = {
  profile: () => t('cards.builder.open.profile'),
  server: () => t('cards.builder.open.server'),
  global: () => t('cards.builder.open.global')
};
const SCOPE_ORDER: readonly LoopScope[] = ['profile', 'server', 'global'];

/**
 * A stop's options as tiles, each with its icon and the word On or Off: off is
 * plain ink, on is filled in the option's hue. The struck-through chip read as
 * a disabled button, and Ray could not find Stash point or Rest up here
 * (2026-12-22). The list and the stop panel on the map both draw these.
 */
export function StopFlagTiles({
  options,
  onChange
}: {
  options: StopOptions | undefined;
  onChange(next: StopOptions): void;
}) {
  return (
    <div className="builder-flag-tiles">
      {STOP_FLAGS.map((flag) => {
        const on = flagOn(options, flag);
        return (
          <button
            aria-pressed={on}
            className="builder-flag"
            data-flag={flag}
            data-on={on ? 'true' : 'false'}
            key={flag}
            onClick={() => onChange(withFlag(options, flag, !on))}
            onMouseDown={keepFocus}
            title={FLAG_TITLE[flag]()}
            type="button"
          >
            <Icon name={FLAG_ICON[flag]} />
            <span className="builder-flag-name">{FLAG_LABEL[flag]()}</span>
            <span className="builder-flag-state">
              {on ? t('cards.builder.flags.on') : t('cards.builder.flags.off')}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A closed stop's options that are on, an icon each in the option's hue, named for a screen reader. */
export function StopFlagBadges({ options }: { options: StopOptions | undefined }) {
  const on = flagsOn(options);
  if (on.length === 0) return null;
  return (
    <span className="builder-flag-badges">
      {on.map((flag) => (
        <span
          aria-label={FLAG_LABEL[flag]()}
          data-flag={flag}
          key={flag}
          role="img"
          title={FLAG_LABEL[flag]()}
        >
          <Icon name={FLAG_ICON[flag]} />
        </span>
      ))}
    </span>
  );
}

/** A stop's option tiles and the commands it sends on arrival. */
export function StopFlagChips({
  room,
  options,
  onChange
}: {
  room: string;
  options: StopOptions | undefined;
  onChange(next: StopOptions): void;
}) {
  const [line, setLine] = useState(commandsLine(options));
  const stated = commandsLine(options);
  useEffect(() => setLine(stated), [stated]);
  const commit = (): void => {
    if (line !== stated) onChange(withCommands(options, line));
  };
  return (
    <div className="builder-flags">
      <StopFlagTiles onChange={onChange} options={options} />
      <input
        aria-label={t('cards.builder.commandsAria', { room })}
        className="builder-commands"
        onBlur={commit}
        onChange={(event) => setLine(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
        placeholder={t('cards.builder.commandsPlaceholder')}
        spellCheck={false}
        title={t('cards.builder.commandsTitle')}
        value={line}
      />
    </div>
  );
}

/** The button a saved loop is opened from, and its list: the character's, its realm's, everybody's. */
export function LoopOpener({
  list,
  onOpen
}: {
  list(): Promise<ScopedLoop[]>;
  onOpen(entry: ScopedLoop): void;
}) {
  const [open, setOpen] = useState(false);
  const [loops, setLoops] = useState<ScopedLoop[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(null);
    list().then(
      (found) => live && setLoops(found),
      (error: unknown) => live && setFailed(errorMessage(error))
    );
    const away = (event: PointerEvent): void => {
      if (event.target instanceof Node && box.current?.contains(event.target) !== true) {
        setOpen(false);
      }
    };
    box.current?.ownerDocument.addEventListener('pointerdown', away);
    const doc = box.current?.ownerDocument;
    return () => {
      live = false;
      doc?.removeEventListener('pointerdown', away);
    };
  }, [list, open]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    const found = (loops ?? []).filter(
      (entry) => words.length === 0 || entry.loop.name.toLowerCase().includes(words)
    );
    return SCOPE_ORDER.map((scope) => ({
      scope,
      loops: found.filter((entry) => entry.scope === scope)
    })).filter((group) => group.loops.length > 0);
  }, [loops, query]);
  return (
    <div className="builder-opener" ref={box}>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        className="quiet builder-import"
        onClick={() => setOpen((was) => !was)}
        onMouseDown={keepFocus}
        title={t('cards.builder.open.title')}
        type="button"
      >
        <Icon name="folder" />
        {t('cards.builder.open.button')}
      </button>
      {open && (
        <div className="builder-opener-pop">
          <input
            aria-label={t('cards.builder.open.find')}
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setOpen(false);
              }
            }}
            placeholder={t('cards.builder.open.find')}
            spellCheck={false}
            value={query}
          />
          <div className="scroller builder-opener-list" role="listbox">
            {failed !== null && <div className="route-refused">{failed}</div>}
            {loops !== null && shown.length === 0 && (
              <div className="quiet">{t('cards.builder.open.none')}</div>
            )}
            {shown.map((group) => (
              <div key={group.scope}>
                <h6>{SCOPE_HEADING[group.scope]()}</h6>
                {group.loops.map((entry) => (
                  <button
                    className="builder-opener-row"
                    key={`${entry.scope}:${entry.loop.name}`}
                    onClick={() => {
                      setOpen(false);
                      onOpen(entry);
                    }}
                    role="option"
                    type="button"
                  >
                    <span>{entry.loop.name}</span>
                    <span className="quiet">
                      {entry.loop.stops.length === 1
                        ? t('cards.builder.open.stops.one', { count: 1 })
                        : t('cards.builder.open.stops.many', { count: entry.loop.stops.length })}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type DrawerTab = 'items' | 'avoid' | 'through';

/**
 * Under the stops: the character's items to stash, a setting of theirs that
 * every stash point reads, and the rooms this loop avoids and passes through,
 * parts of the loop.
 */
export function BuilderDrawer({
  stash,
  saveStash,
  avoid,
  onAvoid,
  through,
  onThrough,
  here
}: {
  stash: StashConfig;
  saveStash(stash: StashConfig): Promise<string | null>;
  avoid: readonly string[];
  onAvoid(next: readonly string[]): void;
  through: readonly string[];
  onThrough(next: readonly string[]): void;
  /** The room the map is on, as a stop names it, when it is no stop of the loop. */
  here: string | null;
}) {
  const [tab, setTab] = useState<DrawerTab | null>(null);
  const [adding, setAdding] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const write = (items: StashItem[]): void => {
    void saveStash({ ...stash, items }).then(setRefused, (error: unknown) =>
      setRefused(errorMessage(error))
    );
  };
  const add = (): void => {
    const name = adding.trim();
    if (name.length === 0 || stash.items.length >= STASH_ITEMS_MAX) return;
    setAdding('');
    if (stash.items.some((row) => row.name.toLowerCase() === name.toLowerCase())) return;
    write([...stash.items, { name, keep: 0, where: 'every' }]);
  };
  const change = (at: number, row: StashItem | null): void =>
    write(
      row === null
        ? stash.items.filter((_, index) => index !== at)
        : stash.items.map((was, index) => (index === at ? row : was))
    );
  return (
    <div className="builder-drawer" data-open={tab === null ? 'false' : 'true'}>
      <div className="builder-drawer-tabs" role="tablist">
        <button
          aria-selected={tab === 'items'}
          onClick={() => setTab((was) => (was === 'items' ? null : 'items'))}
          onMouseDown={keepFocus}
          role="tab"
          type="button"
        >
          {t('cards.builder.drawer.items', { count: stash.items.length })}
        </button>
        <button
          aria-selected={tab === 'avoid'}
          onClick={() => setTab((was) => (was === 'avoid' ? null : 'avoid'))}
          onMouseDown={keepFocus}
          role="tab"
          type="button"
        >
          {t('cards.builder.drawer.avoid', { count: avoid.length })}
        </button>
        <button
          aria-selected={tab === 'through'}
          onClick={() => setTab((was) => (was === 'through' ? null : 'through'))}
          onMouseDown={keepFocus}
          role="tab"
          type="button"
        >
          {t('cards.builder.drawer.through', { count: through.length })}
        </button>
      </div>
      {tab === 'items' && (
        <div className="scroller builder-drawer-body">
          <div className="quiet">{t('cards.builder.drawer.itemsNote')}</div>
          {stash.items.map((row, at) => (
            <div className="builder-drawer-row" key={row.name}>
              <span className="builder-drawer-name">{row.name}</span>
              <label className="builder-linger" title={t('cards.builder.drawer.keepTitle')}>
                <span className="quiet">{t('cards.builder.drawer.keep')}</span>
                <CountInput
                  className="number"
                  label={t('cards.builder.drawer.keepAria', { item: row.name })}
                  onCommit={(keep) => change(at, { ...row, keep })}
                  value={row.keep}
                />
              </label>
              <select
                aria-label={t('cards.builder.drawer.whereAria', { item: row.name })}
                onChange={(event) =>
                  change(at, { ...row, where: event.target.value === 'named' ? 'named' : 'every' })
                }
                value={row.where}
              >
                <option value="every">{t('cards.builder.drawer.whereEvery')}</option>
                <option value="named">{t('cards.builder.drawer.whereNamed')}</option>
              </select>
              <button
                aria-label={t('cards.builder.drawer.remove', { item: row.name })}
                className="quiet builder-key"
                onClick={() => change(at, null)}
                onMouseDown={keepFocus}
                title={t('cards.builder.drawer.remove', { item: row.name })}
                type="button"
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          <input
            aria-label={t('cards.builder.drawer.add')}
            onBlur={add}
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') add();
            }}
            placeholder={t('cards.builder.drawer.add')}
            spellCheck={false}
            value={adding}
          />
          {refused !== null && <div className="route-refused">{refused}</div>}
        </div>
      )}
      {tab === 'avoid' && (
        <RoomList
          here={here}
          note={t('cards.builder.drawer.avoidNote')}
          onChange={onAvoid}
          rooms={avoid}
          wordsAdd={(room) => t('cards.builder.drawer.avoidHere', { room })}
          wordsRemove={(room) => t('cards.builder.drawer.unavoid', { room })}
        />
      )}
      {tab === 'through' && (
        <RoomList
          here={here}
          note={t('cards.builder.drawer.throughNote')}
          onChange={onThrough}
          rooms={through}
          wordsAdd={(room) => t('cards.builder.drawer.throughHere', { room })}
          wordsRemove={(room) => t('cards.builder.drawer.unthrough', { room })}
        />
      )}
    </div>
  );
}

/** One of the loop's room lists in the drawer: each room with its remove key, and the map's room to add. */
function RoomList({
  note,
  rooms,
  onChange,
  here,
  wordsAdd,
  wordsRemove
}: {
  note: string;
  rooms: readonly string[];
  onChange(next: readonly string[]): void;
  here: string | null;
  wordsAdd(room: string): string;
  wordsRemove(room: string): string;
}) {
  return (
    <div className="scroller builder-drawer-body">
      <div className="quiet">{note}</div>
      {rooms.map((room) => (
        <div className="builder-drawer-row" key={room}>
          <span className="builder-drawer-name">{room}</span>
          <button
            aria-label={wordsRemove(room)}
            className="quiet builder-key"
            onClick={() => onChange(rooms.filter((entry) => entry !== room))}
            onMouseDown={keepFocus}
            title={wordsRemove(room)}
            type="button"
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
      {here !== null && !rooms.includes(here) && (
        <button
          className="quiet"
          onClick={() => onChange([...rooms, here])}
          onMouseDown={keepFocus}
          type="button"
        >
          {wordsAdd(here)}
        </button>
      )}
    </div>
  );
}
