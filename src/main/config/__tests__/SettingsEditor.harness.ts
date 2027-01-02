/**
 * Helpers for the SettingsEditor tests.
 */
import { afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { SettingsEditor } from '../SettingsEditor';
import { homeAt, type Home } from '../../app/home';
import { type ProfileDraft } from '../../../shared/drafts';
import { DEFAULT_CONFIG } from '../../../shared/config';

export let dir = '';
export let home: Home;
export let configPath = '';
export let profilesDir = '';
export let editor: SettingsEditor;

export const OPTIONS = `# The user's own notes, which they wrote.
connection:
  host: gmud-tgs
  port: 2427

servers:
  # The local test realm.
  - name: GreaterMUD (local)
    host: gmud-tgs
    port: 2427
    encoding: cp437
`;

export const draft = (over: Partial<ProfileDraft> = {}): ProfileDraft => ({
  name: 'Vaelor',
  server: { kind: 'saved', name: 'GreaterMUD (local)' },
  username: 'someone',
  password: 'secret-value',
  changePassword: true,
  ssh: { login: 'password', username: '', password: null, passphrase: null, key: null },
  afk: { enabled: false, afterMinutes: 5, reply: '{AFK}' },
  autoConnect: false,
  autoReconnect: true,
  autoLogin: true,
  learnLogin: true,
  lowLives: 2,
  reconnectTries: 0,
  accent: 'cyan',
  theme: '',
  login: [],
  locate: null,
  hangUp: {
    enabled: false,
    belowHealth: 0.15,
    penalties: null,
    onPlayerInRoom: false,
    whenNaked: true,
    nakedMargin: 0.1,
    afterRunSeconds: 3
  },
  retreat: {
    enabled: false,
    belowHealth: 0.3,
    belowMana: 0,
    whenOutnumbered: 0,
    strategy: 'step-back',
    safeHavenRoom: ''
  },
  fleeGoto: { enabled: false, belowHealth: 0.2, command: '', resume: true, inParty: true },
  leaveHarm: { enabled: false },
  pvp: { notifyGang: false, action: 'none' },
  // The shipped defaults, so a draft that says nothing about combat writes no
  // `combat:` block at all -- which is the behaviour the tests below assert.
  combat: { ...DEFAULT_CONFIG.automation.combat },
  hunting: { ...DEFAULT_CONFIG.automation.hunting },
  party: { ...DEFAULT_CONFIG.automation.party },
  health: { ...DEFAULT_CONFIG.automation.health },
  movement: { ...DEFAULT_CONFIG.automation.movement },
  train: {
    ...DEFAULT_CONFIG.automation.train,
    wanted: { ...DEFAULT_CONFIG.automation.train.wanted }
  },
  quests: { ...DEFAULT_CONFIG.automation.quests },
  gear: { ...DEFAULT_CONFIG.automation.gear },
  loot: structuredClone(DEFAULT_CONFIG.automation.loot),
  drop: structuredClone(DEFAULT_CONFIG.automation.drop),
  outgrown: { ...DEFAULT_CONFIG.automation.outgrown },
  search: { ...DEFAULT_CONFIG.automation.search },
  banking: { ...DEFAULT_CONFIG.automation.banking },
  supplies: structuredClone(DEFAULT_CONFIG.automation.supplies),
  // Empty is what OPTIONS below gives a character: the options file states no
  // loops, so a draft matching it writes no `loops:` key.
  loops: [],
  spells: { ...DEFAULT_CONFIG.automation.spells },
  alerts: { ...DEFAULT_CONFIG.ui.alerts },
  remotes: { ...DEFAULT_CONFIG.automation.remotes },
  talk: { ...DEFAULT_CONFIG.automation.talk },
  statline: { ...DEFAULT_CONFIG.automation.statline },
  asks: { ...DEFAULT_CONFIG.automation.asks },
  aliases: [],
  keys: [],
  rewrites: structuredClone(DEFAULT_CONFIG.ui.rewrites),
  ...over
});

export const read = (id: string): Record<string, unknown> =>
  parse(fs.readFileSync(home.profile(id).file, 'utf8'));

/** The hooks every SettingsEditor test file runs under. */
export function useSettingsEditorHarness(): void {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-settings-'));
    home = homeAt(dir);
    configPath = home.options;
    profilesDir = home.profilesDir;
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, OPTIONS, 'utf8');
    fs.mkdirSync(profilesDir, { recursive: true });
    editor = new SettingsEditor({ home });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

/** Replaces `editor` for the rest of a test; a test file cannot assign an import. */
export function setEditor(value: typeof editor): void {
  editor = value;
}
