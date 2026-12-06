import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  describeLogName,
  findLog,
  listLogs,
  readLog,
  type LineChoice,
  type LogChoice
} from '../logFiles';

const ACTIVITY = '2026-12-06_10-00-00_thorn.activity.log';
const SESSION = '2026-12-06_10-00-00_thorn.log';
const OLDER = '2026-12-04_09-00-00_yang.log';

let dir = '';
let outside = '';

const everything: LogChoice = { character: null, kind: null, since: null };

async function textOf(name: string, choice: LineChoice): Promise<string> {
  const found = await findLog(dir, name);
  if (found === null) throw new Error(`${name} was not found`);
  const chunks: Buffer[] = [];
  for await (const chunk of readLog(found.file, choice)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

beforeAll(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-api-logs-'));
  dir = path.join(root, 'logs');
  outside = path.join(root, 'secret.yaml');
  fs.mkdirSync(path.join(dir, 'stalls'), { recursive: true });
  fs.writeFileSync(outside, 'password: hunter2');
  const lines = Array.from(
    { length: 50 },
    (_, i) => `10:00:${i} out ${i % 2 ? 'heal' : 'par'} ${i}`
  );
  fs.writeFileSync(path.join(dir, ACTIVITY), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, SESSION), 'Obvious exits: north\nhéllo, no newline at the end');
  fs.writeFileSync(path.join(dir, OLDER), 'older\n');
  fs.writeFileSync(path.join(dir, 'web.log'), 'tab\n');
  fs.writeFileSync(path.join(dir, 'stalls', 'one.json'), '{}');
});

afterAll(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

describe('a log file named', () => {
  it('is a session record of a character, by its ending', () => {
    expect(describeLogName(ACTIVITY)).toEqual({ kind: 'activity', character: 'thorn' });
    expect(describeLogName(SESSION)).toEqual({ kind: 'session', character: 'thorn' });
    expect(describeLogName('2026-12-06_10-00-00_thorn.mudcap.jsonl')).toEqual({
      kind: 'capture',
      character: 'thorn'
    });
    expect(describeLogName(`cited/${SESSION}`)).toEqual({ kind: 'session', character: 'thorn' });
  });

  it('is another file where the name is not a session record', () => {
    expect(describeLogName('web.log')).toEqual({ kind: 'other', character: null });
    expect(describeLogName('stalls/one.json')).toEqual({ kind: 'other', character: null });
  });
});

describe('listing the log folder', () => {
  it('lists every file, one folder down included, by name', async () => {
    const files = await listLogs(dir, everything);
    expect(files.map((file) => file.name)).toEqual(
      [OLDER, ACTIVITY, SESSION, 'stalls/one.json', 'web.log'].sort()
    );
    const activity = files.find((file) => file.name === ACTIVITY);
    expect(activity?.bytes).toBe(fs.statSync(path.join(dir, ACTIVITY)).size);
    expect(Number.isNaN(Date.parse(activity?.modified ?? ''))).toBe(false);
  });

  it('narrows by character in any case, by kind, and by day', async () => {
    const names = async (choice: Partial<LogChoice>): Promise<string[]> =>
      (await listLogs(dir, { ...everything, ...choice })).map((file) => file.name);
    expect(await names({ character: 'THORN' })).toEqual([ACTIVITY, SESSION]);
    expect(await names({ kind: 'activity' })).toEqual([ACTIVITY]);
    expect(await names({ kind: 'other' })).toEqual(['stalls/one.json', 'web.log']);
    // A day keeps the session records opened then or later, and no file without a date in its name.
    expect(await names({ since: '2026-12-05' })).toEqual([ACTIVITY, SESSION]);
  });

  it('answers nothing for a folder that is not there', async () => {
    expect(await listLogs(path.join(dir, 'absent'), everything)).toEqual([]);
  });
});

describe('reading a log file', () => {
  it('finds only a file under the log folder', async () => {
    expect((await findLog(dir, ACTIVITY))?.bytes).toBeGreaterThan(0);
    expect(await findLog(dir, 'stalls/one.json')).not.toBeNull();
    // The file is there, and it is refused for where it is.
    expect(fs.existsSync(outside)).toBe(true);
    expect(await findLog(dir, '../secret.yaml')).toBeNull();
    expect(await findLog(dir, outside)).toBeNull();
    expect(await findLog(dir, 'stalls')).toBeNull();
    expect(await findLog(dir, 'absent.log')).toBeNull();
  });

  it('answers the whole file byte for byte', async () => {
    const whole = await textOf(SESSION, { contains: null, tail: null });
    expect(whole).toBe(fs.readFileSync(path.join(dir, SESSION), 'utf8'));
  });

  it('keeps the lines holding the text, in any case', async () => {
    const lines = (await textOf(ACTIVITY, { contains: 'HEAL', tail: null })).trimEnd().split('\n');
    expect(lines).toHaveLength(25);
    expect(lines.every((line) => line.includes('heal'))).toBe(true);
  });

  it('keeps the last lines, oldest first', async () => {
    expect(await textOf(ACTIVITY, { contains: null, tail: 2 })).toBe(
      '10:00:48 out par 48\n10:00:49 out heal 49\n'
    );
    // Fewer lines than asked for is all of them.
    expect((await textOf(OLDER, { contains: null, tail: 10 })).trimEnd()).toBe('older');
    expect(await textOf(ACTIVITY, { contains: null, tail: 0 })).toBe('');
  });

  it('keeps the last of the lines holding the text', async () => {
    expect(await textOf(ACTIVITY, { contains: 'par', tail: 2 })).toBe(
      '10:00:46 out par 46\n10:00:48 out par 48\n'
    );
  });

  it('reads a last line with no newline, and a letter of more than one byte', async () => {
    expect(await textOf(SESSION, { contains: 'héllo', tail: null })).toBe(
      'héllo, no newline at the end\n'
    );
  });
});
