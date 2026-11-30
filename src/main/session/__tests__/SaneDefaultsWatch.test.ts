import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { withLayer, type LayerWrite } from '../../../shared/extensions';
import { asSaneDefaults } from '../../../shared/saneDefaults';
import { SaneDefaultsWatch } from '../SaneDefaultsWatch';

const SHIPPED = DEFAULT_CONFIG.automation;

const tree = asSaneDefaults(
  [
    { set: { 'health.restBelow': 0.75, 'safety.retreat.enabled': true } },
    { when: { level: 5 }, set: { 'health.restBelow': 0.7 } },
    { when: { class: 'Mage' }, set: { 'health.meditateFirst': true } }
  ],
  SHIPPED
);
if (!tree.ok) throw new Error(tree.faults.join('; '));

const sheet = (
  level: number | null,
  race: string | null = 'Elf',
  className: string | null = 'Mage'
) =>
  ({
    ...EMPTY_CHARACTER,
    phase: 'in-game',
    race,
    className,
    progress: { ...EMPTY_CHARACTER.progress, level }
  }) satisfies CharacterState;

/** A watch over one character's file, with everything it did written down in order. */
function rig(start: {
  awaits: boolean;
  refuse?: string;
  nodes?: null;
  /** No file for the character. */
  fileless?: true;
  /** The file still says pending after the write, as it would until a store reloads. */
  slowFile?: true;
}) {
  const did: string[] = [];
  let awaits = start.awaits;
  let automation: AutomationConfig = SHIPPED;
  let state: CharacterState | null = null;
  const watch = new SaneDefaultsWatch({
    nodes: () => (start.nodes === null ? null : tree.ok ? tree.nodes : null),
    profile: () => (start.fileless ? null : { awaits, automation }),
    state: () => state,
    write: (_id, writes: readonly LayerWrite[], first) => {
      did.push(
        `write ${first ? 'first ' : ''}${writes.map(([p, v]) => `${p.join('.')}=${String(v)}`).join(' ')}`
      );
      if (start.refuse !== undefined) return start.refuse;
      automation = withLayer(automation, writes);
      if (first && !start.slowFile) awaits = false;
      return null;
    },
    notice: (_id, message) => did.push(`notice ${message}`),
    record: (_id, tag, text) => did.push(`record ${tag} ${text}`)
  });
  return {
    did,
    watch,
    see: (next: CharacterState) => {
      state = next;
      watch.observe('thorn', next);
    },
    automation: () => automation
  };
}

describe('a new character', () => {
  it('has its sane defaults written once, at the first sheet that says who it is, recorded first', () => {
    const { did, see } = rig({ awaits: true });
    // Positive control for the wait: in the realm, sheet unread, nothing is written.
    see(sheet(null, null, null));
    see(sheet(1, null, 'Mage'));
    expect(did).toEqual([]);

    see(sheet(1));
    expect(did).toEqual([
      'record defaults new character, level 1 Elf Mage: health.restBelow=0.75 safety.retreat.enabled=true health.meditateFirst=true',
      'write first health.restBelow=0.75 safety.retreat.enabled=true health.meditateFirst=true',
      `notice ${t('session.saneDefaults.written', { level: 1, race: 'Elf', className: 'Mage', count: 3 })}`
    ]);
    // The same sheet again, and the next status line: the file no longer waits.
    see(sheet(1));
    expect(did).toHaveLength(3);
  });

  it('says a refused write once, and does not try again on every status line', () => {
    const { did, see } = rig({ awaits: true, refuse: 'the file would not parse' });
    see(sheet(1));
    see(sheet(1));
    expect(did.filter((line) => line.startsWith('write'))).toHaveLength(1);
    expect(did).toContain(
      `notice ${t('session.saneDefaults.refused', { error: 'the file would not parse' })}`
    );
    expect(did).toContain('record refused sane defaults: the file would not parse');
  });

  it('is written to once even while its file still says pending', () => {
    const { did, see } = rig({ awaits: true, slowFile: true });
    see(sheet(1));
    see(sheet(1));
    see(sheet(2));
    expect(did.filter((line) => line.startsWith('write'))).toHaveLength(1);
  });

  it('is left alone where the shipped tree did not load', () => {
    // Positive control: the same sheet with the tree loaded is written to.
    const loaded = rig({ awaits: true });
    loaded.see(sheet(1));
    expect(loaded.did.some((line) => line.startsWith('write first'))).toBe(true);

    const { did, see } = rig({ awaits: true, nodes: null });
    see(sheet(1));
    expect(did).toEqual([]);
  });
});

