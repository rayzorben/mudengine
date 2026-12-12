import { describe, expect, it } from 'vitest';

import type { SessionManager } from '../SessionManager';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { stripAnsi } from '../../net/LineTokenizer';
import { build, client, collect, port, until, useSessionServer } from './sessionHarness';

useSessionServer();

/*
 * The hookup only: that a line off the socket passes the filters before the
 * classifier, the tracker and the console. What a filter decides is settled in
 * `LineFilters.test.ts` and `filters.test.ts`.
 */
describe('the line filters on the wire', () => {
  // The bytes of the OCI capture `2026-12-11_19-06-22_soulrange`, t=17120 to 17541.
  const PROMPT = '\x1b[0;36m[HP=\x1b[1;31m10\x1b[0;36m/MA=\x1b[1;36m2\x1b[0;36m]:';
  const NOTICE =
    '\x1b[0;1;33m***\r\n\x1b[37m \x1b[33m(\x1b[37m \x1b[33m) \x1b[36mjust disconnected from WorldLink!\r\n';

  const playing = async (filters = DEFAULT_CONFIG.filters) => {
    const painted: string[] = [];
    const { sink, lines } = collect();
    const manager: SessionManager = build({ ...sink, data: (chunk) => painted.push(chunk.text) });
    manager.configure(
      // Automation off: an entry `rm` would open a quiet window and withhold the notice itself.
      { ...DEFAULT_CONFIG.automation, enabled: false },
      DEFAULT_CONFIG.connection.login,
      DEFAULT_CONFIG.ui.rewrites,
      filters
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    // The prompt is framed before the notice comes, as it was in the capture, 350ms ahead.
    socket.write(PROMPT);
    await until(() => lines.some((line) => line.plain === '[HP=10/MA=2]:'));
    socket.write(`${NOTICE}${PROMPT_REPAINT}${PROMPT}\r\nYou hear movement.\r\n`);
    await until(() => lines.some((line) => line.plain === 'You hear movement.'));
    return { shown: stripAnsi(painted.join('')), read: lines.map((line) => line.plain) };
  };

  it('leaves the WorldLink notice out of the console and the line stream', async () => {
    const { shown, read } = await playing();
    expect(shown).not.toContain('***');
    expect(shown).not.toContain('WorldLink');
    expect(read).not.toContain('***');
    expect(read.join('\n')).not.toContain('WorldLink');
  });

  it('paints and reads it with the list empty', async () => {
    const { shown, read } = await playing([]);
    expect(shown).toContain('***');
    expect(shown).toContain('just disconnected from WorldLink!');
    expect(read).toContain('***');
  });
});
