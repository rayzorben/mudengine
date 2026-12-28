import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, type AppConfig } from '../../../shared/config';
import type { LayerWrite } from '../../../shared/extensions';
import { Invoke } from '../../../shared/ipc';
import type { MegamudOffer } from '../../../shared/megamudIni';
import { NO_GRANT } from '../../../shared/remotes';
import { playersFile } from '../../config/__tests__/mdb2Fixture';
import { fileUnderHome } from '../../host/chosen';
import { handleMegamud } from '../megamud';

type Handler = (caller: unknown, ...args: unknown[]) => Promise<unknown>;

const INI = '[MegaMud]\r\n[Health]\r\nHpRest%=50\r\nHpRun%=25\r\n[Player]\r\nName=Rayzor\r\n';

describe('Import From MegaMUD', () => {
  let dir: string;
  let file: string;
  const handlers = new Map<string, Handler>();
  const written: {
    id: string;
    writes: readonly LayerWrite[];
    settled: unknown;
    grants?: unknown;
  }[] = [];
  const recorded: string[] = [];
  const offer = (id: unknown, at: unknown = file) =>
    handlers.get(Invoke.megamudSettings)!({ windowId: 1 }, id, at) as Promise<MegamudOffer>;
  const adopt = (id: unknown, paths: unknown, at: unknown = file) =>
    handlers.get(Invoke.adoptMegamudSettings)!({ windowId: 1 }, id, at, paths) as Promise<
      string | null
    >;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'megamud-'));
    file = path.join(dir, 'Rayzor.ini');
    fs.writeFileSync(file, INI);
    written.length = 0;
    recorded.length = 0;
    const config: AppConfig = DEFAULT_CONFIG;
    handleMegamud({
      host: {
        transport: {
          handle: (channel: string, handler: Handler) => handlers.set(channel, handler)
        } as never,
        chooseFile: async () => file,
        chosenPath: (_caller, chosen) => fileUnderHome(dir, chosen)
      },
      settings: () => ({
        setAutomationValues: (id, writes, settled, grants) => {
          written.push({ id, writes, settled, grants });
          return { ok: true };
        }
      }),
      profile: (id) => (id === 'rayzor' ? { config } : undefined),
      options: () => config,
      record: (_id, tag, text) => recorded.push(`${tag} ${text}`)
    });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("offers what the file would change against the character's settings, and its name", async () => {
    const answer = await offer('rayzor');
    expect(answer).toMatchObject({ ok: true, name: 'Rayzor' });
    const paths = answer.ok ? answer.changes.map((change) => change.path) : [];
    expect(paths).toEqual(
      expect.arrayContaining([
        'health.restBelow',
        'safety.retreat.enabled',
        'safety.retreat.belowHealth'
      ])
    );
    // A character being made compares against the options file's settings.
    expect((await offer(null)).ok).toBe(true);
  });

  it('writes only the kept settings, at the values in the file, and settles the sane defaults', async () => {
    expect(await adopt('rayzor', ['health.restBelow'])).toBeNull();
    expect(written).toEqual([
      {
        id: 'rayzor',
        writes: [[['health', 'restBelow'], 0.5]],
        settled: 'sane-defaults',
        grants: []
      }
    ]);
    expect(recorded).toEqual([`megamud kept from ${file}: health.restBelow=0.5`]);
  });

  const SOUL = { ...NO_GRANT, allow: ['health', 'status', 'lives'] };
  const put = (at: string, bytes: string | Buffer): string => {
    const target = path.join(dir, at);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    return target;
  };

  it('offers each player the character’s own list allows something, and writes the ones kept', async () => {
    const ini = put('Chars/Rayzor.ini', INI);
    put(
      'Chars/Rayzor/PLAYERS.md',
      playersFile([
        { name: 'Soul', remotes: 0x4 },
        { name: 'Rend', remotes: 0x200 },
        { name: 'Stranger' }
      ])
    );
    const answer = await offer('rayzor', ini);
    expect(answer).toMatchObject({ ok: true, note: null });
    const changes = answer.ok ? answer.changes : [];
    expect(changes.filter((change) => change.path.startsWith('remotes.players.'))).toEqual([
      { path: 'remotes.players.rend', now: undefined, proposed: expect.anything() },
      { path: 'remotes.players.soul', now: undefined, proposed: SOUL }
    ]);
    expect(await adopt('rayzor', ['health.restBelow', 'remotes.players.soul'], ini)).toBeNull();
    expect(written).toEqual([
      {
        id: 'rayzor',
        writes: [[['health', 'restBelow'], 0.5]],
        settled: 'sane-defaults',
        grants: [['soul', SOUL]]
      }
    ]);
    expect(recorded.at(-1)).toContain('remotes.players.soul={"allow":["health","status","lives"]');
  });

  it('takes a player list by itself, as a browser tab uploads it', async () => {
    const list = put('uploads/PLAYERS.md', playersFile([{ name: 'Soul', remotes: 0x4 }]));
    const answer = await offer('rayzor', list);
    expect(answer).toEqual({
      ok: true,
      name: null,
      note: null,
      changes: [{ path: 'remotes.players.soul', now: undefined, proposed: SOUL }]
    });
    // No health or combat settings in it, so a new character still gets the recommended ones.
    expect(await adopt('rayzor', ['remotes.players.soul'], list)).toBeNull();
    expect(written).toEqual([
      { id: 'rayzor', writes: [], settled: null, grants: [['soul', SOUL]] }
    ]);
  });

  it('writes nothing, and says so, when the list cannot be read the second time', async () => {
    const ini = put('Chars/Rayzor.ini', INI);
    const list = put('Chars/Rayzor/PLAYERS.md', playersFile([{ name: 'Soul', remotes: 0x4 }]));
    expect(await offer('rayzor', ini)).toMatchObject({ ok: true, note: null });
    fs.writeFileSync(list, 'half written');
    const refusal = await adopt('rayzor', ['health.restBelow', 'remotes.players.soul'], ini);
    expect(refusal).toContain('Nothing was written');
    expect(refusal).toContain(list);
    expect(written).toEqual([]);
    expect(recorded.at(-1)).toBe(`refused megamud settings: ${refusal}`);
  });

  it('says when there is no player list, or one that cannot be read, and gives the settings', async () => {
    const alone = await offer('rayzor');
    expect(alone.ok && alone.note).toContain('no PLAYERS.md was found');
    expect(alone.ok && alone.changes.length).toBeGreaterThan(0);
    const ini = put('Chars/Rayzor.ini', INI);
    const bad = put('Chars/Rayzor/PLAYERS.md', 'MDB2, and then nothing');
    const damaged = await offer('rayzor', ini);
    expect(damaged.ok && damaged.note).toContain(bad);
    expect(damaged.ok && damaged.changes.length).toBeGreaterThan(0);
    expect(recorded.filter((line) => line.startsWith('megamud reading '))).toHaveLength(2);
  });

  it('refuses a file that is not a MegaMUD character, a missing character and a bad list, and records why', async () => {
    const other = path.join(dir, 'notes.ini');
    fs.writeFileSync(other, '[Health]\nHpRest%=50\n');
    expect(await offer('rayzor', other)).toMatchObject({ ok: false });
    expect((await offer('nobody')).ok).toBe(false);
    expect(await adopt('rayzor', 'health.restBelow')).not.toBeNull();
    expect(await adopt('rayzor', ['health.restBelow'], other)).not.toBeNull();
    expect(written).toEqual([]);
    expect(recorded).toHaveLength(4);
    expect(recorded.every((line) => line.startsWith('refused megamud settings: '))).toBe(true);
  });

  it('reads nothing the window could not have picked', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'megamud-elsewhere-'));
    try {
      const outside = path.join(elsewhere, 'Rayzor.ini');
      fs.writeFileSync(outside, INI);
      expect(await offer('rayzor', outside)).toMatchObject({ ok: false });
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