describe('a character that is not new', () => {
  it('is never written to by a sheet', () => {
    // Positive control: the same two sheets write to a character that is new.
    const fresh = rig({ awaits: true });
    fresh.see(sheet(1));
    fresh.see(sheet(2));
    expect(fresh.did.some((line) => line.startsWith('write first'))).toBe(true);

    const { did, see } = rig({ awaits: false });
    see(sheet(1));
    see(sheet(2));
    expect(did).toEqual([]);
  });

  it('is told when a level brings a value it does not have, and nothing is written', () => {
    const { did, see } = rig({ awaits: false });
    see(sheet(4));
    see(sheet(5));
    expect(did).toEqual([
      `notice ${t('session.saneDefaults.levelBrings', { level: 5, settings: 'health.restBelow' })}`
    ]);
    // Level 6 brings nothing new, and logging in at a level is not reaching it.
    see(sheet(6));
    see({ ...sheet(6), phase: 'unknown' });
    see(sheet(7));
    expect(did).toHaveLength(1);
  });
});

describe('Compare Recommended Settings', () => {
  it('offers only what differs, for the character the sheet names', () => {
    const { see, watch } = rig({ awaits: false });
    expect(watch.offer('thorn')).toEqual({ known: false, why: 'sheet' });
    see(sheet(5));
    expect(watch.offer('thorn')).toEqual({
      known: true,
      race: 'Elf',
      className: 'Mage',
      level: 5,
      changes: [
        { path: 'health.restBelow', now: SHIPPED.health.restBelow, proposed: 0.7 },
        { path: 'safety.retreat.enabled', now: false, proposed: true },
        { path: 'health.meditateFirst', now: false, proposed: true }
      ]
    });
  });

  it('says the tree did not load, and says a character with no file', () => {
    const { watch } = rig({ awaits: false, nodes: null });
    expect(watch.offer('thorn')).toEqual({ known: false, why: 'tree' });
    const fileless = rig({ awaits: false, fileless: true });
    fileless.see(sheet(5));
    expect(fileless.watch.offer('thorn')).toEqual({ known: false, why: 'file' });
  });

  it('writes the paths kept at the tree’s own values, recorded first, and no path the tree lacks', () => {
    const { did, see, watch, automation } = rig({ awaits: false });
    see(sheet(5));
    expect(watch.adopt('thorn', ['health.restBelow', 'combat.attack'])).toBeNull();
    expect(did).toEqual([
      'record defaults kept: health.restBelow=0.7',
      'write health.restBelow=0.7'
    ]);
    expect(automation().health.restBelow).toBe(0.7);
    expect(watch.offer('thorn')).toMatchObject({
      changes: [{ path: 'safety.retreat.enabled' }, { path: 'health.meditateFirst' }]
    });
  });

  it('records each refusal with why, and writes nothing', () => {
    const unread = rig({ awaits: false });
    const notKnown = t('session.saneDefaults.notKnown');
    expect(unread.watch.adopt('thorn', ['health.restBelow'])).toBe(notKnown);
    expect(unread.did).toEqual([`record refused sane defaults: ${notKnown}`]);

    const noTree = rig({ awaits: false, nodes: null });
    noTree.see(sheet(5));
    expect(noTree.watch.adopt('thorn', ['health.restBelow'])).toBe(
      t('session.saneDefaults.noTree')
    );
    expect(noTree.did).toEqual([
      `record refused sane defaults: ${t('session.saneDefaults.noTree')}`
    ]);

    // A list that did not parse at the channel arrives as null.
    const unparsed = rig({ awaits: false });
    unparsed.see(sheet(5));
    expect(unparsed.watch.adopt('thorn', null)).toBe(t('session.saneDefaults.badPaths'));
    expect(unparsed.did).toEqual([
      `record refused sane defaults: ${t('session.saneDefaults.badPaths')}`
    ]);
  });

  it('records a write the file refused', () => {
    const { did, see, watch } = rig({ awaits: false, refuse: 'the file would not parse' });
    see(sheet(5));
    expect(watch.adopt('thorn', ['health.restBelow'])).toBe('the file would not parse');
    expect(did).toEqual([
      'record defaults kept: health.restBelow=0.7',
      'write health.restBelow=0.7',
      'record refused sane defaults: the file would not parse'
    ]);
  });
});
