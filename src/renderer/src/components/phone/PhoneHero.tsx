/**
 * The top of Watch: the picture of the room the character stands in behind
 * its portrait, name, level and room; what stands in the room and what lies
 * on the floor; and what the character is doing. With no picture the banner
 * is the plain ground, never a stand-in picture. Tapping the name opens the
 * character switcher.
 */
import { memo } from 'react';

import type { CharacterState } from '@shared/character';
import type { IpcApi, SessionId } from '@shared/ipc';
import { coinText } from '../../lib/coins';
import { t } from '../../lib/i18n';
import type { PhoneActivity } from '../../lib/phone';
import PhoneMe from './PhoneMe';

export interface PhoneHeroProps {
  api: Pick<IpcApi, 'portrait' | 'onPortrait'>;
  session: SessionId;
  character: CharacterState;
  /** The room's picture (`useRoomArt`), or null for the plain ground. */
  art: string | null;
  activity: PhoneActivity;
  /** Whether the automation is on. */
  auto: boolean;
  /** Shorter, for the Terminal face, so the text gets the rows. */
  short: boolean;
  onPick(): void;
}

const ACTIVITY: Record<PhoneActivity, string> = {
  fighting: t('phone.activity.fighting'),
  resting: t('phone.activity.resting'),
  walking: t('phone.activity.walking'),
  looping: t('phone.activity.looping'),
  idle: t('phone.activity.idle')
};

function PhoneHero({
  api,
  session,
  character,
  art,
  activity,
  auto,
  short,
  onPick
}: PhoneHeroProps) {
  const { room } = character;
  const coins = coinText(room.cash);
  return (
    <header
      className="phone-hero"
      data-art={art === null ? undefined : 'true'}
      data-short={short ? 'true' : undefined}
      style={art === null ? undefined : { backgroundImage: `url("${art}")` }}
    >
      <span className="phone-activity" data-activity={activity} data-auto={auto ? 'on' : 'off'}>
        <i aria-hidden="true" />
        {auto ? t('phone.activity.auto', { doing: ACTIVITY[activity] }) : ACTIVITY[activity]}
      </span>
      <div className="phone-hero-in">
        <PhoneMe
          api={api}
          character={character}
          compact={false}
          level
          onPick={onPick}
          session={session}
        />
        {!short && (room.occupants.length > 0 || coins !== '') && (
          <ul aria-label={t('phone.hero.hereAria')} className="phone-here">
            {room.occupants.map((one, index) => (
              <li
                data-kind={one.kind}
                data-hostile={one.disposition === 'hostile' ? 'true' : undefined}
                key={`${one.name}-${index}`}
              >
                {one.name}
              </li>
            ))}
            {coins !== '' && <li data-kind="coins">{coins}</li>}
          </ul>
        )}
      </div>
    </header>
  );
}

export default memo(PhoneHero);
