import { describe, expect, it } from 'vitest';

import {
  NO_EFFECTS,
  activeDesign,
  CHARACTER_FIELDS,
  columnKeys,
  DEFAULT_REWRITES,
  ENTITY_SPECS,
  renderRewrite,
  REWRITE_ENTITIES,
  rewriteToChunk,
  ROW_FIELDS,
  slotIcon,
  wealthLong,
  withEnabled,
  type FieldSpec,
  type InventoryRow,
  type RewriteDesign,
  type RewriteFacts,
  type RoomFacts,
  type VitalBands
} from '../rewrites';
import { GLYPH_BLANK, parseTemplate, pathsIn, type Drawn } from '../template';
import { DEFAULT_CONFIG, normalizeRewrites } from '../config';
import { DENOMINATIONS } from '../character';
import { equipVerdict, UNKNOWN_WEARER, type Wearer } from '../gear';
import { asUiDict, flattenDict, makeT } from '../i18n';
import { wireItem, type ItemEntity } from '../entities';
import { readEffects } from '../abilities';
import type { ScrollLesson } from '../learning';
import type { StatlineFigures } from '../statline';
import { asSpokenDirection } from '../world';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const dict = asUiDict(parse(readFileSync('locales/ui.en.yaml', 'utf8')));
if (dict === null) throw new Error('dictionary');
const t = makeT(dict, (problem) => {
  throw new Error(problem);
});
const keys = flattenDict(dict);

/** The coin words the purse is drawn in, read from the same dictionary the renderer draws them from. */
const COIN = {
  runic: t('rewrites.coins.runic'),
  platinum: t('rewrites.coins.platinum'),
  gold: t('rewrites.coins.gold'),
  silver: t('rewrites.coins.silver'),
  copper: t('rewrites.coins.copper')
};

const plainOf = (line: Drawn): string => line.segments.map((segment) => segment.text).join('');

const BANDS: VitalBands = DEFAULT_CONFIG.ui.rewrites.bands;
const NO_BANDS: VitalBands = { hp: [], mana: [] };

const FIGURES: StatlineFigures = {
  hp: 120,
  hpMax: 156,
  mana: 5,
  manaMax: 28,
  exp: 10,
  need: 90,
  wealth: 7,
  state: 'resting',
  name: 'Vaelor',
  fullName: 'Vaelor Stone',
  race: 'Human',
  className: 'Mystic',
  manaType: 'KAI',
  level: 3,
  room: 'Town Square',
  lives: 9,
  expSession: 12,
  encumbrance: 100,
  encumbranceMax: 400,
  encumbranceWord: 'None'
};

const design = (entity: RewriteDesign['entity'], template: string): RewriteDesign => ({
  name: '',
  entity,
  enabled: true,
  template
});

const shipped = (entity: RewriteDesign['entity']): RewriteDesign => ({
  ...DEFAULT_REWRITES.find((entry) => entry.entity === entity)!,
  enabled: true
});

describe('the prompt row', () => {
  const facts: RewriteFacts = { entity: 'statline', figures: FIGURES };
  const plain = { bg: null, bold: false, dim: false, strike: false, underline: false };

  it('draws the figures, colours a banded one for its own characters only, and hands the colour back', () => {
    const bands: VitalBands = {
      hp: [
        { atLeast: 0.75, colour: 'green' },
        { atLeast: 0, colour: 'red' }
      ],
      mana: []
    };
    const [line] = renderRewrite(
      design('statline', '{brightWhite}HP {hp}/{hpMax}{reset} ${wealth}{state}'),
      facts,
      bands,
      t
    );
    expect(line?.segments).toEqual([
      { text: 'HP ', fg: 'brightWhite', ...plain },
      { text: '120', fg: 'green', ...plain },
      { text: '/156', fg: 'brightWhite', ...plain },
      { text: ' $7 (Resting)', fg: null, ...plain }
    ]);
    expect(line?.cells).toBe('HP 120/156 $7 (Resting)'.length);
  });

  it('draws an unknown figure as a question mark, never a zero, and no band without a maximum', () => {
    const [line] = renderRewrite(
      design('statline', '{brightWhite}HP {hp}/{hpMax}'),
      { entity: 'statline', figures: { ...FIGURES, hpMax: null } },
      BANDS,
      t
    );
    expect(plainOf(line!)).toBe('HP 120/?');
    expect(line?.segments).toEqual([{ text: 'HP 120/?', fg: 'brightWhite', ...plain }]);
  });

  it('offers the character whole: the names, the resource word, the load, and the state as a test', () => {
    const [line] = renderRewrite(
      design(
        'statline',
        '{name} {fullName} {race} {class} {manaType} {encumbrance}/{encumbranceMax} {encumbranceWord}' +
          ' {wealthLong} {if resting}zz{/if}{if state == "resting"}!{/if}'
      ),
      facts,
      BANDS,
      t
    );
    expect(plainOf(line!)).toBe(
      `Vaelor Vaelor Stone Human Mystic KAI 100/400 None 7 ${COIN.copper} zz!`
    );
  });

  it('is one line: a second line of the template is not drawn', () => {
    const lines = renderRewrite(design('statline', 'a\nb'), facts, BANDS, t);
    expect(lines.map(plainOf)).toEqual(['a']);
    expect(renderRewrite(design('statline', '   '), facts, BANDS, t)).toEqual([]);
  });
});

