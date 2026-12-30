import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER } from '@shared/character';
import { NO_LOOP, type LoopProgress } from '@shared/loops';
import { NO_PARTY_HOLD, type PartyHold } from '@shared/partyHold';
import { IDLE_WALK, type WalkProgress } from '@shared/walk';
import { activityOf, type ActivityFacts } from '../activity';
import { t } from '../i18n';

const facts = (over: Partial<ActivityFacts> = {}): ActivityFacts => ({
  phase: 'connected',
  inCombat: false,
  vitals: EMPTY_CHARACTER.vitals,
  target: null,
  walk: IDLE_WALK,
  loop: NO_LOOP,
  party: NO_PARTY_HOLD,
  ...over
});

const walking = (over: Partial<WalkProgress> = {}): WalkProgress => ({
  ...IDLE_WALK,
  status: 'walking',
  done: 31,
  total: 56,
  destination: 'Bank of Albion',
  ...over
});

const grimRoad: LoopProgress = {
  ...NO_LOOP,
  status: 'running',
  name: 'Grim Road',
  laps: 3,
  stopName: 'Kingsport Harbor',
  reached: true
};

/** The one status the activity bar draws, from the facts a view already carries. */
describe('what the activity bar says', () => {
  it('is the connection before anything the character is doing', () => {
    const walk = walking();
    expect(activityOf(facts({ phase: 'closed', walk })).kind).toBe('disconnected');
    expect(activityOf(facts({ phase: 'connecting', walk })).kind).toBe('connecting');
    expect(activityOf(facts({ phase: 'error', walk })).tone).toBe('danger');
  });

  it('is idle and quiet with nothing running', () => {
    expect(activityOf(facts())).toEqual({
      kind: 'idle',
      tone: 'idle',
      label: t('activityBar.label.idle'),
      trail: [],
      count: null,
      track: null
    });
  });

  it('counts the steps left on a route, and marks the next stop on the track', () => {
    const stop = { name: 'Gate', room: null, left: 12, what: 'door' };
    const activity = activityOf(facts({ walk: walking({ stop }) }));
    expect(activity.kind).toBe('walking');
    expect(activity.tone).toBe('move');
    expect(activity.trail).toEqual([
      'Bank of Albion',
      t('activityBar.trail.next.many', { what: 'door', count: 12 })
    ]);
    expect(activity.count).toBe(t('activityBar.count.left', { count: 25 }));
    expect(activity.track).toEqual({ done: 31, total: 56, stop: 43 });
  });

  it("calls a lap's leg looping, with the loop, the lap and the stop walked to", () => {
    const activity = activityOf(facts({ walk: walking(), loop: grimRoad }));
    expect(activity.kind).toBe('lap');
    expect(activity.label).toBe(t('activityBar.label.looping'));
    expect(activity.trail).toEqual([
      'Grim Road',
      t('activityBar.trail.lap', { lap: 4 }),
      'Kingsport Harbor'
    ]);
  });

  it('names the passage waited on, and keeps the steps left beside it', () => {
    const step = { command: 'secure passage to albion', name: 'Albion', note: null, to: null };
    const activity = activityOf(
      facts({ walk: walking({ hold: 'passage', step }), loop: grimRoad })
    );
    expect(activity.kind).toBe('passage');
    expect(activity.tone).toBe('wait');
    expect(activity.trail.at(-1)).toBe('secure passage to albion');
    expect(activity.count).toBe(t('activityBar.count.left', { count: 25 }));
  });

  it('shows health while resting for it, and mana while resting for mana', () => {
    const vitals = {
      ...EMPTY_CHARACTER.vitals,
      resting: true,
      hp: 512,
      hpMax: 883,
      mana: 96,
      manaMax: 171
    };
    const forHp = activityOf(facts({ vitals, walk: walking({ hold: 'health' }) }));
    expect(forHp.label).toBe(t('activityBar.label.restingFor', { what: 'HP' }));
    expect(forHp.count).toBe('512/883');
    const forMana = activityOf(facts({ vitals, walk: walking({ hold: 'mana' }) }));
    expect(forMana.count).toBe('96/171');
  });

  /* Vesuvius, 2026-12-30: a run at 8% mana, then three minutes under
     `Recovering 44/44` while the lap waited for 90% mana. */
  it('names the mana a lap waits for after a run, never the full health', () => {
    const vitals: ActivityFacts['vitals'] = {
      ...EMPTY_CHARACTER.vitals,
      hp: 44,
      hpMax: 44,
      mana: 25,
      manaMax: 36,
      manaType: 'MA'
    };
    const loop: LoopProgress = {
      ...grimRoad,
      hold: 'retreated',
      need: { why: 'mana', to: 0.9 }
    };
    const activity = activityOf(facts({ vitals, loop }));
    expect(activity.label).toBe('Waiting for mana');
    expect(activity.trail.at(-1)).toBe('until 90%');
    expect(activity.count).toBe('25/36');
    const resting = activityOf(facts({ vitals: { ...vitals, resting: true }, loop }));
    expect(resting.label).toBe('Resting for mana');
    expect(resting.count).toBe('25/36');
  });

  it('names the member the party waits for and why, resting or not', () => {
    const party: PartyHold = {
      ...NO_PARTY_HOLD,
      stoppedAt: 1,
      waiting: [
        {
          who: 'Jeroboam',
          why: 'low',
          said: null,
          hungUp: false,
          at: 1,
          until: { hp: null, mana: 0.9 }
        }
      ]
    };
    const loop: LoopProgress = { ...grimRoad, status: 'stopped', reason: 'the party waits' };
    const why = t('cards.party.wait.mana', { percent: 90 });
    const activity = activityOf(facts({ loop, party }));
    expect(activity.label).toBe('Waiting for Jeroboam');
    expect(activity.tone).toBe('wait');
    expect(activity.trail).toEqual(['Grim Road', why]);
    const full = { ...EMPTY_CHARACTER.vitals, resting: true, hp: 44, hpMax: 44 };
    const resting = activityOf(facts({ loop, party, vitals: full }));
    expect(resting.label).toBe(t('activityBar.label.resting'));
    expect(resting.trail).toEqual(['Grim Road', 'Waiting for Jeroboam', why]);
  });

  it('names the condition waited out in the label, and beside a rest', () => {
    const loop: LoopProgress = { ...grimRoad, hold: 'poisoned' };
    expect(activityOf(facts({ loop })).label).toBe('Waiting: poisoned');
    const vitals = { ...EMPTY_CHARACTER.vitals, resting: true, hp: 10, hpMax: 44 };
    const resting = activityOf(facts({ loop, vitals }));
    expect(resting.label).toBe('Resting for HP');
    expect(resting.trail.at(-1)).toBe('poisoned');
  });

  it('shows a figure with an unknown maximum alone, and an unknown figure not at all', () => {
    const resting = { ...EMPTY_CHARACTER.vitals, resting: true };
    expect(activityOf(facts({ vitals: { ...resting, hp: 512, hpMax: null } })).count).toBe('512');
    expect(activityOf(facts({ vitals: { ...resting, hp: null, hpMax: null } })).count).toBeNull();
  });

  it('says why a walk stopped, in red', () => {
    const walk: WalkProgress = { ...IDLE_WALK, status: 'stopped', reason: 'a fight started' };
    const activity = activityOf(facts({ walk }));
    expect(activity.tone).toBe('danger');
    expect(activity.trail).toEqual(['a fight started']);
  });

  it('names the route that stopped beside its reason', () => {
    const walk = walking({ status: 'stopped', reason: 'the door is shut' });
    expect(activityOf(facts({ walk })).trail).toEqual(['Bank of Albion', 'the door is shut']);
  });

  it("says why the lap stopped, never why its last leg did, once the lap's leg is all the walk holds", () => {
    // The leg ended on a fight two seconds before the player pressed Stop.
    const leg = walking({ status: 'stopped', asked: false, reason: 'a fight started' });
    const loop: LoopProgress = { ...grimRoad, status: 'stopped', reason: 'you asked it to' };
    const activity = activityOf(facts({ walk: leg, loop }));
    expect(activity.kind).toBe('stopped');
    expect(activity.trail).toEqual(['Grim Road', 'you asked it to']);
  });

  it('says why a leg stopped where no lap is left to speak for it', () => {
    const leg = walking({ status: 'stopped', asked: false, reason: 'a fight started' });
    expect(activityOf(facts({ walk: leg })).trail).toEqual(['Bank of Albion', 'a fight started']);
  });

  it("says why the lap stopped where the player's own route arrived after it", () => {
    const arrived = walking({ status: 'arrived' });
    const loop: LoopProgress = { ...grimRoad, status: 'stopped', reason: 'you asked it to' };
    expect(activityOf(facts({ walk: arrived, loop })).trail).toEqual([
      'Grim Road',
      'you asked it to'
    ]);
  });

  it('names what is fought', () => {
    const activity = activityOf(facts({ inCombat: true, target: 'seaman' }));
    expect(activity.tone).toBe('fight');
    expect(activity.trail).toEqual(['seaman']);
  });
});
