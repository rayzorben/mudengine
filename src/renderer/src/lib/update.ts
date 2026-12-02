/**
 * What the window says about an update, read off main's `UpdateState`: which
 * of its three faces the pill at the head of the tabs wears, and a channel's
 * name. Pure, so the pill, the panel and the settings fields say the same.
 */
import { t } from './i18n';
import type { UpdateChannel, UpdateOffer, UpdateState } from '@shared/update';

/** A build to choose, one that wants a new installer, or one the next start runs. */
export type PillFace = 'available' | 'installer' | 'chosen';

/** The pill's face, or null while nothing is offered and no pill is drawn. */
export function pillFace(state: UpdateState | null): PillFace | null {
  const offered = state?.offered ?? null;
  if (state === null || offered === null) return null;
  if (offered.needsInstaller) return 'installer';
  return state.chosen ? 'chosen' : 'available';
}

/** What a face says: one word over the mark, and its name and tooltip in full. */
export interface PillWords {
  word: string;
  label: string;
  tooltip: string;
}

export function pillWords(face: PillFace): PillWords {
  switch (face) {
    case 'available':
      return {
        word: t('update.word.available'),
        label: t('update.available'),
        tooltip: t('update.availableTooltip')
      };
    case 'installer':
      return {
        word: t('update.word.installer'),
        label: t('update.installer'),
        tooltip: t('update.installerTooltip')
      };
    case 'chosen':
      return {
        word: t('update.word.chosen'),
        label: t('update.atNextStart'),
        tooltip: t('update.atNextStartTooltip')
      };
    default: {
      const never: never = face;
      return never;
    }
  }
}

/** How much of a commit's hash a person is shown. */
const SHORT_COMMIT = 8;

function shortCommit(commit: string): string {
  return commit.slice(0, SHORT_COMMIT);
}

/** What an offered build is, as one sentence: its version, commit and channel. */
export function offeredLine(offered: UpdateOffer): string {
  return t('update.offered', {
    version: offered.version,
    commit: shortCommit(offered.commit),
    channel: channelLabel(offered.channel)
  });
}

/** When the channel last answered, as one sentence. */
export function checkedLine(checkedAt: number | null): string {
  return checkedAt === null
    ? t('update.neverChecked')
    : t('update.checkedAt', { at: new Date(checkedAt).toLocaleString() });
}

export function channelLabel(channel: UpdateChannel): string {
  switch (channel) {
    case 'release':
      return t('settings.client.updates.channels.release');
    case 'commit':
      return t('settings.client.updates.channels.commit');
    default: {
      const never: never = channel;
      return never;
    }
  }
}
