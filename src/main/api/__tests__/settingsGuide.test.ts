import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { guideOf } from '../settingsGuide';

const TEMPLATE = [
  '# The file.',
  '',
  '# How the client looks.',
  'ui:',
  '  theme: dark',
  '',
  '# Playing unattended.',
  'automation:',
  '  # Rest and meditate.',
  '  health:',
  '    # Sit down under this share of health.',
  '    #   a second line',
  '    restBelow: 0.35',
  '    spells: [a, b]',
  ''
].join('\n');

describe('the settings guide', () => {
  it('gives each setting its path, its shipped value and the paragraph above it', () => {
    expect(guideOf(TEMPLATE, '')).toEqual([
      // The file's first key carries the file's own heading with its paragraph.
      { path: 'ui', about: 'The file.\n\nHow the client looks.' },
      { path: 'ui.theme', default: 'dark', about: '' },
      { path: 'automation', about: 'Playing unattended.' },
      { path: 'automation.health', about: 'Rest and meditate.' },
      {
        path: 'automation.health.restBelow',
        default: 0.35,
        about: 'Sit down under this share of health.\n  a second line'
      },
      { path: 'automation.health.spells', default: ['a', 'b'], about: '' }
    ]);
  });

  it('narrows to a block and what is under it', () => {
    const paths = guideOf(TEMPLATE, 'automation.health').map((entry) => entry.path);
    expect(paths).toEqual([
      'automation.health',
      'automation.health.restBelow',
      'automation.health.spells'
    ]);
    // A path is matched whole: `automation.heal` is not `automation.health`.
    expect(guideOf(TEMPLATE, 'automation.heal')).toEqual([]);
  });

  it('answers nothing for a file that is not a map', () => {
    expect(guideOf('- a\n- b\n', '')).toEqual([]);
  });

  it('reads the shipped template, where the control API explains itself', () => {
    const shipped = fs.readFileSync(path.resolve('resources/config/default.yaml'), 'utf8');
    const api = guideOf(shipped, 'api');
    expect(api.map((entry) => entry.path)).toEqual([
      'api',
      'api.enabled',
      'api.port',
      'api.password',
      'api.network'
    ]);
    expect(api[0]?.about).toContain('control API');
    // A block's first setting is explained by the block's paragraph; a later one has its own.
    expect(guideOf(shipped, 'automation.health')[0]?.about).toContain('rest');
    expect(guideOf(shipped, 'automation.health.restTo')[0]?.about).toContain('sitting back down');
  });
});
