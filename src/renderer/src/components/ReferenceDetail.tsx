import { SupplyControl, type SupplyList } from './SupplyControls';
import type { AcquireItem } from '../lib/acquire';
import { Fragment, useEffect, useMemo, useState } from 'react';
import EffectRows, { type EffectNames } from './EffectRows';
import EntityName, { type Inspect } from './EntityName';
import { NameList } from './Sentence';
import EntityNumber from './EntityNumber';
import MobAnswer from './MobAnswer';
import PlacesIn from './PlacesIn';
import RealmNames from './RealmNames';
import ItemFaceTabs from './ItemFaceTabs';
import { RarityBand, RaritySources } from './RarityRows';
import ReferenceFacts from './ReferenceFacts';
import { effectPairs, itemFaces, waysToGet, type ItemFace } from '../lib/itemFaces';
import { itemStrip } from '../lib/itemStrip';
import { tuning } from '../lib/tuning';
import { spreadText } from '../lib/figures';
import { t } from '../lib/i18n';
import type { MonsterRuleDoor } from '../lib/monsterRule';
import type { AlertRule } from '@shared/notifications';
import { NO_REFERRED_NAMES, type ReferredNames } from '@shared/abilities';
import type { RealmFamily } from '@shared/character';
import { classesListed } from '@shared/gear';
import { MAGERY } from '@shared/prowess';
import { GivenBy, SoldBy } from './ReferenceSources';
import SeenFace from './ReferenceSeen';
import { BesideCards } from './ReferenceBeside';
import SpellLearning from './SpellLearning';
import type { ItemSeen, ItemWorn } from '@shared/itemSeen';
import { roomsSeen } from '../lib/itemSightings';
import type { PopoverAnchor } from '../lib/popover';
import type { ShopPlace, WorldClass, WorldItem, WorldRace, WorldSpell } from '@shared/world';
import type { ItemRarity } from '@shared/rarity';
import {
  entryNumber,
  entryWord,
  statesOwnMagnitude,
  usesText,
  type ReferenceEntry
} from '../lib/reference';

function placedChoose(room: string): string {
  return t('cards.reference.item.placedChooseTitle', { room });
}

/**
 * A weapon's own numbers, first, because they are what the question is about.
 *
 * "Is this better than what I am holding" is damage and speed; the price and
 * the weight are the same two rows every item gets, after.
 */
function WeaponRows({ weapon }: { weapon: NonNullable<WorldItem['weapon']> }) {
  return (
    <>
      <dt>{t('cards.reference.item.weapon.damageLabel')}</dt>
      <dd>
        {weapon.min}–{weapon.max}
      </dd>
      {weapon.speed !== undefined && (
        <>
          <dt>{t('cards.reference.item.weapon.speedLabel')}</dt>
          {/* The realm's own units, and lower is faster. Left as the number
              because the units are what a player compares two weapons in. */}
          <dd>{weapon.speed}</dd>
        </>
      )}
      {weapon.strength !== undefined && (
        <>
          <dt>{t('cards.reference.item.weapon.needsLabel')}</dt>
          <dd>{t('cards.reference.item.weapon.needsStrength', { strength: weapon.strength })}</dd>
        </>
      )}
      {weapon.type !== undefined && (
        <>
          <dt>{t('cards.reference.item.weapon.skillLabel')}</dt>
          <dd>{weapon.type}</dd>
        </>
      )}
    </>
  );
}

function ArmourRows({ armour }: { armour: NonNullable<WorldItem['armour']> }) {
  return (
    <>
      {(armour.ac !== undefined || armour.dr !== undefined) && (
        <>
          <dt>{t('cards.reference.item.armour.stopsLabel')}</dt>
          <dd>
            {armour.ac !== undefined &&
              t('cards.reference.item.armour.acFigure', { ac: armour.ac })}
            {armour.ac !== undefined && armour.dr !== undefined && ' · '}
            {armour.dr !== undefined &&
              t('cards.reference.item.armour.drFigure', { dr: armour.dr })}
          </dd>
        </>
      )}
      {armour.material !== undefined && armour.material !== 'none' && (
        <>
          <dt>{t('cards.reference.item.armour.madeOfLabel')}</dt>
          <dd>{armour.material}</dd>
        </>
      )}
    </>
  );
}

