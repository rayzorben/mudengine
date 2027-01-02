import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import {
  judgeRemote,
  formatEncumbrance,
  formatExp,
  formatHave,
  formatLevel,
  formatLives,
  formatMoveAnswer,
  formatPath,
  formatSettings,
  formatStats,
  formatStatus,
  formatVersion,
  formatWealth,
  formatWhat,
  formatWhere,
  formatWho,
  withCommas,
  REMOTES,
  REMOTE_NAMES,
  formatVitals,
  parseRemoteCall,
  parseUnknownCall,
  isRemoteTalk,
  parseRemoteReply,
  formatStoppers,
  formatStoppersAsked,
  readStoppersAsked,
  readWhere,
  parseRoomAddress,
  isExtended,
  plainRemote,
  EXTENDED_REMOTES,
  formatDeaths,
  formatAbilities,
  formatStepAnswer,
  readAbilAsked
} from '../remotes';
import { readRecentDeath } from '../recentDeaths';

describe('the `@` command vocabulary', () => {
  /*
   * A closed union with its runtime table beside it, in the shape this codebase
   * keeps them. A name in one and not the other is a command the parser accepts
   * and the responder has nothing to say about.
   */
  it('has a row for every name, and no row for a name it does not have', () => {
    expect(Object.keys(REMOTES).sort()).toEqual([...REMOTE_NAMES].sort());
    for (const name of REMOTE_NAMES) expect(REMOTES[name].name).toBe(name);
  });

  /*
   * Every command that is not round-tripped has to say why, in its own row —
   * an unread one in writing, a refused one by naming which standing refusal
   * answers it (the sentence itself is UI copy in locales/ui.en.yaml, under
   * automation.peers.refusal.<id>, kept alive by i18n-coverage.test.ts).
   */
  it('gives a reason for everything it will not answer', () => {
    for (const spec of Object.values(REMOTES)) {
      if (spec.support === 'unread') expect(spec.because.length, spec.name).toBeGreaterThan(10);
      if (spec.support === 'refused') {
        expect(['relog', 'panic'], spec.name).toContain(spec.refusal);
      }
    }
  });
});

describe('reading a command out of a chat message', () => {
  it('reads the ones the captures show', () => {
    expect(parseRemoteCall('@health')).toEqual({ name: 'health', argument: null, raw: 'health' });
    expect(parseRemoteCall('@do a ooze')).toEqual({
      name: 'do',
      argument: 'a ooze',
      raw: 'do'
    });
    expect(parseRemoteCall('@party go rift')?.argument).toBe('go rift');
    expect(parseRemoteCall('@get-all')?.name).toBe('get-all');
    expect(parseRemoteCall('@kill Gambit')?.argument).toBe('Gambit');
    expect(parseRemoteCall('@panic!')?.name).toBe('panic!');
  });

  it('reads @deaths as @death', () => {
    expect(parseRemoteCall('@deaths')).toEqual({ name: 'death', argument: null, raw: 'deaths' });
    expect(parseUnknownCall('@deaths')).toBeNull();
  });

  /*
   * captures/074: MegaMUD annotates its own `@wait`. The annotation is not part
   * of the vocabulary — a realm's version may word it differently — so it is
   * kept as the argument rather than matched.
   */
  it('keeps MegaMUD’s own annotation as the argument rather than matching it', () => {
    expect(parseRemoteCall("@wait (can't move)")).toEqual({
      name: 'wait',
      argument: "(can't move)",
      raw: 'wait'
    });
  });

  /*
   * Anchored at the start, which is what keeps a client from being driven by a
   * sentence somebody wrote *about* it. `Stiffy gossips: wow ... @health` is a
   * real line from the corpus.
   */
  it('is not driven by somebody talking about a command', () => {
    expect(parseRemoteCall('wow a mud player, ill bet you get @health')).toBeNull();
    expect(parseRemoteCall('@nonsense')).toBeNull();
    expect(parseRemoteCall('health')).toBeNull();
  });
});

