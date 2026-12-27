import { useMemo } from 'react';
import Advanced from './Advanced';
import { CheckField, NumberField, SelectField, TextField } from './FormField';
import { t } from '../lib/i18n';
import { dockLabel } from '../lib/gameDock';
import { fractionOf as fraction, percentOf as percent, shareOf } from '../lib/form';
import { MAP_STYLE_LABEL } from '../lib/mapStyles';
import { ROUTE_VIEW_LABEL } from '../lib/routeViews';
import { CARDS_SIDES, MAP_STYLES, ROUTE_VIEWS, type CardsSide } from '@shared/config';
import type { GlobalDraft } from '@shared/drafts';
import { GAME_DOCKS, isGameDock } from '@shared/gameMap';
import { asCombatZoom, COMBAT_ZOOMS, GAME_VIEW_OPACITY_FLOOR } from '@shared/gameViewConfig';
import {
  TERMINAL_THEME_IDS,
  TERMINAL_THEMES,
  THEME_IDS,
  THEMES,
  themesOfAppearance
} from '@shared/themes';
import { isUiStyle, UI_STYLE_LABEL, UI_STYLES } from '@shared/uiStyles';

/**
 * The MudEngine page's Appearance section (ui_cleanup 15): Colors, Layout,
 * Game View, Fonts and Vital Bar Thresholds as fieldsets, then the console's
 * Advanced. Each fieldset answers one question about the window, and the rail
 * lists them from `GlobalSettings`' `SECTION_FIELDSETS`. It edits the three
 * blocks it is handed and nothing else.
 */
export interface AppearanceSectionsProps {
  ui: GlobalDraft['ui'];
  terminal: GlobalDraft['terminal'];
  gameView: GlobalDraft['gameView'];
  onUi(value: Partial<GlobalDraft['ui']>): void;
  onTerminal(value: Partial<GlobalDraft['terminal']>): void;
  onGameView(value: Partial<GlobalDraft['gameView']>): void;
  firstFieldRef: React.RefObject<HTMLInputElement>;
}

const CARDS_SIDE_LABEL: Record<CardsSide, string> = {
  left: t('settings.client.appearance.cardsLeft'),
  right: t('settings.client.appearance.cardsRight')
};

