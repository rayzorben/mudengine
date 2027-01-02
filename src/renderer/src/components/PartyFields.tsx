/**
 * The party settings, one set of fields for the character form and the
 * options page (todo 831), in fieldsets by when each applies: following
 * (assist, rest with the leader, the leader's `@party`, doors), leading
 * (`@panic!`, the portal relay, MegaMUD's *Wait if members are below* and its
 * time limit, todo 839), fighting (defend, attack last, rank), par and its
 * pace, after a split (rejoin, walk back, re-form), and healing. Each figure
 * is held as typed (`PartyForm`); the page turns a change back into its draft.
 */
import { CheckField, NumberField, SelectField } from './FormField';
import { barOf, figureOf } from '../lib/form';
import { t } from '../lib/i18n';
import type { PartyForm } from '../lib/characterForm';
import type { VitalThresholds } from '@shared/character';
import type { SettingPath } from '@shared/decisionSettings';
import { PARTY_RANK_CHOICES, type PartyRankChoice } from '@shared/partyRank';

/** What the rank menu calls each choice: the realm's own command, or staying put. */
const RANK_LABEL: Record<PartyRankChoice, () => string> = {
  none: () => t('settings.party.rankNone'),
  front: () => t('settings.party.rankFront'),
  mid: () => t('settings.party.rankMid'),
  back: () => t('settings.party.rankBack')
};

export interface PartyFieldsProps {
  party: PartyForm;
  onChange(party: PartyForm): void;
  /** The health meter's bands, for the two health shares. */
  bands: VitalThresholds;
  /** The character's maximum health, for the figure beside a share; absent on the options page. */
  hpMax?: number | null;
  /** Prefixed to each field's name, so the two pages' fields stay apart. */
  namePrefix: string;
}

