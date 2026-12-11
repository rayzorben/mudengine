/**
 * The monster rules as a card asks for them, one monster at a time: its row
 * in every list a character reads, a write of its row into one of them, and
 * the Combat card's Treat as. Each handler parses what crossed the wire; the
 * lists are read as saved, and the editor writes the file that owns one.
 * See `mudengine-settings` › *A monster list shows the lists beneath it*.
 */
import { t } from '../app/i18n';
import { mobRuleLayers, type MobRuleSources } from '../config/mobRuleLayers';
import type { MobRuleHome } from '../config/mobRuleEdit';
import type { EditResult } from '../config/YamlFile';
import type { Transport } from '../host/Host';
import { Invoke } from '../../shared/ipc';
import {
  asMobRule,
  asMobRuleScope,
  asMobTreatment,
  type MobRule,
  type MobRuleScope,
  type MobTreatment,
  type MonsterRuleRows
} from '../../shared/mobRules';
import { mobKey } from '../../shared/world';

/** The part of the settings editor these handlers write through. */
interface MonsterRuleEditor {
  setRealmMobRule(realm: string, mob: string, treat: MobTreatment | null): EditResult;
  setMobRule(
    home: MobRuleHome,
    mob: string,
    next: (held: MobRule | undefined) => MobRule | null
  ): EditResult;
  ownMobRules(home: MobRuleHome): MobRule[];
}

export interface MonsterRuleDeps {
  transport: Pick<Transport, 'handle'>;
  /** The realm a character plays on, by its name, or undefined for no such character. */
  realmOf(session: string): string | undefined;
  editor(): MonsterRuleEditor;
  sources: MobRuleSources;
  /** The activity record a refusal goes into before it is said. */
  record(session: string, tag: string, text: string): void;
}

const rowFor = (rows: readonly MobRule[], mob: string): MobRule | null =>
  rows.find((row) => mobKey(row.mob) === mob) ?? null;

export function handleMonsterRules({
  transport,
  realmOf,
  editor,
  sources,
  record
}: MonsterRuleDeps): void {
  const { handle } = transport;
  const homeOf = (scope: MobRuleScope, session: string, realm: string): MobRuleHome =>
    scope === 'character'
      ? { scope, id: session }
      : scope === 'realm'
        ? { scope, realm }
        : { scope };
  /** A write that was not made: recorded with why, then said to the card. */
  const refuse = (session: unknown, why: string): string => {
    record(typeof session === 'string' ? session : '', 'monster-rule', why);
    return why;
  };

  // Parsed: a scope the form did not send reads nothing.
  handle(Invoke.inheritedMobRules, (_caller, scope, realm) => {
    const parsed = asMobRuleScope(scope);
    return parsed === null
      ? []
      : mobRuleLayers(parsed, typeof realm === 'string' ? realm : '', sources);
  });

  // One monster's row in each list, as saved; null for a character this client does not hold.
  handle(Invoke.monsterRule, (_caller, session, mob): MonsterRuleRows | null => {
    const realm = typeof session === 'string' ? realmOf(session) : undefined;
    if (typeof session !== 'string' || realm === undefined || typeof mob !== 'string') return null;
    const key = mobKey(mob);
    // The three lists a card writes are read from their files, as the write reads them: the
    // stores holding them in memory learn of a write only when they next look at the directory.
    const own = (home: MobRuleHome): MobRule | null => rowFor(editor().ownMobRules(home), key);
    return {
      megamud: rowFor(sources.megamud(), key),
      global: own(homeOf('global', session, realm)),
      realm: own(homeOf('realm', session, realm)),
      character: own(homeOf('character', session, realm))
    };
  });

  // Parsed: a row or a scope the card did not offer writes nothing; null takes the row out.
  handle(Invoke.setMonsterRule, (_caller, session, scope, mob, row) => {
    const realm = typeof session === 'string' ? realmOf(session) : undefined;
    if (typeof session !== 'string' || realm === undefined) {
      return refuse(session, t('app.profiles.noSuchCharacter'));
    }
    const where = asMobRuleScope(scope);
    if (where === null) return refuse(session, t('errors.settings.mobRuleScopeUnknown'));
    if (typeof mob !== 'string') return refuse(session, t('errors.settings.mobRuleNameRequired'));
    const parsed = row === null ? null : asMobRule(row);
    if (row !== null && (parsed === null || parsed.mob !== mobKey(mob))) {
      return refuse(session, t('errors.settings.mobRuleUnread'));
    }
    const result = editor().setMobRule(homeOf(where, session, realm), mob, () => parsed);
    return result.ok ? null : refuse(session, result.error);
  });

  // Parsed: a treatment the card did not offer writes nothing; null takes the realm's row out.
  handle(Invoke.treatMonster, (_caller, session, mob, treat) => {
    const realm = typeof session === 'string' ? realmOf(session) : undefined;
    if (realm === undefined) return refuse(session, t('app.profiles.noSuchCharacter'));
    const parsed = treat === null ? null : asMobTreatment(treat);
    if (typeof mob !== 'string') return refuse(session, t('errors.settings.mobRuleNameRequired'));
    if (treat !== null && parsed === null) {
      return refuse(session, t('errors.settings.mobRuleTreatUnknown'));
    }
    const result = editor().setRealmMobRule(realm, mob, parsed);
    return result.ok ? null : refuse(session, result.error);
  });
}
