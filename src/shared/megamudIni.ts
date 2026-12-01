/**
 * A MegaMUD character file (`Chars/<name>.ini`) read as this client's settings.
 *
 * Each row names the ini key and the setting it becomes. The meanings come
 * from MegaMUD 2.1's own help (`MegaMud.chm`, the Health, Combat, Spells,
 * Party and Other pages) and its `sample.ini`. A key with no setting that
 * means the same thing is left out rather than bent to fit: `PartyRank` (its
 * numbering is not documented), `AttackNeutral` (four engage policies here,
 * and MegaMUD 2.0 narrowed the switch to monsters marked not hostile),
 * `MaxMstrExp` (a room's total here it is one monster's). A blank text key is
 * a field nobody filled in, so it changes nothing. Pure: main reads the file.
 */
import { DENOMINATIONS, type Denomination } from './character';
import { BLESSING_FALLBACK_MIN_S, type BlessingConfig } from './blessings';
import type { LayerWrite } from './extensions';
import type { SaneChange } from './saneDefaults';

/** What Import From MegaMUD has to show for one character, or why the file gave nothing. */
export type MegamudOffer =
  { ok: true; name: string | null; changes: SaneChange[] } | { ok: false; error: string };

/** The file's sections, each a map of its keys; both lower-cased, as MegaMUD reads them. */
export type IniSections = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** `[Section]` and `key=value` lines; anything else (a `;` comment, a blank) is skipped. */
export function readIni(text: string): IniSections {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^\[(.+)\]$/.exec(line);
    if (heading !== null) {
      const name = heading[1]!.trim().toLowerCase();
      current = sections.get(name) ?? new Map<string, string>();
      sections.set(name, current);
      continue;
    }
    const at = line.indexOf('=');
    if (current === null || at <= 0 || line.startsWith(';')) continue;
    current.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
  }
  return sections;
}

/** One key's value, or undefined where the file does not state it. */
const keyOf = (ini: IniSections, section: string, key: string): string | undefined =>
  ini.get(section.toLowerCase())?.get(key.toLowerCase());

const wholeOf = (value: string | undefined): number | undefined =>
  value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;

/** A MegaMUD percentage as a fraction of maximum; over 100 is not a percentage. */
const shareOf = (value: string | undefined): number | undefined => {
  const whole = wholeOf(value);
  return whole === undefined || whole > 100 ? undefined : whole / 100;
};

const switchOf = (value: string | undefined): boolean | undefined =>
  value === '1' ? true : value === '0' ? false : undefined;

const textOf = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

/** A spell field: MegaMUD takes the short name, and some players typed the `c` in front. */
const spellOf = (value: string | undefined): string | undefined =>
  textOf(value?.replace(/^(?:c|cast)\s+/i, '').trim());

/**
 * A cast count. MegaMUD's 0 is *zero casts* and this client's is *no limit*,
 * so a 0 says nothing here; the spell beside it is what decides.
 */
const castsOf = (value: string | undefined): number | undefined => {
  const whole = wholeOf(value);
  return whole === 0 ? undefined : whole;
};

type Reader = (value: string | undefined) => unknown;

/** One ini key and the setting it becomes, under `automation`. */
interface Row {
  section: string;
  key: string;
  path: string;
  read: Reader;
}

const row = (section: string, key: string, path: string, read: Reader): Row => ({
  section,
  key,
  path,
  read
});

const negated = (value: string | undefined): boolean | undefined => {
  const on = switchOf(value);
  return on === undefined ? undefined : !on;
};

/** On wherever the threshold beside it is above 0: MegaMUD's 0 is *never*. */
const onAbove = (value: string | undefined): boolean | undefined => {
  const share = shareOf(value);
  return share === undefined ? undefined : share > 0;
};

