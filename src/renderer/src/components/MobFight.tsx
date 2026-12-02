/**
 * How a monster fights, as rows of its card's readout: the attacks it picks
 * one of per swing, the spells it casts between rounds, and the spell it dies
 * with. Each spell says who it reaches, how long it lasts, what it takes off
 * and what else it does (`readCast`, `EffectList`). A name's rows may fight
 * differently, and each way is listed. See `mudengine-ui` › `parts/tables.md`.
 */
import { Fragment, type ReactNode } from 'react';

import { EffectList, type EffectNames } from './EffectRows';
import EntityName from './EntityName';
import ReadoutSection from './ReadoutSection';
import { damageRangeText, spreadText } from '../lib/figures';
import { t } from '../lib/i18n';
import { statesOwnMagnitude } from '../lib/reference';
import type { RealmFamily } from '@shared/character';
import { EFFECT_TICK_SECONDS, mobSwingsPerRound } from '@shared/menace';
import { attackFitsRound, readCast } from '@shared/mobCasts';
import type { MobAttack, MobCast, WorldMob, WorldSpell } from '@shared/world';

interface Drawn {
  spells: Readonly<Record<number, WorldSpell>>;
  names: EffectNames;
  realm: RealmFamily | null;
}

const percent = (chance: number): string =>
  t('cards.reference.mob.fight.chance', { percent: Math.round(chance * 100) });

/** One row: its chance, what it is called, its figure, and under them what it does. */
function Act({
  chance,
  name,
  figure,
  children
}: {
  chance: string | null;
  name: ReactNode;
  figure: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="mob-act">
      <span className="mob-act-chance">{chance}</span>
      <span className="mob-act-name">{name}</span>
      <span className="mob-act-figure">{figure}</span>
      {children !== undefined && <span className="mob-act-does">{children}</span>}
    </div>
  );
}

/** A spell's name, the chips that say who it reaches and how long it lasts, and its wound. */
function castParts(
  id: number,
  level: number,
  { spells, names, realm }: Drawn
): { name: ReactNode; figure: string | null; does: ReactNode } {
  const spell = spells[id];
  // A spell the realm has no row for is named by its number, and nothing is claimed of it.
  if (spell === undefined) {
    return { name: t('cards.reference.mob.fight.unknownSpell', { id }), figure: null, does: null };
  }
  const cast = readCast(spell, level);
  const wound = cast.wound === null ? null : spreadText(cast.wound.low, cast.wound.high);
  return {
    name: (
      <>
        <EntityName inspect={names.onName} name={spell.name} table="spell" />
        {cast.lands === 'room' && (
          <span className="chip bad">{t('cards.reference.mob.fight.room')}</span>
        )}
        {cast.lands === 'caster' && (
          <span className="chip quiet">{t('cards.reference.mob.fight.self')}</span>
        )}
        {cast.rounds !== null && (
          <span className="chip">
            {cast.rounds === 1
              ? t('cards.reference.mob.fight.rounds.one')
              : t('cards.reference.mob.fight.rounds.many', { rounds: cast.rounds })}
          </span>
        )}
        {level > 0 && (
          <span className="chip quiet">{t('cards.reference.mob.fight.level', { level })}</span>
        )}
      </>
    ),
    figure:
      wound === null
        ? null
        : cast.repeats
          ? t('cards.reference.mob.fight.woundRepeats', { wound, seconds: EFFECT_TICK_SECONDS })
          : wound,
    does: (
      <>
        <EffectList
          magnitudeElsewhere={statesOwnMagnitude(spell)}
          names={names}
          pairs={spell.abilities ?? []}
          realm={realm}
          table="spell"
        />
        {cast.turnable && <span className="quiet"> {t('cards.reference.mob.fight.turnable')}</span>}
      </>
    )
  };
}

