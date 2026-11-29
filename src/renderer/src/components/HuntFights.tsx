import { memo, useMemo } from 'react';

import CardTable, { type Column } from './CardTable';
import EntityName, { type Inspect } from './EntityName';
import { keepFocus } from '../lib/focus';
import type { SwapsState } from '../lib/huntPlanState';
import type { HuntPlanStore } from '../lib/huntPlanStore';
import { activeGear } from '../lib/huntRated';
import { paceOf, worstRound, type LairRow } from '../lib/huntRows';
import type { HuntView } from '../lib/huntView';
import { every, fmt, itemSummary, methodWord, NONE, pct, slotWord } from '../lib/huntWords';
import { tuning } from '../lib/tuning';
import { t } from '../lib/i18n';
import type { HuntSlotId } from '@shared/huntCharacter';
import {
  index,
  isEvil,
  isLairGroup,
  mobAbil,
  type HuntData,
  type HuntItem
} from '@shared/huntData';
import type { HuntLairRow } from '@shared/huntLair';
import type { HuntPartyRow } from '@shared/huntParty';
import type { HuntSheet } from '@shared/huntSheet';
import type { SessionId } from '@shared/ipc';
import { UNKNOWN } from '@shared/template';

/** Abilities a monster's row says: the magic a weapon needs, the dodge, spell immunity, anti-magic. */
const ABIL_NEEDS_MAGIC = 28;
const ABIL_DODGE = 34;
const ABIL_SPELL_IMMUNE = 139;
const ABIL_ANTI_MAGIC = 51;

type FightRow = HuntLairRow | HuntPartyRow;

function flagsOf(mob: FightRow['mob'], share: number): string[] {
  const flags: string[] = [];
  if (isEvil(mob)) flags.push(t('cards.hunting.fight.flag.evil'));
  if (mob.und) flags.push(t('cards.hunting.fight.flag.undead'));
  const magic = mobAbil(mob, ABIL_NEEDS_MAGIC);
  if (magic) flags.push(t('cards.hunting.fight.flag.needsMagic', { level: magic }));
  const immune = mobAbil(mob, ABIL_SPELL_IMMUNE);
  if (immune) flags.push(t('cards.hunting.fight.flag.spellImmune', { level: immune }));
  if (mobAbil(mob, ABIL_ANTI_MAGIC) !== null) flags.push(t('cards.hunting.fight.flag.antiMagic'));
  if (mob.lim) {
    flags.push(
      t('cards.hunting.fight.flag.limit', {
        count: mob.lim,
        share: share * 100 < 1 ? '<1' : Math.round(share * 100)
      })
    );
  }
  return flags;
}

/** The chance to land a blow or a cast on one monster, and what a round of it is made of. */
function landOf(D: HuntData, row: LairRow, fight: FightRow): { land: string; blows: string } {
  if (fight.out.immune) return { land: t('cards.hunting.fight.immune'), blows: NONE };
  if (row.a.method === 'party') {
    return { land: t('cards.hunting.fight.party'), blows: t('cards.hunting.fight.everyMember') };
  }
  const { cast, best } = fight.out;
  if (cast !== null && cast !== undefined) {
    return {
      land:
        cast.fullResist > 0
          ? t('cards.hunting.fight.castResisted', { chance: cast.chance, resist: cast.fullResist })
          : t('cards.hunting.fight.cast', { chance: cast.chance }),
      blows: t('cards.hunting.fight.casts', {
        casts: cast.casts,
        each: cast.perCast,
        mana: cast.mana
      })
    };
  }
  if (best === null) return { land: UNKNOWN, blows: UNKNOWN };
  const swings = { swings: best.swings.toFixed(1), each: best.avgHit };
  return {
    land: t('cards.hunting.fight.swing', {
      method: methodWord(D, row.a.method),
      chance: best.hitPct
    }),
    blows:
      best.crit > 0
        ? t('cards.hunting.fight.blowsCrit', { ...swings, crit: best.crit, critHit: best.avgCrit })
        : t('cards.hunting.fight.blows', swings)
  };
}

