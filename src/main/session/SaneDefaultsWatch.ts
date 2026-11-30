/**
 * Sane defaults for the characters in play (`shared/saneDefaults.ts`).
 *
 * A new character has the tree's settings written into its file the first
 * time its stat sheet gives race, class and level (the user, 2026-11-28). A
 * level that brings different values is said, and written only when the
 * player asks through Compare Recommended Settings, which `offer` and `adopt` serve.
 * One instance for every session, composed in `client.ts` and fed from the
 * character push; it holds no file and no socket.
 */
import { t } from '../app/i18n';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { LayerWrite } from '../../shared/extensions';
import type { SessionId } from '../../shared/ipc';
import {
  chosenWrites,
  knownSubject,
  saneChanges,
  saneWrites,
  saneWritesGained,
  type KnownSubject,
  type SaneNode,
  type SaneOffer
} from '../../shared/saneDefaults';

export interface SaneDefaultsParts {
  /** The shipped tree; null where it would not load. */
  nodes(): readonly SaneNode[] | null;
  /** The character's file as it resolves now; null for a character with no file. */
  profile(id: SessionId): { awaits: boolean; automation: AutomationConfig } | null;
  /** The character as last published; null for a session that is not open. */
  state(id: SessionId): CharacterState | null;
  /** Writes into the character's file; `first` also takes its pending line out. The refusal, or null. */
  write(id: SessionId, writes: readonly LayerWrite[], first: boolean): string | null;
  notice(id: SessionId, message: string): void;
  /** Into the session's activity record, before the write. */
  record(id: SessionId, tag: string, text: string): void;
}

/** Who the sheet says the character is; null until race, class and level are all read. */
const subjectOf = (state: CharacterState): KnownSubject | null =>
  knownSubject({ race: state.race, className: state.className, level: state.progress.level });

const named = (writes: readonly LayerWrite[]): string =>
  writes.map(([path, value]) => `${path.join('.')}=${JSON.stringify(value)}`).join(' ');

/** Why nothing can be written, in words. */
function whyNot(why: Exclude<SaneOffer, { known: true }>['why']): string {
  switch (why) {
    case 'tree':
      return t('session.saneDefaults.noTree');
    case 'file':
      return t('session.saneDefaults.noFile');
    case 'sheet':
      return t('session.saneDefaults.notKnown');
    default: {
      const never: never = why;
      return never;
    }
  }
}

export class SaneDefaultsWatch {
  /** The level each character was last seen at in the realm, to notice the next one. */
  private readonly levels = new Map<SessionId, number>();
  /**
   * Characters whose first write was tried, written or refused: it happens
   * once, whether or not the file's pending line is gone by the next status line.
   */
  private readonly tried = new Set<SessionId>();

  constructor(private readonly parts: SaneDefaultsParts) {}

  /** The character as just published. */
  observe(id: SessionId, state: CharacterState): void {
    if (state.phase !== 'in-game') {
      this.levels.delete(id);
      return;
    }
    const who = subjectOf(state);
    // Unknown is not a character to pick defaults for: the sheet is waited for.
    if (who === null) return;
    const before = this.levels.get(id);
    this.levels.set(id, who.level);
    const nodes = this.parts.nodes();
    const profile = this.parts.profile(id);
    if (nodes === null || profile === null) return;
    if (profile.awaits) this.writeFirst(id, nodes, who);
    else if (before !== undefined && who.level > before)
      this.sayGained(id, nodes, who, before, profile.automation);
  }

  private writeFirst(id: SessionId, nodes: readonly SaneNode[], who: KnownSubject): void {
    const writes = saneWrites(nodes, who);
    if (writes === null || this.tried.has(id)) return;
    this.tried.add(id);
    this.parts.record(
      id,
      'defaults',
      `new character, level ${who.level} ${who.race} ${who.className}: ${named(writes)}`
    );
    const refusal = this.parts.write(id, writes, true);
    if (refusal === null) {
      this.parts.notice(id, t('session.saneDefaults.written', { ...who, count: writes.length }));
      return;
    }
    this.refuse(id, refusal);
    this.parts.notice(id, t('session.saneDefaults.refused', { error: refusal }));
  }

  private sayGained(
    id: SessionId,
    nodes: readonly SaneNode[],
    who: KnownSubject,
    before: number,
    automation: AutomationConfig
  ): void {
    const gained = saneChanges(automation, saneWritesGained(nodes, who, before));
    if (gained.length === 0) return;
    const settings = gained.map((change) => change.path).join(', ');
    this.parts.notice(id, t('session.saneDefaults.levelBrings', { level: who.level, settings }));
  }

  /** The tree's answer for the character as it stands, or which of the three things is missing. */
  private answer(
    id: SessionId
  ):
    | { who: KnownSubject; writes: LayerWrite[]; automation: AutomationConfig }
    | Exclude<SaneOffer, { known: true }> {
    const nodes = this.parts.nodes();
    if (nodes === null) return { known: false, why: 'tree' };
    const profile = this.parts.profile(id);
    if (profile === null) return { known: false, why: 'file' };
    const state = this.parts.state(id);
    const who = state === null ? null : subjectOf(state);
    const writes = who === null ? null : saneWrites(nodes, who);
    if (who === null || writes === null) return { known: false, why: 'sheet' };
    return { who, writes, automation: profile.automation };
  }

  /** What Compare Recommended Settings shows for this character. */
  offer(id: SessionId): SaneOffer {
    const answer = this.answer(id);
    if ('known' in answer) return answer;
    return { known: true, ...answer.who, changes: saneChanges(answer.automation, answer.writes) };
  }

  /**
   * Writes the settings the player kept, by path; the refusal, or null. A
   * path the tree does not give is left out, and `null` is a list that did
   * not parse. Every refusal is recorded with why.
   */
  adopt(id: SessionId, paths: readonly string[] | null): string | null {
    if (paths === null) return this.refuse(id, t('session.saneDefaults.badPaths'));
    const answer = this.answer(id);
    if ('known' in answer) return this.refuse(id, whyNot(answer.why));
    const chosen = chosenWrites(answer.writes, paths);
    if (chosen.length === 0) return null;
    this.parts.record(id, 'defaults', `kept: ${named(chosen)}`);
    return this.refuse(id, this.parts.write(id, chosen, false));
  }

  /** A refusal into the activity record on its way back to the window; null passes through. */
  private refuse(id: SessionId, refusal: string | null): string | null {
    if (refusal !== null) this.parts.record(id, 'refused', `sane defaults: ${refusal}`);
    return refusal;
  }

  /** A closed tab's character is no longer watched. */
  forget(id: SessionId): void {
    this.levels.delete(id);
    this.tried.delete(id);
  }
}