describe('the pack', () => {
  const wearer: Wearer = {
    ...UNKNOWN_WEARER,
    classId: 2,
    classNames: { 1: 'Warrior', 2: 'Mystic' }
  };
  const item = (
    name: string,
    realm: Partial<ItemEntity>,
    wire: Partial<ItemEntity> = {}
  ): ItemEntity => ({
    ...wireItem(name),
    ...realm,
    ...wire
  });
  const rows: InventoryRow[] = [
    item(
      'visored greathelm',
      { id: 1, encumbrance: 120, realmSlot: 'Head', armour: { ac: 4, dr: 1 } },
      { slot: 'Head', equipped: true }
    ),
    item('golden battleaxe', {
      id: 3,
      encumbrance: 400,
      realmSlot: 'Weapon Hand',
      weapon: { min: 8, max: 20, speed: 1100, type: 'Slash' },
      classes: [1]
    }),
    item('padded gloves', { id: 4, encumbrance: 40, realmSlot: 'Hands', armour: { ac: 1, dr: 0 } }),
    item('glass jug', { id: 5, encumbrance: 10 }),
    item('torch', {}, { count: 6 })
  ].map((entity) => ({
    item: entity,
    effects: NO_EFFECTS,
    verdict: equipVerdict(entity, wearer, t),
    autoDrop: false
  }));

  const facts: RewriteFacts = {
    entity: 'inventory',
    figures: FIGURES,
    pack: {
      items: rows,
      keys: ['bone key', 'bone key'],
      coins: { gold: 2, silver: 3, copper: 50 },
      wealth: 2350,
      encumbrance: 1744,
      encumbranceMax: 4128,
      encumbranceWord: 'Medium'
    }
  };
  const pack = (template: string): Drawn[] =>
    renderRewrite(design('inventory', template), facts, BANDS, t);

  /*
   * What can be done with a thing is a family (todo 14): the equip gate, and
   * putting it down. A thing the realm marks `Not Droppable` draws the
   * statement instead of the button — the rule `TerminalMark.actions` states,
   * never a command the server will refuse out loud in the room.
   */
  it('offers dropping beside the equip gate, and refuses it where the realm does', () => {
    const drawn = pack('{for item in items}{item.action.drop}{item.name}\n{/for}');
    const glyphs = drawn.slice(0, 3).map((line) => line.glyphs[0] ?? null);
    expect(glyphs.map((glyph) => glyph?.icon ?? null)).toEqual(['drop', 'drop', 'drop']);
    expect(glyphs[0]?.commands).toEqual(['drop visored greathelm']);

    const kept = renderRewrite(
      design('inventory', '{for item in items}{item.action.drop}{/for}'),
      {
        ...facts,
        pack: {
          ...facts.pack,
          items: [
            {
              item: { ...wireItem('bound amulet'), notDroppable: true },
              effects: NO_EFFECTS,
              verdict: equipVerdict(wireItem('bound amulet'), wearer, t),
              autoDrop: false
            }
          ]
        }
      },
      BANDS,
      t
    );
    expect(kept[0]?.glyphs[0]?.icon).toBe('kept');
    expect(kept[0]?.glyphs[0]?.commands).toBeUndefined();
  });

  /*
   * Auto-drop is a setting, so its glyph carries no command: the press asks
   * main to write the list, on when the list does not name it and off when it
   * does. A thing the realm will not let go of draws the statement.
   */
  it('offers auto-drop as a press on the list, never as a command', () => {
    const row = (name: string, autoDrop: boolean, notDroppable = false) => ({
      item: { ...wireItem(name), ...(notDroppable ? { notDroppable: true as const } : {}) },
      effects: NO_EFFECTS,
      verdict: equipVerdict(wireItem(name), wearer, t),
      autoDrop
    });
    const drawn = renderRewrite(
      design('inventory', '{for item in items}{item.action.autoDrop}{item.name}\n{/for}'),
      {
        ...facts,
        pack: {
          ...facts.pack,
          items: [row('rusty dagger', false), row('torch', true), row('bound amulet', false, true)]
        }
      },
      BANDS,
      t
    );
    const glyphs = drawn.slice(0, 3).map((line) => line.glyphs[0] ?? null);
    expect(glyphs.map((glyph) => glyph?.icon ?? null)).toEqual([
      'auto-drop',
      'auto-dropped',
      'kept'
    ]);
    expect(glyphs[0]?.autoDrop).toEqual({ item: 'rusty dagger', on: true });
    expect(glyphs[1]?.autoDrop).toEqual({ item: 'torch', on: false });
    expect(glyphs[2]?.autoDrop).toBeUndefined();
    expect(glyphs.every((glyph) => glyph?.commands === undefined)).toBe(true);
  });

  /* What the realm says a thing does, read once (`readEffects`) and walked
     like any other list. */
  it('lists the effects the realm states, by name and value', () => {
    const drawn = renderRewrite(
      design(
        'inventory',
        '{for item in items}{for effect in item.effects}{effect.name} {effect.value};{/for}{/for}'
      ),
      {
        ...facts,
        pack: {
          ...facts.pack,
          items: [
            {
              item: wireItem('shimmering longsword'),
              effects: readEffects(
                [
                  [2, 3],
                  [5, 15]
                ],
                { table: 'item', realm: null },
                t
              ),
              verdict: equipVerdict(wireItem('shimmering longsword'), wearer, t),
              autoDrop: false
            }
          ]
        }
      },
      BANDS,
      t
    );
    expect(plainOf(drawn[0]!)).toBe('AC +3;Resist-Fire 15%;');
  });

  it("reaches the pack card's verdict for every row and draws it as the glyph", () => {
    // `action` is a family since todo 14: the equip gate is one of its members.
    const drawn = pack('{for item in items}{item.action.toggleEquip}{item}\n{/for}');
    const glyphs = drawn.slice(0, 5).map((line) => line.glyphs[0] ?? null);
    expect(glyphs.map((g) => g?.icon ?? null)).toEqual(['worn', 'blocked', 'wear', null, 'wear']);
    expect(glyphs[0]?.commands).toEqual(['remove visored greathelm']);
    expect(glyphs[1]?.label).toBe(t('cards.inventory.blocked.byClass', { classList: 'Warrior' }));
    expect(glyphs[1]?.commands).toBeUndefined();
    expect(glyphs[2]?.commands).toEqual(['wear padded gloves']);
    // The unknown item keeps its control: unknown never refuses.
    expect(glyphs[4]?.commands).toEqual(['wear torch']);
    expect(plainOf(drawn[4]!)).toBe(`${GLYPH_BLANK}6 torch`);
  });

  it("draws the realm's figures in columns and leaves blank what the realm lacks", () => {
    const drawn = pack(
      '{table}{for items}{item}|{weight}|{stats}|{equipped}|{slot}\n{/for}{/table}'
    );
    expect(plainOf(drawn[0]!)).toBe('visored greathelm|120|4/1 |(Head)|Head       ');
    expect(plainOf(drawn[1]!)).toBe('golden battleaxe |400|8-20|      |Weapon Hand');
    expect(plainOf(drawn[4]!)).toBe('6 torch          |   |    |      |           ');
  });

  it('offers what the realm records about the kind, and the verdict as a test', () => {
    const drawn = pack(
      '{for items}{name}:{speed}:{weaponType}:{realmSlot}:{if wearable}ok{else}{reason}{/if}\n{/for}'
    );
    expect(plainOf(drawn[1]!)).toBe(
      `golden battleaxe:1100:Slash:Weapon Hand:${t('cards.inventory.blocked.byClass', { classList: 'Warrior' })}`
    );
    expect(plainOf(drawn[2]!)).toBe('padded gloves:::Hands:ok');
  });

  it('draws the slot picture where the slot has one', () => {
    const drawn = pack('{for items}{icon}{name}\n{/for}');
    expect(drawn[0]?.glyphs).toEqual([{ x: 0, icon: 'head', label: 'Head' }]);
    expect(drawn[3]?.glyphs).toEqual([]);
    expect(slotIcon('Weapon Hand')).toBe('weapon');
    expect(slotIcon('Readied')).toBe('readied');
    expect(slotIcon('Pocket')).toBeNull();
  });

  it('states the keys, the purse on the ladder, the load and the character beside them', () => {
    const drawn = renderRewrite(shipped('inventory'), facts, BANDS, t);
    const text = drawn.map(plainOf);
    const header = text[0]!;
    expect(header.indexOf(t('rewrites.labels.item'))).toBeGreaterThanOrEqual(0);
    expect(header.indexOf(t('rewrites.labels.weight'))).toBeGreaterThan(
      header.indexOf(t('rewrites.labels.item'))
    );
    expect(text.at(-3)).toBe('Keys: 2 bone key');
    /*
     * The realm's own count, not the ladder (todo 04, 2026-09-12). The fixture
     * states three denominations and a copper total that does not agree with
     * them, which is exactly the case the bug was: the purse is what the server
     * printed, and the total beside it is the server's own `Wealth:` line.
     */
    expect(text.at(-2)).toBe(
      `Wealth: 2 ${COIN.gold}, 3 ${COIN.silver}, 50 ${COIN.copper}  (2350 copper)`
    );
    expect(text.at(-1)).toBe('Load: 1744/4128 Medium');
    expect(wealthLong(null, t)).toBe('?');
    expect(wealthLong(0, t)).toBe(`0 ${COIN.copper}`);
    // No count stated at all -- the status line has a total and nothing else,
    // so the ladder is the only answer there is and is still what is drawn.
    const ladder = `1 ${COIN.runic}, 1 ${COIN.platinum}, 2 ${COIN.gold}, 3 ${COIN.copper}`;
    expect(wealthLong(1_010_203, t)).toBe(ladder);
    expect(wealthLong(1_010_203, t, {})).toBe(ladder);
    /*
     * The transcript from the report: the server said *98 platinum pieces, 22
     * gold crowns, 6573 silver nobles* and `Wealth: 1047930 copper farthings`,
     * and the rewrite drew *1 runic, 4 platinum, 79 gold, 3 silver* -- the same
     * money arranged into coins the character does not have.
     */
    expect(wealthLong(1_047_930, t, { platinum: 98, gold: 22, silver: 6573 })).toBe(
      `98 ${COIN.platinum}, 22 ${COIN.gold}, 6573 ${COIN.silver}`
    );
    expect(
      pack('{keyCount} {itemCount} {gold} {encumbrancePercent}% {me.level} {me.hp}').map(plainOf)
    ).toEqual(['2 5 2 42% 3 120']);
  });

  it('writes two of a key once, as the realm printed them', () => {
    // Soul, 2026-12-28: `platinum key, 2 ancient obsidian keys, iron key.`
    const ring = ['platinum key', 'ancient obsidian keys', 'ancient obsidian keys', 'iron key'];
    const drawn = renderRewrite(
      design('inventory', '{keyCount}: {keys}'),
      { ...facts, pack: { ...facts.pack, keys: ring } },
      BANDS,
      t
    );
    expect(drawn.map(plainOf)).toEqual(['4: platinum key, 2 ancient obsidian keys, iron key']);
  });

  it('says what the template says for an empty key ring, and draws nothing for a blank template', () => {
    const drawn = renderRewrite(
      design('inventory', '{dim}Keys:{/dim} {keys|or:none}'),
      { ...facts, pack: { ...facts.pack, keys: [] } },
      BANDS,
      t
    );
    expect(drawn.map(plainOf)).toEqual(['Keys: none']);
    expect(pack('')).toEqual([]);
  });

  it('supports grouping item categories and displaying them on their own line', () => {
    const customFacts: RewriteFacts = {
      ...facts,
      pack: {
        ...facts.pack,
        items: [
          {
            item: wireItem('visored greathelm'),
            verdict: equipVerdict(wireItem('visored greathelm'), wearer, t),
            autoDrop: false,
            effects: NO_EFFECTS
          },
          {
            item: wireItem('token of Silvermere'),
            verdict: equipVerdict(wireItem('token of Silvermere'), wearer, t),
            autoDrop: false,
            effects: NO_EFFECTS
          },
          {
            item: wireItem('throwing hammers'),
            verdict: equipVerdict(wireItem('throwing hammers'), wearer, t),
            autoDrop: false,
            effects: NO_EFFECTS
          },
          {
            item: wireItem('token of Rhudaur'),
            verdict: equipVerdict(wireItem('token of Rhudaur'), wearer, t),
            autoDrop: false,
            effects: NO_EFFECTS
          }
        ]
      }
    };
    const template = [
      '{group items matching "^token of " as tokens}',
      '{table header}',
      '{for item in items}',
      '{item.name}',
      '{/for}',
      '{/table}',
      'Tokens: {tokens}'
    ].join('\n');
    const drawn = renderRewrite(design('inventory', template), customFacts, BANDS, t);
    // The column is as wide as its widest cell, the heading included.
    const cells = [t('rewrites.labels.name'), 'visored greathelm', 'throwing hammers'];
    const width = Math.max(...cells.map((cell) => cell.length));
    expect(drawn.map(plainOf)).toEqual([
      ...cells.map((cell) => cell.padEnd(width)),
      'Tokens: token of Silvermere, token of Rhudaur'
    ]);
  });
});

