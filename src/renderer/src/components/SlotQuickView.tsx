/**
 * Every item one slot takes that this character can use, best first, beside
 * the slot word that was clicked: `(Head)` in `i` or `look <player>`, the Slot
 * column of the pack, a person's equipment.
 *
 * A panel on `usePopoverFrame` like the other four, addressed at the character
 * whose listing it was. The list is main's (`world/slotGear.ts`): armour by AC
 * then DR, the weapon hand by the best opening round of the attacks switched on
 * (`shared/weaponSwings.ts`). Each name opens the realm's answer about it, which
 * says where to get it.
 */
import { portalAt } from './portalAt';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import CardTable, { type Column } from './CardTable';
import EntityNumber from './EntityNumber';
import PopoverHead, { PopoverSizer } from './PopoverHead';
import EntityName from './EntityName';
import Icon from './Icon';
import WeaponAttackPicks, { ATTACK_ICON, attackWord } from './WeaponAttackPicks';
import { usePopoverFrame } from '../hooks/usePopoverFrame';
import { useRemembered } from '../hooks/useRemembered';
import { damageRangeText, perRoundText } from '../lib/figures';
import { t } from '../lib/i18n';
import type { PopoverAnchor } from '../lib/popover';
import type { CharacterState } from '@shared/character';
import type { SessionId } from '@shared/ipc';
import { sameItem, type WeaponClass } from '@shared/items';
import {
  armourPerWeight,
  meanBlow,
  type SlotGearRow,
  type SlotListing,
  type SlotRanking
} from '@shared/slotGear';
import { errorMessage } from '@shared/values';
import {
  rankWeapons,
  WEAPON_ATTACKS,
  type BestSwing,
  type BestSwings,
  type WeaponAttack
} from '@shared/weaponSwings';

/** A slot word clicked, whose character's listing it was, and where. Fresh per click. */
export interface SlotAsked {
  session: SessionId;
  slot: string;
  anchor: PopoverAnchor;
}

export interface SlotQuickViewProps {
  asked: SlotAsked;
  /** The character asked about, for the row it is wearing now. */
  character: CharacterState;
  load(session: SessionId, slot: string): Promise<SlotListing | null>;
  /** An item's name clicked: the realm's answer about it, replacing this panel. */
  inspect(name: string, anchor: HTMLElement): void;
  onDismiss(): void;
  returnFocus(): void;
}

/** A row as listed: a weapon's best rounds beside it where they were worked out. */
interface ListedRow extends SlotGearRow {
  best: BestSwings | null;
}

/** MMUD Explorer's `1H Sharp`: hands, then what the blow does. */
function weaponTypeWord(weapon: WeaponClass): string {
  const damage =
    weapon.damage === 'blunt'
      ? t('cards.slotPeek.damageKind.blunt')
      : t('cards.slotPeek.damageKind.sharp');
  return t('cards.slotPeek.weaponType', { hands: weapon.hands, damage });
}

function rankedBy(ranking: SlotRanking): string {
  if (ranking.by === 'armour') return t('cards.slotPeek.rankArmour');
  return ranking.rounds
    ? t('cards.slotPeek.rankWeapon', { method: attackWord(ranking.method) })
    : t('cards.slotPeek.rankBlow');
}