/**
 * What one item is, by what kind of item it is.
 *
 * Armour is not a weapon is not a scroll, and each kind leads with its own
 * numbers: a weapon with its damage, armour with what it stops, a scroll or
 * potion with how many uses it has. The rows every item shares — price,
 * weight, where it comes from — follow. A kind the realm did not name shows
 * only those, and says so rather than inventing a heading.
 */
/**
 * The classes or races an item names as the only ones that may use it
 * (`WorldItem.classes`, `races`), each a way into its own row. An id the
 * realm's table does not name is drawn as its number: it still restricts.
 */
function AllowedRow({
  label,
  hint,
  ids,
  table,
  onName
}: {
  label: string;
  hint: string;
  ids: readonly number[] | undefined;
  table: Record<number, string>;
  onName: Inspect | null;
}) {
  if (ids === undefined || ids.length === 0) return null;
  return (
    <>
      <dt title={hint}>{label}</dt>
      <dd>
        <NameList
          draw={(id) => {
            const name = table[id];
            return name === undefined ? (
              t('cards.reference.item.effectReference', { value: id })
            ) : (
              <EntityName inspect={onName} name={name} />
            );
          }}
          items={ids}
        />
      </dd>
    </>
  );
}

function ItemDetail({
  item,
  rarity,
  seen,
  worn,
  level,
  realm,
  names,
  shopPlaces,
  onRoom,
  onPlayer,
  onResize,
  supplies,
  onAcquire,
  stripped
}: {
  /** Whether the strip of facts over the faces states anything. */
  stripped: boolean;
  item: WorldItem;
  rarity: ItemRarity | null;
  seen: readonly ItemSeen[];
  worn: readonly ItemWorn[];
  level: number | null;
  realm: RealmFamily | null;
  names: EffectNames;
  shopPlaces: Record<string, ShopPlace>;
  onRoom: ((map: number, room: number) => void) | null;
  onPlayer: ((name: string, anchor: PopoverAnchor) => void) | null;
  onResize: (() => void) | null;
  supplies: SupplyList | null;
  onAcquire: AcquireItem | null;
}) {
  const sightings = roomsSeen(seen) + worn.length;
  const faces = itemFaces(item, {
    sightings,
    rarity,
    acquirable: onAcquire !== null,
    supplied: supplies !== null
  });
  const [picked, setPicked] = useState<ItemFace | null>(null);
  const face = picked !== null && faces.includes(picked) ? picked : (faces[0] ?? null);
  // The slide-out is placed against its measured size, and a face is a different size.
  useEffect(() => {
    onResize?.();
  }, [face, onResize]);
  if (face === null) {
    return stripped ? null : <div className="empty">{t('cards.reference.item.noDetail')}</div>;
  }

  return (
    <>
      {faces.length > 1 && (
        <ItemFaceTabs
          counts={{ get: waysToGet(item), seen: sightings }}
          face={face}
          faces={faces}
          onFace={setPicked}
        />
      )}
      {face === 'seen' ? (
        <SeenFace
          level={level}
          onPlayer={onPlayer}
          onResize={onResize}
          onRoom={onRoom}
          seen={seen}
          worn={worn}
        />
      ) : (
        <dl className="readout" data-face={face}>
          {face === 'stats' && (
            <>
              {item.weapon && <WeaponRows weapon={item.weapon} />}
              {item.armour && <ArmourRows armour={item.armour} />}
              <EffectRows names={names} pairs={effectPairs(item)} realm={realm} table="item" />
              {item.uses !== undefined && (
                <>
                  <dt>{t('cards.reference.item.usesLabel')}</dt>
                  {/* `-1` is the realm saying for ever, drawn as a word. */}
                  <dd>{usesText(item.uses)}</dd>
                </>
              )}
              <AllowedRow
                hint={t('cards.reference.item.allowedClassesHint')}
                ids={classesListed(item)}
                label={t('cards.reference.item.allowedClassesLabel')}
                onName={names.onName}
                table={names.classNames}
              />
              <AllowedRow
                hint={t('cards.reference.item.allowedRacesHint')}
                ids={item.races}
                label={t('cards.reference.item.allowedRacesLabel')}
                onName={names.onName}
                table={names.raceNames}
              />
              {rarity !== null && <RarityBand rarity={rarity} />}
            </>
          )}
          {face === 'get' && (
            <>
              {onAcquire !== null && (
                <>
                  <dt>{t('cards.reference.item.acquireLabel')}</dt>
                  <dd>
                    <button
                      className="lookup"
                      onClick={() => onAcquire({ id: item.id, name: item.name })}
                      title={t('cards.reference.item.acquireTitle')}
                      type="button"
                    >
                      {t('cards.reference.item.acquireButton')}
                    </button>
                  </dd>
                </>
              )}
              {item.shops && item.shops.length > 0 && (
                <>
                  <dt>{t('cards.reference.item.soldByLabel')}</dt>
                  <SoldBy onRoom={onRoom} places={shopPlaces} shops={item.shops} />
                </>
              )}
              {item.mobs && item.mobs.length > 0 && (
                <>
                  <dt>{t('cards.reference.item.droppedByLabel')}</dt>
                  <RealmNames names={item.mobs} onName={names.onName} />
                </>
              )}
              {item.from && item.from.length > 0 && (
                <>
                  <dt>{t('cards.reference.item.givenByLabel')}</dt>
                  <GivenBy from={item.from} onName={names.onName} onRoom={onRoom} />
                </>
              )}
              {item.placed !== undefined && (
                <>
                  <dt title={t('cards.reference.item.placedHint')}>
                    {item.placed.fixed === true
                      ? t('cards.reference.item.placedFixedLabel')
                      : t('cards.reference.item.placedLabel')}
                  </dt>
                  <PlacesIn
                    choose={placedChoose}
                    more={item.placed.more}
                    onResize={onResize}
                    onRoom={onRoom}
                    spawns={item.placed.groups}
                  />
                </>
              )}
              {rarity !== null && <RaritySources rarity={rarity} />}
              {item.price !== undefined && (
                <>
                  <dt>{t('cards.room.shop.columnPrice')}</dt>
                  <dd>{t('cards.reference.item.priceNote', { price: item.price })}</dd>
                </>
              )}
            </>
          )}
          {face === 'auto' && supplies !== null && (
            <SupplyControl
              name={item.name}
              places={shopPlaces}
              shops={item.shops ?? []}
              supplies={supplies}
            />
          )}
        </dl>
      )}
    </>
  );
}

