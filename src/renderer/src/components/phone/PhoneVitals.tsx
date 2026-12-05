/**
 * Health, mana and how far through the level, as three bars in a row. A pool
 * wears the player's own caution and critical bands; an unknown one reads `?`
 * with an empty bar, never a full or a zero one. A class with no second pool
 * has no second bar (`hasPool`).
 */
import { memo, type CSSProperties } from 'react';

import { vitalLevel, type CharacterState } from '@shared/character';
import type { VitalsUiConfig } from '@shared/config';
import { levelShare } from '@shared/experience';
import { t } from '../../lib/i18n';
import { fraction, hasPool, poolLabel } from '../../lib/phone';

function Bar({
  label,
  shown,
  max,
  share,
  level,
  kind
}: {
  label: string;
  shown: string;
  max: string | null;
  share: number | null;
  level: string;
  kind: 'hp' | 'mana' | 'exp';
}) {
  return (
    <div
      className="phone-bar"
      data-kind={kind}
      data-level={level}
      style={{ '--phone-fill': `${Math.round((share ?? 0) * 100)}%` } as CSSProperties}
    >
      <span>
        {label}
        <b>
          {shown}
          {max !== null && <small>/{max}</small>}
        </b>
      </span>
      <i aria-hidden="true" />
    </div>
  );
}

function PhoneVitals({ character, bands }: { character: CharacterState; bands: VitalsUiConfig }) {
  const { vitals, progress } = character;
  const exp = levelShare(progress);
  return (
    <div className="phone-vitals">
      <Bar
        kind="hp"
        label={t('phone.vitals.hp')}
        level={vitalLevel(vitals.hp, vitals.hpMax, bands.hp)}
        max={vitals.hpMax === null ? '?' : String(vitals.hpMax)}
        share={fraction(vitals.hp, vitals.hpMax)}
        shown={vitals.hp === null ? '?' : String(vitals.hp)}
      />
      {hasPool(vitals) && (
        <Bar
          kind="mana"
          label={poolLabel(vitals.manaType)}
          level={vitalLevel(vitals.mana, vitals.manaMax, bands.mana)}
          max={vitals.manaMax === null ? '?' : String(vitals.manaMax)}
          share={fraction(vitals.mana, vitals.manaMax)}
          shown={vitals.mana === null ? '?' : String(vitals.mana)}
        />
      )}
      <Bar
        kind="exp"
        label={t('phone.vitals.exp')}
        level={exp === null ? 'unknown' : 'ok'}
        max={null}
        share={exp}
        shown={exp === null ? '?' : `${Math.floor(exp * 100)}%`}
      />
    </div>
  );
}

export default memo(PhoneVitals);
