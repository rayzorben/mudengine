/**
 * One member of the party as the Party card draws them (Ray's mockup B1,
 * 2026-12-25): one line of rank, name, health, mana, what they are doing or why
 * the party waits for them, and the button that removes them. See
 * `mudengine-ui` › `parts/cards.md` › *The Party card*.
 */
import { memo, type ReactNode } from 'react';

import EntityName, { type Inspect } from './EntityName';
import Icon, { type IconName } from './Icon';
import {
  vitalLevel,
  type PartyActivity,
  type PartyMember,
  type VitalLevel
} from '@shared/character';
import type { VitalsUiConfig } from '@shared/config';
import type { PartyRemoved, PartyWaiting } from '@shared/partyHold';
import { counted } from '../lib/clock';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  standingWords,
  waitWords,
  type PartyRemovalActions,
  type Standing
} from '../lib/partyRows';
import { PlayerName } from '../lib/players';
import type { PopoverAnchor } from '../lib/popover';
import { levelWord, meterValue } from '../lib/vitals';

/**
 * A fresh sighting as a pill draws it: the monster's name (or the room's
 * word) beside the glyph that says fighting or hit by, and the whole
 * sentence for a hover. Only a monster's name opens a lookup.
 */
export interface PartySighting {
  readonly name: string;
  readonly said: string;
  readonly monster: boolean;
}

/** What every row has: where they stand, and who can be removed. */
interface RowFrame {
  standing: Standing;
  /** Absent where this character cannot remove them: its own row, or it follows a leader. */
  removal?: PartyRemovalActions;
  /** How long the party has waited for them, or null while it does not. */
  waited: number | null;
}

export interface PartyMemberRowProps extends RowFrame {
  member: PartyMember;
  wait: PartyWaiting | null;
  /** The listing's class, else the player record's. */
  className: string | null;
  thresholds: VitalsUiConfig;
  /** Whether this is whoever the party follows. */
  head: boolean;
  /** This character's own row: its name is text, and it has no Follow. */
  self: boolean;
  /** Whether the name opens the Player flyout. */
  person: boolean;
  selected: boolean;
  /** What they were last seen fighting, and what was last seen hitting them, while fresh. */
  fighting: PartySighting | null;
  /** Whether `fighting` is the fight the card names in its heading: the row wears only the sword. */
  fightShared: boolean;
  hitBy: PartySighting | null;
  onSelect?(name: string, anchor: PopoverAnchor): void;
  /** A class or a monster clicked: the realm's answer, beside it. */
  inspect?: Inspect;
  ask?(command: string): void;
}

/**
 * What the listing's flag says, in the server's words where it has said them.
 * An unrecognised letter is drawn as the letter, because expanding it would
 * put a condition on the card the server never stated (`PartyActivity`).
 */
function activityWord(activity: PartyActivity): string {
  return activity.state === 'unknown' ? activity.flag : activity.state;
}

const ACTIVITY_ICON: Readonly<Record<PartyActivity['state'], IconName>> = {
  resting: 'bed',
  meditating: 'moon',
  poisoned: 'alertTriangle',
  unknown: 'info'
};

/**
 * A bar filled behind its own figure. The level is the hue and, for a reader
 * or a hover, the word (`levelWord`); `until` is where a wait on it ends.
 */
function Bar({
  label,
  fraction,
  current,
  max,
  level,
  tone,
  activity,
  until
}: {
  label: string;
  fraction: number | null;
  current: number | null;
  max: number | null;
  level: VitalLevel;
  /** The pool, as the smoke and the stylesheet read it (`.party-meter.hp`). */
  tone: 'hp' | 'mana' | 'kai';
  activity: PartyActivity | null;
  until: number | null;
}) {
  const figure = meterValue(fraction, current, max);
  const said = [label, figure, levelWord(level), activity && activityWord(activity)]
    .filter((part) => part !== null && part !== '')
    .join(' ');
  return (
    <span
      aria-label={said}
      className={`party-meter ${tone === 'kai' ? 'mana kai' : tone}`}
      data-level={level}
      role="img"
      title={said}
    >
      <span
        className="party-bar"
        style={fraction === null ? undefined : { width: `${fraction * 100}%` }}
      />
      {until !== null && <span className="party-until" style={{ left: `${until * 100}%` }} />}
      <span className="party-meter-value">{figure}</span>
    </span>
  );
}

/**
 * A sighting as a pill: the sword for a fight and the shield for a hit, then
 * the name, or the glyph alone when the card's heading already names the fight.
 */