describe('reading an @ word this client has no entry for', () => {
  // The word Rayzor's player first remembered (todo 20261102-2217-01).
  it('reads the word and its argument', () => {
    expect(parseUnknownCall('@auto-attack on')).toEqual({ word: 'auto-attack', argument: 'on' });
    expect(parseUnknownCall('@Auto-Attack')).toEqual({ word: 'auto-attack', argument: null });
  });

  it('reads no word the vocabulary has, so a known call is read as before', () => {
    for (const name of REMOTE_NAMES) {
      expect(parseUnknownCall(`@${name}`)).toBeNull();
      expect(parseRemoteCall(`@${name}`)?.name).toBe(name);
    }
    // MegaMUD's tagged call (captures/081) is neither.
    expect(parseUnknownCall('@health{L7}')).toBeNull();
    expect(parseRemoteCall('@health{L7}')).toBeNull();
  });

  // The positive control is the first test: the same anchor reads `@auto-attack on`.
  it.each([
    'wow a mud player, ill bet you get @auto-attack',
    'mail me at rayzor@gmail.com',
    '@gmail.com',
    '@ the gates',
    '@123',
    '@-attack',
    '@auto_attack',
    '{ok}'
  ])('reads %s as talk', (message) => {
    expect(parseUnknownCall(message)).toBeNull();
  });

  /*
   * Every `@` that opens a captured message is a word the vocabulary has
   * (`@kill Gambit`, `@held`, `@blind`, `@wait (can't move)`), so nothing
   * captured is read as unknown, and nothing is read both ways.
   */
  const dir = path.resolve('captures');
  it.runIf(fs.existsSync(dir))('reads nothing captured as an unknown word', () => {
    const said =
      /(?:telepaths|gossips|gangpaths|broadcasts|auctions): (.*)$|says(?: \([^)]*\))? "(.*)"$/;
    let calls = 0;
    const unknown: string[] = [];
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.txt'))) {
      for (const line of fs.readFileSync(path.join(dir, file), 'utf8').split('\n')) {
        const match = said.exec(line.replace(/\r$/, ''));
        const message = match?.[1] ?? match?.[2];
        if (message === undefined) continue;
        if (parseRemoteCall(message) !== null) calls += 1;
        if (parseUnknownCall(message) !== null) unknown.push(`${file}: ${message}`);
      }
    }
    expect(calls).toBeGreaterThan(50);
    expect(unknown).toEqual([]);
  });
});