/**
 * How much a spell does, as one figure or a spread.
 *
 * The realm states `MinBase` and `MaxBase`; a buff sets them equal and a damage
 * spell states a spread, so the two cases are one field drawn two ways rather
 * than a guess at which kind of spell this is. Negative is kept — 167 spells
 * state one, and a debuff drawn as a bonus would be the wrong sign on the one
 * number a reader is looking at.
 */
function spellPower(spell: WorldSpell): string | null {
  if (spell.power === undefined) return null;
  return spreadText(...spell.power);
}

/**
 * How a spell's power grows with level.
 *
 * One sentence where the two halves agree, which is nearly always, and both
 * where they do not — the realm keeps `MinInc` and `MaxInc` apart and a card
 * that printed one of them as both would be inventing the agreement.
 */
function spellGrowth(spell: WorldSpell): string | null {
  const { minGrowth, maxGrowth } = spell;
  const rate = (pair: [number, number]): string =>
    pair[0] === 1
      ? t('cards.reference.spell.growsPerLevel', { amount: pair[1] })
      : t('cards.reference.spell.growsPerLevels', { amount: pair[1], levels: pair[0] });
  if (minGrowth !== undefined && maxGrowth !== undefined) {
    return minGrowth[0] === maxGrowth[0] && minGrowth[1] === maxGrowth[1]
      ? rate(minGrowth)
      : t('cards.reference.spell.growsSplit', { low: rate(minGrowth), high: rate(maxGrowth) });
  }
  if (minGrowth !== undefined) return rate(minGrowth);
  if (maxGrowth !== undefined) return rate(maxGrowth);
  return null;
}

