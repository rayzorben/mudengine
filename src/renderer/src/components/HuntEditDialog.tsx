import { useState } from 'react';

import { CheckField, NumberField, SelectField, TextField, type FieldOption } from './FormField';
import HuntDialog from './HuntDialog';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { othersOf } from '../lib/huntRated';
import type { HuntView } from '../lib/huntView';
import { methodWord } from '../lib/huntWords';
import { t } from '../lib/i18n';
import { methodsFor } from '@shared/huntAttack';
import { AREA_TARGETS, buffSpells, spellsFor } from '@shared/huntCast';
import {
  ADJ_KEYS,
  HUNT_USUAL,
  isSpellMethod,
  spellOf,
  type HuntAdjKey,
  type HuntAlign,
  type HuntAttackChoice,
  type HuntCharacter,
  type HuntStats
} from '@shared/huntCharacter';
import type { HuntData } from '@shared/huntData';
import { HUNT_SAVED_LIMITS } from '@shared/huntSaved';
import type { HuntSheet } from '@shared/huntSheet';

const STAT_KEYS = [
  'str',
  'agi',
  'int',
  'wil',
  'hea',
  'chm'
] as const satisfies readonly (keyof HuntStats)[];

function statWord(stat: keyof HuntStats): string {
  switch (stat) {
    case 'str':
      return t('cards.hunting.edit.stat.str');
    case 'agi':
      return t('cards.hunting.edit.stat.agi');
    case 'int':
      return t('cards.hunting.edit.stat.int');
    case 'wil':
      return t('cards.hunting.edit.stat.wil');
    case 'hea':
      return t('cards.hunting.edit.stat.hea');
    case 'chm':
      return t('cards.hunting.edit.stat.chm');
    default: {
      const unhandled: never = stat;
      return String(unhandled);
    }
  }
}

function adjWord(key: HuntAdjKey): string {
  switch (key) {
    case 'ac':
      return t('cards.hunting.edit.adj.ac');
    case 'dr':
      return t('cards.hunting.edit.adj.dr');
    case 'accy':
      return t('cards.hunting.edit.adj.accy');
    case 'crit':
      return t('cards.hunting.edit.adj.crit');
    case 'dodge':
      return t('cards.hunting.edit.adj.dodge');
    case 'maxDmg':
      return t('cards.hunting.edit.adj.maxDmg');
    case 'minDmg':
      return t('cards.hunting.edit.adj.minDmg');
    case 'prev':
      return t('cards.hunting.edit.adj.prev');
    case 'mr':
      return t('cards.hunting.edit.adj.mr');
    case 'encMax':
      return t('cards.hunting.edit.adj.encMax');
    case 'hp':
      return t('cards.hunting.edit.adj.hp');
    case 'hpRegenPct':
      return t('cards.hunting.edit.adj.hpRegenPct');
    case 'maxMana':
      return t('cards.hunting.edit.adj.maxMana');
    case 'sc':
      return t('cards.hunting.edit.adj.sc');
    case 'mpRegen':
      return t('cards.hunting.edit.adj.mpRegen');
    case 'spellDmg':
      return t('cards.hunting.edit.adj.spellDmg');
    case 'stealth':
      return t('cards.hunting.edit.adj.stealth');
    default: {
      const unhandled: never = key;
      return String(unhandled);
    }
  }
}

const numberOf = (text: string): number => Number(text) || 0;
const isAlign = (text: string): text is HuntAlign =>
  text === 'good' || text === 'neutral' || text === 'evil';

export interface HuntEditDialogProps {
  store: HuntPlanStore;
  view: HuntView;
  data: HuntData;
  char: HuntCharacter;
  sheet: HuntSheet;
  onClose(): void;
}

/**
 * The rated character, edited: its name and sheet where it is a saved one,
 * and for every character how it fights, who it hunts with and what the gear
 * list does not explain. The sheet of the character on the tab is the game's
 * and is not edited here. A change is priced once typing has rested.
 */
