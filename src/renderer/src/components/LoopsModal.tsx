import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react';

import ClearField from './ClearField';
import Icon from './Icon';
import { useListNavigation } from '../hooks/useListNavigation';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  groupLoops,
  type LoopChoice,
  type LoopGroup,
  type LoopHere,
  type LoopRow
} from '../lib/loops';

export interface LoopsModalProps {
  open: boolean;
  /** Every loop there is: the shipped shelf and the character's own, merged. */
  loops: LoopRow[];
  /** Whether the shelf has arrived yet. */
  loading: boolean;
  /**
   * Where this character is, for the sections above the areas.
   *
   * The loop it last ran, the room it is standing in and the coordinates the
   * client resolved for that room — each independently absent, and an absent
   * one removes its section rather than filling it with a guess.
   */
  here: LoopHere;
  /**
   * Run what this row names. Nothing is filed: a loop is kept by saving it
   * from the loop builder, which asks where it lives.
   */
  onChoose(choice: LoopChoice): void;
  onClose(): void;
}

/**
 * Every loop the client knows, grouped by area, from anywhere in the game.
 *
 * The Navigation card's Loop face drives the loop that is *running*; this is
 * where one is found.
 * They are different questions and they were being answered by the same
 * control — a `<select>` on a card that only exists while the character has
 * loops already, listing only that character's own. Four hundred and twenty
 * ship with the client and there was no way to reach one without opening the
 * settings screen, finding the Movement tab and adding it to a character
 * first: the same failure the palette's own ordering had, which is that a
 * command nobody can find does not exist.
 *
 * Four decisions worth stating, because none is the obvious one:
 *
 * - **The answer comes before the map.** Three sections above the areas — the
 *   loop this character last ran, the loops that *start* in this room, then
 *   the ones that pass through it — and they are open where the areas are
 *   shut, because they hold the row somebody came for and an area heading is
 *   a place to go looking. A section with nothing in it is not drawn at all,
 *   which is deliberately unlike the areas: `Starts here` over no rows is the
 *   client answering a question nobody asked, in most rooms, for ever.
 * - **A hoisted row is moved, not copied.** The palette's own pin rule: the
 *   same loop in two places is two rows to compare with nothing to tell them
 *   apart. A row takes the first section it qualifies for and leaves its area.
 * - **Areas collapsed by default, and every heading is drawn.** Fifty-seven
 *   areas with 420 loops under them is a wall; fifty-seven headings is a map.
 *   The headings are all present whether or not they are open, so the shape of
 *   what the realm holds is visible from the first glance — the same rule the
 *   palette's own groups follow, and the map's legend.
 * - **Typing searches everything and opens what it finds.** A collapsed group
 *   hiding a match would be a search that lies. A query auto-expands exactly
 *   the groups with something in them and leaves the rest shut.
 *
 * A filtered list, so it uses `useListNavigation` like every other one — type
 * to narrow, arrow to choose, Enter to take it, Escape to leave. It holds the
 * caret while it is open and hands it back on every exit.
 */
