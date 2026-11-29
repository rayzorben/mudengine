import { useCallback, useMemo, useState } from 'react';
import AddButton from './AddButton';
import Advanced from './Advanced';
import AlertList from './AlertList';
import BlessingFields from './BlessingFields';
import CureFields from './CureFields';
import RestFields from './RestFields';
import HuntingFieldset from './HuntingFieldset';
import AfkFieldset from './AfkFieldset';
import AsksFieldset from './AsksFieldset';
import QuestsFieldset from './QuestsFieldset';
import PartyFields from './PartyFields';
import { partyFormOf, partyOf } from '../lib/characterForm';
import FleeGotoFields from './FleeGotoFields';
import ConditionWaitFields from './ConditionWaitFields';
import SneakAndRunFields from './SneakAndRunFields';
import LightFields from './LightFields';
import DoorsFieldset, { doorChangeOf } from './DoorsFieldset';
import RoutingFieldset from './RoutingFieldset';
import KeepOutFieldset from './KeepOutFieldset';
import LoopFields from './LoopFields';
import type { MovementChoices } from '@shared/walkChoices';
import MobRuleList from './MobRuleList';
import BetterGearFields from './BetterGearFields';
import GearSetList from './GearSetList';
import OffRoundFields from './OffRoundFields';
import GearSwitches from './GearSwitches';
import PotionList from './PotionList';
import RoomNameList from './RoomNameList';
import SettingsNav, { type NavFieldset } from './SettingsNav';
import SettingsSection from './SettingsSection';
import { GAME_DOCKS, isGameDock } from '@shared/gameMap';
import { asCombatZoom, COMBAT_ZOOMS, GAME_VIEW_OPACITY_FLOOR } from '@shared/gameViewConfig';
import ArtFields from './ArtFields';
import PeerFields from './PeerFields';
import { dockLabel } from '../lib/gameDock';
import type { SettingsFind } from '../hooks/useSettingsFind';
import AttackFields, { ATTACK_KIND } from './AttackFields';
import DrainFields, { isDrainText } from './DrainFields';
import HealFields from './HealFields';
import CarrySections from './CarrySections';
import NakedHangUpFields from './NakedHangUpFields';
import MonsterFields from './MonsterFields';
import FightOddsFields from './FightOddsFields';
import Icon from './Icon';
import { CheckField, NumberField, SelectField, TextField } from './FormField';
import FightWordFields from './FightWordFields';
import RemoteList from './RemoteList';
import RemoteSwitches from './RemoteSwitches';
import AliasFields from './AliasFields';
import KeyFields from './KeyFields';
import { useLoopingMacros } from '../hooks/useLoopingMacros';
import ExtensionSwitches from './ExtensionSwitches';
import { ACTIONABLE_REMOTES } from '@shared/remotes';
import LoopSection from './LoopSection';
import RewritesDesigner from './RewriteDesigner';
import TrainStatFields from './TrainStatFields';

import { t } from '../lib/i18n';
import { ROUTE_VIEW_LABEL } from '../lib/routeViews';
import {
  CARDS_SIDES,
  type CardsSide,
  ROUTE_VIEWS,
  DEFAULT_CONFIG,
  GEAR_RANGES,
  QUESTS_RANGES,
  REMOTES_RANGES,
  TRAIN_RANGES,
  type EngagePolicy
} from '@shared/config';
import { int } from '@shared/values';
import { RETREAT_STRATEGIES, PVP_ACTIONS, type RetreatStrategy } from '@shared/safety';
import type { GlobalDraft } from '@shared/drafts';
import type { SpellOption } from '@shared/ipc';
import type { Loop } from '@shared/loops';
import {
  TERMINAL_THEME_IDS,
  TERMINAL_THEMES,
  THEME_IDS,
  THEMES,
  themesOfAppearance,
  type TerminalPalette
} from '@shared/themes';
import { ENCODINGS, type StreamEncoding } from '@shared/types';

/**
 * The two halves of `global/default.yaml`, drawn one at a time.
 *
 * The file holds two different kinds of thing and used to present them as one
 * list, which made "Global" mean everything and therefore nothing:
 *
 * - **`scope: 'client'` — MudEngine.** Settings about the client itself: how
 *   the console looks, which theme, where the tabs sit, what gets written to
 *   disk. Nothing here belongs to a realm or to a character.
 * - **`scope: 'defaults'` — Global.** The values a *new* realm and a *new*
 *   character start from. A realm or a character takes a copy of them when it
 *   is made and states them in its own file from then on, so changing one here
 *   changes what the next one starts with and leaves the ones already made
 *   alone.
 *
 * Both edit the same draft and save through the same call, because they are
 * one file; only which sections are offered differs.
 *
 * Built to the same test the character form is (see `CharacterForm`'s doc
 * comment): **a section exists when there is a typed block behind it**, not
 * because the nouns sort cleanly.
 *
 * Two things it deliberately does not hold:
 *
 * - **`automation.rules` and `automation.events`.** Lists of guard expressions
 *   with comments explaining why, which is what YAML is genuinely good at.
 *   Every section that would have held them says where they live instead — a
 *   section with nothing behind it is worse than none, and a section that names
 *   where the rest is, is not that.
 * - **The realms themselves**, because a realm is a directory with a page of
 *   its own.
 * - **Any credential.** Every character carries its own username and password
 *   inline, on its own page — there is no shared or pre-character account for
 *   this screen to hold.
 */
export interface GlobalSettingsProps {
  /** Which half of the file to show — see the doc comment above. */
  scope: GlobalScope;
  draft: GlobalDraft;
  onChange(next: GlobalDraft): void;
  /** Save now rather than waiting out the debounce — Enter in a field. */
  onSubmit(): void;
  catalogue: Loop[] | null;
  picking: boolean;
  onOpenPicker(): void;
  onDonePicking(): void;
  onToggleLoop(loop: Loop): void;
  firstFieldRef: React.RefObject<HTMLInputElement>;
  /**
   * What the spell pickers offer here: the shipped realm's castable spells.
   * This form is the *starting point* a new character copies, so there is no
   * character whose own book could narrow the list — the character form
   * passes that character's book instead.
   */
  realmSpells: readonly SpellOption[];
  /** The console's palette, which the status line's preview is drawn against. */
  palette: TerminalPalette;
  /**
   * The way back and how the saving is going, drawn by the screen that owns
   * both. There is no Save button: this file exists, so every change to it is
   * written on its own — see `useAutoSave`.
   */
  actions: React.ReactNode;
  /** The rail's find field; while it has words every section of this half is drawn. */
  find: SettingsFind;
}

/** Which half of the file this form is showing. */
export type GlobalScope = 'client' | 'defaults';

/**
 * The sections each half offers, in order.
 *
 * The defaults half keeps MegaMUD's own tab names — Combat, Health, Spells,
 * Movement — because somebody configuring a MajorMUD client has been reading
 * those words for twenty years (docs/terminology.md §2.2). Realm and Character
 * are ours: MegaMUD ran behind a terminal somebody else had already dialled.
 */
const SECTIONS: Record<GlobalScope, readonly Section[]> = {
  client: ['appearance', 'keys', 'records', 'extensions'],
  defaults: [
    'realm',
    'combat',
    'health',
    'spells',
    'party',
    'movement',
    'gear',
    'train',
    'quests',
    'remotes',
    'talk',
    'alerts',
    'rewrites'
  ]
};

type Section =
  | 'appearance'
  | 'keys'
  | 'records'
  | 'extensions'
  | 'realm'
  | 'combat'
  | 'health'
  | 'spells'
  | 'party'
  | 'movement'
  | 'gear'
  | 'train'
  | 'quests'
  | 'remotes'
  | 'talk'
  | 'alerts'
  | 'rewrites';

/**
 * The fieldsets inside each section, as the rail's jump targets (todo 02).
 *
 * Its own table rather than the character screen's, because the two pages
 * genuinely differ: Global has no wrapper fieldset around the round spell, its
 * Combat fieldsets are not gated on the switch, and its three Alerts fieldsets
 * are in a different order. A shared table would have to be wrong for one of
 * them. See `SECTION_FIELDSETS` in `CharacterForm`.
 */
const SECTION_FIELDSETS: Record<Section, readonly NavFieldset[]> = {
  appearance: [{ id: 'appearance-vitals', label: t('settings.client.appearance.vitalsLegend') }],
  keys: [{ id: 'keys', label: t('settings.keys.legend') }],
  records: [],
  extensions: [{ id: 'extensions', label: t('settings.extensions.legend') }],
  realm: [
    { id: 'realm-portraits', label: t('settings.global.art.legend') },
    { id: 'realm-sharing', label: t('settings.global.peers.legend') },
    { id: 'realm-login', label: t('settings.realms.loginLegend') }
  ],
  combat: [
    { id: 'combat-monsters', label: t('settings.combat.monstersLegend') },
    { id: 'combat-odds', label: t('settings.combat.oddsLegend') },
    { id: 'combat-mob-rules', label: t('settings.combat.mobRuleLegend') }
  ],
  health: [
    { id: 'health-recover', label: t('settings.health.recoverLegend') },
    { id: 'health-potions', label: t('settings.health.potionRuleLegend') },
    { id: 'health-retreat', label: t('settings.health.retreatLegend') },
    { id: 'health-hangup', label: t('settings.health.hangUpLegend') },
    { id: 'health-pvp', label: t('settings.health.pvpLegend') }
  ],
  spells: [
    { id: 'spells-drain', label: t('settings.spells.drainLegend') },
    { id: 'spells-heal', label: t('settings.spells.healLegend') },
    { id: 'spells-cures', label: t('settings.spells.cureLegend') },
    { id: 'spells-blessings', label: t('settings.spells.blessingsLegend') }
  ],
  party: [
    { id: 'party-follow', label: t('settings.party.legend') },
    { id: 'party-healing', label: t('settings.party.healLegend') },
    { id: 'party-remotes', label: t('settings.party.remotesLegend') }
  ],
  movement: [
    { id: 'movement-doors', label: t('settings.movement.doorsLegend') },
    { id: 'movement-stealth', label: t('settings.movement.stealthLegend') },
    { id: 'movement-light', label: t('settings.movement.lightLegend') },
    { id: 'movement-afflictions', label: t('settings.movement.afflictionsLegend') },
    { id: 'movement-keep-out', label: t('settings.movement.keepOutLegend') },
    { id: 'movement-routing', label: t('settings.movement.routingLegend') },
    { id: 'movement-rooms', label: t('settings.rooms.legend') },
    { id: 'movement-carry', label: t('settings.movement.carryLegend') },
    { id: 'hunting', label: t('settings.hunting.legend') }
  ],
  train: [{ id: 'train', label: t('settings.train.legend') }],
  gear: [
    { id: 'gear', label: t('settings.gear.legend') },
    { id: 'gear-better', label: t('settings.gear.betterLegend') },
    { id: 'gear-offround', label: t('settings.gear.offRoundLegend') }
  ],
  quests: [{ id: 'quests', label: t('settings.quests.legend') }],
  remotes: [{ id: 'remotes', label: t('settings.remotes.legend') }],
  talk: [{ id: 'talk-aliases', label: t('settings.aliases.legend') }],
  alerts: [
    { id: 'alerts-rules', label: t('settings.alerts.ruleLegend') },
    { id: 'alerts-afk', label: t('settings.afk.legend') }
  ],
  rewrites: [
    { id: 'rewrites-statline', label: t('settings.statline.legend') },
    { id: 'rewrites-asks', label: t('settings.asks.legend') }
  ]
};