describe('reading another client’s reply', () => {
  /* captures/055 and captures/123, exactly as they appear. */
  it('reads both captured shapes', () => {
    expect(parseRemoteReply('{HP=600/600}')).toEqual({
      kind: 'vitals',
      hp: 600,
      hpMax: 600,
      mana: null,
      manaMax: null,
      resting: false
    });
    expect(parseRemoteReply('{HP=4434/4434,MA=516/516}')).toEqual({
      kind: 'vitals',
      hp: 4434,
      hpMax: 4434,
      mana: 516,
      manaMax: 516,
      resting: false
    });
    expect(parseRemoteReply('{ok}')).toEqual({ kind: 'ok' });
  });

  /* `@have`'s captured pair, `@stoppers`' id in the same frame, and `@wealth`'s copper (todo 20261021-1200-01). */
  it('reads {no}, {yes: n} and {n copper}', () => {
    expect(parseRemoteReply('{no}')).toEqual({ kind: 'no' });
    expect(parseRemoteReply('{yes: 1}')).toEqual({ kind: 'yes', figure: 1 });
    expect(parseRemoteReply('{yes: 690}')).toEqual({ kind: 'yes', figure: 690 });
    expect(parseRemoteReply('{1234 copper}')).toEqual({ kind: 'wealth', copper: 1234 });
    const river = { items: [690, 691, 1181], wards: [] };
    expect(formatStoppers([5, 1181, 690], river, true)).toBe('{yes: 690}');
    expect(formatStoppers([5], { items: [690], wards: [] }, true)).toBe('{no}');
    expect(formatStoppers(null, river, true)).toBeNull();
    expect(readStoppersAsked('690, 691,1181')).toEqual(river);
    expect(readStoppersAsked('raft')).toBeNull();
    expect(readStoppersAsked(null)).toBeNull();
  });

  /* Soul leading Rayzor and Yang into the desert, 2026-12-15: the waterskin after the `;`. */
  it('counts a ward item only where wards are used', () => {
    const desert = { items: [1180], wards: [283] };
    expect(formatStoppersAsked(desert)).toBe('1180;283');
    expect(formatStoppersAsked({ items: [690], wards: [] })).toBe('690');
    expect(readStoppersAsked('1180;283')).toEqual(desert);
    expect(readStoppersAsked(';283')).toEqual({ items: [], wards: [283] });
    expect(readStoppersAsked('1180;283;5')).toBeNull();
    expect(readStoppersAsked(';')).toBeNull();
    expect(formatStoppers([283], desert, true)).toBe('{yes: 283}');
    expect(formatStoppers([283], desert, false)).toBe('{no wards}');
    expect(formatStoppers([], desert, true)).toBe('{no}');
    expect(parseRemoteReply('{no wards}')).toEqual({ kind: 'no-wards' });
    expect(formatStoppers([1180, 283], desert, false)).toBe('{yes: 1180}');
  });

  /* The mana field is optional for the same reason it is in the status line. */
  it('reads a kai class’s spelling of the mana field', () => {
    expect(parseRemoteReply('{HP=62/62,KAI=4/10}')).toEqual({
      kind: 'vitals',
      hp: 62,
      hpMax: 62,
      mana: 4,
      manaMax: 10,
      resting: false
    });
  });

  /* Brackle's MegaMUD 2.1, 2026-10-14 (todo 142); the other words are its format strings. */
  it('keeps the figures when MegaMUD appends what the character is doing', () => {
    expect(parseRemoteReply('{HP=105/693,KAI=3/51, Resting}')).toEqual({
      kind: 'vitals',
      hp: 105,
      hpMax: 693,
      mana: 3,
      manaMax: 51,
      resting: true
    });
    expect(parseRemoteReply('{HP=50/600, Poisoned, Cant move}')).toMatchObject({
      hp: 50,
      hpMax: 600,
      resting: false
    });
    expect(parseRemoteReply('{HP=50/600, Resting, Poisoned}')).toMatchObject({ resting: true });
    expect(parseRemoteReply('{HP=50/600, Poisoned, Resting}')).toMatchObject({ resting: true });
    expect(parseRemoteReply('{HP=50/600, Dancing}')).toBeNull();
  });

  it('reads nothing out of ordinary chat', () => {
    expect(parseRemoteReply('hello')).toBeNull();
    expect(parseRemoteReply('{HP=600}')).toBeNull();
  });
});

describe('answering with this character’s own numbers', () => {
  it('states the pair the captures show', () => {
    expect(formatVitals(600, 600, null, null)).toBe('{HP=600/600}');
    expect(formatVitals(4434, 4434, 516, 516)).toBe('{HP=4434/4434,MA=516/516}');
  });

  /*
   * Null rather than a lie. `{HP=62/0}` reads as full health on somebody else's
   * screen, and `{HP=62}` is a shape no capture shows and no other client
   * parses.
   */
  it('says nothing at all when no maximum has arrived', () => {
    expect(formatVitals(62, null, null, null)).toBeNull();
    expect(formatVitals(null, 100, null, null)).toBeNull();
  });

  /* And leaves the mana half out rather than sending a zero for a warrior. */
  it('leaves out a mana half the character does not have', () => {
    expect(formatVitals(62, 62, null, null)).toBe('{HP=62/62}');
  });

  it('round-trips its own answer', () => {
    expect(parseRemoteReply(formatVitals(62, 62, 4, 10)!)).toEqual({
      kind: 'vitals',
      hp: 62,
      hpMax: 62,
      mana: 4,
      manaMax: 10,
      resting: false
    });
  });
});

describe('the gang grant, once the roster can answer it', () => {
  const gang = { gang: ['exp' as const], party: [], players: {} };
  it('allows on a shared gang', () => {
    expect(judgeRemote('spike', 'exp', gang, { inGang: true, inParty: false })).toEqual({
      allowed: true,
      because: 'gang'
    });
  });
  it('refuses a different gang without calling it unresolved', () => {
    expect(judgeRemote('spike', 'exp', gang, { inGang: false, inParty: false })).toEqual({
      allowed: false,
      because: 'not-granted',
      gangUnresolved: false,
      notInParty: false
    });
  });
});