function fightColumns(D: HuntData, row: LairRow, inspect: Inspect | undefined): Column<FightRow>[] {
  const casting = row.a.rows.some((one) => one.out.cast !== null && one.out.cast !== undefined);
  return [
    {
      id: 'monster',
      label: t('cards.hunting.fight.columns.monster'),
      value: (one) => one.mob.name,
      cell: (one) => {
        const flags = flagsOf(one.mob, one.share);
        return (
          <span className="hunt-mob">
            <EntityName inspect={inspect} name={one.mob.name} />
            <small>
              #{one.mob.n}
              {flags.length > 0 ? ` · ${flags.join(', ')}` : ''}
            </small>
          </span>
        );
      }
    },
    {
      id: 'exp',
      label: t('cards.hunting.fight.columns.exp'),
      numeric: true,
      value: (one) => one.exp,
      cell: (one) => fmt(one.exp)
    },
    {
      id: 'hits',
      label: t('cards.hunting.fight.columns.hits'),
      numeric: true,
      value: (one) => one.mob.hp
    },
    {
      id: 'armour',
      label: t('cards.hunting.fight.columns.armour'),
      numeric: true,
      unsortable: true,
      value: (one) => one.mob.ac,
      cell: (one) => {
        const dodge = mobAbil(one.mob, ABIL_DODGE);
        const base = `${one.mob.ac}/${one.mob.dr}`;
        const dodged = dodge ? t('cards.hunting.fight.dodge', { armour: base, dodge }) : base;
        return casting
          ? t('cards.hunting.fight.magicRes', { armour: dodged, mr: one.mob.mr })
          : dodged;
      }
    },
    {
      id: 'land',
      label: t('cards.hunting.fight.columns.land'),
      unsortable: true,
      value: (one) => landOf(D, row, one).land,
      // What a round is made of sits under the chance, so the table stays as narrow as the panel.
      cell: (one) => {
        const { land, blows } = landOf(D, row, one);
        return (
          <span className="hunt-mob">
            {land}
            <small>
              {one.surprise > 0
                ? t('cards.hunting.fight.withBackstab', {
                    blows,
                    backstab: Math.round(one.surprise)
                  })
                : blows}
            </small>
          </span>
        );
      }
    },
    {
      id: 'dealt',
      label: t('cards.hunting.fight.columns.dealt'),
      numeric: true,
      value: (one) => (one.out.immune ? 0 : one.out.avg)
    },
    {
      id: 'rounds',
      label: t('cards.hunting.fight.columns.rounds'),
      numeric: true,
      value: (one) => (one.rtk > 0 ? one.rtk : null),
      cell: (one) => (one.rtk > 0 ? one.rtk.toFixed(1) : NONE)
    },
    {
      id: 'taken',
      label: t('cards.hunting.fight.columns.taken'),
      numeric: true,
      value: (one) => one.dmg.avg,
      cell: (one) =>
        one.dmg.spell > tuning().huntSpellShown
          ? t('cards.hunting.fight.takenSpell', {
              taken: one.dmg.avg.toFixed(1),
              spell: one.dmg.spell.toFixed(0)
            })
          : one.dmg.avg.toFixed(1)
    }
  ];
}

interface SwapRow {
  readonly slot: HuntSlotId;
  readonly worn: HuntItem | undefined;
  readonly tries: readonly { readonly item: HuntItem; readonly change: number }[];
}