/** The word for a magery type; a type the server does not name keeps its number. */
function mageryWord(type: number): string {
  switch (type) {
    case MAGERY.mage:
      return t('cards.reference.spell.magery.mage');
    case MAGERY.priest:
      return t('cards.reference.spell.magery.priest');
    case MAGERY.druid:
      return t('cards.reference.spell.magery.druid');
    case MAGERY.bard:
      return t('cards.reference.spell.magery.bard');
    case MAGERY.mystic:
      return t('cards.reference.spell.magery.mystic');
    default:
      return t('cards.reference.spell.magery.other', { type });
  }
}

/**
 * Which kind of caster a spell is for and the least magery level, as `Mage 1`;
 * null for type 0, which every class passes. Level 0 is the type alone: 153 of
 * MajorMUD's typed spells (harm, bless) ask none, and every caster has 1.
 */
function spellMagery(spell: WorldSpell): string | null {
  const type = spell.mageryType ?? MAGERY.none;
  if (type === MAGERY.none) return null;
  const magery = mageryWord(type);
  const level = spell.mageryLevel ?? 0;
  return level === 0 ? magery : t('cards.reference.spell.mageryLevel', { magery, level });
}

function SpellDetail({
  spell,
  level,
  realm,
  names,
  shopPlaces,
  onRoom
}: {
  spell: WorldSpell;
  level: number | null;
  realm: RealmFamily | null;
  names: EffectNames;
  shopPlaces: Record<string, ShopPlace>;
  onRoom: ((map: number, room: number) => void) | null;
}) {
  // Unknown level is not "too high": a character whose stat sheet has not
  // arrived must not read every spell as out of reach.
  const reach = spell.level === undefined || level === null ? null : level >= spell.level;
  const power = spellPower(spell);
  const grows = spellGrowth(spell);
  const magery = spellMagery(spell);
  return (
    <dl className="readout">
      {/*
        What casting it does, above what it costs: the effect is the reason to
        look a spell up and the mana is the reason not to cast it. 1,984 of the
        realm's spells carry these and none of them reached a card before
        format 14.
      */}
      <EffectRows
        magnitudeElsewhere={statesOwnMagnitude(spell)}
        names={names}
        pairs={spell.abilities ?? []}
        realm={realm}
        table="spell"
      />
      {power !== null && (
        <>
          <dt>{t('cards.reference.spell.powerLabel')}</dt>
          <dd>{power}</dd>
        </>
      )}
      {grows !== null && (
        <>
          <dt>{t('cards.reference.spell.growsLabel')}</dt>
          <dd>{grows}</dd>
        </>
      )}
      {spell.cap !== undefined && (
        <>
          {/* The realm's own word and its own number, uninterpreted: what a
              cap bounds is not stated anywhere, and `way of the owl` carries
              one of 114 over a power that never moves. */}
          <dt>{t('cards.reference.spell.capLabel')}</dt>
          <dd>{spell.cap}</dd>
        </>
      )}
      {spell.short !== undefined && (
        <>
          <dt>{t('cards.reference.spell.castAsLabel')}</dt>
          <dd>{t('cards.reference.spell.castAs', { shortName: spell.short })}</dd>
        </>
      )}
      {magery !== null && (
        <>
          <dt>{t('cards.reference.class.mageryLabel')}</dt>
          <dd>{magery}</dd>
        </>
      )}
      <AllowedRow
        hint={t('cards.reference.spell.castersHint')}
        ids={spell.casters}
        label={t('cards.reference.item.allowedClassesLabel')}
        onName={names.onName}
        table={names.classNames}
      />
      {spell.level !== undefined && (
        <>
          <dt>{t('cards.vitals.labels.level')}</dt>
          <dd>
            {spell.level}
            {reach === false && (
              <span className="quiet">{t('cards.reference.spell.outOfReachNote')}</span>
            )}
          </dd>
        </>
      )}
      {spell.mana !== undefined && (
        <>
          <dt>{t('cards.alerts.vitals.manaLabel')}</dt>
          <dd>{spell.mana}</dd>
        </>
      )}
      {(spell.duration !== undefined || spell.durationGrowth !== undefined) && (
        <>
          <dt>{t('cards.reference.spell.lastsLabel')}</dt>
          <dd>
            {spell.duration ?? '—'}
            {spell.durationGrowth !== undefined && (
              <span className="quiet">
                {' '}
                {spell.durationGrowth[0] === 1
                  ? t('cards.reference.spell.growsPerLevel', { amount: spell.durationGrowth[1] })
                  : t('cards.reference.spell.growsPerLevels', {
                      amount: spell.durationGrowth[1],
                      levels: spell.durationGrowth[0]
                    })}
              </span>
            )}
          </dd>
        </>
      )}
      <SpellLearning onName={names.onName} onRoom={onRoom} shopPlaces={shopPlaces} spell={spell} />
    </dl>
  );
}