/*
 * Every shape below is what MegaMUD 2.1 answered on the live realm
 * (`npm run probe:megamud -- --to Rand`, 2026-08-29, captures/215). Where a
 * shape is not captured the formatter returns null, and that is asserted too.
 */
describe('answering the questions the way MegaMUD does', () => {
  it('prints a thousands separator the way Needed: 2,150 does', () => {
    expect(withCommas(2150)).toBe('2,150');
    expect(withCommas(0)).toBe('0');
    expect(withCommas(1_234_567)).toBe('1,234,567');
  });

  it('answers @exp in the captured frame, with ? where nothing can be computed', () => {
    expect(formatExp(0, 2150, null)).toBe(
      '{Made: 0  Needed: 2,150  Rate: ? k/hr  Will level in: ?}'
    );
  });

  /* A scope that has not begun is "nothing counted", not "nothing made". */
  it('has no @exp answer before the scope has begun', () => {
    expect(formatExp(null, 2150, null)).toBeNull();
  });

  it('prints ? for a rate that rounds to nothing', () => {
    // Twenty points in an hour would print 0.0 k/hr beside a 107-hour wait.
    expect(formatExp(20, 2150, 20)).toMatch(/Rate: \? k\/hr  Will level in: \?}$/);
  });

  it('prints the rate and the wait once experience has been made', () => {
    // 1.5 k/hr; 4,500 more needed is three hours.
    expect(formatExp(3000, 4500, 1500)).toBe(
      '{Made: 3,000  Needed: 4,500  Rate: 1.5 k/hr  Will level in: 3h 0m}'
    );
  });

  it('answers @level, and has no level to answer with before a sheet', () => {
    expect(formatLevel(1, 2150, null)).toBe('{Level: 1  Needed: 2,150  Will level in: ?}');
    expect(formatLevel(1, 4500, 1500)).toBe('{Level: 1  Needed: 4,500  Will level in: 3h 0m}');
    expect(formatLevel(null, 2150, null)).toBeNull();
  });

  it('answers @lives, @wealth and @enc as captured, and null before the fact is known', () => {
    expect(formatLives(9)).toBe('{9 lives remaining}');
    expect(formatLives(null)).toBeNull();
    expect(formatWealth(0)).toBe('{0 copper}');
    expect(formatWealth(null)).toBeNull();
    expect(formatEncumbrance(0, 2400, 'None')).toBe('{0/2400 - None}');
    expect(formatEncumbrance(0, null, 'None')).toBeNull();
  });

  it('answers @where with the exits upper-cased and comma-joined', () => {
    expect(formatWhere('Newhaven, Village Entrance', ['n', 's', 'w', 'se'], null)).toBe(
      '{Newhaven, Village Entrance (Exits: N,S,W,SE)}'
    );
    expect(formatWhere(null, [], null)).toBeNull();
  });

  // The user, 2026-12-02: the address rides behind the exits, and `@where-room` is gone.
  it('answers @where with the realm’s address behind the exits where the room is placed', () => {
    expect(formatWhere('Lower Mine Tunnel, Cart Track', ['n', 's'], '1/1219')).toBe(
      '{Lower Mine Tunnel, Cart Track (Exits: N,S) (1/1219)}'
    );
    expect(formatWhere('Town Gates', [], '1/1219')).toBe('{Town Gates (1/1219)}');
  });

  /* The four spellings the user gave, 2026-12-02: another client may move the address or write a comma. */
  it('reads a @where answer wherever the address stands and however it is written', () => {
    const answer = {
      name: 'Lower Mine Tunnel, Cart Track',
      exits: ['n', 's'],
      at: '1/1219'
    };
    for (const text of [
      '{Lower Mine Tunnel, Cart Track (Exits: N,S) (1/1219)}',
      '{Lower Mine Tunnel, Cart Track (1/1219) (Exits: N,S)}',
      '{(1, 1219) Lower Mine Tunnel, Cart Track (Exits: N,S)}',
      '{(1,1219) Lower Mine Tunnel, Cart Track (Exits: N,S)}'
    ]) {
      expect(readWhere(text)).toEqual(answer);
      expect(parseRemoteReply(text)).toEqual({ kind: 'where', where: answer });
    }
  });

  it('reads back its own @where answer', () => {
    const said = formatWhere('Newhaven, Village Entrance', ['n', 'se', 'u'], '1/7');
    expect(readWhere(said!)).toEqual({
      name: 'Newhaven, Village Entrance',
      exits: ['n', 'se', 'u'],
      at: '1/7'
    });
  });

  it('reads MegaMUD’s @where answer as a name and exits with no address', () => {
    expect(readWhere('{Town Gates (Exits: N,S)}')).toEqual({
      name: 'Town Gates',
      exits: ['n', 's'],
      at: null
    });
    expect(readWhere('{Town Gates (1/2150)}')).toEqual({
      name: 'Town Gates',
      exits: null,
      at: '1/2150'
    });
  });

  it('states no address where an answer carries two, and no exits where one is not a direction', () => {
    expect(readWhere('{Town Gates (1/2150) (1/2151)}')?.at).toBeNull();
    expect(readWhere('{Town Gates (Exits: N,Q)}')?.exits).toBeNull();
  });

  // The positive controls are the answers above: one bracketed part is what makes it a `@where` answer.
  it('reads no braced phrase without an address or exits as a @where answer', () => {
    for (const text of ['{Town Gates}', '{ok}', '{No one}', '{HP=75/75,MA=80/81}', 'Town (1/2)'])
      expect(readWhere(text)).toBeNull();
  });

  /* captures/215 and 218: a listed floor, and a bare one. */
  it('answers @who and @what as captured, the empty floor included', () => {
    expect(formatWho([])).toBe('{No one}');
    expect(formatWhat(['newbie manual', 'large sign'])).toBe('{newbie manual,large sign}');
    expect(formatWhat([])).toBe('{Nothing}');
  });

  /* captures/215 and 217: six {no}s, then {yes: 1} for one ring; a second copy
     has never been answered on the wire, so it is refused rather than counted. */
  it('answers @have no, or yes with the count carried', () => {
    expect(formatHave(0)).toBe('{no}');
    expect(formatHave(1)).toBe('{yes: 1}');
    expect(formatHave(2)).toBe('{yes: 2}');
  });

  it('answers @version in the shape of {MegaMMUD 2.1}', () => {
    expect(formatVersion('mudengine', '0.5.0')).toBe('{mudengine 0.5.0}');
  });
});

