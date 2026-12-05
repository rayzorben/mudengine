/**
 * The slim header over every page but Watch: the character (`PhoneMe`), and
 * health and mana as two figures in the player's own caution and critical
 * tones. An unknown figure reads `?`, never 0; a class with no second pool
 * has no second figure.
 */
import { memo } from 'react';

import { vitalLevel, type CharacterState } from '@shared/character';
import type { VitalsUiConfig } from '@shared/config';
import type { IpcApi, SessionId } from '@shared/ipc';
import { t } from '../../lib/i18n';
import { hasPool, poolLabel } from '../../lib/phone';
import PhoneMe from './PhoneMe';

export interface PhoneHeaderProps {
  api: Pick<IpcApi, 'portrait' | 'onPortrait'>;
  session: SessionId;
  character: CharacterState;
  bands: VitalsUiConfig;
  compact: boolean;
  /** Opens the character switcher. */
  onPick(): void;
}

function PhoneHeader({ api, session, character, bands, compact, onPick }: PhoneHeaderProps) {
  const { vitals } = character;
  return (
    <header className="phone-header" data-compact={compact ? 'true' : undefined}>
      <PhoneMe
        api={api}
        character={character}
        compact={compact}
        level={false}
        onPick={onPick}
        session={session}
      />
      <span className="phone-figures">
        <span data-level={vitalLevel(vitals.hp, vitals.hpMax, bands.hp)}>
          {t('phone.vitals.hp')} {vitals.hp ?? '?'}
        </span>
        {hasPool(vitals) && (
          <span data-level={vitalLevel(vitals.mana, vitals.manaMax, bands.mana)}>
            {poolLabel(vitals.manaType)} {vitals.mana ?? '?'}
          </span>
        )}
      </span>
    </header>
  );
}

export default memo(PhoneHeader);