function AttackRow({ attack, drawn }: { attack: MobAttack; drawn: Drawn }) {
  /*
   * How many of this attack a round's energy pays for, said in words: each
   * swing picks an attack by its chance, so this is the most it lands in a
   * round and not how often it does.
   */
  const fits = attackFitsRound(attack);
  const upTo =
    fits > 1 ? (
      <span className="quiet"> {t('cards.reference.mob.fight.upTo', { count: fits })}</span>
    ) : null;
  if (attack.kind === 'spell') {
    const cast = castParts(attack.spell, attack.level, drawn);
    return (
      <Act chance={percent(attack.chance)} figure={cast.figure} name={cast.name}>
        {cast.does}
        {upTo}
      </Act>
    );
  }
  const onHit = attack.onHit === undefined ? null : castParts(attack.onHit, 0, drawn);
  return (
    <Act
      chance={percent(attack.chance)}
      figure={damageRangeText(attack)}
      name={t('cards.reference.mob.fight.swing')}
    >
      {t('cards.reference.mob.fight.accuracy', { accuracy: attack.accuracy })}
      {upTo}
      {onHit !== null && (
        <span className="mob-act-hit">
          {t('cards.reference.mob.fight.onHit')} {onHit.name}
          {onHit.figure !== null && ` ${onHit.figure}`}
          {' · '}
          {onHit.does}
        </span>
      )}
    </Act>
  );
}

function CastRow({ cast, drawn }: { cast: MobCast; drawn: Drawn }) {
  const parts = castParts(cast.spell, cast.level, drawn);
  return (
    <Act chance={percent(cast.chance)} figure={parts.figure} name={parts.name}>
      {parts.does}
    </Act>
  );
}

export default function MobFight({
  mob,
  spells,
  names,
  realm
}: {
  mob: Pick<WorldMob, 'profiles' | 'deathSpell'>;
  spells: Readonly<Record<number, WorldSpell>>;
  names: EffectNames;
  realm: RealmFamily | null;
}) {
  const drawn: Drawn = { spells, names, realm };
  const profiles = mob.profiles ?? [];
  const death = mob.deathSpell === undefined ? null : castParts(mob.deathSpell, 0, drawn);
  return (
    <>
      {profiles.map((profile, index) => {
        // Which of the ways the rows sharing this name fight, where they differ.
        const which =
          profiles.length > 1
            ? `${t('cards.reference.mob.fight.profileOf', {
                index: index + 1,
                count: profiles.length
              })} · `
            : '';
        const swings = Math.round(mobSwingsPerRound(profile.attacks) * 10) / 10;
        const casting = Math.round(profile.casts.reduce((sum, cast) => sum + cast.chance, 0) * 100);
        return (
          // Profiles are de-duplicated and carry no id of their own; their order is the realm's.
          <Fragment key={index}>
            {profile.attacks.length > 0 && (
              <>
                <ReadoutSection
                  label={t('cards.reference.mob.fight.attacksLabel')}
                  note={which + t('cards.reference.mob.fight.attacksNote', { count: swings })}
                />
                <dd className="mob-acts">
                  {profile.attacks.map((attack, at) => (
                    <AttackRow attack={attack} drawn={drawn} key={at} />
                  ))}
                </dd>
              </>
            )}
            {profile.casts.length > 0 && (
              <>
                <ReadoutSection
                  label={t('cards.reference.mob.fight.castsLabel')}
                  note={which + t('cards.reference.mob.fight.castsNote', { percent: casting })}
                />
                <dd className="mob-acts">
                  {profile.casts.map((cast, at) => (
                    <CastRow cast={cast} drawn={drawn} key={at} />
                  ))}
                </dd>
              </>
            )}
          </Fragment>
        );
      })}
      {death !== null && (
        <>
          <ReadoutSection label={t('cards.reference.mob.fight.deathLabel')} />
          <dd className="mob-acts">
            <Act chance={null} figure={death.figure} name={death.name}>
              {death.does}
            </Act>
          </dd>
        </>
      )}
    </>
  );
}