export default function PartyFields({
  party,
  onChange,
  bands,
  hpMax,
  namePrefix
}: PartyFieldsProps): React.JSX.Element {
  const set = <K extends keyof PartyForm>(key: K, value: PartyForm[K]): void =>
    onChange({ ...party, [key]: value });
  const share = (typed: string) => {
    const percent = Number.parseInt(typed, 10) || 0;
    return {
      bar: barOf(percent, bands),
      ...(hpMax === undefined ? {} : { figure: figureOf(percent, hpMax) })
    };
  };
  const check = ({
    key,
    label,
    hint,
    name,
    setting
  }: {
    key:
      | 'assistLeader'
      | 'defendParty'
      | 'attackLast'
      | 'attackReverse'
      | 'restWithLeader'
      | 'ignoreParty'
      | 'sayPanic'
      | 'ignoreWait'
      | 'manageParty'
      | 'parWhenCleared'
      | 'parAfterRound'
      | 'relayPortals'
      | 'helpWithDoors'
      | 'askHealth';
    label: string;
    hint: string;
    name: string;
    setting: SettingPath;
  }) => (
    <CheckField
      checked={party[key]}
      hint={hint}
      label={label}
      name={`${namePrefix}party-${name}`}
      setting={setting}
      onChange={(value) => set(key, value)}
    />
  );
  return (
    <>
      <fieldset className="settings-menus" data-fieldset="party-follow">
        <legend>{t('settings.party.followLegend')}</legend>
        <p className="settings-warn">{t('settings.party.warning')}</p>
        {check({
          key: 'assistLeader',
          label: t('settings.party.assistLabel'),
          hint: t('settings.party.assistHint'),
          name: 'assist',
          setting: 'automation.party.assistLeader'
        })}
        {check({
          key: 'restWithLeader',
          label: t('settings.party.restLabel'),
          hint: t('settings.party.restHint'),
          name: 'rest',
          setting: 'automation.party.restWithLeader'
        })}
        {check({
          key: 'ignoreParty',
          label: t('settings.party.ignorePartyLabel'),
          hint: t('settings.party.ignorePartyHint'),
          name: 'ignore-party',
          setting: 'automation.party.ignoreParty'
        })}
        {check({
          key: 'helpWithDoors',
          label: t('settings.party.helpWithDoorsLabel'),
          hint: t('settings.party.helpWithDoorsHint'),
          name: 'help-with-doors',
          setting: 'automation.party.helpWithDoors'
        })}
      </fieldset>
      <fieldset className="settings-menus" data-fieldset="party-lead">
        <legend>{t('settings.party.leadLegend')}</legend>
        {check({
          key: 'sayPanic',
          label: t('settings.party.sayPanicLabel'),
          hint: t('settings.party.sayPanicHint'),
          name: 'say-panic',
          setting: 'automation.party.sayPanic'
        })}
        {check({
          key: 'relayPortals',
          label: t('settings.party.relayPortalsLabel'),
          hint: t('settings.party.relayPortalsHint'),
          name: 'relay-portals',
          setting: 'automation.party.relayPortals'
        })}
        {check({
          key: 'manageParty',
          label: t('settings.party.managePartyLabel'),
          hint: t('settings.party.managePartyHint'),
          name: 'manage-party',
          setting: 'automation.party.manageParty'
        })}
        {check({
          key: 'ignoreWait',
          label: t('settings.party.ignoreWaitLabel'),
          hint: t('settings.party.ignoreWaitHint'),
          name: 'ignore-wait',
          setting: 'automation.party.ignoreWait'
        })}
        <div className="settings-inline">
          <NumberField
            hint={t('settings.party.waitBelowHint')}
            label={t('settings.party.waitBelowLabel')}
            name={`${namePrefix}party-wait-below`}
            setting="automation.party.waitBelow"
            onChange={(value) => set('waitBelow', value)}
            {...share(party.waitBelow)}
            value={party.waitBelow}
          />
          <NumberField
            hint={t('settings.party.waitMinutesHint')}
            label={t('settings.party.waitMinutesLabel')}
            name={`${namePrefix}party-wait-minutes`}
            setting="automation.party.waitMinutes"
            onChange={(value) => set('waitMinutes', value)}
            unit="minutes"
            value={party.waitMinutes}
          />
          <NumberField
            hint={t('settings.party.sneakWaitHint')}
            label={t('settings.party.sneakWaitLabel')}
            name={`${namePrefix}party-sneak-wait`}
            setting="automation.party.sneakWaitMs"
            onChange={(value) => set('sneakWaitMs', value)}
            unit="milliseconds"
            value={party.sneakWaitMs}
          />
        </div>
      </fieldset>
      <fieldset className="settings-menus" data-fieldset="party-fight">
        <legend>{t('settings.party.fightLegend')}</legend>
        <div className="settings-inline">
          {check({
            key: 'attackLast',
            label: t('settings.party.attackLastLabel'),
            hint: t('settings.party.attackLastHint'),
            name: 'attack-last',
            setting: 'automation.party.attackLast'
          })}
          <SelectField
            hint={t('settings.party.rankHint')}
            label={t('settings.party.rankLabel')}
            name={`${namePrefix}party-rank`}
            setting="automation.party.rank"
            onChange={(value) => set('rank', value as PartyRankChoice)}
            options={PARTY_RANK_CHOICES.map((rank) => ({ value: rank, label: RANK_LABEL[rank]() }))}
            value={party.rank}
          />
          {check({
            key: 'defendParty',
            label: t('settings.party.defendLabel'),
            hint: t('settings.party.defendHint'),
            name: 'defend',
            setting: 'automation.party.defendParty'
          })}
          {check({
            key: 'attackReverse',
            label: t('settings.party.attackReverseLabel'),
            hint: t('settings.party.attackReverseHint'),
            name: 'attack-reverse',
            setting: 'automation.party.attackReverse'
          })}
        </div>
      </fieldset>
      <fieldset className="settings-menus" data-fieldset="party-par">
        <legend>{t('settings.party.parLegend')}</legend>
        <div className="settings-inline">
          {check({
            key: 'parWhenCleared',
            label: t('settings.party.parWhenClearedLabel'),
            hint: t('settings.party.parWhenClearedHint'),
            name: 'par-when-cleared',
            setting: 'automation.party.parWhenCleared'
          })}
          {check({
            key: 'parAfterRound',
            label: t('settings.party.parAfterRoundLabel'),
            hint: t('settings.party.parAfterRoundHint'),
            name: 'par-after-round',
            setting: 'automation.party.parAfterRound'
          })}
          <NumberField
            hint={t('settings.party.parSecondsHint')}
            label={t('settings.party.parSecondsLabel')}
            name={`${namePrefix}party-par-seconds`}
            setting="automation.party.parSeconds"
            onChange={(value) => set('parSeconds', value)}
            unit="seconds"
            value={party.parSeconds}
          />
          <NumberField
            hint={t('settings.party.parEveryRoundsHint')}
            label={t('settings.party.parEveryRoundsLabel')}
            name={`${namePrefix}party-par-every-rounds`}
            setting="automation.party.parEveryRounds"
            onChange={(value) => set('parEveryRounds', value)}
            value={party.parEveryRounds}
          />
          <NumberField
            hint={t('settings.party.parAtLossHint')}
            label={t('settings.party.parAtLossLabel')}
            name={`${namePrefix}party-par-at-loss`}
            setting="automation.party.parAtLoss"
            onChange={(value) => set('parAtLoss', value)}
            value={party.parAtLoss}
          />
        </div>
      </fieldset>
      <fieldset className="settings-menus" data-fieldset="party-split">
        <legend>{t('settings.party.splitLegend')}</legend>
        <div className="settings-inline">
          <NumberField
            hint={t('settings.party.regroupMinutesHint')}
            label={t('settings.party.regroupMinutesLabel')}
            name={`${namePrefix}party-regroup-minutes`}
            setting="automation.party.regroupMinutes"
            onChange={(value) => set('regroupMinutes', value)}
            unit="minutes"
            value={party.regroupMinutes}
          />
          <NumberField
            hint={t('settings.party.comebackRoomsHint')}
            label={t('settings.party.comebackRoomsLabel')}
            name={`${namePrefix}party-comeback-rooms`}
            setting="automation.party.comebackRooms"
            onChange={(value) => set('comebackRooms', value)}
            unit="rooms"
            value={party.comebackRooms}
          />
          <NumberField
            hint={t('settings.party.fetchMinutesHint')}
            label={t('settings.party.fetchMinutesLabel')}
            name={`${namePrefix}party-fetch-minutes`}
            setting="automation.party.fetchMinutes"
            onChange={(value) => set('fetchMinutes', value)}
            unit="minutes"
            value={party.fetchMinutes}
          />
          <NumberField
            hint={t('settings.party.reinviteMinutesHint')}
            label={t('settings.party.reinviteMinutesLabel')}
            name={`${namePrefix}party-reinvite-minutes`}
            setting="automation.party.reinviteMinutes"
            onChange={(value) => set('reinviteMinutes', value)}
            unit="minutes"
            value={party.reinviteMinutes}
          />
        </div>
      </fieldset>
      <fieldset className="settings-menus" data-fieldset="party-healing">
        <legend>{t('settings.party.healLegend')}</legend>
        <p className="settings-note">{t('settings.party.healNote')}</p>
        <div className="settings-inline">
          {check({
            key: 'askHealth',
            label: t('settings.party.askHealthLabel'),
            hint: t('settings.party.askHealthHint'),
            name: 'ask-health',
            setting: 'automation.party.askHealth'
          })}
          <NumberField
            hint={t('settings.party.askHealHint')}
            label={t('settings.party.askHealLabel')}
            name={`${namePrefix}party-ask-heal`}
            setting="automation.party.askForHealBelow"
            onChange={(value) => set('askForHealBelow', value)}
            {...share(party.askForHealBelow)}
            value={party.askForHealBelow}
          />
        </div>
      </fieldset>
    </>
  );
}