export function SightingPill({
  sighting,
  kind,
  inspect,
  markOnly = false
}: {
  sighting: PartySighting;
  kind: 'fighting' | 'hitBy';
  inspect?: Inspect;
  markOnly?: boolean;
}) {
  return (
    <span
      aria-label={markOnly ? sighting.said : undefined}
      className={`party-pill ${kind === 'fighting' ? 'party-fighting' : 'party-hit-by'}`}
      data-mark={markOnly ? 'true' : undefined}
      title={sighting.said}
    >
      <Icon name={kind === 'fighting' ? 'sword' : 'shield'} />
      {!markOnly && (
        <EntityName inspect={sighting.monster ? inspect : undefined} name={sighting.name} />
      )}
    </span>
  );
}

/** Their rank's letter, with the star on the one the party follows. */
function RankLetter({ standing, head = false }: { standing: Standing; head?: boolean }) {
  const { letter, word } = standingWords(standing);
  const said = head ? t('cards.party.leaderRank', { rank: word }) : word;
  return (
    <span
      aria-label={said}
      className="party-rank"
      data-leader={head ? 'true' : undefined}
      role="img"
      title={said}
    >
      {letter}
    </span>
  );
}

/** Why the party waits for them, and for how long so far. */
function WaitReason({
  who,
  wait,
  waited
}: {
  who: string;
  wait: PartyWaiting;
  waited: number | null;
}) {
  const { icon, text } = waitWords(wait);
  const said =
    waited === null
      ? t('cards.party.waitSaid', { who, why: text })
      : t('cards.party.waitSaidFor', { who, why: text, elapsed: counted(waited) });
  return (
    <span className="party-wait" title={said}>
      <Icon name={icon} />
      <span className="party-why">{text}</span>
      {waited !== null && <span className="party-waited">{counted(waited)}</span>}
    </span>
  );
}

/** The one press that takes them out of the party and stops inviting them back. */
function RemoveButton({
  who,
  away,
  removal
}: {
  who: string;
  away: boolean;
  removal: PartyRemovalActions;
}) {
  const said = away ? t('cards.party.forget', { who }) : t('cards.party.remove', { who });
  return (
    <button
      aria-label={said}
      className="party-remove"
      onClick={() => removal.remove(who)}
      onMouseDown={keepFocus}
      title={said}
      type="button"
    >
      <Icon name="userMinus" />
    </button>
  );
}

/** The row's tint: a member waited on, and one who cannot come along at all. */
function waitTone(wait: PartyWaiting | null): 'stuck' | 'resting' | undefined {
  if (wait === null) return undefined;
  return waitWords(wait).stuck ? 'stuck' : 'resting';
}