describe('answering @stats, which is this client’s own', () => {
  const six = { strength: 60, intellect: 45, willpower: 50, agility: 55, health: 45, charm: 40 };
  const sheet = { ...six, level: 12, traps: 40, picklocks: 35 };

  it('states the six in the stat screen’s order, in @health’s frame', () => {
    expect(formatStats({ ...sheet, level: null, traps: null, picklocks: null })).toBe(
      '{STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40}'
    );
  });

  it('carries the level, Traps and Picklocks a leader chooses by, and reads them back (todo 86)', () => {
    const body = formatStats(sheet);
    expect(body).toBe('{STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40,LVL=12,TRA=40,PIC=35}');
    expect(parseRemoteReply(body!)).toEqual({
      kind: 'stats',
      sheet
    });
  });

  it('reads a figure the sheet left out as unknown, and a short sheet as no answer', () => {
    expect(parseRemoteReply('{STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40,LVL=3}')).toEqual({
      kind: 'stats',
      sheet: { ...six, level: 3, traps: null, picklocks: null }
    });
    expect(parseRemoteReply('{STR=60,INT=45,WIL=50,AGI=55,HEA=45}')).toBeNull();
    expect(parseRemoteReply('{HP=600/600}')).toMatchObject({ kind: 'vitals' });
  });

  it('says nothing rather than part of a sheet', () => {
    expect(formatStats({ ...sheet, charm: null })).toBeNull();
  });

  it('is read as a sheet and no other reply, and is not mistaken for @status', () => {
    expect(parseRemoteReply('{STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40}')?.kind).toBe('stats');
    expect(parseRemoteCall('@stats')?.name).toBe('stats');
    expect(parseRemoteCall('@status')?.name).toBe('status');
  });
});