/** What a hunt costs at a lair, figure by figure. */
function Figures({ row, sheet }: { row: LairRow; sheet: HuntSheet }) {
  const { a } = row;
  const pace = paceOf(a);
  const worst = worstRound(a);
  const risk = 'risk' in a ? a.risk : undefined;
  const drag = 'drag' in a ? a.drag : undefined;
  // One room is a fight each time it is back; a lair group is its rooms.
  const group = isLairGroup(row.lair);
  // A monster on a clock of hours is fought less than once an hour, which a whole number says as 0.
  const count = (n: number): number => (group ? Math.round(n) : Number(n.toFixed(2)));
  return (
    <dl className="readout">
      {pace !== null && (
        <>
          <dt>
            {group ? t('cards.hunting.fight.lairsAnHour') : t('cards.hunting.fight.fightsAnHour')}
          </dt>
          <dd>
            {Number.isFinite(pace.supply)
              ? t('cards.hunting.fight.lairsOfSupply', {
                  lairs: count(pace.lairsPerHour),
                  supply: count(pace.supply)
                })
              : count(pace.lairsPerHour)}
          </dd>
        </>
      )}
      <dt>{t('cards.hunting.fight.roundsToKill')}</dt>
      <dd>
        {a.rtk > 0
          ? t('cards.hunting.fight.roundsValue', {
              rounds: a.rtk.toFixed(2),
              dealt: Math.round(a.dmgOut),
              hits: Math.round(a.avgHP)
            })
          : UNKNOWN}
      </dd>
      <dt>{t('cards.hunting.fight.takenARound')}</dt>
      <dd>{t('cards.hunting.fight.takenValue', { taken: a.avgDmg.toFixed(1) })}</dd>
      {pace !== null && (
        <>
          <dt>
            {group ? t('cards.hunting.fight.hitsLost') : t('cards.hunting.fight.hitsLostFight')}
          </dt>
          <dd>
            {pace.restPerLair > 0
              ? t('cards.hunting.fight.hitsLostRest', {
                  lost: Math.round(pace.hpLost),
                  hits: sheet.hp,
                  seconds: Math.round(pace.restPerLair)
                })
              : t('cards.hunting.fight.hitsLostNoRest', {
                  lost: Math.round(pace.hpLost),
                  hits: sheet.hp
                })}
          </dd>
        </>
      )}
      <dt>{t('cards.hunting.fight.worstRound')}</dt>
      <dd>
        {t('cards.hunting.fight.worstValue', {
          worst: Math.round(worst),
          share: sheet.hp > 0 ? pct(worst / sheet.hp) : UNKNOWN
        })}
      </dd>
      {risk !== undefined && (
        <>
          <dt>{t('cards.hunting.detail.dying')}</dt>
          <dd>
            {t('cards.hunting.fight.dyingValue', {
              often: every(risk.deathsPerHour),
              hits: Math.round(risk.hp0),
              share: (risk.perLair * 100).toFixed(risk.perLair < 0.1 ? 1 : 0)
            })}
            {risk.walkIn.length > 0 &&
              ` ${t('cards.hunting.fight.walkIn', {
                names: [...new Set(risk.walkIn.map((one) => one.name))].join(', '),
                from: [...new Set(risk.walkIn.map((one) => one.from))].slice(0, 2).join(', ')
              })}`}
            {a.reason === 'deadly' &&
              'wouldPay' in a &&
              a.wouldPay !== undefined &&
              ` ${t('cards.hunting.fight.wouldPay', { exp: fmt(a.wouldPay) })}`}
          </dd>
        </>
      )}
      {a.method === 'party' && (
        <>
          <dt>{t('cards.hunting.fight.partyLabel')}</dt>
          <dd>
            {a.limitedBy === undefined
              ? a.party.join(', ')
              : t('cards.hunting.fight.partyPace', {
                  names: a.party.join(', '),
                  slowest: a.limitedBy
                })}
          </dd>
        </>
      )}
      {drag !== undefined && (
        <>
          <dt>{t('cards.hunting.fight.dragging')}</dt>
          <dd>
            {t('cards.hunting.fight.draggingValue', {
              mobs: drag.mobs.toFixed(1),
              rooms: drag.rooms,
              follow: pct(drag.follow),
              lost: Math.round(drag.walkLoss)
            })}
          </dd>
        </>
      )}
      {pace !== null && pace.mpSpent > 0 && (
        <>
          <dt>{t('cards.hunting.fight.manaSpent')}</dt>
          <dd>
            {pace.medPerLair > 0
              ? t('cards.hunting.fight.manaWait', {
                  mana: Math.round(pace.mpSpent),
                  seconds: Math.round(pace.medPerLair)
                })
              : t('cards.hunting.fight.manaBack', { mana: Math.round(pace.mpSpent) })}
          </dd>
        </>
      )}
    </dl>
  );
}

export interface HuntFightsProps {
  session: SessionId;
  store: HuntPlanStore;
  view: HuntView;
  data: HuntData;
  sheet: HuntSheet;
  row: LairRow;
  swaps: SwapsState | null;
  inspect?: Inspect;
}