export default function SlotQuickView({
  asked,
  character,
  load,
  inspect,
  onDismiss,
  returnFocus
}: SlotQuickViewProps) {
  // `failed` is the lookup going wrong, never a slot with nothing in it.
  const [gear, setGear] = useState<SlotListing | null | 'pending' | 'failed'>('pending');

  useEffect(() => {
    let live = true;
    setGear('pending');
    load(asked.session, asked.slot)
      .then((answer) => {
        if (live) setGear(answer);
      })
      .catch((error: unknown) => {
        // Settles, never *looking* for ever, and says it failed.
        if (!live) return;
        setGear('failed');
        console.error(`[slot] ${asked.slot}: ${errorMessage(error)}`);
      });
    return () => {
      live = false;
    };
  }, [asked, load]);

  const escape = useCallback(() => {
    onDismiss();
    returnFocus();
  }, [onDismiss, returnFocus]);
  const frame = usePopoverFrame({
    anchor: asked.anchor,
    measure: [gear],
    onDismiss,
    onEscape: escape
  });

  const worn = useMemo(
    () => character.inventory.items.filter((item) => item.equipped).map((item) => item.name),
    [character.inventory.items]
  );
  const answer = gear === 'pending' || gear === 'failed' ? null : gear;
  // Kept as the ones switched off, so an attack learned later starts on.
  const off = useRemembered(asked.session, 'slot-attacks-off', WEAPON_ATTACKS);
  const swings = answer?.swings ?? null;
  const offered = swings !== null && swings.attacks.length > 0 ? swings.attacks : null;
  const chosen = useMemo((): readonly WeaponAttack[] => {
    const on = offered?.filter((attack) => !off.has(attack)) ?? [];
    return on.length > 0 ? on : (offered ?? []);
  }, [offered, off]);
  const toggle = (attack: WeaponAttack): void => {
    // Every one offered is stored as off, so all are drawn on: this click leaves only its own off.
    const stale = offered?.every((one) => off.has(one)) === true;
    for (const one of offered ?? []) if (stale ? one !== attack : one === attack) off.toggle(one);
  };
  const rows = useMemo((): ListedRow[] => {
    if (answer === null) return [];
    if (swings === null || offered === null) {
      return answer.rows.map((row) => ({ ...row, best: null }));
    }
    return rankWeapons(answer.rows, swings, chosen).map(({ row, best }) => ({ ...row, best }));
  }, [answer, swings, offered, chosen]);
  const columns = useMemo(
    () => (answer === null ? [] : columnsFor(answer.ranking, offered !== null, worn, inspect)),
    [answer, offered, worn, inspect]
  );

  return portalAt(
    <div
      aria-label={t('cards.slotPeek.ariaLabel', { slot: answer?.slot ?? asked.slot })}
      className="surface popover slot-peek"
      role="dialog"
      {...frame.props}
    >
      <PopoverHead
        onClose={onDismiss}
        onGrab={frame.onGrab}
        onPin={frame.togglePin}
        pinned={frame.pinned}
      >
        {answer?.slot ?? asked.slot}
      </PopoverHead>

      <div className="popover-body">
        {gear === 'pending' ? (
          <div className="empty">{t('cards.slotPeek.pending')}</div>
        ) : gear === 'failed' ? (
          <div className="empty">{t('cards.slotPeek.failed')}</div>
        ) : gear === null ? (
          <div className="empty">{t('cards.slotPeek.noWorld')}</div>
        ) : (
          <>
            {offered !== null && (
              <WeaponAttackPicks chosen={chosen} offered={offered} toggle={toggle} />
            )}
            <CardTable
              caption={t('cards.slotPeek.tableCaption', { slot: gear.slot })}
              className="slot-gear"
              columns={columns}
              empty={t('cards.slotPeek.empty')}
              find={t('cards.slotPeek.findPlaceholder')}
              keyOf={(row) => String(row.id)}
              name={`slot-${gear.ranking.by}`}
              returnFocus={returnFocus}
              rowAttrs={(row) => (isWorn(worn, row) ? { 'data-worn': 'true' } : {})}
              rows={rows}
              session={asked.session}
            />
            <p className="quiet-note">
              {offered === null ? rankedBy(gear.ranking) : t('cards.slotPeek.rankFirst')}
            </p>
            {gear.unread && <p className="quiet-note">{t('cards.slotPeek.unread')}</p>}
            {gear.refused > 0 && (
              <p className="quiet-note">
                {gear.refused === 1
                  ? t('cards.slotPeek.refused.one')
                  : t('cards.slotPeek.refused.many', { count: gear.refused })}
              </p>
            )}
          </>
        )}
      </div>
      <PopoverSizer onReset={frame.onSizeReset} onSize={frame.onSize} />
    </div>,
    asked.anchor
  );
}

const isWorn = (worn: readonly string[], row: SlotGearRow): boolean =>
  worn.some((name) => sameItem(name, row.name));

/** A weapon's round and the attack that makes it, by the glyph on that attack's switch. */
function swingCell(swing: BestSwing | null, title: string): ReactNode {
  if (swing === null) return null;
  const word = attackWord(swing.attack);
  return (
    <span className="swing" title={`${word}: ${title}`}>
      <Icon name={ATTACK_ICON[swing.attack]} />
      <span className="sr-only">{word}</span>
      <strong>{Math.round(swing.damage)}</strong>
    </span>
  );
}