describe("answering @settings and @status in MegaMUD's frame with this client's words", () => {
  it('splits the switches over two telepaths, ON then OFF', () => {
    expect(formatSettings(['Combat', 'Loot'], ['Retreat'])).toEqual([
      '{ON: Combat,Loot}',
      '{OFF: Retreat}'
    ]);
  });

  it('says none for an empty half rather than an empty frame', () => {
    expect(formatSettings([], ['Combat'])).toEqual(['{ON: none}', '{OFF: Combat}']);
  });

  it('names the mode, what it is doing, and the three states of stealth', () => {
    expect(formatStatus('idle', 'waiting for instructions', 'seen')).toBe(
      '{IDLE: waiting for instructions}'
    );
    expect(formatStatus('walk', 'Newhaven, Bank (3/7)', 'sneaking')).toBe(
      '{WALK: Newhaven, Bank (3/7) -Sneaking}'
    );
    /* Unknown is not "not sneaking". */
    expect(formatStatus('loop', 'Rats stop 2/4 lap 1', 'unknown')).toBe(
      '{LOOP: Rats stop 2/4 lap 1 -Stealth?}'
    );
  });
});

/*
 * The extended remote. Everything about it exists because a room *name* is
 * ambiguous — 83.85% of this realm's edges lead to a namesake — and the
 * realm's own `map/number` is not.
 */
describe('the extended wording', () => {
  it('pairs each extended name with the plain one it stands in for', () => {
    for (const [plain, extended] of Object.entries(EXTENDED_REMOTES)) {
      expect(isExtended(extended)).toBe(true);
      expect(isExtended(plain as never)).toBe(false);
      expect(plainRemote(extended)).toBe(plain);
    }
  });

  it('has a row in the table for every extended name, like every other', () => {
    for (const extended of Object.values(EXTENDED_REMOTES)) {
      expect(REMOTE_NAMES).toContain(extended);
      expect(REMOTES[extended].name).toBe(extended);
    }
  });

  it('reads an address out of a command argument, and refuses anything else', () => {
    expect(parseRoomAddress('1/2150')).toEqual({ map: 1, room: 2150 });
    expect(parseRoomAddress(' 1 / 2150 ')).toEqual({ map: 1, room: 2150 });
    expect(parseRoomAddress('Town Gates')).toBe(null);
    expect(parseRoomAddress('1/2150 Town Gates')).toBe(null);
    expect(parseRoomAddress(null)).toBe(null);
  });

  it('reads the two replies only this conversation has', () => {
    expect(parseRemoteReply('{mudengine 0.6.5}')).toEqual({
      kind: 'version',
      client: 'mudengine',
      version: '0.6.5'
    });
    expect(parseRemoteReply('{MegaMMUD 2.1}')).toEqual({
      kind: 'version',
      client: 'MegaMMUD',
      version: '2.1'
    });
    expect(parseRemoteReply('{command invalid or not allowed}')).toEqual({ kind: 'refused' });
  });

  /*
   * The shapes the version pattern must not swallow, since it runs over every
   * brace-wrapped thing anybody says. `@where`'s own answers are among them,
   * which is the collision that matters.
   */
  it('does not read another answer in the vocabulary as a version', () => {
    for (const other of [
      '{ok}',
      '{No one}',
      '{Nothing}',
      '{yes: 1}',
      '{Town Gates}',
      '{Town Gates (Exits: N,S)}',
      '{HP=600/600}',
      '{WALK: Town Gates}'
    ]) {
      expect(parseRemoteReply(other)?.kind).not.toBe('version');
    }
  });
});