/**
 * A race's six stat ranges and what it is worth per level.
 *
 * The ranges are the whole point: a race's *ceiling* is what decides whether a
 * class is a plan or a mistake, and it is the one fact `look <player>` prints
 * the word for and says nothing about. Drawn only where the realm states both
 * ends — see `WorldRace`.
 */
function RaceDetail({
  race,
  realm,
  names
}: {
  race: WorldRace;
  realm: RealmFamily | null;
  names: EffectNames;
}) {
  /*
   * Six literal `t()` calls rather than a loop over key strings: the coverage
   * test reads the literal directly after `t(`, so a computed key is a key it
   * cannot see used — and a stat label that silently stopped existing would
   * draw as its own key name beside a number.
   */
  const stats: Array<[string, [number, number] | undefined]> = [
    [t('cards.reference.race.int'), race.int],
    [t('cards.reference.race.wil'), race.wil],
    [t('cards.reference.race.str'), race.str],
    [t('cards.reference.race.hea'), race.hea],
    [t('cards.reference.race.agl'), race.agl],
    [t('cards.reference.race.chm'), race.chm]
  ];
  return (
    <dl className="readout">
      {stats.map(([label, span]) =>
        span === undefined ? null : (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{t('cards.reference.race.span', { low: span[0], high: span[1] })}</dd>
          </Fragment>
        )
      )}
      {race.hpPerLevel !== undefined && (
        <>
          <dt>{t('cards.reference.race.hpPerLevelLabel')}</dt>
          <dd>{t('cards.reference.race.hpPerLevel', { hp: race.hpPerLevel })}</dd>
        </>
      )}
      {race.expTable !== undefined && (
        <>
          <dt>{t('cards.reference.race.expLabel')}</dt>
          <dd>{t('cards.reference.race.exp', { percent: race.expTable })}</dd>
        </>
      )}
      {/*
        What the race grants — format 14, and the half the stat ranges cannot
        state: a Dwarf's infravision, a Kang's poison immunity, a Halfling's
        dodge. Last, because the ranges are what a person choosing a race reads
        first and these are what they read second.
      */}
      <EffectRows names={names} pairs={race.abilities ?? []} realm={realm} table="race" />
    </dl>
  );
}

/**
 * A class, in the three facts the realm states unambiguously.
 *
 * Narrower than the table behind it on purpose: see `WorldClass`. A class that
 * casts nothing simply has no magery row, rather than one reading zero.
 */