const ROWS: readonly Row[] = [
  row('Health', 'HpRest%', 'health.restBelow', shareOf),
  row('Health', 'HpFull%', 'health.restTo', shareOf),
  row('Health', 'ManaRest%', 'health.restBelowMana', shareOf),
  row('Health', 'ManaFull%', 'health.restToMana', shareOf),
  row('Health', 'UseMeditate', 'health.useMeditate', switchOf),
  row('Health', 'MeditateB4Rest', 'health.meditateFirst', switchOf),
  row('Health', 'HpHeal%', 'spells.healBelow', shareOf),
  row('Health', 'HpHealAtt%', 'spells.healBelowInCombat', shareOf),
  row('Health', 'ManaHeal%', 'spells.healMinMana', shareOf),
  row('Health', 'HpRun%', 'safety.retreat.enabled', onAbove),
  row('Health', 'HpRun%', 'safety.retreat.belowHealth', shareOf),
  row('Health', 'ManaRun%', 'safety.retreat.belowMana', shareOf),
  row('Health', 'HpLogoff%', 'safety.hangUp.enabled', onAbove),
  row('Health', 'HpLogoff%', 'safety.hangUp.belowHealth', shareOf),
  row('Spells', 'HealCmd', 'spells.heal', spellOf),
  row('Spells', 'RegenCmd', 'health.restSpell', spellOf),
  row('Spells', 'BlindCmd', 'spells.cures.blindness', spellOf),
  row('Spells', 'PoisonCmd', 'spells.cures.poison', spellOf),
  row('Spells', 'DiseaseCmd', 'spells.cures.disease', spellOf),
  row('Spells', 'FreedomCmd', 'spells.cures.freedom', spellOf),
  row('Combat', 'AttackSpl', 'spells.attack', spellOf),
  row('Combat', 'MaxCastCnt', 'spells.attackCasts', castsOf),
  row('Combat', 'ManaAttack%', 'spells.attackMinMana', shareOf),
  row('Combat', 'AttackSpl2', 'spells.attackFallback', spellOf),
  row('Combat', 'MaxCastCnt2', 'spells.fallbackCasts', castsOf),
  row('Combat', 'ManaAttack2%', 'spells.fallbackMinMana', shareOf),
  row('Combat', 'MultAttack', 'spells.areaAttack', spellOf),
  row('Combat', 'MultMstrCnt', 'spells.areaMinMobs', wholeOf),
  row('Combat', 'ManaMultAtt%', 'spells.areaMinMana', shareOf),
  row('Combat', 'MultCastCnt', 'spells.areaCasts', castsOf),
  row('Combat', 'PreMultAttack', 'spells.areaPrecast', spellOf),
  row('Combat', 'MaxMstrs', 'combat.maxMobs', wholeOf),
  row('Combat', 'MinMstrs', 'combat.minMobs', wholeOf),
  row('Combat', 'PoliteAttacks', 'combat.politeAttacks', switchOf),
  row('Party', 'AttackLast', 'party.attackLast', switchOf),
  row('Party', 'DefendParty', 'party.defendParty', switchOf),
  row('Party', 'AttLeaderMstr', 'party.assistLeader', switchOf),
  row('Party', 'PartyAskHeal%', 'party.askForHealBelow', shareOf),
  row('Party', 'PartyWait%', 'party.waitBelow', shareOf),
  row('Party', 'PartyWaitMax', 'party.waitMinutes', wholeOf),
  row('Party', 'IgnoreWait', 'party.ignoreWait', switchOf),
  row('Party', 'IgnoreParty', 'party.ignoreParty', switchOf),
  row('Party', 'SendPanic', 'party.sayPanic', switchOf),
  row('Party', 'AskHealth', 'party.askHealth', switchOf),
  row('Party', 'ParPeriod', 'party.parSeconds', wholeOf),
  row('Party', 'ParAfterRound', 'party.parAfterRound', switchOf),
  row('Party', 'PartyHeal1', 'spells.healPartyWith', spellOf),
  row('Cash', 'StashCoin', 'banking.autoDeposit', switchOf),
  row('Other', 'CanPickLocks', 'movement.pickLocks', switchOf),
  row('Other', 'PickMax', 'movement.pickTries', wholeOf),
  row('Other', 'BashMax', 'movement.bashTries', wholeOf),
  row('Other', 'SearchMax', 'search.tries', wholeOf),
  row('Other', 'MustSneak', 'movement.sneak', switchOf),
  row('Other', 'LightDimRooms', 'movement.lightDimRooms', switchOf),
  row('Other', 'CanDisarmTraps', 'movement.disarmTraps', switchOf),
  row('Other', 'IgnoreBlind', 'movement.walkWhileBlind', switchOf),
  row('Other', 'IgnorePoison', 'movement.walkWhilePoisoned', switchOf),
  row('Other', 'IgnoreConfusion', 'movement.walkWhileConfused', switchOf),
  row('Other', 'HangupNaked', 'safety.hangUp.whenNaked', switchOf),
  row('Talk', 'LookPlayers', 'talk.lookAtPlayers', switchOf),
  row('Talk', 'NoRemoteCmds', 'remotes.enabled', negated),
  row('Talk', 'NoGangCmds', 'remotes.gangpath', negated),
  row('Talk', 'AutoAfk', 'afk.enabled', switchOf),
  row('Talk', 'AfkTimeout', 'afk.afterMinutes', wholeOf),
  row('Talk', 'AfkReply', 'afk.reply', textOf),
  row('PvP', 'NotifyGang', 'safety.pvp.notifyGang', switchOf),
  // The toolbar's switches as MegaMUD last saved them, where one is a setting here.
  row('MegaMud', 'AutoBless', 'spells.autoBless', switchOf),
  row('MegaMud', 'AutoLight', 'movement.provideLight', switchOf),
  row('MegaMud', 'AutoCash', 'loot.coins', switchOf),
  row('MegaMud', 'AutoSearch', 'search.enabled', switchOf)
];