/* Todo 32: `@path` in MegaMUD's frame, read back from the right. */
describe('@path and the answers to @loop and @goto', () => {
  const loop = {
    path: 'DCCWLOOP.mp',
    title: 'Sewers: CaveWorm',
    to: null,
    why: null,
    steps: 4,
    end: 'lap end'
  } as const;

  it('writes the frames the disassembly builds', () => {
    expect(formatPath(null)).toBe('{none}');
    expect(formatPath(loop)).toBe('{DCCWLOOP.mp (Sewers: CaveWorm) - 4 steps to lap end}');
    expect(formatPath({ ...loop, path: 'Sewer circuit', title: null, steps: null })).toBe(
      '{Sewer circuit - ? steps to lap end}'
    );
    expect(
      formatPath({ path: 'Dark Cave 1/866', title: null, to: null, why: null, steps: 1, end: 'go' })
    ).toBe('{Dark Cave 1/866 - 1 step to go}');
    expect(
      formatPath({ ...loop, to: 'General Store 1/23', why: 'detour', steps: 7, end: 'go' })
    ).toBe('{DCCWLOOP.mp (Sewers: CaveWorm) -> General Store 1/23 (detour) - 7 steps to go}');
  });

  it('reads every frame back to what was written', () => {
    const frames = [
      loop,
      { ...loop, path: 'Black House: Caveworm Area (Need Rope)', title: null, steps: null },
      { path: 'Dark Cave 1/866', title: null, to: null, why: null, steps: 12, end: 'go' as const },
      { ...loop, to: 'General Store 1/23', why: 'detour', steps: 7, end: 'go' as const }
    ];
    for (const report of frames) {
      expect(parseRemoteReply(formatPath(report))).toEqual({ kind: 'path', report });
    }
    expect(parseRemoteReply('{none}')).toEqual({ kind: 'none' });
  });

  it("answers in MegaMUD's words, cutting a list to the room it has", () => {
    expect(formatMoveAnswer({ kind: 'ok' }, 255)).toBe('{ok}');
    expect(formatMoveAnswer({ kind: 'failed' }, 255)).toBe('{failed}');
    expect(formatMoveAnswer({ kind: 'unknown', request: '', candidates: [] }, 255)).toBe(
      '{unknown - ""}'
    );
    const several = {
      kind: 'unknown',
      request: 'cave',
      candidates: ['Sewers: CaveWorm', 'Black House: Caveworm Area (Need Rope)', 'Caves (2)']
    } as const;
    expect(formatMoveAnswer(several, 255)).toBe(
      '{unknown - "cave": Sewers: CaveWorm; Black House: Caveworm Area (Need Rope); Caves (2)}'
    );
    expect(formatMoveAnswer(several, 44)).toBe('{unknown - "cave": Sewers: CaveWorm +2 more}');
    expect(formatMoveAnswer(several, 26)).toBe('{unknown - "cave" +3 more}');
    const long = formatMoveAnswer(
      { kind: 'unknown', request: 'x'.repeat(300), candidates: [] },
      40
    );
    expect(long.length).toBeLessThanOrEqual(40);
    expect(parseRemoteReply(long)).toMatchObject({ kind: 'unknown' });
    expect(parseRemoteReply(formatMoveAnswer(several, 44))).toEqual({
      kind: 'unknown',
      request: 'cave',
      candidates: ['Sewers: CaveWorm'],
      more: 2
    });
    expect(parseRemoteReply('{failed}')).toEqual({ kind: 'failed' });
  });
});

describe('@death, which is this client’s own', () => {
  const row = (month: string, day: string, time: string, half: string, where: string) => {
    const [hour, minute] = time.split(':');
    const [map, room] = where.split('/');
    return readRecentDeath({
      month,
      day,
      year: '2026',
      hour: hour!,
      minute: minute!,
      half,
      map: map!,
      room: room!
    })!;
  };

  it('tells the three newest, year first, without the killer', () => {
    const deaths = [
      row('10', '30', '1:49', 'AM', '7/773'),
      row('10', '28', '7:03', 'PM', '1/297'),
      row('9', '9', '9:55', 'PM', '1/2372'),
      row('9', '1', '12:00', 'AM', '1/1')
    ];
    expect(formatDeaths(deaths)).toBe(
      '{2026-10-30 1:49AM - 7/773, 2026-10-28 7:03PM - 1/297, 2026-09-09 9:55PM - 1/2372}'
    );
  });

  it('says none for no deaths, and reads None! :) as no row', () => {
    expect(formatDeaths([])).toBe('{none}');
    expect(readRecentDeath({})).toBeNull();
  });
});