/** The columns for how the slot ranks: armour's figures, or a weapon's, with its rounds by attack where `bySwing`. */
function columnsFor(
  ranking: SlotRanking,
  bySwing: boolean,
  worn: readonly string[],
  inspect: SlotQuickViewProps['inspect']
): Column<ListedRow>[] {
  const item: Column<ListedRow> = {
    id: 'item',
    label: t('cards.slotPeek.columnItem'),
    wide: true,
    value: (row) => row.name,
    cell: (row) => (
      <>
        <EntityName className="what" inspect={inspect} name={row.name} />
        {isWorn(worn, row) && <span className="chip on">{t('cards.slotPeek.wornChip')}</span>}
      </>
    )
  };
  const number: Column<ListedRow> = {
    id: 'number',
    label: t('entity.numberColumn'),
    name: t('entity.numberColumnLabel'),
    numeric: true,
    value: (row) => row.id,
    cell: (row) => <EntityNumber of={{ id: row.id }} />
  };
  const level: Column<ListedRow> = {
    id: 'level',
    label: t('cards.slotPeek.columnLevel'),
    numeric: true,
    value: (row) => row.minLevel
  };
  const weight: Column<ListedRow> = {
    id: 'weight',
    label: t('cards.slotPeek.columnWeight'),
    numeric: true,
    value: (row) => row.weight
  };
  if (ranking.by === 'armour') {
    return [
      item,
      number,
      level,
      weight,
      { id: 'ac', label: t('cards.slotPeek.columnAc'), numeric: true, value: (row) => row.ac },
      { id: 'dr', label: t('cards.slotPeek.columnDr'), numeric: true, value: (row) => row.dr },
      {
        id: 'acPerWeight',
        label: t('cards.slotPeek.columnAcPerWeight'),
        numeric: true,
        value: armourPerWeight,
        cell: (row) => {
          const ratio = armourPerWeight(row);
          if (ratio === null) return null;
          // Sorted as weighing one; a figure per 100 of no weight means nothing.
          if (row.weight === 0) return t('cards.slotPeek.weightless');
          return <span title={t('cards.slotPeek.acPerWeightTooltip')}>{ratio.toFixed(1)}</span>;
        }
      }
    ];
  }
  const round: Column<ListedRow> = {
    id: 'round',
    label: t('cards.slotPeek.columnPerRound'),
    numeric: true,
    value: (row) => row.perRound?.value ?? null,
    cell: (row) =>
      row.perRound === null ? null : (
        <span title={t('cards.slotPeek.perRoundTooltip')}>{perRoundText(row.perRound.value)}</span>
      )
  };
  const rounds: Column<ListedRow>[] = [
    {
      id: 'first',
      label: t('cards.slotPeek.columnFirst'),
      numeric: true,
      value: (row) => row.best?.first?.damage ?? null,
      cell: (row) => swingCell(row.best?.first ?? null, t('cards.slotPeek.firstTooltip'))
    },
    {
      id: 'round',
      label: t('cards.slotPeek.columnPerRound'),
      numeric: true,
      value: (row) => row.best?.round?.damage ?? null,
      cell: (row) => swingCell(row.best?.round ?? null, t('cards.slotPeek.roundTooltip'))
    }
  ];
  return [
    item,
    number,
    level,
    {
      id: 'type',
      label: t('cards.slotPeek.columnType'),
      value: (row) => (row.weaponClass === null ? null : weaponTypeWord(row.weaponClass))
    },
    weight,
    {
      // A column's id is its cells' class, and `.damage` is a bar's: it took the cell out of the row.
      id: 'blow',
      label: t('cards.slotPeek.columnDamage'),
      numeric: true,
      // Sorted by the mean blow, drawn as the range the realm states.
      value: (row) => meanBlow(row.damage),
      cell: (row) => (row.damage === null ? null : damageRangeText(row.damage))
    },
    {
      id: 'speed',
      label: t('cards.slotPeek.columnSpeed'),
      numeric: true,
      value: (row) => row.speed
    },
    ...(bySwing ? rounds : [round])
  ];
}