describe('the other listings', () => {
  it('draws the roster with its count', () => {
    const drawn = renderRewrite(
      design('who', '{count} here\n{table header}{for players}{name} {gang}\n{/for}{/table}'),
      {
        entity: 'who',
        figures: FIGURES,
        rows: [
          {
            name: 'Vaelor',
            title: 'Kai Warrior',
            alignment: 'Good',
            gang: 'Mudengine',
            flags: 'S'
          },
          { name: 'Rand', title: null, alignment: null, gang: null, flags: null }
        ]
      },
      BANDS,
      t
    );
    // Each column is as wide as its widest cell, the heading included.
    const names = [t('rewrites.labels.name'), 'Vaelor', 'Rand'];
    const gangs = [t('rewrites.labels.gang'), 'Mudengine', ''];
    const nameWidth = Math.max(...names.map((cell) => cell.length));
    const gangWidth = Math.max(...gangs.map((cell) => cell.length));
    expect(drawn.map(plainOf)).toEqual([
      '2 here',
      ...names.map((name, row) => `${name.padEnd(nameWidth)} ${gangs[row]!.padEnd(gangWidth)}`)
    ]);
  });

  it('marks a price the purse cannot meet, one it can, and a thing this character may not wear', () => {
    const wearer: Wearer = { ...UNKNOWN_WEARER, classId: 2, classNames: { 1: 'Warrior' } };
    const axe = { ...wireItem('golden battleaxe'), id: 3, realmSlot: 'Weapon Hand', classes: [1] };
    const drawn = renderRewrite(
      design('shop', '{table}{for items}{item}|{afford}|{usable}|{if short}!{/if}\n{/for}{/table}'),
      {
        entity: 'shop',
        figures: { ...FIGURES, wealth: 100 },
        rows: [
          {
            name: 'golden battleaxe',
            quantity: 1,
            price: '18 gold crowns',
            cost: 1800,
            note: null,
            item: axe,
            effects: NO_EFFECTS,
            verdict: equipVerdict(axe, wearer, t),
            lesson: null
          },
          {
            name: 'torch',
            quantity: 20,
            price: '5 copper farthings',
            cost: 5,
            note: null,
            item: wireItem('torch'),
            effects: NO_EFFECTS,
            verdict: equipVerdict(wireItem('torch'), wearer, t),
            lesson: null
          }
        ]
      },
      BANDS,
      t
    );
    const only = t('cards.inventory.blocked.byClass', { classList: 'Warrior' });
    const [axeRow, torchRow] = drawn.map(plainOf);
    const cross = axeRow!.split('|')[1]!;
    const tick = torchRow!.split('|')[1]!;
    expect(cross).not.toBe(tick);
    expect(axeRow).toBe(`golden battleaxe|${cross}|${only}|!`);
    expect(torchRow).toBe(`${'torch'.padEnd(16)}|${tick}|${' '.repeat(only.length)}|`);
    expect(drawn[0]?.segments.find((s) => s.text === cross)?.fg).toBe('brightRed');
    expect(drawn[1]?.segments.find((s) => s.text === tick)?.fg).toBe('brightGreen');
  });

  it('leaves Afford blank where the price or the purse is unknown', () => {
    const row = (cost: number | null) => ({
      name: 'rope',
      quantity: 1,
      price: '3 trade beads',
      cost,
      note: null,
      item: wireItem('rope'),
      effects: NO_EFFECTS,
      verdict: equipVerdict(wireItem('rope'), UNKNOWN_WEARER, t),
      lesson: null
    });
    const afford = (wealth: number | null, cost: number | null): string =>
      plainOf(
        renderRewrite(
          design('shop', '{for item in items}[{item.afford}]{/for}'),
          { entity: 'shop', figures: { ...FIGURES, wealth }, rows: [row(cost)] },
          BANDS,
          t
        )[0]!
      );
    expect(afford(null, 5)).toBe('[]');
    expect(afford(100, null)).toBe('[]');
    // The positive control: the same row against a known purse draws a mark.
    expect(afford(100, 5)).not.toBe('[]');
  });

  /*
   * Todo 770 (2026-10-10): a scroll whose spell the book lists is struck out
   * in the shipped design, and a scroll the server would refuse says why in
   * Usable. A book never read strikes nothing.
   */
  it('strikes out a learned scroll and says why one cannot be learned', () => {
    const scroll = (name: string, lesson: ScrollLesson | null) => ({
      name,
      quantity: 1,
      price: '30 silver nobles',
      cost: 300,
      note: null,
      item: wireItem(name),
      effects: NO_EFFECTS,
      verdict: equipVerdict(wireItem(name), UNKNOWN_WEARER, t),
      lesson
    });
    const shelf = DEFAULT_REWRITES.find((each) => each.entity === 'shop')!;
    const drawn = renderRewrite(
      shelf,
      {
        entity: 'shop',
        figures: { ...FIGURES, wealth: 1000 },
        rows: [
          scroll('minor healing scroll', { learned: true, verdict: { kind: 'learns' } }),
          scroll('magic missile scroll', {
            learned: false,
            verdict: { kind: 'refused', why: 'magery' }
          }),
          scroll('bless scroll', { learned: null, verdict: { kind: 'unknown' } })
        ]
      },
      BANDS,
      t
    );
    const struck = (row: number, text: string): boolean | undefined =>
      drawn[row]?.segments.find((segment) => segment.text === text)?.strike;
    // The header is row 0; the name's column padding is never struck.
    expect(struck(1, 'minor healing scroll')).toBe(true);
    expect(drawn[2]?.segments.some((segment) => segment.strike)).toBe(false);
    expect(drawn[3]?.segments.some((segment) => segment.strike)).toBe(false);
    expect(plainOf(drawn[2]!)).toContain(t('rewrites.shop.learn.magery'));
    expect(
      drawn[2]?.segments.find((s) => s.text.startsWith(t('rewrites.shop.learn.magery')))?.fg
    ).toBe('yellow');
  });

  /*
   * Todo 01 (2026-09-23): `50000 gold crowns` asks the reader to do the
   * ladder's arithmetic. Platinum is a hundred gold and runic a hundred
   * platinum (`COPPER_PER`), so the quote is carried up to the richest coin.
   */
  it('puts a price on the coin ladder, and keeps the counter words it cannot carry', () => {
    const row = (price: string, cost: number | null) => ({
      name: 'rope',
      quantity: 1,
      price,
      cost,
      note: null,
      item: wireItem('rope'),
      effects: NO_EFFECTS,
      verdict: equipVerdict(wireItem('rope'), UNKNOWN_WEARER, t),
      lesson: null
    });
    const drawn = renderRewrite(
      design('shop', '{for item in items}{item.priceLong}\n{/for}'),
      {
        entity: 'shop',
        figures: FIGURES,
        rows: [
          row('200 platinum pieces', 2_000_000),
          row('50003 gold crowns', 5_000_300),
          row('10 silver nobles', 100),
          row('Free', 0),
          row('3 trade beads', null)
        ]
      },
      BANDS,
      t
    );
    expect(drawn.map(plainOf)).toEqual([
      `2 ${COIN.runic}`,
      `5 ${COIN.runic}, 3 ${COIN.gold}`,
      `1 ${COIN.gold}`,
      'Free',
      '3 trade beads'
    ]);
  });

  it("colours a member's health by the bands and names the flag", () => {
    const drawn = renderRewrite(
      design('party', '{for members}{name} {health} {state}{if resting}*{/if}\n{/for}'),
      {
        entity: 'party',
        figures: FIGURES,
        rows: [
          {
            name: 'Soul',
            class: 'Warrior',
            health: 35,
            mana: null,
            rank: 'Backrank',
            flag: 'R',
            invited: false
          }
        ]
      },
      BANDS,
      t
    );
    expect(plainOf(drawn[0]!)).toBe(`Soul 35 ${t('rewrites.party.resting')}*`);
    expect(drawn[0]?.segments.find((s) => s.text === '35')?.fg).toBe('brightRed');
  });

  it('draws the experience line with what is known and ? for what is not', () => {
    const drawn = renderRewrite(
      design('experience', '+{gained} {exp} {need} {nextLevel}'),
      {
        entity: 'experience',
        figures: FIGURES,
        gain: { gained: 25, exp: null, need: 100, level: 12, expSession: 25 }
      },
      NO_BANDS,
      t
    );
    expect(drawn.map(plainOf)).toEqual(['+25 ? 100 13']);
  });

  const exits = (printed: string, hidden: RoomFacts['hidden']): RewriteFacts => ({
    entity: 'room',
    figures: FIGURES,
    room: {
      printed,
      exits:
        printed === 'None'
          ? []
          : printed.split(', ').map((word) => ({
              word,
              direction: asSpokenDirection(word.split(' ').pop()!) ?? word
            })),
      hidden
    }
  });
  const exitsLine = design('room', '{room.exits}|{room.exitsWithHidden}|{room.hidden}');
  const hiddenWord = (exit: string): string => t('rewrites.room.hiddenExit', { exit });

  it("puts the hidden exits among the printed ones in the server's order", () => {
    const drawn = renderRewrite(exitsLine, exits('north, east, west', ['u', 's']), NO_BANDS, t);
    expect(drawn.map(plainOf)).toEqual([
      `north, east, west|north, ${hiddenWord('south')}, east, west, ${hiddenWord('up')}|south, up`
    ]);
  });

  it('keeps the doors as printed, and a room with none printed lists only its hidden ones', () => {
    const doors = renderRewrite(exitsLine, exits('closed door north', ['e']), NO_BANDS, t);
    expect(doors.map(plainOf)).toEqual([
      `closed door north|closed door north, ${hiddenWord('east')}|east`
    ]);
    const none = renderRewrite(exitsLine, exits('None', ['d']), NO_BANDS, t);
    expect(none.map(plainOf)).toEqual([`None|${hiddenWord('down')}|down`]);
  });
});