function ClassDetail({
  className,
  realm,
  names
}: {
  className: WorldClass;
  realm: RealmFamily | null;
  names: EffectNames;
}) {
  return (
    <dl className="readout">
      {className.magery !== undefined && (
        <>
          <dt>{t('cards.reference.class.mageryLabel')}</dt>
          <dd>{className.magery}</dd>
        </>
      )}
      {className.combat !== undefined && (
        <>
          <dt>{t('cards.reference.class.combatLabel')}</dt>
          <dd>{className.combat}</dd>
        </>
      )}
      {className.expTable !== undefined && (
        <>
          <dt>{t('cards.reference.race.expLabel')}</dt>
          <dd>{t('cards.reference.race.exp', { percent: className.expTable })}</dd>
        </>
      )}
      {/*
        What the class grants — format 14. `magery` and `combat` above are two
        positions on a scale; this is the list of things the class can actually
        do, and it is what distinguishes a Thief from a Bard.
      */}
      <EffectRows names={names} pairs={className.abilities ?? []} realm={realm} table="class" />
    </dl>
  );
}

export interface ReferenceDetailProps {
  entry: ReferenceEntry;
  /** What the realm says this character can do, for the "can I cast it" mark. */
  level: number | null;
  /**
   * Which engine the character is on, because three ability ids mean different
   * things on GreaterMUD and stock — `15` is `GypsyFortune` on one and
   * `Alterhunger` on the other, and the ids above 187 exist on GreaterMUD only.
   * Null before the realm has named itself, which reads as stock: naming a
   * GreaterMUD-only id on a realm that may not have it would be the invented
   * vocabulary this whole module refuses.
   */
  realm?: RealmFamily | null;
  /**
   * The realm's class table by id, for `ClassOk` — the one ability whose value
   * names a class rather than counting something. Empty by default, which draws
   * the bare id: an unnamed class is still a real restriction, and hiding it
   * would make a restricted item look usable by anyone.
   */
  classNames?: Record<number, string>;
  /** The realm's race table by id, for an item's race restriction. Empty draws the bare id. */
  raceNames?: Record<number, string>;
  /** The rows the effects point at, by table and id. See `WorldLookup.referred`. */
  referred?: ReferredNames;
  /**
   * Where each shop that sells one of these items is, by the shop's name
   * lower-cased. Empty by default, which leaves every `Sold by` name as the
   * text it has always been — the honest reading for a surface that has not
   * been given the join. See `ShopPlace`.
   */
  shopPlaces?: Record<string, ShopPlace>;
  /**
   * Open the route panel on a room. Null where there is no panel to open — a
   * card on a pinned float, whose route panel belongs to the shown character —
   * and a null callback leaves the shop as text, because a control bound to
   * nowhere is worse than none.
   */
  onRoom?: ((map: number, room: number) => void) | null;
  /**
   * Open the realm's answer about a name, beside the element that was clicked
   * — the monsters in `Dropped by`. Null leaves them as text.
   */
  onName?: Inspect | null;
  /** Open the player card on a player seen wearing an item. Null leaves the name as text. */
  onPlayer?: ((name: string, anchor: PopoverAnchor) => void) | null;
  /**
   * That the detail has become a different size on its own account — a spawn
   * group opened into its rooms.
   *
   * Null on a card, whose box is fixed and whose body scrolls; the slide-out
   * panel passes one, because it is *placed* against its measured size and a
   * disclosure that grows it would otherwise leave it hanging off the bottom of
   * the window. The Player flyout's faces are in its `measure` list for exactly
   * this, and this is the same fact from a component that owns the state.
   */
  onResize?: (() => void) | null;
  /** Asks the monster about a word it answers to. Null draws the words as text. */
  onAsk?: ((word: string) => void) | null;
  /**
   * This character's supplies list and the write, for the *Keep in pack*
   * controls on an item. Null where there is no character to write for — a
   * card on a pinned float, whose list belongs to somebody else — and the
   * controls are then not drawn, because a control bound to nowhere is worse
   * than none.
   */
  supplies?: SupplyList | null;
  /**
   * The monster rules of the character this card belongs to, for a monster's
   * Settings face. Null for `supplies`' reason, and the face is not offered.
   */
  rules?: MonsterRuleDoor | null;
  /** The alert rows in force, for the bell on a boss's regen time. Null draws none. */
  alertRules?: readonly AlertRule[] | null;
  /**
   * Go and get this item (*Acquire item*). Null where there is no shown
   * character to send, for `supplies`' reason, and the button is not drawn.
   */
  onAcquire?: AcquireItem | null;
  /**
   * Whether to draw the name row.
   *
   * False inside the slide-out panel, whose own heading carries the name — a
   * panel's heading has to stay put now that it holds the pin, the close glyph
   * and the drag grip, and the body below it scrolls. Two name rows, one of
   * them scrolling away, would say the same word twice and only sometimes.
   */
  heading?: boolean;
  /**
   * Whether to draw the worn pieces an item is compared with under it. False
   * inside the slide-out panel, which draws them as cards beside itself.
   */
  besideInline?: boolean;
}

