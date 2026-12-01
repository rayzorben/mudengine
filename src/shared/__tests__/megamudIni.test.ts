import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, normalizeConfig } from '../config';
import { unknownWrites, type LayerWrite } from '../extensions';
import { isMegamudIni, megamudName, megamudWrites, readIni } from '../megamudIni';
import { valueAt } from '../values';

/** The keys of MegaMUD 2.1's `Chars/sample.ini` this test reads, with its own values. */
const SAMPLE = [
  '[MegaMud]',
  'AutoCombat=1',
  'AutoBless=1',
  'AutoLight=1',
  'AutoCash=1',
  'AutoSearch=0',
  '[Health]',
  'HpFull%=99',
  'HpRest%=90',
  'HpHeal%=80',
  'HpHealAtt%=70',
  'HpRun%=30',
  'HpLogoff%=10',
  'ManaFull%=100',
  'ManaRest%=20',
  'ManaHeal%=50',
  'ManaRun%=0',
  'ManaBless%=80',
  'UseMeditate=0',
  'MeditateB4Rest=0',
  '[Spells]',
  'HealCmd=',
  'BlessCmd1=',
  '[Combat]',
  'AttackCmd=a',
  'PreAttack=',
  'AttackSpl=',
  'MaxCastCnt=10',
  'MaxCastCnt2=10',
  'MultMstrCnt=3',
  'MultCastCnt=1',
  'ManaMultAtt%=50',
  'CanBackStab=0',
  'PoliteAttacks=1',
  'MaxMstrs=3',
  'MinMstrs=0',
  '[Party]',
  'AttackLast=0',
  'AskHealth=1',
  'AttLeaderMstr=1',
  'DefendParty=1',
  'PartyAskHeal%=50',
  'PartyWait%=50',
  'PartyWaitMax=2',
  'ParPeriod=15',
  '[Cash]',
  'WantCopper=0',
  'WantSilver=0',
  'WantGold=1',
  'WantPlat=1',
  'WantRunic=1',
  'DontBeHeavy=0',
  'DontBeMedium=0',
  'StashCoin=0',
  '[Talk]',
  'LookPlayers=1',
  'NoRemoteCmds=0',
  'NoGangCmds=1',
  'AutoAfk=1',
  'AfkTimeout=5',
  'AfkReply={AFK}',
  '[Other]',
  'CanPickLocks=0',
  'PickMax=3',
  'BashMax=3',
  'IgnoreBlind=0',
  'MustSneak=0',
  '[Player]',
  'Name='
].join('\r\n');

const at = (writes: readonly LayerWrite[], path: string): unknown =>
  writes.find(([where]) => where.join('.') === path)?.[1];