export default function AppearanceSections({
  ui,
  terminal,
  gameView,
  onUi,
  onTerminal,
  onGameView,
  firstFieldRef
}: AppearanceSectionsProps): React.JSX.Element {
  const themes = useMemo(() => THEME_IDS.map((id) => ({ value: id, label: THEMES[id].label })), []);
  /*
   * Only the dark ones, because that is the whole of what this setting means:
   * `normalizeConsoleUi` coerces a light one away, and a form must not offer
   * what the file refuses.
   */
  const darkThemes = useMemo(
    () => themesOfAppearance('dark').map((id) => ({ value: id, label: THEMES[id].label })),
    []
  );
  /*
   * `theme` first because it is the default and the only entry that is not a
   * palette, then each palette labelled with the way it reads.
   */
  const consolePalettes = useMemo(
    () => [
      { value: 'theme', label: t('settings.client.appearance.consolePaletteFollow') },
      ...TERMINAL_THEME_IDS.map((id) => ({
        value: id,
        // Two literal calls: the coverage test reads only the literal after `t(`.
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
  const vitalName = (vital: 'hp' | 'mana'): string =>
    vital === 'hp'
      ? t('settings.client.appearance.vitalHealth')
      : t('settings.client.appearance.vitalMana');
  const setVital = (vital: 'hp' | 'mana', band: 'caution' | 'critical', value: string): void =>
    onUi({ vitals: { ...ui.vitals, [vital]: { ...ui.vitals[vital], [band]: fraction(value) } } });

  return (
    <>
      <fieldset className="settings-menus" data-fieldset="appearance-colors">
        <legend>{t('settings.client.appearance.colorsLegend')}</legend>
        <div className="settings-inline">
          <SelectField
            label={t('settings.profile.themeLabel')}
            name="global-theme"
            onChange={(value) => onUi({ theme: value as GlobalDraft['ui']['theme'] })}
            options={[{ value: 'system', label: t('settings.profile.themeSystem') }, ...themes]}
            value={ui.theme}
          />
          <SelectField
            hint={t('settings.client.appearance.styleHint')}
            label={t('settings.client.appearance.styleLabel')}
            name="global-style"
            onChange={(value) => {
              if (isUiStyle(value)) onUi({ style: value });
            }}
            options={UI_STYLES.map((id) => ({ value: id, label: UI_STYLE_LABEL[id] }))}
            value={ui.style}
          />
          <SelectField
            label={t('settings.client.appearance.densityLabel')}
            name="global-density"
            onChange={(value) => onUi({ density: value as GlobalDraft['ui']['density'] })}
            options={[
              { value: 'auto', label: t('settings.client.appearance.densityAuto') },
              { value: 'comfortable', label: t('settings.client.appearance.densityComfortable') },
              { value: 'compact', label: t('settings.client.appearance.densityCompact') }
            ]}
            value={ui.density}
          />
          {/*
            The console's own colours, before the pair after it because it
            outranks them: naming a palette settles what the console looks like,
            and the pair only answers the case where nothing was named.
          */}
          <SelectField
            hint={t('settings.client.appearance.consolePaletteHint')}
            label={t('settings.client.appearance.consolePaletteLabel')}
            name="global-console-palette"
            onChange={(value) =>
              onUi({ consolePalette: value as GlobalDraft['ui']['consolePalette'] })
            }
            options={consolePalettes}
            value={ui.consolePalette}
          />
        </div>
        {/*
          The switch and the choice it discloses, on one row. The hint says when
          the palette outranks them rather than the pair silently doing nothing.
        */}
        <div className="settings-inline">
          <CheckField
            checked={ui.consoleKeepDark}
            hint={
              ui.consolePalette === 'theme'
                ? t('settings.client.appearance.consoleKeepDarkHint')
                : t('settings.client.appearance.consoleKeepDarkOutranked')
            }
            label={t('settings.client.appearance.consoleKeepDarkLabel')}
            name="global-console-keep-dark"
            onChange={(value) => onUi({ consoleKeepDark: value })}
          />
          {ui.consoleKeepDark && (
            <SelectField
              label={t('settings.client.appearance.consoleDarkThemeLabel')}
              name="global-console-dark-theme"
              onChange={(value) =>
                onUi({ consoleDarkTheme: value as GlobalDraft['ui']['consoleDarkTheme'] })
              }
              options={darkThemes}
              value={ui.consoleDarkTheme}
            />
          )}
        </div>
      </fieldset>

      <fieldset className="settings-menus" data-fieldset="appearance-layout">
        <legend>{t('settings.client.appearance.layoutLegend')}</legend>
        <div className="settings-inline">
          <SelectField
            label={t('settings.client.appearance.tabPlacementLabel')}
            name="global-tabs"
            onChange={(value) => onUi({ tabs: value as GlobalDraft['ui']['tabs'] })}
            options={[
              { value: 'left', label: t('settings.client.appearance.tabsLeft') },
              { value: 'right', label: t('settings.client.appearance.tabsRight') },
              { value: 'top', label: t('settings.client.appearance.tabsTop') }
            ]}
            value={ui.tabs}
          />
          <CheckField
            checked={ui.tabsAutoHide}
            hint={t('settings.client.appearance.tabsAutoHideHint')}
            label={t('settings.client.appearance.tabsAutoHide')}
            name="global-tabs-auto-hide"
            onChange={(value) => onUi({ tabsAutoHide: value })}
          />
        </div>
        <div className="settings-inline">
          <SelectField
            hint={t('settings.client.appearance.cardsSideHint')}
            label={t('settings.client.appearance.cardsSideLabel')}
            name="global-cards-side"
            onChange={(value) => {
              const cards = CARDS_SIDES.find((side) => side === value);
              if (cards) onUi({ cards });
            }}
            options={CARDS_SIDES.map((side) => ({ value: side, label: CARDS_SIDE_LABEL[side] }))}
            value={ui.cards}
          />
          <CheckField
            checked={ui.showHud}
            label={t('settings.client.appearance.showHud')}
            name="global-hud"
            onChange={(value) => onUi({ showHud: value })}
          />
          <SelectField
            hint={t('settings.client.appearance.routeViewHint')}
            label={t('settings.client.appearance.routeViewLabel')}
            name="global-route-view"
            onChange={(value) => {
              const routeView = ROUTE_VIEWS.find((view) => view === value);
              if (routeView) onUi({ routeView });
            }}
            options={ROUTE_VIEWS.map((view) => ({ value: view, label: ROUTE_VIEW_LABEL[view] }))}
            value={ui.routeView}
          />
          <SelectField
            hint={t('settings.client.appearance.mapStyleHint')}
            label={t('settings.client.appearance.mapStyleLabel')}
            name="global-map-style"
            onChange={(value) => {
              const mapStyle = MAP_STYLES.find((style) => style === value);
              if (mapStyle) onUi({ mapStyle });
            }}
            options={MAP_STYLES.map((style) => ({ value: style, label: MAP_STYLE_LABEL[style] }))}
            value={ui.mapStyle}
          />
          <CheckField
            checked={ui.activityBar}
            hint={t('settings.client.appearance.activityBarHint')}
            label={t('settings.client.appearance.activityBar')}
            name="global-activity-bar"
            onChange={(value) => onUi({ activityBar: value })}
          />
        </div>
        <div className="settings-inline">
          <CheckField
            checked={ui.showLogo}
            label={t('settings.client.appearance.showLogo')}
            name="global-show-logo"
            onChange={(value) => onUi({ showLogo: value })}
          />
          <CheckField
            checked={ui.partyRecap}
            label={t('settings.client.appearance.partyRecap')}
            name="global-party-recap"
            onChange={(value) => onUi({ partyRecap: value })}
          />
        </div>
      </fieldset>

      <fieldset className="settings-menus" data-fieldset="appearance-game">
        <legend>{t('settings.client.appearance.gameLegend')}</legend>
        <div className="settings-inline">
          <SelectField
            hint={t('settings.client.appearance.gameDockHint')}
            label={t('settings.client.appearance.gameDockLabel')}
            name="global-game-dock"
            onChange={(value) => isGameDock(value) && onGameView({ dock: value })}
            options={GAME_DOCKS.map((dock) => ({ value: dock, label: dockLabel(dock) }))}
            value={gameView.dock}
          />
          <NumberField
            hint={t('settings.client.appearance.gameOpacityHint', {
              floor: Math.round(GAME_VIEW_OPACITY_FLOOR * 100)
            })}
            label={t('settings.client.appearance.gameOpacityLabel')}
            name="global-game-opacity"
            unit="percent"
            onChange={(value) => {
              const share = shareOf(value);
              if (share !== undefined)
                onGameView({ opacity: Math.max(GAME_VIEW_OPACITY_FLOOR, share) });
            }}
            value={percent(gameView.opacity)}
          />
          <NumberField
            hint={t('settings.client.appearance.roomArtOpacityHint')}
            label={t('settings.client.appearance.roomArtOpacityLabel')}
            name="global-room-art-opacity"
            unit="percent"
            onChange={(value) => {
              const share = shareOf(value);
              if (share !== undefined) onGameView({ roomArtOpacity: share });
            }}
            value={percent(gameView.roomArtOpacity)}
          />
          <SelectField
            hint={t('settings.client.appearance.combatZoomHint')}
            label={t('settings.client.appearance.combatZoomLabel')}
            name="global-game-combat-zoom"
            onChange={(value) => onGameView({ combatZoom: asCombatZoom(Number(value)) })}
            options={COMBAT_ZOOMS.map((zoom) => ({
              value: String(zoom),
              label:
                zoom === 0
                  ? t('settings.client.appearance.combatZoomOff')
                  : t('settings.client.appearance.combatZoomBigger', {
                      percent: Math.round(zoom * 100)
                    })
            }))}
            value={String(gameView.combatZoom)}
          />
        </div>
        <div className="settings-inline">
          <CheckField
            checked={gameView.tutorial}
            label={t('settings.client.appearance.gameTutorial')}
            name="global-game-tutorial"
            onChange={(value) => onGameView({ tutorial: value })}
          />
        </div>
      </fieldset>

      <fieldset className="settings-menus" data-fieldset="appearance-fonts">
        <legend>{t('settings.client.appearance.fontsLegend')}</legend>
        <TextField
          hint={t('settings.client.appearance.consoleFontHint')}
          inputRef={firstFieldRef}
          label={t('settings.client.appearance.consoleFontLabel')}
          name="global-font"
          onChange={(value) => onTerminal({ fontFamily: value })}
          placeholder={t('settings.client.appearance.consoleFontPlaceholder')}
          spellCheck={false}
          value={terminal.fontFamily}
          wide
        />
        <div className="settings-inline">
          <NumberField
            label={t('settings.client.appearance.fontSizeLabel')}
            name="global-font-size"
            unit="pixels"
            onChange={(value) => onTerminal({ fontSize: Number.parseInt(value, 10) || 0 })}
            value={terminal.fontSize || ''}
          />
        </div>
        <TextField
          hint={t('settings.client.appearance.uiFontHint')}
          label={t('settings.client.appearance.uiFontLabel')}
          name="global-ui-font"
          onChange={(value) => onUi({ fontFamily: value })}
          placeholder={t('settings.client.appearance.uiFontPlaceholder')}
          spellCheck={false}
          value={ui.fontFamily}
          wide
        />
      </fieldset>

      <fieldset className="settings-menus" data-fieldset="appearance-vitals">
        <legend>{t('settings.client.appearance.vitalsLegend')}</legend>
        <p className="settings-note">{t('settings.client.appearance.vitalsNote')}</p>
        <p className="settings-note">{t('settings.client.appearance.vitalsColorsNote')}</p>
        {(['hp', 'mana'] as const).map((vital) => (
          <div className="settings-inline" key={vital}>
            <NumberField
              label={t('settings.client.appearance.vitalCaution', { vitalName: vitalName(vital) })}
              name={`global-${vital}-caution`}
              unit="percent"
              onChange={(value) => setVital(vital, 'caution', value)}
              value={percent(ui.vitals[vital].caution)}
            />
            <NumberField
              label={t('settings.client.appearance.vitalCritical', { vitalName: vitalName(vital) })}
              name={`global-${vital}-critical`}
              unit="percent"
              onChange={(value) => setVital(vital, 'critical', value)}
              value={percent(ui.vitals[vital].critical)}
            />
          </div>
        ))}
      </fieldset>

      <Advanced label={t('settings.client.appearance.advancedConsole')}>
        <div className="settings-inline">
          <NumberField
            label={t('settings.client.appearance.scrollbackLabel')}
            name="global-scrollback"
            unit="lines"
            onChange={(value) => onTerminal({ scrollback: Number.parseInt(value, 10) || 0 })}
            value={terminal.scrollback || ''}
          />
          <SelectField
            label={t('settings.client.appearance.cursorStyleLabel')}
            name="global-cursor"
            onChange={(value) =>
              onTerminal({ cursorStyle: value as GlobalDraft['terminal']['cursorStyle'] })
            }
            options={[
              { value: 'block', label: t('settings.client.appearance.cursorBlock') },
              { value: 'underline', label: t('settings.client.appearance.cursorUnderline') },
              { value: 'bar', label: t('settings.client.appearance.cursorBar') }
            ]}
            value={terminal.cursorStyle}
          />
          <CheckField
            checked={terminal.cursorBlink}
            label={t('settings.client.appearance.cursorBlink')}
            name="global-cursor-blink"
            onChange={(value) => onTerminal({ cursorBlink: value })}
          />
          <CheckField
            checked={terminal.timestamps}
            hint={t('settings.client.appearance.timestampsHint')}
            label={t('settings.client.appearance.timestampsLabel')}
            name="global-timestamps"
            onChange={(value) => onTerminal({ timestamps: value })}
          />
          <CheckField
            checked={terminal.roomNumbers}
            hint={t('settings.client.appearance.roomNumbersHint')}
            label={t('settings.client.appearance.roomNumbersLabel')}
            name="global-room-numbers"
            onChange={(value) => onTerminal({ roomNumbers: value })}
          />
          <CheckField
            checked={terminal.gearSwaps}
            hint={t('settings.client.appearance.gearSwapsHint')}
            label={t('settings.client.appearance.gearSwapsLabel')}
            name="global-gear-swaps"
            onChange={(value) => onTerminal({ gearSwaps: value })}
          />
          <CheckField
            checked={terminal.localEcho}
            hint={t('settings.client.appearance.localEchoHint')}
            label={t('settings.client.appearance.localEchoLabel')}
            name="global-local-echo"
            onChange={(value) => onTerminal({ localEcho: value })}
          />
          <CheckField
            checked={terminal.lineOnEnter}
            hint={t('settings.client.appearance.lineOnEnterHint')}
            label={t('settings.client.appearance.lineOnEnterLabel')}
            name="global-line-on-enter"
            onChange={(value) => onTerminal({ lineOnEnter: value })}
          />
        </div>
      </Advanced>
    </>
  );
}