describe('isRemoteTalk', () => {
  // Every shape below is a talk line from captures/ (todo 138's census).
  it('takes a call, with MegaMUD’s tags or its bracket after the word', () => {
    for (const message of [
      "@wait (can't move)",
      ' @health',
      '@health{L7}{P201}',
      '@join{L:7}{P:101}{A:0}',
      '@kill Gambit',
      '@party go rift',
      '@panic!'
    ]) {
      expect(isRemoteTalk(message), message).toBe(true);
    }
  });

  it('takes a reply in braces, read here or not', () => {
    for (const message of [
      '{ok}',
      '{no}',
      '{Probe}',
      '{12 copper}',
      '{HP=600/600,MA=10/20}{L7}',
      '{command invalid or not allowed}'
    ]) {
      expect(isRemoteTalk(message), message).toBe(true);
    }
  });

  it('leaves somebody talking alone', () => {
    for (const message of [
      'wow ... @health',
      '@lol',
      '@rayzor you there?',
      'ok {grin}',
      '{ok} thanks',
      '{Fact: Now that Hands ate swine, he has to wait a couple days to be purified.}',
      '{see you all tomorrow!}',
      ''
    ]) {
      expect(isRemoteTalk(message), message).toBe(false);
    }
  });
});

describe('@abil', () => {
  it('reads ids by spaces or commas, a bare ask as every quest counter, and anything else as nothing', () => {
    expect(readAbilAsked('126')).toEqual([126]);
    expect(readAbilAsked('126, 130 126')).toEqual([126, 130]);
    expect(readAbilAsked(null)).toEqual([]);
    expect(readAbilAsked('  ')).toEqual([]);
    expect(readAbilAsked('goodquest')).toBeNull();
    expect(readAbilAsked('126 x')).toBeNull();
  });

  it('cuts a long answer to the room it has, and always closes the frame', () => {
    const told = [126, 127, 128].map((id) => ({
      id,
      name: 'GoodQuest',
      value: 5,
      setBy: [],
      next: null
    }));
    expect(formatAbilities(told, 255)).toBe(
      '{GoodQuest(126) - 5, GoodQuest(127) - 5, GoodQuest(128) - 5}'
    );
    expect(formatAbilities(told, 50)).toBe('{GoodQuest(126) - 5, GoodQuest(127) - 5 +1 more}');
    expect(formatAbilities([{ id: 9, name: null, value: 1, setBy: [], next: null }], 255)).toBe(
      '{(9) - 1}'
    );
    expect(formatAbilities([], 255)).toBe('{none}');
  });

  // The user, 2026-11-08: the rank after this one and what reaches it, or that the quest is done.
  it('says the next rank and its step, or DONE past the last', () => {
    const phoenix = { id: 133, name: 'PhoenixQuest' };
    const at8 = { ...phoenix, value: 8, setBy: ['ask morukai information'] };
    const next = { rank: 9, steps: ['do throw egg there'] };
    expect(formatAbilities([{ ...at8, next }], 255)).toBe(
      '{PhoenixQuest(133) - 8 (ask morukai information) -> 9 (do throw egg there)}'
    );
    const at9 = { ...phoenix, value: 9, setBy: ['do throw egg there'], next: 'done' as const };
    expect(formatAbilities([at9], 255)).toBe(
      '{PhoenixQuest(133) - 9 (do throw egg there) -> (DONE)}'
    );
    const at0 = { ...phoenix, value: 0, setBy: [], next: { rank: 1, steps: [] } };
    expect(formatAbilities([at0], 255)).toBe('{PhoenixQuest(133) - 0 -> 1}');
  });

  // The leader of a quest run reads them back (`MemberCounters`).
  it('reads a counter back out of every answer this client states one in', () => {
    const reads = (text: string): unknown => parseRemoteReply(text);
    const next = { rank: 9, steps: ['do throw egg there'] };
    const told = { id: 133, name: 'PhoenixQuest', value: 8, setBy: ['ask morukai'], next };
    const counter = { kind: 'counter', id: 133, value: 8 };
    expect(reads(formatAbilities([told], 255))).toEqual(counter);
    expect(reads(formatAbilities([{ ...told, setBy: [], next: null }], 255))).toEqual(counter);
    expect(reads(formatAbilities([{ ...told, next: 'done' }], 255))).toEqual(counter);
    expect(reads(formatAbilities([{ ...told, value: null }], 255))).toEqual({
      ...counter,
      value: null
    });
    expect(reads(formatStepAnswer(133, 7, 8))).toEqual(counter);
    expect(reads(formatStepAnswer(133, null, null))).toEqual({ ...counter, value: null });
    expect(reads('{ok}')).toEqual({ kind: 'ok' });
    expect(reads('{Town Square (Exits: N,S) (1/1219)}')).toMatchObject({ kind: 'where' });
  });
});