export default function LoopsModal({
  open,
  loops,
  loading,
  here,
  onChoose,
  onClose
}: LoopsModalProps) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const fieldRef = useRef<HTMLInputElement>(null);

  /*
   * Opening is the gesture; what was typed last time is not part of it. A
   * query is a question being asked right now — the rule the card tables
   * already state for their find fields — and a modal that reopened narrowed
   * to `sewer` would be answering a question nobody had asked yet.
   *
   * `expanded` resets to nothing rather than to the sections, because a
   * priority section is open by *rule* rather than by state — see
   * {@link isOpen}. Storing them here would make "open unless closed" and
   * "closed unless opened" two spellings of the same set, and only one of them
   * survives the room changing under a modal that is already open.
   */
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setExpanded(new Set());
    fieldRef.current?.focus();
  }, [open]);

  const groups = useMemo(() => groupLoops(loops, query, here), [loops, query, here]);

  const searching = query.trim().length > 0;

  /**
   * Whether a group's rows are drawn.
   *
   * One rule, used by the flattening and by the drawing, so the arrows and the
   * list agree by construction rather than through a second condition kept in
   * step by hand — a highlight that could land on a row nobody can see is a
   * cursor that vanishes.
   *
   * A priority section is open unless it has been shut; an area is shut unless
   * it has been opened. The three sections hold the answer somebody came for,
   * and a heading they have to click to see it under is one more keystroke on
   * the case this whole change exists to shorten. While searching, everything
   * with a match in it is open — a collapsed group hiding a match is a search
   * that lies.
   */
  const isOpen = useCallback(
    (group: LoopGroup): boolean => {
      if (searching) return true;
      const deviates = expanded.has(group.id);
      return group.section === 'area' ? deviates : !deviates;
    },
    [expanded, searching]
  );

  const visible = useMemo(
    () => groups.flatMap((group) => (isOpen(group) ? group.loops : [])),
    [groups, isOpen]
  );

  const choose = (row: LoopRow): void => {
    onChoose(row.choice);
    onClose();
  };

  const nav = useListNavigation<LoopRow>({
    items: visible,
    onChoose: choose,
    onCancel: onClose,
    resetOn: query,
    keyOf: rowKey
  });

  /*
   * The group just opened, so its heading can be brought to the top of the
   * list once its rows are drawn and before they are painted. Without it a
   * group opened at the bottom draws its rows below the fold.
   */
  const opened = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = opened.current;
    if (id === null) return;
    opened.current = null;
    nav.listRef.current
      ?.querySelector(`[data-group="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: 'start' });
  }, [visible, nav.listRef]);

  /**
   * The set is the *deviation*, not the state.
   *
   * An area is closed until it is in the set and a priority section is open
   * until it is — so a section somebody shut stays shut, and the fifty-seven
   * areas still cost one entry each only once opened. One set rather than two,
   * because two would have to be kept in step by hand at exactly the moment a
   * group changes kind: walking into a room hoists a loop out of its area, and
   * an area's open flag is not an answer to whether `Starts here` is open.
   */
  const toggle = (group: LoopGroup): void => {
    // While searching every group is open and a click changes nothing seen.
    if (searching) return;
    const opening = !isOpen(group);
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(group.id)) next.delete(group.id);
      else next.add(group.id);
      return next;
    });
    if (!opening) return;
    // The highlight goes to the group's first row, where the arrows go next.
    const first = group.loops[0];
    const before = groups
      .slice(0, groups.indexOf(group))
      .reduce((sum, earlier) => sum + (isOpen(earlier) ? earlier.loops.length : 0), 0);
    if (first !== undefined) nav.point(before);
    opened.current = group.id;
  };

  /*
   * Escape belongs to whatever holds the caret, and while this is open that is
   * this field — so it closes the modal and nothing else, rather than putting
   * away the route panel or the diagnostics rail underneath it as well.
   *
   * **The half that does that work is in `App.tsx`, not here.** `useHotkeys`
   * listens at the window in the *capture* phase, so a window binding sees
   * Escape before this bubble-phase handler ever runs, and no
   * `stopPropagation` here could prevent one firing. What keeps this modal's
   * Escape to itself is `!loopsOpen` on each of those bindings, beside the
   * `!paletteOpen` and `!settingsOpen` already there. This `stopPropagation`
   * only stops handlers *between* the field and the window, which is what
   * keeps a surface that wraps this one from also acting — the same shape the
   * settings dialog gave `LoopPicker`.
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') event.stopPropagation();
    nav.onKeyDown(event);
  };

  if (!open) return null;

  const index = new Map(visible.map((row, at) => [row.key, at]));

  return (
    <div className="palette-scrim" onMouseDown={onClose} role="presentation">
      <div
        aria-label={t('loops.dialogLabel')}
        aria-modal="true"
        className="surface palette loops-modal"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        {/*
          The find field sits *inside* the surface rather than bleeding into
          its edges. Full width against a `--r-card` corner with `overflow:
          hidden` over it, the field's own square top corners are clipped by
          the surface's round ones, and a control whose corners are sliced off
          reads as one that has been cut off rather than as one that was drawn
          that way. Inset by the same padding the rows below it carry, so the
          field, the headings and the names all start on one left edge.
        */}
        <div className="loops-find">
          <ClearField label={t('loops.filterLabel')} onClear={() => setQuery('')} query={query}>
            <input
              aria-label={t('loops.filterLabel')}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={
                // A count is asserted only once it has actually been read.
                loading ? t('loops.filterPlaceholderLoading') : t('loops.filterPlaceholder')
              }
              ref={fieldRef}
              spellCheck={false}
              value={query}
            />
          </ClearField>
        </div>

        {loading ? (
          <div className="empty">{t('loops.loading')}</div>
        ) : groups.length === 0 ? (
          <div className="empty">{searching ? t('loops.noMatches') : t('loops.noLoops')}</div>
        ) : (
          <ul ref={nav.listRef} role="listbox">
            {groups.map((group) => {
              const open_ = isOpen(group);
              return (
                <Fragment key={group.id}>
                  <li
                    aria-hidden="true"
                    className="palette-group-label"
                    data-group={group.id}
                    data-section={group.section}
                    role="presentation"
                  >
                    <button
                      className="palette-group-toggle"
                      onClick={() => toggle(group)}
                      onMouseDown={keepFocus}
                      tabIndex={-1}
                      type="button"
                    >
                      <Icon name={open_ ? 'chevronDown' : 'chevronRight'} />
                      <span className="loops-group-name">{groupLabel(group)}</span>
                      <span className="hint">
                        {group.loops.length === 1
                          ? t('loops.groupCount.one', { count: group.loops.length })
                          : t('loops.groupCount.many', { count: group.loops.length })}
                      </span>
                    </button>
                  </li>
                  {open_ &&
                    group.loops.map((row) => {
                      const at = index.get(row.key) ?? -1;
                      return (
                        <li
                          aria-selected={nav.isActive(at)}
                          data-active={nav.isActive(at) ? 'true' : 'false'}
                          data-grouped="true"
                          key={row.key}
                          onClick={() => choose(row)}
                          {...nav.hover(at)}
                          role="option"
                        >
                          <Icon name="route" />
                          <span className="loop-row-name">{row.shortName}</span>
                          {/* A loop this character already has says so. */}
                          {row.held && <span className="chip on">{t('loops.held')}</span>}
                          <span className="hint">
                            {row.stops === 1
                              ? t('loops.stopsCount.one', { count: row.stops })
                              : t('loops.stopsCount.many', { count: row.stops })}
                          </span>
                        </li>
                      );
                    })}
                </Fragment>
              );
            })}
          </ul>
        )}

        {/*
          Passes through here is main's to fill, and the first fill takes
          seconds: said while it is pending, and said again when a loop was
          left out of it, so an empty section is never a silent one.
        */}
        {here.laps.planning && here.laps.left > 0 ? (
          <div className="loops-laps hint">
            {here.laps.left === 1
              ? t('loops.lapsChecking.one')
              : t('loops.lapsChecking.many', { count: here.laps.left })}
          </div>
        ) : here.laps.planning ? (
          <div className="loops-laps hint">{t('loops.lapsPlanning')}</div>
        ) : here.laps.unresolved.length > 0 ? (
          <div className="loops-laps hint" title={here.laps.unresolved.join('\n')}>
            {here.laps.unresolved.length === 1
              ? t('loops.lapsLeftOut.one', { name: here.laps.unresolved[0] ?? '' })
              : t('loops.lapsLeftOut.many', { count: here.laps.unresolved.length })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A row's identity for the highlight: where it is in the list it came from. */
const rowKey = (row: LoopRow): string => row.key;

/**
 * What a group's heading says.
 *
 * An area states its own name — the realm's word, so it stays out of the
 * dictionary like every other realm word. The three priority sections are the
 * client's own sentences about where the character is, so they are keys, and
 * each branch is a literal `t()` call rather than one built from the section
 * word: the coverage test reads the literal after `t(` and a key assembled
 * from a union member is one it cannot see.
 */
function groupLabel(group: LoopGroup): string {
  switch (group.section) {
    case 'recent':
      return t('loops.section.recent');
    case 'start':
      return t('loops.section.start');
    case 'waypoint':
      return t('loops.section.waypoint');
    case 'area':
      return group.category;
    default: {
      /* A heading with no words is a group nobody can read. */
      const unreachable: never = group.section;
      return unreachable;
    }
  }
}
