import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { sourceFiles as sources } from './sources';

/**
 * A pattern built at runtime is compiled at runtime — every time the line
 * that builds it runs.
 *
 * A regex literal is compiled once by the engine wherever it is written; a
 * `new RegExp(string)` is parsed and compiled on each evaluation, which in a
 * per-line path is a cost paid for every line the server prints. Measured
 * 2026-09-04 (todo 01): 287ns a call against 32ns for a hoisted literal. So
 * the rule is that a runtime-built pattern is built **once, at module load**,
 * and each one is listed here with the reason it has to be built from a
 * string at all. A new one fails this test until it is argued for — the
 * exemption shape `vocabulary.test.ts` already uses for an unread block type.
 */
const BUILT_ONCE: Record<string, { count: number; because: string }> = {
  'src/main/parse/patterns.ts': {
    count: 43,
    because:
      'the room-light alternation is built from `ROOM_LIGHTS` so the union the tracker ' +
      'branches on and the pattern that produces it cannot drift, and the five presence and ' +
      'tracking rules share `COMPASS`, built from `DIRECTION_NAME` (todo 826, 2026-09-26); ' +
      'the seven item sentences share `ITEM_NAME`, the letters a world-database item name ' +
      'takes (2026-10-06); the `who` row tries `TITLES_WITH_OF` whole before cutting at ' +
      '` of ` (2026-10-07); the `stat all` attack rows take their titles from ' +
      '`STATED_ROW_TITLES`, the table that reads them (todo 17, 2026-10-09), and so does ' +
      'the row that says which were printed, and the end of the table is `STATUS_LINE_START` ' +
      'itself (2026-11-28); ' +
      'the coin pick-up, the two coin drops (2026-11-03) and the four give sentences ' +
      "share `COIN_NOUN`, and two of those `ITEM_NAME` (2026-10-09); MajorMUD's four " +
      'hand-overs and the toll share `COIN_NOUN`, `COIN_METAL` and `ITEM_NAME`, and a player ' +
      'looking or walking into a wall shares `COMPASS` (2026-12-02); ' +
      'the tracking and disarm rows share `ANY_WAY` (todo 53, 2026-10-11); the look ' +
      'description and its folded record share `DESCRIBED_OPENING` and `DESCRIBED_LOOKS` ' +
      '(todo 20261019-0931-01); the refused attack, the boss mark and the respawn share ' +
      '`TIME_LEFT`, the four forms `readTimeLeft` reads, and the lootbox coin rows ' +
      '`COIN_NOUN` (2026-12-10); the mark and its folded record share `BOSS_MARK`, the rows of ' +
      '`spawns` take `TIME_LEFT` and the labels of `CHARGE_SOURCES`, and a reward `COIN_METALS` ' +
      '(2026-12-31); module-level, in ' +
      '`RULES` and `BATCH_RULES`'
  },
  'src/main/parse/effects.ts': {
    count: 1,
    because:
      '`TIMED_LINE`, the sheet line that ends in its time left, is built from `TIME_LEFT` ' +
      'so the forms it strips are the ones `readTimeLeft` reads (2026-12-10); module-level'
  },
  'src/main/session/TerminalFeed.ts': {
    count: 2,
    because:
      '`ONLY_STYLING` repeats `STYLING`, the one colour sequence a drawn prompt outlives, ' +
      'anchored, so the tail held as a prompt beginning and the styling skipped after one ' +
      'cannot drift (2026-11-01); `ESCAPE` is `ANSI_SEQUENCE` sticky, so what it steps over ' +
      'is what `stripAnsi` removes (2026-11-03); module-level'
  },
  'src/main/net/LineTokenizer.ts': {
    count: 1,
    because:
      '`stripAnsi` runs `ANSI_SEQUENCE` global, the grammar `TerminalFeed` also steps over ' +
      'sticky, so the two cannot drift (2026-11-03); module-level'
  },
  'src/shared/stamps.ts': {
    count: 3,
    because:
      'the stamp pattern is built from `STAMP_OSC` so the number main writes and the one ' +
      '`unstamped` removes cannot drift (todo 25, 2026-10-07), and the payload `stampAt` ' +
      'reads from the same grammar (2026-10-14); the line id from `LINE_OSC` ' +
      'for the same reason (todo 143, 2026-10-16); module-level'
  },
  'src/shared/statline.ts': {
    count: 1,
    because:
      'the exact status-line matcher is generated from the template `pro` reports, which ' +
      'is only known at runtime; built once per report in `statlineMatcher`, held by ' +
      '`StatusLine` (`parse/sheet.ts`), and never called in a per-line path'
  },
  'src/shared/messages.ts': {
    count: 1,
    because:
      "the server's message table is data — 3,979 rows of three templates (`%s`, `%d`) — " +
      'so each is compiled once when the shipped table is read (`MessageBook.add`) and held; ' +
      'the per-line path runs only the compiled ones a word index selects (todo 109)'
  },
  'src/shared/coins.ts': {
    count: 1,
    because:
      "a realm's renamed coins are configuration (`coins:`, todo 830, 2026-09-26), so the " +
      'one pattern that reads them back is built from the words when `coinReader` is made, ' +
      'once per realm, and held by `Vocabulary`'
  },
  'src/shared/filters.ts': {
    count: 1,
    because:
      "a line filter's patterns are the player's (`filters:`, 2026-12-11), so each is built " +
      'when the list loads or changes (`asLineFilters`, `activeFilters`) and the per-line ' +
      'path tests the compiled ones `LineFilters` holds'
  },
  'src/shared/partialPattern.ts': {
    count: 1,
    because:
      "a line filter's pattern rewritten to match the start of its line (2026-12-31), built " +
      'with the filter when the list loads or changes (`activeFilters`)'
  },
  'src/shared/huntPaste.ts': {
    count: 3,
    because:
      "the who row and the look sentence are matched on the realm's own race and class " +
      'names, which are data, and a martial row on its title out of `MARTIAL_TITLES`; built ' +
      'once a paste in `factsFromPaste`, which a person starts, never in a per-line path ' +
      '(2026-11-28)'
  },
  'src/main/app/copyMatch.ts': {
    count: 1,
    because:
      'the UI copy as a pattern, for tests and harnesses only: nothing the app ships imports ' +
      'it, and each pattern is built from a dictionary string known only when it is read'
  },
  'src/main/net/stream-quirks.ts': {
    count: 2,
    because:
      'where a CSI and an OSC end is written once (`CSI_HEAD`, `OSC`) and shared with ' +
      '`cursorReport.ts`, so the hold and the cursor count agree (2026-10-30); module-level'
  },
  'src/main/net/cursorReport.ts': {
    count: 3,
    because:
      "built from `stream-quirks.ts`'s `CSI_HEAD` and `OSC` for the same reason, sticky so a " +
      'chunk of ANSI art is read at an offset without slicing (2026-10-30); module-level'
  },
  'src/shared/template.ts': {
    count: 2,
    because:
      'user-authored templates may specify regex patterns for grouping and filtering ' +
      '({group ...}, `=~`), which are user input unknown at compile time; compiled on demand ' +
      'and cached by string in `compileRegex`'
  }
};