function PartyMemberRow({
  member,
  standing,
  wait,
  waited,
  removal,
  className,
  thresholds,
  head,
  self,
  person,
  selected,
  fighting,
  fightShared,
  hitBy,
  onSelect,
  inspect,
  ask
}: PartyMemberRowProps) {
  const hpLevel = vitalLevel(member.health, 1, thresholds.hp);
  const { activity, name, vitals } = member;
  // What the row says in words: a wait, else a named monster. A narrow card gives these a second line.
  const named = (fighting !== null && !fightShared) || hitBy !== null;
  // In a fight the pills take the room of the last listing's flag, but for poison, which goes on through it.
  const busy = fighting !== null || hitBy !== null;
  const follows = ask && !member.invited && !self && !head;
  const glyph: IconName | null =
    activity !== null ? ACTIVITY_ICON[activity.state] : fighting !== null ? 'sword' : null;
  return (
    <li
      className="party-member"
      data-hurt={hpLevel === 'critical' ? 'true' : undefined}
      data-invited={member.invited ? 'true' : undefined}
      data-says={wait !== null || named ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-standing={standing}
      data-wait={waitTone(wait)}
    >
      <RankLetter head={head} standing={standing} />
      {/* A member the registry or roster knows is a person, and their name
          opens their card, as on the Realm and Players listings. This
          character's own row stays text: its numbers are on Vitals. */}
      <span className="party-name" data-leader={head}>
        <span className="party-name-text">
          {onSelect && person ? (
            <PlayerName className="name" name={name} onSelect={onSelect} self={self} />
          ) : (
            name
          )}
        </span>
        {/* What they are doing as a glyph, on a card too narrow for the word. */}
        {glyph !== null && <Icon name={glyph} />}
      </span>
      <span className="party-class">
        {className !== null && <EntityName inspect={inspect} name={className} />}
      </span>
      {/* A member the announcements added has no numbers until the next
          listing, and empty tracks would read as resources at zero. An
          invited member has none either; its row says why. */}
      {member.invited || member.health === null ? (
        <span className="hint party-unlisted">
          {!member.invited
            ? t('cards.party.notYetListed')
            : // Said at the end of the row while the party is stopped for it.
              wait === null && t('cards.party.wait.invited')}
        </span>
      ) : (
        <span className="party-meters">
          <Bar
            activity={activity}
            current={vitals?.hp ?? null}
            fraction={member.health}
            label={t('cards.party.bar.hp')}
            level={hpLevel}
            max={vitals?.hpMax ?? null}
            tone="hp"
            until={wait?.until.hp ?? null}
          />
          {/* No mana track for a class that has none: the listing omits the
              column, and an empty one would imply a resource that does not exist. */}
          {member.mana !== null && (
            <Bar
              activity={null}
              current={vitals?.mana ?? null}
              fraction={member.mana}
              label={member.pool === 'KAI' ? t('cards.party.bar.kai') : t('cards.party.bar.mana')}
              level={vitalLevel(member.mana, 1, thresholds.mana)}
              max={vitals?.manaMax ?? null}
              tone={member.pool === 'KAI' ? 'kai' : 'mana'}
              until={wait?.until.mana ?? null}
            />
          )}
        </span>
      )}
      <span className="party-state">
        {wait !== null ? (
          <WaitReason wait={wait} waited={waited} who={name} />
        ) : (
          <>
            {/* The fact `assistLeader` acts on, and the monster a heal or a
                defence is for, while each sighting is fresh. */}
            {fighting !== null && (
              <SightingPill
                inspect={inspect}
                kind="fighting"
                markOnly={fightShared}
                sighting={fighting}
              />
            )}
            {hitBy !== null && <SightingPill inspect={inspect} kind="hitBy" sighting={hitBy} />}
            {activity !== null && (busy ? activity.state === 'poisoned' : true) && (
              <span className="party-activity" data-state={activity.state}>
                <Icon name={ACTIVITY_ICON[activity.state]} />
                <span className="party-activity-word">{activityWord(activity)}</span>
              </span>
            )}
          </>
        )}
      </span>
      <span className="party-act">
        {/* `follow <name>` is how a leader is made on this realm; there is no
            verb for the other direction. */}
        {follows && (
          <button
            aria-label={t('cards.party.followAria', { name })}
            className="quiet party-follow"
            onClick={() => ask(`follow ${name}`)}
            onMouseDown={keepFocus}
            title={t('cards.party.followAria', { name })}
            type="button"
          >
            <Icon name="users" />
          </button>
        )}
        {removal && !self && <RemoveButton away={false} removal={removal} who={name} />}
      </span>
    </li>
  );
}

export default memo(PartyMemberRow);

/** A row for somebody no party list has: the name struck or plain, and what is said of them. */
function OtherRow({
  standing,
  who,
  tone,
  children,
  removed = false,
  says
}: {
  standing: Standing;
  who: string;
  tone?: 'stuck';
  removed?: boolean;
  says: boolean;
  children: ReactNode;
}) {
  return (
    <li
      className="party-member"
      data-removed={removed ? 'true' : undefined}
      data-says={says ? 'true' : undefined}
      data-standing={standing}
      data-wait={tone}
    >
      <RankLetter standing={standing} />
      <span className="party-name">
        <span className="party-name-text">{who}</span>
      </span>
      {children}
    </li>
  );
}

/** A member a hangup or a step took out, still invited back when they are met. */
export function PartyAwayRow({
  who,
  standing,
  wait,
  waited,
  removal
}: RowFrame & { who: string; wait: PartyWaiting | null }) {
  return (
    <OtherRow
      says={wait !== null}
      standing={standing}
      tone={wait === null ? undefined : 'stuck'}
      who={who}
    >
      <span className="hint party-unlisted">{t('cards.party.notInParty')}</span>
      <span className="party-state">
        {wait !== null && <WaitReason wait={wait} waited={waited} who={who} />}
      </span>
      <span className="party-act">
        {removal && <RemoveButton away removal={removal} who={who} />}
      </span>
    </OtherRow>
  );
}

/** A member just removed, for as long as that can be taken back. */
export function PartyRemovedRow({
  removed,
  standing,
  removal
}: Pick<RowFrame, 'standing' | 'removal'> & { removed: PartyRemoved }) {
  const forgotten = removed.how === 'forgotten';
  return (
    <OtherRow removed says={false} standing={standing} who={removed.who}>
      <span className="party-gone">
        <Icon name="check" />
        <span>
          {forgotten ? t('cards.party.forgotten') : t('cards.party.removed')}
          <span className="party-gone-more">{t('cards.party.notInviting')}</span>
        </span>
        {removal && (
          <button
            className="party-undo"
            onClick={() => removal.undo(removed.who)}
            onMouseDown={keepFocus}
            type="button"
          >
            {forgotten ? t('cards.party.keepWaiting') : t('cards.party.inviteBack')}
          </button>
        )}
      </span>
    </OtherRow>
  );
}