const CARDS_SIDE_LABEL: Record<CardsSide, string> = {
  left: t('settings.client.appearance.cardsLeft'),
  right: t('settings.client.appearance.cardsRight')
};

const SECTION_LABEL: Record<Section, string> = {
  appearance: t('settings.client.tabs.appearance'),
  keys: t('settings.client.tabs.keys'),
  records: t('settings.client.tabs.records'),
  extensions: t('settings.client.tabs.extensions'),
  realm: t('settings.global.tabs.realm'),
  combat: t('settings.tabs.combat'),
  health: t('settings.tabs.health'),
  spells: t('settings.tabs.spells'),
  party: t('settings.tabs.party'),
  movement: t('settings.tabs.movement'),
  gear: t('settings.tabs.gear'),
  train: t('settings.tabs.train'),
  quests: t('settings.tabs.quests'),
  remotes: t('settings.tabs.remotes'),
  talk: t('settings.tabs.talk'),
  alerts: t('settings.tabs.alerts'),
  rewrites: t('settings.tabs.rewrites')
};

import {
  barOf,
  fractionOf as fraction,
  joinNames,
  percentOf as percent,
  RETREAT_OPTIONS,
  shareOf,
  splitNames,
  wholeOf as whole
} from '../lib/form';

/**
 * Keys whose value is a block a spread-merge is sound for. Arrays are shut
 * out because `loops` is one, and object-spreading an array quietly turns it
 * into `{0: …}` — the constraint keeps that a compile error rather than a
 * cast's word.
 */
type BlockKey<T> = {
  [K in keyof T]: T[K] extends readonly unknown[] ? never : T[K] extends object ? K : never;
}[keyof T];