/** `WantRunic` … `WantCopper`, in the order the client lists coins; null where none is stated. */
const COIN_KEYS: Readonly<Record<Denomination, string>> = {
  runic: 'WantRunic',
  platinum: 'WantPlat',
  gold: 'WantGold',
  silver: 'WantSilver',
  copper: 'WantCopper'
};

function coinKinds(ini: IniSections): Denomination[] | undefined {
  const stated = DENOMINATIONS.filter((kind) => keyOf(ini, 'Cash', COIN_KEYS[kind]) !== undefined);
  if (stated.length === 0) return undefined;
  return DENOMINATIONS.filter((kind) => keyOf(ini, 'Cash', COIN_KEYS[kind]) === '1');
}

/** The stricter of `DontBeMedium` and `DontBeHeavy`; both 0 is `never`. */
function stopAtGrade(ini: IniSections): string | undefined {
  const medium = switchOf(keyOf(ini, 'Cash', 'DontBeMedium'));
  const heavy = switchOf(keyOf(ini, 'Cash', 'DontBeHeavy'));
  if (medium === undefined && heavy === undefined) return undefined;
  return medium === true ? 'medium' : heavy === true ? 'heavy' : 'never';
}

/** A backstab is the opener when it is ticked; else the pre-attack spell, cast once to open. */
function opener(ini: IniSections): string | undefined {
  if (switchOf(keyOf(ini, 'Combat', 'CanBackStab')) === true) return 'bs';
  return spellOf(keyOf(ini, 'Combat', 'PreAttack'));
}

/** MegaMUD's default attack command: this client's blank picks the word per target instead. */
function attack(ini: IniSections): string | undefined {
  const command = textOf(keyOf(ini, 'Combat', 'AttackCmd'));
  return command === undefined || /^(?:a|attack)$/i.test(command) ? undefined : command;
}

/**
 * `BlessCmd1..10` for this character and `PartyBless1..4` for the party, with
 * `BlessTim` as the recast clock, `BlessPri` or the Other page's
 * `BlessPriority` as before a heal, `BlessCombat` and `ManaBless%`. None
 * filled in says nothing, so a list kept here is not emptied.
 */
function blessings(ini: IniSections): BlessingConfig[] | undefined {
  const minMana = shareOf(keyOf(ini, 'Health', 'ManaBless%')) ?? 0;
  const allFirst = switchOf(keyOf(ini, 'Other', 'BlessPriority')) === true;
  const inCombat = switchOf(keyOf(ini, 'Other', 'BlessCombat')) === true;
  const rows: BlessingConfig[] = [];
  for (let n = 1; n <= 10; n++) {
    const spell = spellOf(keyOf(ini, 'Spells', `BlessCmd${n}`));
    if (spell === undefined) continue;
    const seconds = wholeOf(keyOf(ini, 'Spells', `BlessTim${n}`)) ?? 0;
    const first = allFirst || switchOf(keyOf(ini, 'Spells', `BlessPri${n}`)) === true;
    rows.push({
      spell,
      target: 'self',
      minMana,
      prioritizeOverHeal: first,
      inCombat,
      ...(seconds > 0 ? { fallbackSeconds: Math.max(BLESSING_FALLBACK_MIN_S, seconds) } : {})
    });
  }
  for (let n = 1; n <= 4; n++) {
    const spell = spellOf(keyOf(ini, 'Party', `PartyBless${n}`));
    if (spell === undefined) continue;
    rows.push({ spell, target: 'party', minMana, prioritizeOverHeal: allFirst, inCombat });
  }
  return rows.length > 0 ? rows : undefined;
}

/** The settings a MegaMUD character file states, one write a setting, in the file's terms. */
export function megamudWrites(ini: IniSections): LayerWrite[] {
  const writes: LayerWrite[] = [];
  const put = (path: string, value: unknown): void => {
    if (value !== undefined) writes.push([path.split('.'), value]);
  };
  for (const { section, key, path, read } of ROWS) put(path, read(keyOf(ini, section, key)));
  put('combat.attack', attack(ini));
  put('combat.opener', opener(ini));
  put('loot.coinKinds', coinKinds(ini));
  put('loot.stopAtGrade', stopAtGrade(ini));
  put('spells.blessings', blessings(ini));
  return writes;
}

/** The character's name in `[Player]`, as MegaMUD last read it off the stat sheet. */
export function megamudName(ini: IniSections): string | null {
  return textOf(keyOf(ini, 'Player', 'Name')) ?? null;
}

/** Whether the text is a MegaMUD character file at all: it has the `[MegaMud]` section. */
export function isMegamudIni(ini: IniSections): boolean {
  return ini.has('megamud');
}