/**
 * The realm's whole answer about one thing: the name, what kind of thing it
 * is, and the rows that kind of thing has.
 *
 * One component shared by the Reference card and the slide-out a clicked name
 * opens, so the two cannot drift: what a player reads beside the name they
 * clicked is exactly what they would read by typing it into the card.
 */
export default function ReferenceDetail({
  entry,
  level,
  realm = null,
  classNames = {},
  raceNames = {},
  referred = NO_REFERRED_NAMES,
  shopPlaces = {},
  onRoom = null,
  onName = null,
  onPlayer = null,
  onResize = null,
  onAsk = null,
  supplies = null,
  rules = null,
  alertRules = null,
  onAcquire = null,
  heading = true,
  besideInline = true
}: ReferenceDetailProps) {
  const names: EffectNames = { classNames, raceNames, referred, onName };
  const strip = useMemo(
    () => ({
      family: realm,
      classNames,
      raceNames,
      referred,
      namesShown: tuning().restrictionNamesShown
    }),
    [realm, classNames, raceNames, referred]
  );
  const stripped =
    entry.kind === 'item' && itemStrip(entry.item, entry.blocked, strip, t).length > 0;
  return (
    <div
      className="reference-detail"
      data-kind={entry.kind === 'item' ? (entry.item.kind ?? 'item') : entry.kind}
    >
      {heading && (
        <div className="reference-name">
          {entry.name}
          <span className="chip quiet">{entryWord(entry)}</span>
          {/* The realm's own number, last in the heading: it identifies the
              row rather than describing the thing, which is what a reader
              wants once they have decided this is the right thing. */}
          <EntityNumber of={entryNumber(entry)} />
        </div>
      )}
      {entry.kind === 'mob' ? (
        <MobAnswer
          alertRules={alertRules}
          door={rules}
          entry={entry}
          names={names}
          onAsk={onAsk}
          onResize={onResize}
          onRoom={onRoom}
          realm={realm}
          strip={strip}
        />
      ) : (
        <ReferenceFacts entry={entry} names={strip} />
      )}
      {entry.kind === 'item' && (
        <ItemDetail
          item={entry.item}
          key={entry.item.id}
          rarity={entry.rarity}
          seen={entry.seen}
          worn={entry.worn}
          level={level}
          names={names}
          onResize={onResize}
          onRoom={onRoom}
          onPlayer={onPlayer}
          realm={realm}
          shopPlaces={shopPlaces}
          supplies={supplies}
          onAcquire={onAcquire}
          stripped={stripped}
        />
      )}
      {besideInline && entry.kind === 'item' && entry.beside !== null && (
        <div className="reference-beside inline">
          <BesideCards
            beside={entry.beside}
            item={entry.item}
            names={{ family: realm, classNames, referred }}
          />
        </div>
      )}
      {entry.kind === 'spell' && (
        <SpellDetail
          level={level}
          names={names}
          onRoom={onRoom}
          realm={realm}
          shopPlaces={shopPlaces}
          spell={entry.spell}
        />
      )}
      {entry.kind === 'race' && <RaceDetail names={names} race={entry.race} realm={realm} />}
      {entry.kind === 'class' && (
        <ClassDetail className={entry.className} names={names} realm={realm} />
      )}
    </div>
  );
}
