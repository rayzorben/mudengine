/**
 * What the window says about an update, read off main's `UpdateState`: which
 * of its three faces the pill at the head of the tabs wears, and a channel's
 * name. Pure, so the pill, the panel and the settings fields say the same.
 */
import { timeOfDay } from './clock';
import { t } from './i18n';
import {
  UPDATE_NOTE_KINDS,
  type UpdateChannel,
  type UpdateNote,
  type UpdateNoteKind,
  type UpdateOffer,
  type UpdateState
} from '@shared/update';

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

/** When the channel last answered, in a few words: the time today, the date and time before. */
function checkedWords(checkedAt: number | null, now: number): string {
  if (checkedAt === null) return t('update.summary.neverChecked');
  const today = new Date(checkedAt).toDateString() === new Date(now).toDateString();
  return t('update.summary.checked', {
    at: today ? timeOfDay(checkedAt) : new Date(checkedAt).toLocaleString()
  });
}

/**
 * The panel's line under its title: the offered version, how many changes it
 * brings and when the channel last answered. `offeredLine` and `checkedLine`
 * say the rest, as the line's tooltip.
 */
export function offeredSummary(
  offered: UpdateOffer,
  checkedAt: number | null,
  now: number
): string {
  const checked = checkedWords(checkedAt, now);
  const { version } = offered;
  // A release's sections are prose, and a section is not one change.
  const count = offered.notes.filter((note) => note.kind !== null).length;
  if (count === 0) return t('update.summary.none', { version, checked });
  return count === 1
    ? t('update.summary.one', { version, checked })
    : t('update.summary.many', { version, count, checked });
}

/** The heading a kind of one-line note is listed under. */
export function noteKindLabel(kind: UpdateNoteKind): string {
  switch (kind) {
    case 'new':
      return t('update.kind.new');
    case 'fixed':
      return t('update.kind.fixed');
    case 'changed':
      return t('update.kind.changed');
    default: {
      const never: never = kind;
      return never;
    }
  }
}

/** The one-line notes of a kind, newest first. */
export interface NoteGroup {
  kind: UpdateNoteKind;
  lines: string[];
}

/**
 * An offered build's notes as the panel lists them: a commit's lines under
 * their kind, in the kinds' own order, and a release's sections as they came.
 */
export function sortedNotes(notes: readonly UpdateNote[]): {
  groups: NoteGroup[];
  sections: UpdateNote[];
} {
  const groups = UPDATE_NOTE_KINDS.map((kind) => ({
    kind,
    lines: notes.filter((note) => note.kind === kind).map((note) => note.title)
  })).filter((group) => group.lines.length > 0);
  return { groups, sections: notes.filter((note) => note.kind === null) };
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