export default function GlobalSettings({
  scope,
  draft,
  onChange,
  onSubmit,
  catalogue,
  picking,
  onOpenPicker,
  onDonePicking,
  onToggleLoop,
  firstFieldRef,
  realmSpells,
  palette,
  actions,
  find
}: GlobalSettingsProps): React.JSX.Element {
  /*
   * The first section of whichever half is showing.
   *
   * Keyed on the scope so that switching from MudEngine to Global lands on
   * Realm rather than on nothing: a section belongs to the half it is in, and
   * a remembered one from the other half names a tab this list does not have.
   */
  const [section, setSection] = useState<Section>(() => SECTIONS[scope][0]!);
  const shown = SECTIONS[scope].includes(section) ? section : SECTIONS[scope][0]!;
  const shows = (id: Section): boolean =>
    find.searching ? SECTIONS[scope].includes(id) : shown === id;
  const sectionOf = (id: Section) => ({ id, label: SECTION_LABEL[id], searching: find.searching });
  // A key and an alias may call each other, so one that loops is found across the two (todo 134).
  const looping = useLoopingMacros(draft.keys, draft.automation.aliases);

  /**
   * One block at a time, merged onto the draft.
   *
   * Blocks rather than a flat field list because the draft mirrors the file's
   * own shape — which is what keeps this form and the YAML somebody may open
   * afterwards describing the same thing in the same words.
   */
  const patch = useCallback(
    <K extends BlockKey<GlobalDraft>>(key: K, value: Partial<GlobalDraft[K]>): void => {
      onChange({ ...draft, [key]: { ...draft[key], ...value } });
    },
    [draft, onChange]
  );

  const automation = useCallback(
    (value: Partial<GlobalDraft['automation']>): void => patch('automation', value),
    [patch]
  );
  // A change to the walk's or the combat block's own figures, back onto the draft (todo 118).
  const moveChoice = (change: Partial<MovementChoices>): void =>
    automation({ movement: { ...draft.automation.movement, ...change } });
  const combatChange = (change: Partial<GlobalDraft['automation']['combat']>): void =>
    automation({ combat: { ...draft.automation.combat, ...change } });
  const offRound = (value: Partial<GlobalDraft['automation']['gear']['offRound']>): void =>
    automation({
      gear: { ...draft.automation.gear, offRound: { ...draft.automation.gear.offRound, ...value } }
    });

  const themes = useMemo(() => THEME_IDS.map((id) => ({ id, label: THEMES[id].label })), []);
  /*
   * The bar under a percentage field, on the bands this very page sets.
   *
   * No `figure` beside it here and that is right rather than missing: Global is
   * edited with no character in the realm, so there is no maximum to state and
   * `0/0` would be the lie `figureOf` refuses. A bar needs no maximum — a
   * percentage is already the whole of it.
   *
   * The two fields that define the bands are deliberately left plain: a control
   * that sets where amber starts, drawn in amber by its own answer, is a mirror
   * rather than a reading.
   */
  const barOfHealth = (fraction: number): ReturnType<typeof barOf> =>
    barOf(percent(fraction), draft.ui.vitals.hp);
  const barOfMana = (fraction: number): ReturnType<typeof barOf> =>
    barOf(percent(fraction), draft.ui.vitals.mana);
  /*
   * Only the dark ones, because that is the whole of what this setting means.
   * A select that offered a light theme here would be offering to keep the
   * console dark and then hand it a light palette — `normalizeConsoleUi` coerces
   * that away, and a form must not offer what the file refuses.
   */
  const darkThemes = useMemo(
    () => themesOfAppearance('dark').map((id) => ({ id, label: THEMES[id].label })),
    []
  );
  /*
   * `theme` first because it is the default and the only entry that is not a
   * palette, then the seven in registration order, each labelled with the way
   * it reads. Built here rather than inline so the memoised form is not handed
   * a new array every keystroke.
   */
  const consolePalettes = useMemo(
    () => [
      {
        value: 'theme',
        label: t('settings.client.appearance.consolePaletteFollow')
      },
      ...TERMINAL_THEME_IDS.map((id) => ({
        value: id,
        // Two literal calls rather than one on a conditional key: the coverage
        // test reads only the literal after `t(`.
        label:
          TERMINAL_THEMES[id].appearance === 'dark'
            ? t('settings.client.appearance.consolePaletteDark', {
                paletteLabel: TERMINAL_THEMES[id].label
              })
            : t('settings.client.appearance.consolePaletteLight', {
                paletteLabel: TERMINAL_THEMES[id].label
              })
      }))
    ],
    []
  );

  return (
    /*
      The rail and the form are siblings, not nested: `.settings-body` is the
      grid, so the rail has to be one of its children to have a column of its
      own. The character page puts them side by side the same way.
    */
    <>
      <SettingsNav
        find={find}
        onSection={(id: string) => setSection(id as Section)}
        section={shown}
        sections={SECTIONS[scope].map((id) => ({
          id,
          label: SECTION_LABEL[id],
          fieldsets: SECTION_FIELDSETS[id]
        }))}
      />
      <form
        className="settings-form"
        data-section={shown}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {/*
          Said once, above the sections, rather than at the head of each of the
          seven. A page whose every section opens with the same paragraph is a
          page nobody reads the paragraphs on.
        */}
        {scope === 'defaults' && (
          <p className="settings-note">{t('settings.global.startingValuesNote')}</p>
        )}

        {shows('appearance') && (
          <SettingsSection {...sectionOf('appearance')}>
            <TextField
              hint={t('settings.client.appearance.consoleFontHint')}
              inputRef={firstFieldRef}
              label={t('settings.client.appearance.consoleFontLabel')}
              name="global-font"
              onChange={(value) => patch('terminal', { fontFamily: value })}
              placeholder={t('settings.client.appearance.consoleFontPlaceholder')}
              spellCheck={false}
              value={draft.terminal.fontFamily}
              wide
            />

            <div className="settings-inline">
              <NumberField
                label={t('settings.client.appearance.fontSizeLabel')}
                name="global-font-size"
                onChange={(value) =>
                  patch('terminal', { fontSize: Number.parseInt(value, 10) || 0 })
                }
                value={draft.terminal.fontSize || ''}
              />
              <SelectField
                label={t('settings.profile.themeLabel')}
                name="global-theme"
                onChange={(value) => patch('ui', { theme: value as GlobalDraft['ui']['theme'] })}
                options={[
                  { value: 'system', label: t('settings.profile.themeSystem') },
                  ...themes.map((theme) => ({ value: theme.id, label: theme.label }))
                ]}
                value={draft.ui.theme}
              />
              <SelectField
                label={t('settings.client.appearance.densityLabel')}
                name="global-density"
                onChange={(value) =>
                  patch('ui', { density: value as GlobalDraft['ui']['density'] })
                }
                options={[
                  { value: 'auto', label: t('settings.client.appearance.densityAuto') },
                  {
                    value: 'comfortable',
                    label: t('settings.client.appearance.densityComfortable')
                  },
                  { value: 'compact', label: t('settings.client.appearance.densityCompact') }
                ]}
                value={draft.ui.density}
              />
              <SelectField
                label={t('settings.client.appearance.tabPlacementLabel')}
                name="global-tabs"
                onChange={(value) => patch('ui', { tabs: value as GlobalDraft['ui']['tabs'] })}
                options={[
                  { value: 'left', label: t('settings.client.appearance.tabsLeft') },
                  { value: 'right', label: t('settings.client.appearance.tabsRight') },
                  { value: 'top', label: t('settings.client.appearance.tabsTop') }
                ]}
                value={draft.ui.tabs}
              />
              <CheckField
                checked={draft.ui.tabsAutoHide}
                hint={t('settings.client.appearance.tabsAutoHideHint')}
                label={t('settings.client.appearance.tabsAutoHide')}
                name="global-tabs-auto-hide"
                onChange={(value) => patch('ui', { tabsAutoHide: value })}
              />
              <SelectField
                hint={t('settings.client.appearance.cardsSideHint')}
                label={t('settings.client.appearance.cardsSideLabel')}
                name="global-cards-side"
                onChange={(value) => {
                  const cards = CARDS_SIDES.find((side) => side === value);
                  if (cards) patch('ui', { cards });
                }}
                options={CARDS_SIDES.map((side) => ({
                  value: side,
                  label: CARDS_SIDE_LABEL[side]
                }))}
                value={draft.ui.cards}
              />
              <SelectField
                hint={t('settings.client.appearance.routeViewHint')}
                label={t('settings.client.appearance.routeViewLabel')}
                name="global-route-view"
                onChange={(value) => {
                  const routeView = ROUTE_VIEWS.find((view) => view === value);
                  if (routeView) patch('ui', { routeView });
                }}
                options={ROUTE_VIEWS.map((view) => ({
                  value: view,
                  label: ROUTE_VIEW_LABEL[view]
                }))}
                value={draft.ui.routeView}
              />
              <SelectField
                hint={t('settings.client.appearance.gameDockHint')}
                label={t('settings.client.appearance.gameDockLabel')}
                name="global-game-dock"
                onChange={(value) => isGameDock(value) && patch('gameView', { dock: value })}
                options={GAME_DOCKS.map((dock) => ({ value: dock, label: dockLabel(dock) }))}
                value={draft.gameView.dock}
              />
              <NumberField
                hint={t('settings.client.appearance.gameOpacityHint', {
                  floor: Math.round(GAME_VIEW_OPACITY_FLOOR * 100)
                })}
                label={t('settings.client.appearance.gameOpacityLabel')}
                name="global-game-opacity"
                onChange={(value) => {
                  const share = shareOf(value);
                  if (share !== undefined)
                    patch('gameView', { opacity: Math.max(GAME_VIEW_OPACITY_FLOOR, share) });
                }}
                value={percent(draft.gameView.opacity)}
              />
              <NumberField
                hint={t('settings.client.appearance.roomArtOpacityHint')}
                label={t('settings.client.appearance.roomArtOpacityLabel')}
                name="global-room-art-opacity"
                onChange={(value) => {
                  const share = shareOf(value);
                  if (share !== undefined) patch('gameView', { roomArtOpacity: share });
                }}
                value={percent(draft.gameView.roomArtOpacity)}
              />
              <SelectField
                hint={t('settings.client.appearance.combatZoomHint')}
                label={t('settings.client.appearance.combatZoomLabel')}
                name="global-game-combat-zoom"
                onChange={(value) => patch('gameView', { combatZoom: asCombatZoom(Number(value)) })}
                options={COMBAT_ZOOMS.map((zoom) => ({
                  value: String(zoom),
                  label:
                    zoom === 0
                      ? t('settings.client.appearance.combatZoomOff')
                      : t('settings.client.appearance.combatZoomBigger', {
                          percent: Math.round(zoom * 100)
                        })
                }))}
                value={String(draft.gameView.combatZoom)}
              />
            </div>

            <CheckField
              checked={draft.gameView.tutorial}
              label={t('settings.client.appearance.gameTutorial')}
              name="global-game-tutorial"
              onChange={(value) => patch('gameView', { tutorial: value })}
            />

            <CheckField
              checked={draft.ui.showHud}
              label={t('settings.client.appearance.showHud')}
              name="global-hud"
              onChange={(value) => patch('ui', { showHud: value })}
            />
            <CheckField
              checked={draft.ui.showLogo}
              label={t('settings.client.appearance.showLogo')}
              name="global-show-logo"
              onChange={(value) => patch('ui', { showLogo: value })}
            />
            <CheckField
              checked={draft.ui.partyRecap}
              label={t('settings.client.appearance.partyRecap')}
              name="global-party-recap"
              onChange={(value) => patch('ui', { partyRecap: value })}
            />

            {/*
            The console's own colours, above the pair below because it outranks
            them: naming a palette settles what the console looks like, and the
            two keys under it only answer the case where nothing was named. The
            offer is grouped by which way round each palette reads, since a
            light palette on a dark theme is a decision, not an accident.
          */}
            <SelectField
              hint={t('settings.client.appearance.consolePaletteHint')}
              label={t('settings.client.appearance.consolePaletteLabel')}
              name="global-console-palette"
              onChange={(value) =>
                patch('ui', { consolePalette: value as GlobalDraft['ui']['consolePalette'] })
              }
              options={consolePalettes}
              value={draft.ui.consolePalette}
            />

            {/*
            The switch and the choice it discloses, on one row — the pattern
            Auto-Retreat and Anti-Idle already use. Both are drawn under every
            theme, not only a light one: a setting that vanished when you
            switched to a dark theme would be one nobody could find again.

            The hint says outright when the palette above outranks them, rather
            than the pair quietly ceasing to do anything: a control that stops
            working without saying so is the worse of the two failures.
          */}
            <div className="settings-inline">
              <CheckField
                checked={draft.ui.consoleKeepDark}
                hint={
                  draft.ui.consolePalette === 'theme'
                    ? t('settings.client.appearance.consoleKeepDarkHint')
                    : t('settings.client.appearance.consoleKeepDarkOutranked')
                }
                label={t('settings.client.appearance.consoleKeepDarkLabel')}
                name="global-console-keep-dark"
                onChange={(value) => patch('ui', { consoleKeepDark: value })}
              />
              {draft.ui.consoleKeepDark && (
                <SelectField
                  label={t('settings.client.appearance.consoleDarkThemeLabel')}
                  name="global-console-dark-theme"
                  onChange={(value) =>
                    patch('ui', {
                      consoleDarkTheme: value as GlobalDraft['ui']['consoleDarkTheme']
                    })
                  }
                  options={darkThemes.map((theme) => ({ value: theme.id, label: theme.label }))}
                  value={draft.ui.consoleDarkTheme}
                />
              )}
            </div>

            <Advanced label={t('settings.client.appearance.advancedConsole')}>
              <div className="settings-inline">
                <NumberField
                  label={t('settings.client.appearance.scrollbackLabel')}
                  name="global-scrollback"
                  onChange={(value) =>
                    patch('terminal', { scrollback: Number.parseInt(value, 10) || 0 })
                  }
                  value={draft.terminal.scrollback || ''}
                />
                <SelectField
                  label={t('settings.client.appearance.cursorStyleLabel')}
                  name="global-cursor"
                  onChange={(value) =>
                    patch('terminal', {
                      cursorStyle: value as GlobalDraft['terminal']['cursorStyle']
                    })
                  }
                  options={[
                    { value: 'block', label: t('settings.client.appearance.cursorBlock') },
                    { value: 'underline', label: t('settings.client.appearance.cursorUnderline') },
                    { value: 'bar', label: t('settings.client.appearance.cursorBar') }
                  ]}
                  value={draft.terminal.cursorStyle}
                />
                <CheckField
                  checked={draft.terminal.cursorBlink}
                  label={t('settings.client.appearance.cursorBlink')}
                  name="global-cursor-blink"
                  onChange={(value) => patch('terminal', { cursorBlink: value })}
                />
                <CheckField
                  checked={draft.terminal.timestamps}
                  hint={t('settings.client.appearance.timestampsHint')}
                  label={t('settings.client.appearance.timestampsLabel')}
                  name="global-timestamps"
                  onChange={(value) => patch('terminal', { timestamps: value })}
                />
                <CheckField
                  checked={draft.terminal.localEcho}
                  hint={t('settings.client.appearance.localEchoHint')}
                  label={t('settings.client.appearance.localEchoLabel')}
                  name="global-local-echo"
                  onChange={(value) => patch('terminal', { localEcho: value })}
                />
              </div>
              <TextField
                hint={t('settings.client.appearance.uiFontHint')}
                label={t('settings.client.appearance.uiFontLabel')}
                name="global-ui-font"
                onChange={(value) => patch('ui', { fontFamily: value })}
                placeholder={t('settings.client.appearance.uiFontPlaceholder')}
                spellCheck={false}
                value={draft.ui.fontFamily}
                wide
              />

              <fieldset className="settings-menus" data-fieldset="appearance-vitals">
                <legend>{t('settings.client.appearance.vitalsLegend')}</legend>
                <p className="settings-note">{t('settings.client.appearance.vitalsNote')}</p>
                {(['hp', 'mana'] as const).map((vital) => (
                  <div className="settings-inline" key={vital}>
                    <NumberField
                      label={t('settings.client.appearance.vitalCautionPercent', {
                        vitalName:
                          vital === 'hp'
                            ? t('settings.client.appearance.vitalHealth')
                            : t('settings.client.appearance.vitalMana')
                      })}
                      name={`global-${vital}-caution`}
                      onChange={(value) =>
                        patch('ui', {
                          vitals: {
                            ...draft.ui.vitals,
                            [vital]: { ...draft.ui.vitals[vital], caution: fraction(value) }
                          }
                        })
                      }
                      value={percent(draft.ui.vitals[vital].caution)}
                    />
                    <NumberField
                      label={t('settings.client.appearance.vitalCriticalPercent')}
                      name={`global-${vital}-critical`}
                      onChange={(value) =>
                        patch('ui', {
                          vitals: {
                            ...draft.ui.vitals,
                            [vital]: { ...draft.ui.vitals[vital], critical: fraction(value) }
                          }
                        })
                      }
                      value={percent(draft.ui.vitals[vital].critical)}
                    />
                  </div>
                ))}
              </fieldset>
            </Advanced>
          </SettingsSection>
        )}

        {shows('realm') && (
          <SettingsSection {...sectionOf('realm')}>
            <p className="settings-note">{t('settings.global.realm.noteBeforeCharacter')}</p>

            <div className="settings-inline">
              <TextField
                label={t('settings.profile.hostLabel')}
                name="global-host"
                onChange={(value) => patch('connection', { host: value })}
                placeholder={t('settings.global.realm.hostPlaceholder')}
                spellCheck={false}
                value={draft.connection.host}
              />
              <NumberField
                label={t('settings.profile.portLabel')}
                name="global-port"
                onChange={(value) => patch('connection', { port: Number.parseInt(value, 10) || 0 })}
                value={draft.connection.port || ''}
              />
            </div>

            <ArtFields onChange={(art) => patch('art', art)} value={draft.art} />
            <PeerFields onChange={(peers) => patch('peers', peers)} value={draft.peers} />

            <Advanced label={t('settings.advancedWire')}>
              <SelectField
                hint={t('settings.profile.encodingHint')}
                label={t('settings.profile.encodingLabel')}
                name="global-encoding"
                onChange={(value) => patch('connection', { encoding: value as StreamEncoding })}
                options={ENCODINGS.map((encoding) => ({ value: encoding, label: encoding }))}
                value={draft.connection.encoding}
              />
              <fieldset className="settings-menus" data-fieldset="realm-login">
                <legend>{t('settings.realms.loginLegend')}</legend>
                <p className="settings-note">{t('settings.global.realm.loginMenusNote')}</p>
                {draft.connection.login.steps.length > 0 && (
                  <ul className="settings-steps">
                    {draft.connection.login.steps.map((step, index) => (
                      <li key={index}>
                        <input
                          aria-label={t('settings.login.stepWhenAria', { stepNumber: index + 1 })}
                          onChange={(event) =>
                            patch('connection', {
                              login: {
                                ...draft.connection.login,
                                steps: draft.connection.login.steps.map((entry, at) =>
                                  at === index ? { ...entry, when: event.target.value } : entry
                                )
                              }
                            })
                          }
                          placeholder={t('settings.realms.stepWhenPlaceholder')}
                          value={step.when}
                        />
                        <span aria-hidden="true" className="arrow">
                          →
                        </span>
                        <input
                          aria-label={t('settings.login.stepSendAria', { stepNumber: index + 1 })}
                          className="answer"
                          onChange={(event) =>
                            patch('connection', {
                              login: {
                                ...draft.connection.login,
                                steps: draft.connection.login.steps.map((entry, at) =>
                                  at === index ? { ...entry, send: event.target.value } : entry
                                )
                              }
                            })
                          }
                          placeholder={t('settings.global.realm.loginMenuSendPlaceholder')}
                          value={step.send}
                        />
                        <input
                          aria-label={t('settings.login.stepRepeatAria', { stepNumber: index + 1 })}
                          checked={step.repeat ?? false}
                          className="repeat"
                          onChange={(event) =>
                            patch('connection', {
                              login: {
                                ...draft.connection.login,
                                steps: draft.connection.login.steps.map((entry, at) =>
                                  at === index ? { ...entry, repeat: event.target.checked } : entry
                                )
                              }
                            })
                          }
                          title={t('settings.login.stepRepeatTitle')}
                          type="checkbox"
                        />
                        <button
                          aria-label={t('settings.login.removeStepAria', { stepNumber: index + 1 })}
                          className="quiet"
                          onClick={() =>
                            patch('connection', {
                              login: {
                                ...draft.connection.login,
                                steps: draft.connection.login.steps.filter((_, at) => at !== index)
                              }
                            })
                          }
                          title={t('settings.login.removeStepTitle')}
                          type="button"
                        >
                          <Icon name="close" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <AddButton
                  label={t('settings.login.addStep')}
                  onClick={() =>
                    patch('connection', {
                      login: {
                        ...draft.connection.login,
                        steps: [...draft.connection.login.steps, { when: '', send: '' }]
                      }
                    })
                  }
                />
              </fieldset>
            </Advanced>
          </SettingsSection>
        )}

        {shows('combat') && (
          <SettingsSection {...sectionOf('combat')}>
            <CheckField
              checked={draft.automation.enabled}
              hint={t('settings.combat.masterSwitchHint')}
              label={t('settings.combat.masterSwitch')}
              name="global-automation"
              onChange={(value) => automation({ enabled: value })}
            />

            <p className="settings-warn">{t('settings.combat.openingFightsWarning')}</p>

            <CheckField
              checked={draft.automation.combat.retaliate}
              hint={t('settings.combat.hitBackHint')}
              label={t('settings.combat.hitBack')}
              name="global-retaliate"
              setting="automation.combat.retaliate"
              onChange={(value) =>
                automation({ combat: { ...draft.automation.combat, retaliate: value } })
              }
            />
            <CheckField
              checked={draft.automation.combat.politeAttacks}
              hint={t('settings.combat.politeAttacksHint')}
              label={t('settings.combat.politeAttacks')}
              name="global-polite-attacks"
              setting="automation.combat.politeAttacks"
              onChange={(value) =>
                automation({ combat: { ...draft.automation.combat, politeAttacks: value } })
              }
            />

            <div className="settings-inline">
              <FightWordFields
                attack={draft.automation.combat.attack}
                chosen={null}
                onAttack={(value) =>
                  automation({ combat: { ...draft.automation.combat, attack: value } })
                }
                onOpener={(value) =>
                  automation({ combat: { ...draft.automation.combat, opener: value } })
                }
                opener={draft.automation.combat.opener}
                prefix="global-"
              />
              {/*
              The same four words the character form shows, rather than the
              policy names out of the schema. `hostile` and `likely` are the
              config's vocabulary and mean nothing to somebody reading a
              form -- and two screens naming one setting two ways is how a
              player comes to believe they are two settings.
            */}
              <SelectField
                hint={t('settings.combat.engageHint')}
                label={t('settings.combat.engageLabel')}
                name="global-engage"
                setting="automation.combat.engage"
                onChange={(value) =>
                  automation({
                    combat: { ...draft.automation.combat, engage: value as EngagePolicy }
                  })
                }
                options={[
                  { value: 'none', label: t('settings.combat.engageNone') },
                  { value: 'hostile', label: t('settings.combat.engageHostile') },
                  { value: 'likely', label: t('settings.combat.engageLikely') },
                  { value: 'all', label: t('settings.combat.engageAll') }
                ]}
                value={draft.automation.combat.engage}
              />
            </div>
            <CheckField
              checked={draft.automation.combat.hideForOpener}
              hint={t('settings.combat.hideForOpenerHint')}
              label={t('settings.combat.hideForOpener')}
              name="global-hide-for-opener"
              setting="automation.combat.hideForOpener"
              onChange={(value) =>
                automation({ combat: { ...draft.automation.combat, hideForOpener: value } })
              }
            />

            <div className="settings-inline">
              <NumberField
                hint={t('settings.combat.maxMobsHint')}
                label={t('settings.combat.maxMobsLabel')}
                name="global-max-mobs"
                setting="automation.combat.maxMobs"
                onChange={(value) =>
                  automation({
                    combat: {
                      ...draft.automation.combat,
                      maxMobs: Number.parseInt(value, 10) || 0
                    }
                  })
                }
                value={String(draft.automation.combat.maxMobs)}
              />
              <NumberField
                hint={t('settings.combat.minMobsHint')}
                label={t('settings.combat.minMobsLabel')}
                name="global-min-mobs"
                setting="automation.combat.minMobs"
                onChange={(value) =>
                  automation({
                    combat: {
                      ...draft.automation.combat,
                      minMobs: Math.max(0, Number.parseInt(value, 10) || 0)
                    }
                  })
                }
                value={String(draft.automation.combat.minMobs)}
              />
            </div>

            <MonsterFields
              namePrefix="global-"
              caps={draft.automation.combat}
              choices={draft.automation.combat}
              onCaps={combatChange}
              onChoices={combatChange}
            />
            <FightOddsFields
              namePrefix="global-"
              choices={draft.automation.combat}
              onChoices={combatChange}
            />
            <fieldset className="settings-menus" data-fieldset="combat-mob-rules">
              <legend>{t('settings.combat.mobRuleLegend')}</legend>
              <p className="settings-note">{t('settings.combat.mobRuleNote')}</p>
              {/* No suggestions here, and deliberately: this page belongs to no
                character and therefore to no realm, and the monsters one realm
                names mean nothing on another. The field is typable, which is
                what it is for a character on a realm the client holds no data
                for either. */}
              <MobRuleList
                setting="automation.combat.mobRules"
                known={[]}
                namePrefix="global-mob-rule"
                inherits={{ scope: 'global', realm: '' }}
                spells={realmSpells}
                onChange={(rows) =>
                  automation({ combat: { ...draft.automation.combat, mobRules: rows } })
                }
                rows={draft.automation.combat.mobRules}
              />
            </fieldset>
            <Advanced label={t('settings.global.combat.advancedPacing')}>
              <div className="settings-inline">
                <NumberField
                  hint={t('settings.combat.refreshHint')}
                  label={t('settings.combat.refreshLabel')}
                  name="global-refresh"
                  setting="automation.combat.refreshRounds"
                  onChange={(value) =>
                    automation({
                      combat: {
                        ...draft.automation.combat,
                        refreshRounds: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.combat.refreshRounds}
                />
              </div>
              <p className="settings-note">{t('settings.global.combat.pacingNote')}</p>
              <div className="settings-inline">
                <NumberField
                  label={t('settings.global.combat.pacingWindowLabel')}
                  name="global-pacing-window"
                  setting="automation.pacing.window"
                  onChange={(value) =>
                    automation({
                      pacing: {
                        ...draft.automation.pacing,
                        window: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.pacing.window}
                />
                <NumberField
                  label={t('settings.global.combat.pacingMinGapLabel')}
                  name="global-pacing-gap"
                  unit="milliseconds"
                  setting="automation.pacing.minGapMs"
                  onChange={(value) =>
                    automation({
                      pacing: {
                        ...draft.automation.pacing,
                        minGapMs: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.pacing.minGapMs}
                />
                <NumberField
                  label={t('settings.global.combat.pacingTimeoutLabel')}
                  name="global-pacing-timeout"
                  unit="milliseconds"
                  setting="automation.pacing.ackTimeoutMs"
                  onChange={(value) =>
                    automation({
                      pacing: {
                        ...draft.automation.pacing,
                        ackTimeoutMs: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.pacing.ackTimeoutMs}
                />
              </div>
            </Advanced>

            <p className="settings-note">{t('settings.combat.rulesPointerNote')}</p>
          </SettingsSection>
        )}

        {shows('health') && (
          <SettingsSection {...sectionOf('health')}>
            <fieldset className="settings-menus" data-fieldset="health-recover">
              <legend>{t('settings.health.recoverLegend')}</legend>
              <p className="settings-note">{t('settings.health.restingNote')}</p>
              <RestFields
                bands={draft.ui.vitals}
                checks={draft.automation.health}
                namePrefix="global-"
                onChange={(field, value) =>
                  automation({
                    health: {
                      ...draft.automation.health,
                      [field]:
                        field === 'restSpell'
                          ? value
                          : field === 'restNextDoorMinutes'
                            ? whole(value)
                            : fraction(value)
                    }
                  })
                }
                onCheck={(field, value) =>
                  automation({ health: { ...draft.automation.health, [field]: value } })
                }
                spells={realmSpells}
                values={{
                  restBelow: percent(draft.automation.health.restBelow),
                  restTo: percent(draft.automation.health.restTo),
                  restBeforeTraps: percent(draft.automation.health.restBeforeTraps),
                  restBelowMana: percent(draft.automation.health.restBelowMana),
                  restToMana: percent(draft.automation.health.restToMana),
                  restSpell: draft.automation.health.restSpell,
                  restNextDoorMinutes: draft.automation.health.restNextDoorMinutes
                }}
              />
            </fieldset>

            {/*
            The player's own *use this when that* list, on this page too
            (todo 00). It was the character page's alone, which made it the one
            overlay-able list a new character could never be given a starting
            point for — the two named slots that used to stand here are gone,
            and this says everything they said.

            No `serving` suggestions: the realm's item list is a session's
            answer about a character's realm, and this page is every realm.
          */}
            <fieldset className="settings-menus" data-fieldset="health-potions">
              <legend>{t('settings.health.potionRuleLegend')}</legend>
              <p className="settings-note">{t('settings.health.potionRuleNote')}</p>
              <PotionList
                setting="automation.health.potions"
                namePrefix="global-potion"
                onChange={(potions) =>
                  automation({ health: { ...draft.automation.health, potions } })
                }
                potions={draft.automation.health.potions}
                serving={{}}
              />
              {/* The realm's own half of the same list. No rows drawn beside
                  it here: which wards exist is a property of a realm, and this
                  page is every realm. */}
              <CheckField
                checked={draft.automation.health.useWards}
                hint={t('settings.health.useWardsHint')}
                label={t('settings.health.useWards')}
                name="global-use-wards"
                setting="automation.health.useWards"
                onChange={(value) =>
                  automation({ health: { ...draft.automation.health, useWards: value } })
                }
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="health-retreat">
              <legend>{t('settings.health.retreatLegend')}</legend>
              <p className="settings-note">{t('settings.health.retreatHint')}</p>
              {/* The switch and the two figures it runs on are one row, the same
                shape a character's own Health tab draws them in. */}
              <div className="settings-inline">
                <CheckField
                  checked={draft.automation.retreat.enabled}
                  label={t('settings.health.retreatLabel')}
                  name="global-retreat"
                  setting="automation.safety.retreat.enabled"
                  onChange={(value) =>
                    automation({ retreat: { ...draft.automation.retreat, enabled: value } })
                  }
                />
                <NumberField
                  label={t('settings.health.belowHealthLabel')}
                  name="global-retreat-health"
                  setting="automation.safety.retreat.belowHealth"
                  onChange={(value) =>
                    automation({
                      retreat: { ...draft.automation.retreat, belowHealth: fraction(value) }
                    })
                  }
                  bar={barOfHealth(draft.automation.retreat.belowHealth)}
                  value={percent(draft.automation.retreat.belowHealth)}
                />
                <NumberField
                  hint={t('settings.health.belowManaHint')}
                  label={t('settings.health.belowManaLabel')}
                  name="global-retreat-mana"
                  setting="automation.safety.retreat.belowMana"
                  onChange={(value) =>
                    automation({
                      retreat: { ...draft.automation.retreat, belowMana: fraction(value) }
                    })
                  }
                  bar={barOfMana(draft.automation.retreat.belowMana)}
                  value={percent(draft.automation.retreat.belowMana)}
                />
                <NumberField
                  hint={t('settings.health.outnumberedHint')}
                  label={t('settings.health.outnumberedLabel')}
                  name="global-outnumbered"
                  setting="automation.safety.retreat.whenOutnumbered"
                  onChange={(value) =>
                    automation({
                      retreat: {
                        ...draft.automation.retreat,
                        whenOutnumbered: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.retreat.whenOutnumbered}
                />
              </div>
              <SelectField
                hint={t('settings.health.retreatStrategyHint')}
                label={t('settings.health.retreatStrategyLabel')}
                name="global-retreat-strategy"
                setting="automation.safety.retreat.strategy"
                onChange={(value) =>
                  automation({
                    retreat: {
                      ...draft.automation.retreat,
                      strategy: RETREAT_STRATEGIES.includes(value as RetreatStrategy)
                        ? (value as RetreatStrategy)
                        : 'step-back'
                    }
                  })
                }
                options={RETREAT_OPTIONS()}
                value={draft.automation.retreat.strategy}
              />
              {draft.automation.retreat.strategy === 'safe-haven' && (
                <TextField
                  hint={t('settings.health.safeHavenHint')}
                  label={t('settings.health.safeHavenLabel')}
                  name="global-retreat-haven"
                  setting="automation.safety.retreat.safeHavenRoom"
                  onChange={(value) =>
                    automation({ retreat: { ...draft.automation.retreat, safeHavenRoom: value } })
                  }
                  placeholder={t('settings.health.safeHavenPlaceholder')}
                  spellCheck={false}
                  value={draft.automation.retreat.safeHavenRoom}
                  wide
                />
              )}
              {/* The command is the realm's own, so Global states none (todo 813). */}
              <FleeGotoFields
                bar={(typed) => barOfHealth(fraction(typed))}
                form={{
                  fleeGoto: draft.automation.fleeGoto.enabled,
                  fleeGotoBelow: String(percent(draft.automation.fleeGoto.belowHealth)),
                  fleeGotoCommand: draft.automation.fleeGoto.command,
                  fleeGotoResume: draft.automation.fleeGoto.resume
                }}
                namePrefix="global-"
                patch={(change) =>
                  automation({
                    fleeGoto: {
                      ...draft.automation.fleeGoto,
                      ...(change.fleeGoto === undefined ? {} : { enabled: change.fleeGoto }),
                      ...(change.fleeGotoResume === undefined
                        ? {}
                        : { resume: change.fleeGotoResume }),
                      ...(change.fleeGotoBelow === undefined
                        ? {}
                        : { belowHealth: fraction(change.fleeGotoBelow) })
                    }
                  })
                }
                withoutCommand
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="health-hangup">
              <legend>{t('settings.health.hangUpLegend')}</legend>
              <p className="settings-warn">{t('settings.health.hangUpWarning')}</p>
              <div className="settings-inline">
                <CheckField
                  checked={draft.automation.hangUp.enabled}
                  label={t('settings.health.hangUpLabel')}
                  name="global-hangup"
                  setting="automation.safety.hangUp.enabled"
                  onChange={(value) =>
                    automation({ hangUp: { ...draft.automation.hangUp, enabled: value } })
                  }
                />
                <NumberField
                  label={t('settings.health.belowHealthLabel')}
                  name="global-hangup-health"
                  setting="automation.safety.hangUp.belowHealth"
                  onChange={(value) =>
                    automation({
                      hangUp: { ...draft.automation.hangUp, belowHealth: fraction(value) }
                    })
                  }
                  bar={barOfHealth(draft.automation.hangUp.belowHealth)}
                  value={percent(draft.automation.hangUp.belowHealth)}
                />
                <NumberField
                  hint={t('settings.health.hangUpAfterRunHint')}
                  label={t('settings.health.hangUpAfterRunLabel')}
                  name="global-hangup-after-run"
                  setting="automation.safety.hangUp.afterRunSeconds"
                  onChange={(value) =>
                    automation({
                      hangUp: { ...draft.automation.hangUp, afterRunSeconds: whole(value) }
                    })
                  }
                  value={String(draft.automation.hangUp.afterRunSeconds)}
                />
              </div>
              <CheckField
                checked={draft.automation.hangUp.penalties}
                hint={t('settings.health.hangPenaltiesHint')}
                label={t('settings.health.hangPenaltiesLabel')}
                name="global-hang-penalties"
                setting="automation.safety.hangUp.penalties"
                onChange={(value) =>
                  automation({ hangUp: { ...draft.automation.hangUp, penalties: value } })
                }
              />
              <CheckField
                checked={draft.automation.hangUp.onPlayerInRoom}
                label={t('settings.health.hangUpOnPlayer')}
                name="global-hangup-player"
                setting="automation.safety.hangUp.onPlayerInRoom"
                onChange={(value) =>
                  automation({ hangUp: { ...draft.automation.hangUp, onPlayerInRoom: value } })
                }
              />
              <NakedHangUpFields
                margin={String(percent(draft.automation.hangUp.nakedMargin))}
                namePrefix="global-"
                onMargin={(value) =>
                  automation({
                    hangUp: { ...draft.automation.hangUp, nakedMargin: fraction(value) }
                  })
                }
                onWhenNaked={(whenNaked) =>
                  automation({ hangUp: { ...draft.automation.hangUp, whenNaked } })
                }
                whenNaked={draft.automation.hangUp.whenNaked}
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="health-pvp">
              <legend>{t('settings.health.pvpLegend')}</legend>
              <CheckField
                checked={draft.automation.pvp.notifyGang}
                hint={t('settings.health.pvpNotifyHint')}
                label={t('settings.health.pvpNotifyLabel')}
                name="global-pvp-notify"
                setting="automation.safety.pvp.notifyGang"
                onChange={(value) =>
                  automation({ pvp: { ...draft.automation.pvp, notifyGang: value } })
                }
              />
              <SelectField
                hint={t('settings.health.pvpActionHint')}
                label={t('settings.health.pvpActionLabel')}
                name="global-pvp-action"
                setting="automation.safety.pvp.action"
                onChange={(value) =>
                  automation({
                    pvp: {
                      ...draft.automation.pvp,
                      action: PVP_ACTIONS.find((action) => action === value) ?? 'none'
                    }
                  })
                }
                options={PVP_ACTIONS.map((action) => ({ value: action, label: action }))}
                value={draft.automation.pvp.action}
              />
            </fieldset>
          </SettingsSection>
        )}

        {shows('spells') && (
          <SettingsSection {...sectionOf('spells')}>
            <p className="settings-note">{t('settings.spells.rulesPointerNote')}</p>
            <AttackFields
              bands={draft.ui.vitals.mana}
              namePrefix="global-"
              onChange={(field, value) =>
                automation({
                  spells: {
                    ...draft.automation.spells,
                    [field]:
                      ATTACK_KIND[field] === 'text'
                        ? value
                        : ATTACK_KIND[field] === 'count'
                          ? Math.max(field === 'areaMinMobs' ? 1 : 0, whole(value))
                          : fraction(value)
                  }
                })
              }
              onToggle={(field, value) =>
                automation({ spells: { ...draft.automation.spells, [field]: value } })
              }
              spells={realmSpells}
              values={{
                ...draft.automation.spells,
                minMana: percent(draft.automation.spells.minMana),
                attackMinMana: percent(draft.automation.spells.attackMinMana),
                fallbackMinMana: percent(draft.automation.spells.fallbackMinMana),
                thirdMinMana: percent(draft.automation.spells.thirdMinMana),
                areaMinMana: percent(draft.automation.spells.areaMinMana),
                killConfidence: percent(draft.automation.spells.killConfidence)
              }}
            />
            <fieldset className="settings-menus" data-fieldset="spells-drain">
              <legend>{t('settings.spells.drainLegend')}</legend>
              <DrainFields
                bands={draft.ui.vitals.hp}
                namePrefix="global-"
                onChange={(field, value) =>
                  automation({
                    spells: {
                      ...draft.automation.spells,
                      [field]: isDrainText(field) ? value : fraction(value)
                    }
                  })
                }
                spells={realmSpells}
                values={{
                  ...draft.automation.spells,
                  drainBelow: percent(draft.automation.spells.drainBelow),
                  drainTo: percent(draft.automation.spells.drainTo)
                }}
              />
            </fieldset>
            <fieldset className="settings-menus" data-fieldset="spells-heal">
              <legend>{t('settings.spells.healLegend')}</legend>
              <HealFields
                bands={draft.ui.vitals}
                namePrefix="global-"
                onChange={(field, value) =>
                  automation({
                    spells: {
                      ...draft.automation.spells,
                      [field]:
                        field === 'heal' || field === 'healPartyWith'
                          ? value
                          : field === 'healUrgency'
                            ? whole(value)
                            : fraction(value)
                    }
                  })
                }
                onToggle={(field, value) =>
                  automation({ spells: { ...draft.automation.spells, [field]: value } })
                }
                spells={realmSpells}
                values={{
                  ...draft.automation.spells,
                  healBelow: percent(draft.automation.spells.healBelow),
                  healBelowInCombat: percent(draft.automation.spells.healBelowInCombat),
                  healTo: percent(draft.automation.spells.healTo),
                  healMinMana: percent(draft.automation.spells.healMinMana)
                }}
              />
              <CheckField
                checked={draft.automation.spells.invokeItems}
                hint={t('settings.spells.invokeItemsHint')}
                label={t('settings.spells.invokeItemsLabel')}
                name="global-invoke-items"
                setting="automation.spells.invokeItems"
                onChange={(value) =>
                  automation({ spells: { ...draft.automation.spells, invokeItems: value } })
                }
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="spells-cures">
              <legend>{t('settings.spells.cureLegend')}</legend>
              <p className="settings-note">{t('settings.spells.cureNote')}</p>
              <CureFields
                cures={draft.automation.spells.cures}
                // No character here to read a book from, so nothing to gate on.
                gates={null}
                namePrefix="global"
                onChange={(cures) => automation({ spells: { ...draft.automation.spells, cures } })}
                spells={realmSpells}
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="spells-blessings">
              <legend>{t('settings.spells.blessingsLegend')}</legend>
              <p className="settings-note">{t('settings.spells.blessingsNote')}</p>
              <BlessingFields
                namePrefix="global-"
                onBlessings={(blessings) =>
                  automation({ spells: { ...draft.automation.spells, blessings } })
                }
                onChange={(field, value) =>
                  automation({
                    spells: {
                      ...draft.automation.spells,
                      [field]: field === 'blessMinGain' ? fraction(value) : whole(value)
                    }
                  })
                }
                onToggle={(field, value) =>
                  automation({ spells: { ...draft.automation.spells, [field]: value } })
                }
                spells={realmSpells}
                values={{
                  ...draft.automation.spells,
                  blessMinGain: percent(draft.automation.spells.blessMinGain)
                }}
              />
            </fieldset>
          </SettingsSection>
        )}

        {shows('party') && (
          <SettingsSection {...sectionOf('party')}>
            <PartyFields
              bands={draft.ui.vitals.hp}
              namePrefix="global-"
              onChange={(party) => automation({ party: partyOf(party) })}
              party={partyFormOf(draft.automation.party)}
            />
            {/*
            The party's `@` commands, on the Party page rather than beside the
            gang's on Remotes, because this is where somebody is thinking about
            what a party does together. The Remotes page says the list is here.

            Drawn whether or not `remotes.enabled` is on, with the warning the
            Gang card uses: the switch lives on another page, and a grid that
            vanished when it was off would be a control somebody has to already
            know about to find. These are also the values a new character
            **copies at creation**, which is the copied-once failure this
            project has written down once already.
          */}
            <fieldset className="settings-menus" data-fieldset="party-remotes">
              <legend>{t('settings.party.remotesLegend')}</legend>
              <p className="settings-note">{t('settings.party.remotesNote')}</p>
              {draft.automation.remotes.enabled ? null : (
                <p className="settings-warn">{t('settings.party.remotesOffWarning')}</p>
              )}
              <RemoteList
                allow={draft.automation.remotes.party}
                mode="party"
                onSet={(remote, stance) =>
                  automation({
                    remotes: {
                      ...draft.automation.remotes,
                      party:
                        stance === 'allow'
                          ? [...draft.automation.remotes.party, remote]
                          : draft.automation.remotes.party.filter((entry) => entry !== remote)
                    }
                  })
                }
                onSetAll={(stance) =>
                  automation({
                    remotes: {
                      ...draft.automation.remotes,
                      party: stance === 'allow' ? [...ACTIONABLE_REMOTES] : []
                    }
                  })
                }
                setting="automation.remotes.party"
                subject={t('settings.party.remotesLegend')}
              />
            </fieldset>
            <p className="settings-note">{t('settings.party.blessingsMoved')}</p>
          </SettingsSection>
        )}

        {shows('movement') && (
          <SettingsSection {...sectionOf('movement')}>
            {/* Four questions, four fieldsets (todo 00) -- the character page
              groups them the same way, because one setting keeps one shape on
              every page that shows it. */}
            <DoorsFieldset
              choices={draft.automation.movement}
              namePrefix="global-"
              onChange={(patch) =>
                automation({
                  movement: {
                    ...draft.automation.movement,
                    ...doorChangeOf(patch)
                  }
                })
              }
              onChoice={moveChoice}
              value={draft.automation.movement}
            />

            <fieldset className="settings-menus" data-fieldset="movement-stealth">
              <legend>{t('settings.movement.stealthLegend')}</legend>
              <SneakAndRunFields
                choices={draft.automation.movement}
                namePrefix="global-"
                onChoice={moveChoice}
                onChange={(fields) =>
                  automation({ movement: { ...draft.automation.movement, ...fields } })
                }
                value={draft.automation.movement}
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="movement-light">
              <legend>{t('settings.movement.lightLegend')}</legend>
              <LightFields
                choices={draft.automation.movement}
                namePrefix="global-"
                onChoice={moveChoice}
                onChange={(light) =>
                  automation({ movement: { ...draft.automation.movement, ...light } })
                }
                value={draft.automation.movement}
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="movement-afflictions">
              <legend>{t('settings.movement.afflictionsLegend')}</legend>
              <ConditionWaitFields
                namePrefix="global-"
                onChange={(waits) =>
                  automation({ movement: { ...draft.automation.movement, ...waits } })
                }
                value={draft.automation.movement}
              />
            </fieldset>

            <KeepOutFieldset
              namePrefix="global-"
              onChange={(keepOutOf) =>
                automation({ movement: { ...draft.automation.movement, keepOutOf } })
              }
              value={draft.automation.movement.keepOutOf}
            />

            <RoutingFieldset
              choices={draft.automation.movement}
              namePrefix="global-"
              onChoice={moveChoice}
            />

            <fieldset className="settings-menus" data-fieldset="movement-rooms">
              <legend>{t('settings.rooms.legend')}</legend>
              <p className="settings-note">{t('settings.rooms.note')}</p>
              <RoomNameList
                namePrefix="global"
                onChange={(rooms) => onChange({ ...draft, rooms })}
                rows={draft.rooms}
              />
            </fieldset>

            <fieldset className="settings-menus" data-fieldset="movement-carry">
              <legend>{t('settings.movement.carryLegend')}</legend>
              <CheckField
                checked={draft.automation.movement.recoverGear}
                hint={t('settings.movement.recoverGearHint')}
                label={t('settings.movement.recoverGear')}
                name="global-recover-gear"
                setting="automation.movement.recoverGear"
                onChange={(value) =>
                  automation({ movement: { ...draft.automation.movement, recoverGear: value } })
                }
              />
              <CheckField
                checked={draft.automation.movement.reequipOnRecover}
                hint={t('settings.movement.reequipOnRecoverHint')}
                label={t('settings.movement.reequipOnRecover')}
                name="global-reequip-on-recover"
                setting="automation.movement.reequipOnRecover"
                onChange={(value) =>
                  automation({
                    movement: { ...draft.automation.movement, reequipOnRecover: value }
                  })
                }
              />
              <NumberField
                hint={t('settings.movement.gearLockHoursHint')}
                label={t('settings.movement.gearLockHoursLabel')}
                name="global-gear-lock-hours"
                setting="automation.movement.gearLockHours"
                onChange={(value) =>
                  automation({
                    movement: {
                      ...draft.automation.movement,
                      gearLockHours: Number.parseInt(value, 10) || 0
                    }
                  })
                }
                value={String(draft.automation.movement.gearLockHours)}
              />
              <CheckField
                checked={draft.automation.movement.collectKeys}
                hint={t('settings.movement.collectKeysHint')}
                label={t('settings.movement.collectKeys')}
                name="global-collect-keys"
                setting="automation.movement.collectKeys"
                onChange={(value) =>
                  automation({ movement: { ...draft.automation.movement, collectKeys: value } })
                }
              />
            </fieldset>

            <CarrySections blocks={draft.automation} idPrefix="global-" onChange={automation} />

            <LoopSection
              catalogue={catalogue}
              loops={draft.loops}
              note={t('settings.global.movement.loopsNote')}
              onDonePicking={onDonePicking}
              onOpenPicker={onOpenPicker}
              onToggle={onToggleLoop}
              picking={picking}
            />

            {/*
              Where a character should be at all (todo 05). Beside the loops
              and the floor below, because the three answer one question: where
              this character spends its night, and what it takes to be worth
              staying.
            */}
            <HuntingFieldset
              choices={draft.automation.hunting}
              onChoices={(choices) =>
                automation({ hunting: { ...draft.automation.hunting, ...choices } })
              }
              cash={
                draft.automation.hunting.cashPerHour > 0
                  ? String(draft.automation.hunting.cashPerHour)
                  : ''
              }
              enabled={draft.automation.hunting.enabled}
              namePrefix="global-"
              onChange={(change) =>
                automation({
                  hunting: {
                    ...draft.automation.hunting,
                    ...(change.enabled !== undefined && { enabled: change.enabled }),
                    ...(change.radius !== undefined && {
                      radius: Math.max(0, Number.parseInt(change.radius, 10) || 0)
                    }),
                    ...(change.cash !== undefined && {
                      cashPerHour: Math.max(0, Number.parseInt(change.cash, 10) || 0)
                    })
                  }
                })
              }
              radius={
                draft.automation.hunting.radius > 0 ? String(draft.automation.hunting.radius) : ''
              }
            />

            {/*
            Not behind Advanced: a floor that stops the lap is a decision about
            the character's night, not a number with a right answer already.
          */}
            <LoopFields onChange={(walk) => automation({ walk })} walk={draft.automation.walk} />
            <Advanced label={t('settings.global.movement.advancedWalking')}>
              <div className="settings-inline">
                <NumberField
                  hint={t('settings.global.movement.stepTimeoutHint')}
                  label={t('settings.global.movement.stepTimeoutLabel')}
                  name="global-step-timeout"
                  unit="milliseconds"
                  setting="automation.walk.stepTimeoutMs"
                  onChange={(value) =>
                    automation({
                      walk: {
                        ...draft.automation.walk,
                        stepTimeoutMs: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.walk.stepTimeoutMs}
                />
                <NumberField
                  label={t('settings.global.movement.clearRouteLabel')}
                  name="global-route-clear"
                  onChange={(value) =>
                    automation({
                      walk: {
                        ...draft.automation.walk,
                        clearAfterSeconds: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.walk.clearAfterSeconds}
                />
              </div>
              {/* The switch, when it fires and what it sends: one row, because
                the two figures mean nothing without the switch above them. */}
              <div className="settings-inline">
                <CheckField
                  checked={draft.automation.idle.enabled}
                  label={t('settings.global.movement.idleEnabled')}
                  name="global-idle"
                  setting="automation.idle.enabled"
                  onChange={(value) =>
                    automation({ idle: { ...draft.automation.idle, enabled: value } })
                  }
                />
                <NumberField
                  label={t('settings.global.movement.idleAfterLabel')}
                  name="global-idle-after"
                  setting="automation.idle.afterSeconds"
                  onChange={(value) =>
                    automation({
                      idle: {
                        ...draft.automation.idle,
                        afterSeconds: Number.parseInt(value, 10) || 0
                      }
                    })
                  }
                  value={draft.automation.idle.afterSeconds}
                />
                <TextField
                  label={t('settings.global.movement.idleCommandLabel')}
                  name="global-idle-command"
                  setting="automation.idle.command"
                  onChange={(value) =>
                    automation({ idle: { ...draft.automation.idle, command: value } })
                  }
                  placeholder={t('settings.global.movement.idleCommandPlaceholder')}
                  spellCheck={false}
                  value={draft.automation.idle.command}
                />
              </div>
              <TextField
                hint={t('settings.global.movement.onEnterHint')}
                label={t('settings.global.movement.onEnterLabel')}
                name="global-enter"
                setting="automation.onEnterRealm"
                onChange={(value) => automation({ onEnterRealm: splitNames(value) })}
                placeholder={t('settings.global.movement.onEnterPlaceholder')}
                spellCheck={false}
                value={joinNames(draft.automation.onEnterRealm)}
                wide
              />
              <TextField
                label={t('settings.global.movement.onPartyChangeLabel')}
                name="global-party-change"
                setting="automation.onPartyChange"
                onChange={(value) => automation({ onPartyChange: value })}
                placeholder={t('settings.global.movement.onPartyChangePlaceholder')}
                spellCheck={false}
                value={draft.automation.onPartyChange}
                wide
              />
            </Advanced>
          </SettingsSection>
        )}

        {shows('train') && (
          <SettingsSection {...sectionOf('train')}>
            <fieldset className="settings-menus" data-fieldset="train">
              <legend>{t('settings.train.legend')}</legend>
              <p className="settings-warn">{t('settings.train.warning')}</p>
              <TrainStatFields
                horizon={draft.automation.train.statHorizon}
                name="global-train"
                onHorizon={(value) => {
                  const { statHorizon } = DEFAULT_CONFIG.automation.train;
                  const horizon = int(value, statHorizon, ...TRAIN_RANGES.statHorizon);
                  automation({ train: { ...draft.automation.train, statHorizon: horizon } });
                }}
                onPick={(pick) => automation({ train: { ...draft.automation.train, pick } })}
                onStats={(stats) => automation({ train: { ...draft.automation.train, stats } })}
                onWanted={(attribute, value) =>
                  automation({
                    train: {
                      ...draft.automation.train,
                      wanted: {
                        ...draft.automation.train.wanted,
                        [attribute]: Number.parseInt(value, 10) || 0
                      }
                    }
                  })
                }
                pick={draft.automation.train.pick}
                stats={draft.automation.train.stats}
                wanted={draft.automation.train.wanted}
              />
            </fieldset>
          </SettingsSection>
        )}

        {shows('gear') && (
          <SettingsSection {...sectionOf('gear')}>
            {/*
              The kit, and when to be in it (todo 00). No monster suggestions
              here: which monsters exist is a property of a realm, and this
              page is every realm — the field stays typable, as the potion
              rules' does.
            */}
            <fieldset className="settings-menus" data-fieldset="gear">
              <legend>{t('settings.gear.legend')}</legend>
              <p className="settings-note">{t('settings.gear.note')}</p>
              <GearSwitches
                enabled={draft.automation.gear.enabled}
                namePrefix="global-gear"
                onEnabled={(enabled) => automation({ gear: { ...draft.automation.gear, enabled } })}
                onResists={(resists) => automation({ gear: { ...draft.automation.gear, resists } })}
                minSaved={draft.automation.gear.resistMinSaved}
                onMinSaved={(value) =>
                  automation({ gear: { ...draft.automation.gear, resistMinSaved: whole(value) } })
                }
                resists={draft.automation.gear.resists}
              />
              <GearSetList
                mobs={[]}
                namePrefix="global-gear-set"
                onChange={(sets) => automation({ gear: { ...draft.automation.gear, sets } })}
                sets={draft.automation.gear.sets}
              />
            </fieldset>

            <BetterGearFields
              namePrefix="global-gear"
              onUpgrades={(upgrades) =>
                automation({ loot: { ...draft.automation.loot, upgrades } })
              }
              onWeights={(gearWeights) =>
                automation({ loot: { ...draft.automation.loot, gearWeights } })
              }
              onPerSlot={(value) => {
                const { offersPerSlot } = DEFAULT_CONFIG.automation.gear;
                const perSlot = int(value, offersPerSlot, ...GEAR_RANGES.offersPerSlot);
                automation({ gear: { ...draft.automation.gear, offersPerSlot: perSlot } });
              }}
              perSlot={draft.automation.gear.offersPerSlot}
              upgrades={draft.automation.loot.upgrades}
              weights={draft.automation.loot.gearWeights}
            />

            <OffRoundFields
              every={String(draft.automation.gear.offRound.everyRounds)}
              item={draft.automation.gear.offRound.item}
              namePrefix="global-gear"
              onEvery={(value) => offRound({ everyRounds: Number.parseInt(value, 10) || 0 })}
              onItem={(item) => offRound({ item })}
            />
          </SettingsSection>
        )}

        {shows('quests') && (
          <SettingsSection {...sectionOf('quests')}>
            <QuestsFieldset
              enabled={draft.automation.quests.enabled}
              namePrefix="global-"
              onEnabled={(enabled) =>
                automation({ quests: { ...draft.automation.quests, enabled } })
              }
              onRollTries={(value) => {
                const { rollTries } = DEFAULT_CONFIG.automation.quests;
                const tries = int(value, rollTries, ...QUESTS_RANGES.rollTries);
                automation({ quests: { ...draft.automation.quests, rollTries: tries } });
              }}
              rollTries={draft.automation.quests.rollTries}
            />
          </SettingsSection>
        )}

        {shows('remotes') && (
          <SettingsSection {...sectionOf('remotes')}>
            <fieldset className="settings-menus" data-fieldset="remotes">
              <legend>{t('settings.remotes.legend')}</legend>
              {/*
              In the open, like Hang up and opening fights unasked, and for the
              same reason: what this turns on is a channel by which somebody
              else's typing moves a character.
            */}
              <p className="settings-warn">{t('settings.remotes.channelWarning')}</p>
              <CheckField
                checked={draft.automation.remotes.enabled}
                hint={t('settings.remotes.answerHint')}
                label={t('settings.remotes.enabledLabel')}
                name="global-remotes-enabled"
                setting="automation.remotes.enabled"
                onChange={(value) =>
                  automation({ remotes: { ...draft.automation.remotes, enabled: value } })
                }
              />
              <RemoteSwitches
                autoJoin={draft.automation.remotes.autoJoin}
                gang={draft.automation.remotes.gang}
                gangpath={draft.automation.remotes.gangpath}
                maxGets={draft.automation.remotes.maxGets}
                name="global-remotes"
                onAutoJoin={(value) =>
                  automation({ remotes: { ...draft.automation.remotes, autoJoin: value } })
                }
                onGang={(value) =>
                  automation({ remotes: { ...draft.automation.remotes, gang: value } })
                }
                onGangpath={(value) =>
                  automation({ remotes: { ...draft.automation.remotes, gangpath: value } })
                }
                onMaxGets={(value) =>
                  automation({
                    remotes: {
                      ...draft.automation.remotes,
                      maxGets: int(
                        value,
                        DEFAULT_CONFIG.automation.remotes.maxGets,
                        ...REMOTES_RANGES.maxGets
                      )
                    }
                  })
                }
                onRelogAndPanic={(value) =>
                  automation({
                    remotes: { ...draft.automation.remotes, allowRelogAndPanic: value }
                  })
                }
                relogAndPanic={draft.automation.remotes.allowRelogAndPanic}
              />
              {/*
              Where the third list is. A permission page that showed two of the
              three grants would have somebody auditing who can drive this
              character conclude they had seen all of it.
            */}
              <p className="settings-note">{t('settings.remotes.partyListNote')}</p>
              <p className="settings-note">{t('settings.remotes.remoteControlNote')}</p>
              <p className="settings-note">{t('settings.remotes.replyRoutingNote')}</p>
            </fieldset>
          </SettingsSection>
        )}

        {shows('rewrites') && (
          <SettingsSection {...sectionOf('rewrites')}>
            <fieldset className="settings-menus" data-fieldset="rewrites-statline">
              <legend>{t('settings.statline.legend')}</legend>
              <CheckField
                checked={draft.automation.statline.control}
                hint={t('settings.statline.controlHint')}
                label={t('settings.statline.controlLabel')}
                name="global-statline-control"
                setting="automation.statline.control"
                onChange={(value) => automation({ statline: { control: value } })}
              />
              <p className="settings-note">{t('settings.statline.templateNote')}</p>
            </fieldset>
            <AsksFieldset
              asks={draft.automation.asks}
              namePrefix="global-"
              onChange={(asks) => automation({ asks })}
            />
            <RewritesDesigner
              figures={null}
              idPrefix="global-rewrites"
              onChange={(next) => patch('ui', { rewrites: next })}
              palette={palette}
              value={draft.ui.rewrites}
            />
          </SettingsSection>
        )}

        {shows('talk') && (
          <SettingsSection {...sectionOf('talk')}>
            <AliasFields
              aliases={draft.automation.aliases}
              looping={looping}
              onChange={(aliases) => automation({ aliases })}
            />
          </SettingsSection>
        )}

        {shows('alerts') && (
          <SettingsSection {...sectionOf('alerts')}>
            {/*
            The player's own rows, and the only thing that decides what is
            alerted (todo 02). The same fieldset the character page draws, from
            the same component: this page is where a new character's alerts are
            copied from, so a list that existed on one page only was a starting
            point nobody could set.
          */}
            <fieldset className="settings-menus" data-fieldset="alerts-rules">
              <legend>{t('settings.alerts.ruleLegend')}</legend>
              <p className="settings-note">{t('settings.alerts.ruleNote')}</p>
              <AlertList
                namePrefix="global-alert-rule"
                onChange={(rules) => patch('ui', { alerts: { ...draft.ui.alerts, rules } })}
                rules={draft.ui.alerts.rules}
              />
            </fieldset>
            <AfkFieldset
              after={String(draft.automation.afk.afterMinutes)}
              enabled={draft.automation.afk.enabled}
              namePrefix="global-"
              onAfter={(value) =>
                automation({
                  afk: {
                    ...draft.automation.afk,
                    afterMinutes: Math.max(1, Number.parseInt(value, 10) || 5)
                  }
                })
              }
              onEnabled={(value) =>
                automation({ afk: { ...draft.automation.afk, enabled: value } })
              }
              onReply={(value) => automation({ afk: { ...draft.automation.afk, reply: value } })}
              reply={draft.automation.afk.reply}
            />
          </SettingsSection>
        )}

        {shows('keys') && (
          <SettingsSection {...sectionOf('keys')}>
            <KeyFields
              keys={draft.keys}
              looping={looping}
              onChange={(keys) => onChange({ ...draft, keys })}
            />
          </SettingsSection>
        )}

        {shows('records') && (
          <SettingsSection {...sectionOf('records')}>
            <p className="settings-note">{t('settings.client.records.note')}</p>
            <CheckField
              checked={draft.logging.enabled}
              label={t('settings.client.records.enabled')}
              name="global-logging"
              onChange={(value) => patch('logging', { enabled: value })}
            />
            <CheckField
              checked={draft.logging.capture}
              hint={t('settings.client.records.captureHint')}
              label={t('settings.client.records.captureLabel')}
              name="global-capture"
              onChange={(value) => patch('logging', { capture: value })}
            />
            <NumberField
              hint={t('settings.client.records.keepDaysHint')}
              label={t('settings.client.records.keepDaysLabel')}
              name="global-keep-days"
              onChange={(value) => patch('logging', { keepDays: Number.parseInt(value, 10) || 0 })}
              value={draft.logging.keepDays}
            />
            <CheckField
              checked={draft.logging.fights}
              hint={t('settings.client.records.fightsHint')}
              label={t('settings.client.records.fightsLabel')}
              name="global-fights"
              onChange={(value) => patch('logging', { fights: value })}
            />
            <CheckField
              checked={draft.logging.conversations}
              hint={t('settings.client.records.conversationsHint')}
              label={t('settings.client.records.conversationsLabel')}
              name="global-conversations"
              onChange={(value) => patch('logging', { conversations: value })}
            />
            <NumberField
              hint={t('settings.client.records.conversationDaysHint')}
              label={t('settings.client.records.conversationDaysLabel')}
              name="global-conversation-days"
              onChange={(value) =>
                patch('logging', { conversationDays: Number.parseInt(value, 10) || 0 })
              }
              value={draft.logging.conversationDays}
            />
            <NumberField
              hint={t('settings.client.records.playerDaysHint')}
              label={t('settings.client.records.playerDaysLabel')}
              name="global-player-days"
              onChange={(value) =>
                patch('logging', { playerDays: Number.parseInt(value, 10) || 0 })
              }
              value={draft.logging.playerDays}
            />
            <TextField
              label={t('settings.client.records.folderLabel')}
              name="global-log-folder"
              onChange={(value) => patch('logging', { directory: value })}
              placeholder={t('settings.client.records.folderPlaceholder')}
              spellCheck={false}
              value={draft.logging.directory}
              wide
            />
            <Advanced label={t('settings.client.records.advancedLogSize')}>
              <NumberField
                label={t('settings.client.records.maxBytesLabel')}
                name="global-log-bytes"
                onChange={(value) =>
                  patch('logging', { maxBytes: Number.parseInt(value, 10) || 0 })
                }
                value={draft.logging.maxBytes}
              />
            </Advanced>
          </SettingsSection>
        )}

        {shows('extensions') && (
          <SettingsSection {...sectionOf('extensions')}>
            <ExtensionSwitches
              onChange={(extensions) => onChange({ ...draft, extensions })}
              switches={draft.extensions}
            />
          </SettingsSection>
        )}

        <div className="settings-actions">{actions}</div>
      </form>
    </>
  );
}