describe('the bytes the console is fed', () => {
  it('ends every line and keys a mark to each line carrying a glyph', () => {
    const drawn = renderRewrite(
      design('inventory', '{for item in items}{item.action.toggleEquip}{item.name}\n{/for}'),
      {
        entity: 'inventory',
        figures: FIGURES,
        pack: {
          items: [
            {
              item: wireItem('torch'),
              effects: NO_EFFECTS,
              verdict: equipVerdict(wireItem('torch'), UNKNOWN_WEARER, t),
              autoDrop: false
            }
          ],
          keys: [],
          coins: {},
          wealth: null,
          encumbrance: null,
          encumbranceMax: null,
          encumbranceWord: null
        }
      },
      BANDS,
      t
    );
    const chunk = rewriteToChunk(drawn);
    expect(chunk.text.endsWith('\r\n')).toBe(true);
    expect(chunk.marks).toHaveLength(1);
    expect(chunk.marks[0]?.offset).toBe(0);
    expect(chunk.marks[0]?.mark.inline?.[0]).toMatchObject({
      x: 0,
      icon: 'wear',
      commands: ['wear torch']
    });
  });
});

describe('the list', () => {
  const designs: RewriteDesign[] = [
    design('inventory', 'a'),
    { ...design('inventory', 'b'), enabled: false },
    design('who', 'c')
  ];

  it('draws an entity by the first design that is on for it', () => {
    expect(activeDesign(designs, 'inventory')?.template).toBe('a');
    expect(activeDesign(designs, 'party')).toBeNull();
    expect(activeDesign([{ ...designs[0]!, enabled: false }], 'inventory')).toBeNull();
  });

  it('turning one on turns off the others for its entity, and nothing else', () => {
    const next = withEnabled(designs, 1, true);
    expect(next.map((entry) => entry.enabled)).toEqual([false, true, true]);
    expect(withEnabled(next, 1, false).map((entry) => entry.enabled)).toEqual([false, false, true]);
    expect(withEnabled(designs, 9, true)).toEqual(designs);
  });
});