/**
 * A lair's fights: what one room costs, each monster with what the rated
 * character does to it and it does back, and what changing one slot of the
 * open gear set is worth there. A swap's name puts the item on.
 */
function HuntFights({ session, store, view, data, sheet, row, swaps, inspect }: HuntFightsProps) {
  const columns = useMemo(() => fightColumns(data, row, inspect), [data, row, inspect]);
  const found =
    swaps !== null && swaps.lair === row.lair.g && swaps.state === 'found' ? swaps.swaps : null;
  const worn = activeGear(view.rated);
  const swapRows = useMemo((): SwapRow[] => {
    if (found === null) return [];
    const items = index(data).item;
    return found.slots.map(({ slot, tries }) => ({
      slot,
      worn: items.get(worn[slot] ?? 0),
      tries: tries.flatMap(([n, change]) => {
        const item = items.get(n);
        return item === undefined ? [] : [{ item, change }];
      })
    }));
  }, [found, data, worn]);
  const swapColumns = useMemo((): Column<SwapRow>[] => {
    const small = Math.max(
      tuning().huntSwapFloor,
      (found?.baseScore ?? 0) * tuning().huntSwapShare
    );
    const tryAt = (at: number, label: string): Column<SwapRow> => ({
      id: `try${at}`,
      label,
      unsortable: true,
      value: (one) => one.tries[at]?.item.name ?? null,
      cell: (one) => {
        const swap = one.tries[at];
        if (swap === undefined) return null;
        const tone = swap.change >= small ? 'up' : swap.change <= -small ? 'down' : 'same';
        return (
          <span className="hunt-swap" data-change={tone}>
            <button
              className="lookup"
              onClick={() => store.wear(one.slot, swap.item.n)}
              onMouseDown={keepFocus}
              title={itemSummary(swap.item)}
              type="button"
            >
              {swap.item.name}
            </button>
            <small>
              {tone === 'same'
                ? t('cards.hunting.swaps.noChange')
                : `${swap.change >= 0 ? '+' : '−'}${fmt(Math.abs(swap.change))}`}
            </small>
          </span>
        );
      }
    });
    return [
      {
        id: 'slot',
        label: t('cards.hunting.swaps.slot'),
        unsortable: true,
        value: (one) => slotWord(one.slot)
      },
      {
        id: 'worn',
        label: t('cards.hunting.swaps.worn'),
        unsortable: true,
        value: (one) => one.worn?.name ?? t('cards.hunting.swaps.nothing')
      },
      tryAt(0, t('cards.hunting.swaps.best')),
      tryAt(1, t('cards.hunting.swaps.second')),
      tryAt(2, t('cards.hunting.swaps.third'))
    ];
  }, [found, store]);
  const set = (view.rated.sets[view.rated.active] ?? view.rated.sets[0]).name;
  return (
    <section className="hunt-fights">
      <h3>{t('cards.hunting.fight.heading')}</h3>
      <Figures row={row} sheet={sheet} />
      <CardTable
        caption={t('cards.hunting.fight.caption', { lair: row.lair.name })}
        className="hunt-fight"
        columns={columns}
        empty={t('cards.hunting.fight.empty')}
        keyOf={(one) => String(one.mob.n)}
        name="hunt-fight"
        rows={row.a.rows}
        session={session}
      />
      <h3>{t('cards.hunting.swaps.heading')}</h3>
      {swaps === null || swaps.lair !== row.lair.g || swaps.state === 'pending' ? (
        <p className="quiet-note">{t('cards.hunting.swaps.pending', { lair: row.lair.name })}</p>
      ) : swaps.state === 'failed' ? (
        <p className="hunt-stop">{t('cards.hunting.swaps.failed')}</p>
      ) : (
        <>
          <p className="quiet-note">
            {t('cards.hunting.swaps.note', { lair: row.lair.name, set })}
          </p>
          <CardTable
            caption={t('cards.hunting.swaps.caption', { lair: row.lair.name })}
            className="hunt-swaps"
            columns={swapColumns}
            empty={t('cards.hunting.swaps.empty')}
            keyOf={(one) => one.slot}
            name="hunt-swaps"
            rows={swapRows}
            session={session}
          />
        </>
      )}
    </section>
  );
}

export default memo(HuntFights);