export default function HuntEditDialog({
  store,
  view,
  data,
  char,
  sheet,
  onClose
}: HuntEditDialogProps) {
  const { rated, state } = view;
  const [deleting, setDeleting] = useState(false);
  const saved = !rated.self;
  /** A change to the character; a sheet figure given means its hits are no longer a guess. */
  const edit = (patch: Partial<HuntCharacter>, given = false): void =>
    store.editRated((record) => ({
      ...record,
      guessed: given ? false : record.guessed,
      char: { ...record.char, ...patch }
    }));

  const methods = methodsFor(data, sheet, char);
  const swings = methods.some((method) => !isSpellMethod(method));
  const spells = methods.filter(isSpellMethod);
  const attacks: FieldOption[] = [
    { value: 'auto', label: t('cards.hunting.edit.attackAuto') },
    ...(swings && spells.length > 0
      ? [
          { value: 'weapon', label: t('cards.hunting.edit.attackWeapon') },
          { value: 'spells', label: t('cards.hunting.edit.attackSpells') }
        ]
      : []),
    ...methods.map((method) => ({
      value: method,
      label: isSpellMethod(method)
        ? t('cards.hunting.attack.cast', { spell: methodWord(data, method) })
        : methodWord(data, method)
    }))
  ];
  const choices: readonly HuntAttackChoice[] = ['auto', 'weapon', 'spells', ...methods];
  const heals = sheet.maxMana > 0 ? spellsFor(data, char, 'heal') : [];
  const buffs = buffSpells(data);
  const kept = new Set(char.buffs);
  const roomSpell = spells.some((method) =>
    AREA_TARGETS.includes(data.spells[spellOf(method)]?.tg ?? -1)
  );
  const mates = othersOf(state.saved, state.realm?.self?.name ?? state.selfName).filter(
    (one) => one.id !== rated.record?.id
  );

  return (
    <HuntDialog onClose={onClose} title={t('cards.hunting.edit.title', { name: rated.name })}>
      {saved && (
        <>
          <div className="hunt-form-row">
            <TextField
              label={t('cards.hunting.edit.name')}
              name="hunt-name"
              onChange={(name) => {
                // A character with no name is refused when saved, so an emptied field keeps the last one.
                if (name.trim() === '' || name.length > HUNT_SAVED_LIMITS.nameChars) return;
                store.editRated((record) => ({ ...record, name }));
              }}
              value={rated.name}
            />
            <button className="quiet" onClick={() => setDeleting(true)} type="button">
              {t('cards.hunting.edit.delete')}
            </button>
          </div>
          {deleting && (
            <div className="hunt-form-row hunt-confirm" role="alert">
              <span>{t('cards.hunting.edit.deleteAsk', { name: rated.name })}</span>
              <button
                className="primary destructive"
                data-action="hunt-delete"
                onClick={() => {
                  store.deleteRated();
                  onClose();
                }}
                type="button"
              >
                {t('cards.hunting.edit.deleteYes')}
              </button>
              <button className="quiet" onClick={() => setDeleting(false)} type="button">
                {t('cards.hunting.edit.deleteNo')}
              </button>
            </div>
          )}
          <h3>{t('cards.hunting.edit.sheet')}</h3>
          <div className="hunt-form-grid">
            <NumberField
              label={t('cards.hunting.edit.level')}
              name="hunt-level"
              onChange={(text) => edit({ level: Math.max(1, Math.trunc(numberOf(text))) }, true)}
              value={char.level}
            />
            {STAT_KEYS.map((stat) => (
              <NumberField
                key={stat}
                label={statWord(stat)}
                name={`hunt-${stat}`}
                onChange={(text) => edit({ base: { ...char.base, [stat]: numberOf(text) } }, true)}
                value={char.base[stat]}
              />
            ))}
            <NumberField
              label={t('cards.hunting.edit.hits')}
              name="hunt-hits"
              onChange={(text) => edit({ hp: numberOf(text) }, true)}
              value={char.hp}
            />
            <NumberField
              label={t('cards.hunting.edit.carried')}
              name="hunt-carried"
              onChange={(text) => edit({ carried: numberOf(text) })}
              value={char.carried}
            />
            <SelectField
              label={t('cards.hunting.edit.class')}
              name="hunt-class"
              onChange={(text) => edit({ cls: Number(text) }, true)}
              options={data.classes.map((one) => ({ value: String(one.n), label: one.name }))}
              value={String(char.cls ?? '')}
            />
            <SelectField
              label={t('cards.hunting.edit.race')}
              name="hunt-race"
              onChange={(text) => edit({ race: Number(text) }, true)}
              options={data.races.map((one) => ({ value: String(one.n), label: one.name }))}
              value={String(char.race ?? '')}
            />
            <SelectField
              label={t('cards.hunting.edit.align')}
              name="hunt-align"
              onChange={(text) => {
                if (isAlign(text)) edit({ align: text });
              }}
              options={[
                { value: 'good', label: t('cards.hunting.edit.alignGood') },
                { value: 'neutral', label: t('cards.hunting.edit.alignNeutral') },
                { value: 'evil', label: t('cards.hunting.edit.alignEvil') }
              ]}
              value={char.align ?? 'neutral'}
            />
          </div>
        </>
      )}
      {!saved && <p className="quiet-note">{t('cards.hunting.edit.selfSheet')}</p>}

      <h3>{t('cards.hunting.edit.fights')}</h3>
      <div className="hunt-form-grid">
        <SelectField
          label={t('cards.hunting.edit.attackWith')}
          name="hunt-attack"
          onChange={(text) => {
            const attack = choices.find((one) => one === text);
            if (attack !== undefined) edit({ attack });
          }}
          options={attacks}
          value={attacks.some((one) => one.value === char.attack) ? char.attack : 'auto'}
        />
        {heals.length > 0 && (
          <>
            <SelectField
              label={t('cards.hunting.edit.healWith')}
              name="hunt-heal"
              onChange={(text) => edit({ healSpell: numberOf(text) })}
              options={[
                { value: '0', label: t('cards.hunting.edit.healNone') },
                ...heals.map((n) => ({
                  value: String(n),
                  label: t('cards.hunting.edit.healSpell', {
                    spell: data.spells[n]?.name ?? String(n),
                    mana: data.spells[n]?.mana ?? 0
                  })
                }))
              ]}
              value={String(char.healSpell)}
            />
            <SelectField
              label={t('cards.hunting.edit.healWhen')}
              name="hunt-heal-mode"
              onChange={(text) => edit({ healMode: text === 'every' ? 'every' : 'needed' })}
              options={[
                { value: 'needed', label: t('cards.hunting.edit.healNeeded') },
                { value: 'every', label: t('cards.hunting.edit.healEveryMode') }
              ]}
              value={char.healMode}
            />
            {char.healMode === 'every' && (
              <NumberField
                label={t('cards.hunting.edit.healEvery')}
                name="hunt-heal-every"
                onChange={(text) => edit({ healEvery: Math.max(1, numberOf(text)) })}
                value={char.healEvery || HUNT_USUAL.healEvery}
              />
            )}
          </>
        )}
        <NumberField
          label={t('cards.hunting.edit.heal')}
          name="hunt-heal-round"
          onChange={(text) => edit({ heal: numberOf(text) })}
          value={char.heal}
        />
        <NumberField
          label={t('cards.hunting.edit.restFrom')}
          name="hunt-rest-from"
          onChange={(text) => edit({ restFrom: numberOf(text) })}
          value={char.restFrom || HUNT_USUAL.restFrom}
        />
        <NumberField
          label={t('cards.hunting.edit.restTo')}
          name="hunt-rest-to"
          onChange={(text) => edit({ restTo: numberOf(text) })}
          value={char.restTo || HUNT_USUAL.restTo}
        />
        <NumberField
          hint={t('cards.hunting.edit.fleeHint')}
          label={t('cards.hunting.edit.fleeAt')}
          name="hunt-flee"
          onChange={(text) => edit({ fleeAt: Math.max(0, numberOf(text)) })}
          value={char.fleeAt}
        />
        <NumberField
          hint={t('cards.hunting.edit.deathHint')}
          label={t('cards.hunting.edit.deathHours')}
          name="hunt-death-hours"
          onChange={(text) => edit({ deathHours: Math.max(0, numberOf(text)) })}
          value={char.deathHours || HUNT_USUAL.deathHours}
        />
        {sheet.maxMana > 0 && (
          <>
            <NumberField
              label={t('cards.hunting.edit.mpRest')}
              name="hunt-mp-rest"
              onChange={(text) => edit({ mpRest: text.trim() === '' ? null : numberOf(text) })}
              placeholder={String(sheet.mpRest)}
              value={char.mpRest ?? ''}
            />
            <CheckField
              checked={char.meditate}
              label={t('cards.hunting.edit.meditate')}
              name="hunt-meditate"
              onChange={(meditate) => edit({ meditate })}
            />
          </>
        )}
        {roomSpell && (
          <>
            <CheckField
              checked={char.drag}
              label={t('cards.hunting.edit.drag')}
              name="hunt-drag"
              onChange={(drag) => edit({ drag })}
            />
            <NumberField
              label={t('cards.hunting.edit.dragMax')}
              name="hunt-drag-max"
              onChange={(text) => edit({ dragMax: Math.max(2, numberOf(text)) })}
              value={char.dragMax || HUNT_USUAL.dragMax}
            />
          </>
        )}
        {sheet.weapon !== null && (
          <CheckField
            checked={char.smash}
            label={t('cards.hunting.sheet.smash')}
            name="hunt-smash"
            onChange={(smash) => edit({ smash })}
          />
        )}
        {(sheet.classStealth || sheet.raceStealth) && (
          <CheckField
            checked={char.backstab}
            label={t('cards.hunting.edit.backstab')}
            name="hunt-backstab"
            onChange={(backstab) => edit({ backstab })}
          />
        )}
      </div>

      <h3>{t('cards.hunting.edit.buffs')}</h3>
      <div className="hunt-form-grid">
        {buffs.map((n) => (
          <CheckField
            checked={kept.has(n)}
            key={n}
            label={`${data.spells[n]?.name ?? n} (${data.spells[n]?.sh ?? ''})`}
            name={`hunt-buff-${n}`}
            onChange={(on) =>
              edit({ buffs: on ? [...kept, n] : char.buffs.filter((one) => one !== n) })
            }
          />
        ))}
        <CheckField
          checked={char.buffsCast}
          label={t('cards.hunting.edit.buffsCast')}
          name="hunt-buffs-cast"
          onChange={(buffsCast) => edit({ buffsCast })}
        />
      </div>

      {mates.length > 0 && (
        <>
          <h3>{t('cards.hunting.edit.huntsWith')}</h3>
          <div className="hunt-form-grid">
            {mates.map((mate) => (
              <CheckField
                checked={rated.party.includes(mate.id)}
                key={mate.id}
                label={mate.name}
                name={`hunt-mate-${mate.id}`}
                onChange={(together) => store.setParty(mate.id, together)}
              />
            ))}
            <CheckField
              checked={char.backRank}
              label={t('cards.hunting.edit.backRank')}
              name="hunt-back-rank"
              onChange={(backRank) => edit({ backRank })}
            />
            <NumberField
              label={t('cards.hunting.edit.seenDmg')}
              name="hunt-seen-dmg"
              onChange={(text) => edit({ seenDmg: numberOf(text) })}
              placeholder={t('cards.hunting.edit.fromGear')}
              value={char.seenDmg || ''}
            />
            <NumberField
              label={t('cards.hunting.edit.seenBackstab')}
              name="hunt-seen-backstab"
              onChange={(text) => edit({ seenBackstab: numberOf(text) })}
              placeholder={t('cards.hunting.edit.fromGear')}
              value={char.seenBackstab || ''}
            />
          </div>
        </>
      )}

      {saved && (
        <>
          <h3>{t('cards.hunting.edit.adjHeading')}</h3>
          <p className="quiet-note">{t('cards.hunting.edit.adjNote')}</p>
          <div className="hunt-form-grid">
            {ADJ_KEYS.map((key) => (
              <NumberField
                key={key}
                label={adjWord(key)}
                name={`hunt-adj-${key}`}
                onChange={(text) => edit({ adj: { ...char.adj, [key]: numberOf(text) } })}
                value={char.adj[key]}
              />
            ))}
          </div>
        </>
      )}
    </HuntDialog>
  );
}