describe('the catalogue and the dictionary', () => {
  /** Every figure a template may name, by entity, from the catalogue. */
  const offered = (entity: RewriteDesign['entity']): Set<string> => {
    const out = new Set<string>();
    /*
     * Two spellings reach a row's own figures and both are offered: bare
     * inside the `{for}` that opens the list, which is what every template
     * written before todo 14 says, and through the name `{for item in items}`
     * binds, which is what the sidebar now teaches. A record is always reached
     * through itself, from wherever it is reachable.
     */
    const walk = (fields: readonly FieldSpec[], prefixes: readonly string[]): void => {
      for (const field of fields) {
        for (const prefix of prefixes) out.add(`${prefix}${field.key}`);
        if (field.fields === undefined) continue;
        if (field.kind === 'list') {
          walk(field.fields, ['', ...(field.row === undefined ? [] : [`${field.row}.`])]);
        } else {
          walk(
            field.fields,
            prefixes.map((prefix) => `${prefix}${field.key}.`)
          );
        }
      }
    };
    walk(ENTITY_SPECS[entity].fields, ['']);
    walk(CHARACTER_FIELDS, [ENTITY_SPECS[entity].self === 'top' ? '' : 'me.']);
    for (const field of ROW_FIELDS) out.add(field.key);
    return out;
  };

  it('ships every design off, parsing clean, naming only figures the catalogue offers', () => {
    for (const shippedDesign of DEFAULT_REWRITES) {
      expect(shippedDesign.enabled).toBe(false);
      expect(parseTemplate(shippedDesign.template).problems).toEqual([]);
      const known = offered(shippedDesign.entity);
      for (const path of pathsIn(shippedDesign.template)) {
        expect(known.has(path), `${shippedDesign.entity} names {${path}}`).toBe(true);
      }
    }
    expect(DEFAULT_REWRITES.map((entry) => entry.entity)).toEqual([...REWRITE_ENTITIES]);
    expect(normalizeRewrites(DEFAULT_CONFIG.ui.rewrites)).toEqual(DEFAULT_CONFIG.ui.rewrites);
  });

  /*
   * Every list is walked by name, and the name is written down rather than
   * derived from the plural: `keys` gives `key` and `droppedBy` gives nothing
   * a rule would find. The heading over each one in the designer's sidebar is
   * dictionary copy keyed by the list, so both halves move together.
   */
  it('names one row of every list, and has a heading for it', () => {
    const lists: FieldSpec[] = [];
    const walk = (fields: readonly FieldSpec[]): void => {
      for (const field of fields) {
        if (field.kind === 'list') lists.push(field);
        if (field.fields !== undefined) walk(field.fields);
      }
    };
    for (const spec of Object.values(ENTITY_SPECS)) walk(spec.fields);
    // The positive control: an empty list would pass every assertion below.
    expect(lists.length).toBeGreaterThan(5);
    for (const field of lists) {
      expect(field.row, `${field.key} names its row`).toBeDefined();
      expect(keys.has(`rewrites.rows.${field.key}`), `rewrites.rows.${field.key}`).toBe(true);
    }
  });

  it('names every column a table can have, describes every figure, and names every coin', () => {
    for (const key of columnKeys()) {
      expect(keys.has(`rewrites.labels.${key}`), `rewrites.labels.${key}`).toBe(true);
    }
    const described = new Set<string>();
    const walk = (fields: readonly FieldSpec[]): void => {
      for (const field of fields) {
        described.add(field.key);
        if (field.fields !== undefined) walk(field.fields);
      }
    };
    for (const spec of Object.values(ENTITY_SPECS)) walk(spec.fields);
    walk(CHARACTER_FIELDS);
    walk(ROW_FIELDS);
    for (const key of described) {
      expect(keys.has(`rewrites.fields.${key}`), `rewrites.fields.${key}`).toBe(true);
    }
    // And nothing described that is not offered: a sentence about a figure
    // nobody can name is copy that looks maintained and is dead.
    for (const key of keys.keys()) {
      if (!key.startsWith('rewrites.fields.')) continue;
      expect(described.has(key.slice('rewrites.fields.'.length)), key).toBe(true);
    }
    for (const which of DENOMINATIONS) expect(keys.has(`rewrites.coins.${which}`)).toBe(true);
  });

  it('draws every shipped design against the character alone, so an unlisted figure shows itself', () => {
    // A figure a design names that its scope lacks is drawn as typed; the
    // shipped seven name only what their entity offers, so none shows.
    const facts: Record<RewriteDesign['entity'], RewriteFacts> = {
      statline: { entity: 'statline', figures: FIGURES },
      inventory: {
        entity: 'inventory',
        figures: FIGURES,
        pack: {
          items: [],
          keys: [],
          coins: {},
          wealth: null,
          encumbrance: null,
          encumbranceMax: null,
          encumbranceWord: null
        }
      },
      who: { entity: 'who', figures: FIGURES, rows: [] },
      shop: { entity: 'shop', figures: FIGURES, rows: [] },
      party: { entity: 'party', figures: FIGURES, rows: [] },
      experience: {
        entity: 'experience',
        figures: FIGURES,
        gain: { gained: 1, exp: null, need: null, level: null, expSession: null }
      },
      room: {
        entity: 'room',
        figures: FIGURES,
        room: { printed: 'north', exits: [{ word: 'north', direction: 'n' }], hidden: [] }
      },
      floor: {
        entity: 'floor',
        figures: FIGURES,
        floor: { items: [], cash: null, searched: false }
      }
    };
    for (const shippedDesign of DEFAULT_REWRITES) {
      const text = renderRewrite(shippedDesign, facts[shippedDesign.entity], BANDS, t).map(plainOf);
      expect(text.join('\n'), shippedDesign.entity).not.toMatch(/\{[a-z]/);
    }
  });
});
