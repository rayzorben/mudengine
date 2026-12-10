import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, type AppConfig } from '../../../shared/config';
import type { LayerWrite } from '../../../shared/extensions';
import { Invoke } from '../../../shared/ipc';
import type { MegamudOffer } from '../../../shared/megamudIni';
import { fileUnderHome } from '../../host/chosen';
import { handleMegamud } from '../megamud';

type Handler = (caller: unknown, ...args: unknown[]) => Promise<unknown>;

const INI = '[MegaMud]\r\n[Health]\r\nHpRest%=50\r\nHpRun%=25\r\n[Player]\r\nName=Rayzor\r\n';

describe('Import From MegaMUD', () => {
  let dir: string;
  let file: string;
  const handlers = new Map<string, Handler>();
  const written: { id: string; writes: readonly LayerWrite[]; settled: unknown }[] = [];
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
        setAutomationValues: (id, writes, settled) => {
          written.push({ id, writes, settled });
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
      { id: 'rayzor', writes: [[['health', 'restBelow'], 0.5]], settled: 'sane-defaults' }
    ]);
    expect(recorded).toEqual([`megamud kept from ${file}: health.restBelow=0.5`]);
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