describe('runtime-built regular expressions', () => {
  it('are built once, at module load, and each is listed with its reason', () => {
    const root = path.resolve('src');
    const found: Record<string, number> = {};
    for (const file of sources(root)) {
      const text = fs.readFileSync(file, 'utf8');
      const count = text.match(/\bnew RegExp\(/g)?.length ?? 0;
      if (count > 0) found[path.relative(process.cwd(), file).replaceAll(path.sep, '/')] = count;
    }
    const expected = Object.fromEntries(
      Object.entries(BUILT_ONCE).map(([file, { count }]) => [file, count])
    );
    expect(found).toEqual(expected);
  });

  /*
   * The listed one really is module-level: the line that builds it sits inside
   * the `RULES` table literal, not inside a function body. Read off the source
   * rather than asserted by hand, so moving it into a function would fail here.
   */
  it('the listed pattern is built inside the RULES table, not a function', () => {
    const text = fs.readFileSync(path.resolve('src/main/parse/patterns.ts'), 'utf8');
    const at = text.indexOf('new RegExp(');
    const before = text.slice(0, at);
    const rulesAt = before.lastIndexOf('export const RULES');
    const nextTopLevel = before.lastIndexOf('\nexport ');
    expect(rulesAt).toBeGreaterThan(-1);
    expect(nextTopLevel + 1).toBe(rulesAt);
  });
});