describe('a MegaMUD character file', () => {
  it('reads sections and keys whatever their case, with CRLF line ends', () => {
    const ini = readIni('[health]\r\nhprest%=40\r\n; a comment\r\n[MEGAMUD]\r\n');
    expect(isMegamudIni(ini)).toBe(true);
    expect(megamudWrites(ini)).toContainEqual([['health', 'restBelow'], 0.4]);
    expect(isMegamudIni(readIni('[Health]\nHpRest%=40\n'))).toBe(false);
  });

  it("gives the sample's percentages as fractions and its switches as switches", () => {
    const writes = megamudWrites(readIni(SAMPLE));
    expect(at(writes, 'health.restBelow')).toBe(0.9);
    expect(at(writes, 'health.restTo')).toBe(0.99);
    expect(at(writes, 'health.restBelowMana')).toBe(0.2);
    expect(at(writes, 'safety.retreat.enabled')).toBe(true);
    expect(at(writes, 'safety.retreat.belowHealth')).toBe(0.3);
    expect(at(writes, 'safety.hangUp.belowHealth')).toBe(0.1);
    expect(at(writes, 'spells.healBelowInCombat')).toBe(0.7);
    expect(at(writes, 'combat.politeAttacks')).toBe(true);
    expect(at(writes, 'combat.maxMobs')).toBe(3);
    expect(at(writes, 'party.parSeconds')).toBe(15);
    expect(at(writes, 'remotes.gangpath')).toBe(false);
    expect(at(writes, 'remotes.enabled')).toBe(true);
    expect(at(writes, 'loot.coinKinds')).toEqual(['runic', 'platinum', 'gold']);
    expect(at(writes, 'loot.stopAtGrade')).toBe('never');
  });

  it('leaves a blank field, the default attack and an ambiguous key alone', () => {
    const writes = megamudWrites(readIni(SAMPLE));
    const paths = writes.map(([path]) => path.join('.'));
    expect(paths).not.toContain('spells.heal');
    expect(paths).not.toContain('spells.attack');
    expect(paths).not.toContain('spells.blessings');
    expect(paths).not.toContain('combat.attack');
    expect(paths).not.toContain('combat.opener');
    expect(paths).not.toContain('combat.engage');
    expect(megamudName(readIni(SAMPLE))).toBeNull();
  });

  it('turns MegaMUD-off thresholds and cast counts into what this client means by them', () => {
    const writes = megamudWrites(
      readIni(
        '[MegaMud]\n[Health]\nHpRun%=0\nHpLogoff%=0\n[Combat]\nMaxCastCnt=0\nAttackSpl=c mmis'
      )
    );
    expect(at(writes, 'safety.retreat.enabled')).toBe(false);
    expect(at(writes, 'safety.hangUp.enabled')).toBe(false);
    // MegaMUD's 0 is zero casts and this client's is no limit, so it says nothing.
    expect(at(writes, 'spells.attackCasts')).toBeUndefined();
    expect(at(writes, 'spells.attack')).toBe('mmis');
  });

  it('builds blessings from the ten own and four party rows', () => {
    const writes = megamudWrites(
      readIni(
        [
          '[MegaMud]',
          '[Health]',
          'ManaBless%=40',
          '[Spells]',
          'BlessCmd1=bles',
          'BlessPri1=1',
          'BlessTim1=10',
          'BlessCmd3=prot',
          '[Party]',
          'PartyBless1=bles',
          '[Other]',
          'BlessCombat=1'
        ].join('\n')
      )
    );
    expect(at(writes, 'spells.blessings')).toEqual([
      {
        spell: 'bles',
        target: 'self',
        minMana: 0.4,
        prioritizeOverHeal: true,
        inCombat: true,
        fallbackSeconds: 30
      },
      { spell: 'prot', target: 'self', minMana: 0.4, prioritizeOverHeal: false, inCombat: true },
      { spell: 'bles', target: 'party', minMana: 0.4, prioritizeOverHeal: false, inCombat: true }
    ]);
  });

  it('opens with a backstab when it is ticked, else the pre-attack spell', () => {
    const opener = (text: string): unknown =>
      at(megamudWrites(readIni(`[MegaMud]\n[Combat]\n${text}`)), 'combat.opener');
    expect(opener('CanBackStab=1\nPreAttack=mmis')).toBe('bs');
    expect(opener('CanBackStab=0\nPreAttack=mmis')).toBe('mmis');
  });

  it('writes only settings the client has, each as the options file reads it back', () => {
    const full = [
      SAMPLE,
      '[Spells]',
      'HealCmd=mend',
      'RegenCmd=regn',
      'BlindCmd=cubl',
      'BlessCmd1=bles',
      '[Combat]',
      'AttackCmd=kic',
      'PreAttack=mmis',
      'AttackSpl=lbol',
      'AttackSpl2=fbol',
      'MultAttack=fbal',
      'PreMultAttack=flas',
      '[Party]',
      'PartyHeal1=mend',
      '[Player]',
      'Name=Rayzor'
    ].join('\n');
    const ini = readIni(full);
    expect(megamudName(ini)).toBe('Rayzor');
    const writes = megamudWrites(ini);
    expect(unknownWrites(DEFAULT_CONFIG.automation, writes)).toEqual([]);
    const automation: Record<string, unknown> = {};
    for (const [path, value] of writes) {
      let table = automation;
      for (const key of path.slice(0, -1)) table = (table[key] ??= {}) as Record<string, unknown>;
      table[path[path.length - 1]!] = value;
    }
    const read = normalizeConfig({ automation }).automation;
    for (const [path, value] of writes) expect([path, valueAt(read, path)]).toEqual([path, value]);
  });
});
