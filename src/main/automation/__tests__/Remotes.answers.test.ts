/**
 * Remotes: answering the @ questions and acting on the @ commands.
 * Helpers and hooks: `Remotes.harness.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Remotes } from '../Remotes';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, HELD_DEFAULTS, type HeldSwitches } from '../../../shared/config';
import { SWITCH_REMOTES } from '../../../shared/remotes';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import { NO_TALLY, type CombatTally } from '../../../shared/tally';
import { wireExit, wireItem } from '../../../shared/entities';
import type { AutomationConfig, AutomationSwitch } from '../../../shared/config';
import type { Block } from '../../../shared/blocks';
import { NO_LOOP, type LoopProgress } from '../../../shared/loops';
import { IDLE_WALK, type WalkerProgress } from '../../../shared/walk';
import {
  ACTIONABLE_REMOTES,
  REFUSED_REPLY,
  REMOTES,
  parseRemoteReply,
  type MoveAnswer,
  type RemoteName,
  type PathReport
} from '../../../shared/remotes';
import { type PlayerRegistry } from '../../../shared/players';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import {
  commanded,
  config,
  drain,
  handed,
  joins,
  notices,
  peers,
  queue,
  said,
  sent,
  setRegistry,
  useRemotesHarness,
  who
} from './Remotes.harness';

useRemotesHarness();

describe('answering @health', () => {
  /*
   * The exact exchange in captures/055: `Sackhunter telepaths: @health` ->
   * `/Sackhunter {HP=600/600}`.
   */
  it('answers with the pair, on a telepath back to the sender', () => {
    peers.onBlock(
      said('conversation-telepath', 'Sackhunter', '@health'),
      who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 600, hpMax: 600 } })
    );
    drain();
    expect(sent).toEqual(['/Sackhunter {HP=600/600}']);
  });

  it('carries the mana half when the character has one', () => {
    peers.onBlock(
      said('conversation-telepath', 'Syntax', '@health'),
      who({
        vitals: { ...EMPTY_CHARACTER.vitals, hp: 4434, hpMax: 4434, mana: 516, manaMax: 516 }
      })
    );
    drain();
    expect(sent).toEqual(['/Syntax {HP=4434/4434,MA=516/516}']);
  });

  /*
   * Null is not zero. With no stat sheet yet there is no maximum to state, and
   * `{HP=62/0}` reads as full health on somebody else's screen.
   */
  it('sends nothing, and says why, when no maximum has arrived', () => {
    peers.onBlock(
      said('conversation-telepath', 'Soul', '@health'),
      who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 62, hpMax: null } })
    );
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.healthUnknown', { from: 'Soul' }));
  });
});

describe('answering the questions MegaMUD 2.1 was seen to answer', () => {
  const asked = (query: string, state: CharacterState): void => {
    peers.onBlock(said('conversation-telepath', 'Rand', query), state);
    drain();
  };

  /* Ray, 2026-12-22: `abil 126` for one id, which prints `GoodQuest(126) 12` alone. */
  it('answers @abil off a fresh abil <id>, and says a word that is not an id', () => {
    asked('@abil 126', who());
    expect(sent).toEqual(['abil 126']);
    // The total as `apply` leaves it, handed over after the tracker has read it.
    const total = {
      type: 'user-ability-total',
      domain: 'status',
      groups: { name: 'GoodQuest', id: '126', value: '5' },
      text: 'GoodQuest(126) 5',
      at: Date.now(),
      seq: 1,
      terminator: 'newline',
      confidence: 1
    } as Block;
    peers.onAbilities(
      total,
      undefined,
      who({ abilities: { sums: { 126: 5 }, complete: false, at: 0 } })
    );
    drain();
    expect(sent).toEqual(['abil 126', '/Rand {GoodQuest(126) - 5}']);

    asked('@abil goodquest', who());
    expect(sent).toHaveLength(2);
    expect(notices).toContain(
      t('automation.remotes.abilUnread', { from: 'Rand', argument: 'goodquest' })
    );
  });

  it("answers @death off the realm's own listing, asked with death", () => {
    asked('@death', who());
    expect(sent).toEqual(['death']);
    const row = (day: string, room: string): Block =>
      ({
        type: 'user-recent-death',
        domain: 'status',
        text: '',
        groups: {
          month: '10',
          day,
          year: '2026',
          hour: '7',
          minute: '03',
          half: 'PM',
          killer: 'orc',
          map: '1',
          room
        },
        at: 1,
        seq: 2
      }) as unknown as Block;
    peers.onBlock(row('30', '773'), who());
    peers.onBlock(row('28', '297'), who());
    peers.onBlock({ ...row('', ''), type: 'status-line' } as Block, who());
    drain();
    expect(sent).toEqual(['death', '/Rand {2026-10-30 7:03PM - 1/773, 2026-10-28 7:03PM - 1/297}']);
  });

  it('answers @lives off the stat sheet, and says so when none has arrived', () => {
    asked('@lives', who({ progress: { ...EMPTY_CHARACTER.progress, lives: 9 } }));
    expect(sent).toEqual(['/Rand {9 lives remaining}']);
    sent.length = 0;
    asked('@lives', who());
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.answerUnknown', { from: 'Rand', raw: 'lives' })
    );
  });

  it('answers @stats, its own extension, off the stat sheet and not before it', () => {
    const sheet = {
      ...EMPTY_CHARACTER.progress,
      strength: 60,
      intellect: 45,
      willpower: 50,
      agility: 55,
      health: 45,
      charm: 40
    };
    asked('@stats', who({ progress: sheet }));
    expect(sent).toEqual(['/Rand {STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40}']);
    sent.length = 0;
    asked('@stats', who());
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.statsOwed', { from: 'Rand' }));
  });

  it('hands @pick to the door path, which picks and answers (todo 86)', () => {
    const lockedNe = who({
      progress: { ...EMPTY_CHARACTER.progress, picklocks: 90 },
      room: {
        ...EMPTY_CHARACTER.room,
        map: 1,
        number: 7,
        exits: [
          {
            direction: 'ne',
            note: null,
            targetMap: 1,
            targetRoom: 8,
            targetName: null,
            requirement: { kind: 'door', raw: '', pickDifficulty: 10 }
          }
        ]
      }
    });
    peers.onBlock(said('conversation-telepath', 'Rand', '@pick ne'), lockedNe);
    drain();
    expect(sent).toEqual(['pi ne']);
    // Its answer deadline would outlive the test and speak into the next one.
    peers.dispose();
  });

  it('answers @wealth and @enc from the listing', () => {
    asked('@wealth', who({ inventory: { ...EMPTY_CHARACTER.inventory, wealth: 2199807 } }));
    asked(
      '@enc',
      who({
        inventory: {
          ...EMPTY_CHARACTER.inventory,
          encumbrance: 500,
          encumbranceMax: 3360,
          encumbranceWord: 'None'
        }
      })
    );
    expect(sent).toEqual(['/Rand {2199807 copper}', '/Rand {500/3360 - None}']);
  });

  it('answers @where, @who and @what from the room', () => {
    const room = {
      ...EMPTY_CHARACTER.room,
      name: 'Newhaven, Village Entrance',
      exits: [wireExit('n'), wireExit('se')],
      items: [wireItem('newbie manual'), wireItem('large sign')]
    };
    asked('@exp', who());
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.answerUnknown', { from: 'Rand', raw: 'exp' }));
    asked('@where', who({ room }));
    asked('@who', who({ room }));
    asked('@what', who({ room }));
    expect(sent).toEqual([
      '/Rand {Newhaven, Village Entrance (Exits: N,SE)}',
      '/Rand {No one}',
      '/Rand {newbie manual,large sign}'
    ]);
    // A bare floor is a word, not a refusal (captures/218).
    sent.length = 0;
    asked('@what', who({ room: { ...room, items: [] } }));
    expect(sent).toEqual(['/Rand {Nothing}']);
  });

  /* Who is a person, and who might be: the monsters are @what's business. */
  it('names the people and the strangers in the room for @who, never the monsters', () => {
    const occupant = (name: string, kind: 'player' | 'mob' | 'unknown') =>
      ({
        name,
        kind,
        disposition: null,
        uncertain: false,
        costly: 'never',
        charmed: false,
        petrified: false,
        free: false
      }) as never;
    asked(
      '@who',
      who({
        room: {
          ...EMPTY_CHARACTER.room,
          occupants: [
            occupant('Soul', 'player'),
            occupant('giant rat', 'mob'),
            occupant('Nathaniel', 'unknown')
          ]
        }
      })
    );
    expect(sent).toEqual(['/Rand {Soul,Nathaniel}']);
  });

  /*
   * Matched from the start of the bare name, as the server resolves one; the
   * two asks on the wire agree (`copper ring` yes, `ring` no, captures/217).
   * Each copy counts: two copper rings are `{yes: 2}`, the captured frame with
   * the count (the user, 2026-11-08).
   */
  it('answers @have by the bare name with the count carried', () => {
    const items = [
      wireItem('padded helm', { slot: 'Head', equipped: true }),
      wireItem('copper ring'),
      wireItem('copper ring')
    ];
    asked('@have torch', who({ inventory: { ...EMPTY_CHARACTER.inventory, items } }));
    expect(sent).toEqual(['/Rand {no}']);
    sent.length = 0;
    asked('@have padded', who({ inventory: { ...EMPTY_CHARACTER.inventory, items } }));
    expect(sent).toEqual(['/Rand {yes: 1}']);
    sent.length = 0;
    asked('@have copper ring', who({ inventory: { ...EMPTY_CHARACTER.inventory, items } }));
    expect(sent).toEqual(['/Rand {yes: 2}']);
    sent.length = 0;
    asked('@have ring', who({ inventory: { ...EMPTY_CHARACTER.inventory, items } }));
    expect(sent).toEqual(['/Rand {no}']);
  });

  /*
   * `i` lists keys on their own line. Rayzor answered `{no}` for a dragon key
   * the last `i` listings had shown (OCI, 2026-12-28).
   */
  it('answers @have for a key on the key line, each copy counted', () => {
    const keys = ['dragon key', 'black star key', 'gate keys', 'gate keys'];
    const inventory = { ...EMPTY_CHARACTER.inventory, items: [wireItem('log raft')], keys };
    asked('@have dragon key', who({ inventory }));
    asked('@have gate key', who({ inventory }));
    asked('@have star key', who({ inventory }));
    expect(sent).toEqual(['/Rand {yes: 1}', '/Rand {yes: 2}', '/Rand {no}']);
  });

  /* Todo 20261021-1200-01: which of the rows asked the listed pack holds, in the asker's order. */
  it('answers @stoppers with the first row carried, {no} for none, and says so for an unlisted pack', () => {
    const listed = { ...EMPTY_CHARACTER.inventory, listedAt: 1, rows: [5, 1181] };
    asked('@stoppers 690,691,1181', who({ inventory: listed }));
    expect(sent).toEqual(['/Rand {yes: 1181}']);
    sent.length = 0;
    asked('@stoppers 690,691', who({ inventory: listed }));
    expect(sent).toEqual(['/Rand {no}']);
    sent.length = 0;
    asked('@stoppers 690', who());
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.stoppersUnlisted', { from: 'Rand' }));
  });

  /* Soul's desert ask, 2026-12-15: a waterskin stops it only where this client's wards drink it. */
  it('answers a ward item after the ; only where its wards are used', () => {
    const listed = { ...EMPTY_CHARACTER.inventory, listedAt: 1, rows: [283] };
    let used = true;
    const warded = new Remotes(config, queue, { wardsUsed: () => used });
    const ask = (): void => {
      warded.onBlock(
        said('conversation-telepath', 'Rand', '@stoppers 1180;283'),
        who({ inventory: listed })
      );
      drain();
    };
    ask();
    expect(sent).toEqual(['/Rand {yes: 283}']);
    sent.length = 0;
    used = false;
    ask();
    expect(sent).toEqual(['/Rand {no wards}']);
  });

  it("answers @settings with this client's switches, on then off", () => {
    asked('@settings', who());
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatch(/^\/Rand \{ON: /);
    expect(sent[1]).toMatch(/^\/Rand \{OFF: /);
    // The words are ours: the test config has remotes on, and auto-combat is
    // the session's, on by default.
    expect(sent[0]).toContain('Remotes');
    expect(sent[0]).toContain('Combat');
  });

  it('answers @status idle when nothing has told it what the character is doing', () => {
    asked('@status', who({ stealth: 'seen' }));
    expect(sent).toEqual(['/Rand {IDLE: waiting for instructions}']);
  });

  /* A loop's leg is a walk, so both run at once; the answer is the loop. */
  it('answers @status with the loop over the leg it is on, and the walk otherwise', () => {
    const progress: { walk: WalkerProgress; loop: LoopProgress; stopped: null } = {
      walk: {
        status: 'walking',
        asked: true,
        done: 2,
        total: 5,
        destination: 'Newhaven, Bank',
        destinationRoom: { map: 1, room: 297 },
        step: null,
        path: [],
        ahead: [],
        stop: null,
        reason: null,
        hold: null,
        pace: 'walking',
        stoppedShort: false,
        arrivalAt: null
      },
      loop: { ...NO_LOOP, status: 'running', name: 'Rats', stop: 2, stops: 4, laps: 1 },
      stopped: null
    };
    const told = new Remotes(config, queue, { progress: () => progress });
    told.onBlock(said('conversation-telepath', 'Rand', '@status'), who({ stealth: 'sneaking' }));
    drain();
    expect(sent).toEqual(['/Rand {LOOP: Rats stop 2/4 lap 1 -Sneaking}']);
    sent.length = 0;
    progress.loop = { ...progress.loop, status: 'idle' };
    told.onBlock(said('conversation-telepath', 'Rand', '@status'), who({ stealth: 'unknown' }));
    drain();
    expect(sent).toEqual(['/Rand {WALK: Newhaven, Bank (2/5) -Stealth?}']);
  });

  it('answers @version with its own name', () => {
    asked('@version', who());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\/Rand \{mudengine \d+\.\d+\.\d+\}$/);
  });
});

describe('answering the imperative ones', () => {
  it('runs an @do and acknowledges it', () => {
    peers.onBlock(said('conversation-telepath', 'Sesub', '@do a ooze'), who());
    drain();
    expect(sent).toEqual(['a ooze', '/Sesub {ok}']);
    expect(notices).toContain(t('automation.remotes.ranDo', { from: 'Sesub', command: 'a ooze' }));
  });

  /*
   * The Re-equip Gear button from another player (todo 18): the recorded
   * slots not on are worn, the light's is left to `AutoLight`, and the
   * request is answered `{ok}` as `@do` is.
   */
  describe('@equip-all', () => {
    const kit = (cross: boolean): CharacterState =>
      who({
        loadout: [
          { slot: 'Off-Hand', item: 'large silvery cross', at: 1, locked: null },
          { slot: 'Readied', item: 'torch', at: 1, locked: null }
        ],
        inventory: {
          ...EMPTY_CHARACTER.inventory,
          items: [
            {
              ...wireItem('large silvery cross'),
              equipped: cross,
              slot: cross ? 'Off-Hand' : null
            },
            { ...wireItem('golden chalice'), equipped: !cross, slot: cross ? null : 'Off-Hand' },
            wireItem('torch')
          ]
        }
      });

    it('wears the recorded gear, never the light, and answers {ok}', () => {
      peers.onBlock(said('conversation-telepath', 'Rand', '@equip-all'), kit(false));
      drain();
      expect([...sent].sort()).toEqual(['/Rand {ok}', 'wear large silvery cross']);
      expect(notices).toContain(t('automation.remotes.ranEquipAll', { from: 'Rand' }));
    });

    /* Nothing recorded is not everything on: the client knows of no slot. */
    it('says no slot is recorded rather than that everything is on', () => {
      peers.onBlock(said('conversation-telepath', 'Rand', '@equip-all'), who());
      drain();
      expect(sent).toEqual(['/Rand {ok}']);
      expect(notices).toContain(t('automation.gear.noneRecorded'));
      expect(notices).not.toContain(t('automation.gear.allOn'));
    });

    it('says so when everything recorded is already on', () => {
      peers.onBlock(said('conversation-telepath', 'Rand', '@equip-all'), kit(true));
      drain();
      expect(sent).toEqual(['/Rand {ok}']);
      expect(notices).toContain(t('automation.gear.allOn'));
    });
  });

  /*
   * Todo 02 and 85: a switch on another player's word, `{ok}` once the file
   * says so. Every row of `SWITCH_REMOTES` is held to the same cases.
   */
  describe.each([
    {
      // The master switch, heard with it off (Ray, 2026-12-09).
      remote: 'auto-all',
      setting: t('toolbar.automation'),
      at: (on: boolean): AutomationConfig => ({ ...config, enabled: on }),
      held: (): HeldSwitches => HELD_DEFAULTS,
      heardOff: true
    },
    {
      remote: 'auto-combat',
      setting: t('toolbar.combat'),
      // The session's switch, never the file's (todo 20261102-1830-01).
      at: (): AutomationConfig => config,
      held: (on: boolean): HeldSwitches => ({ ...HELD_DEFAULTS, combat: on }),
      heardOff: false
    },
    {
      remote: 'auto-sneak',
      setting: t('toolbar.sneak'),
      at: (on: boolean): AutomationConfig => ({
        ...config,
        movement: { ...config.movement, sneak: on }
      }),
      held: (): HeldSwitches => HELD_DEFAULTS,
      heardOff: false
    },
    {
      remote: 'attack-last',
      setting: t('toolbar.attackLast'),
      at: (on: boolean): AutomationConfig => ({
        ...config,
        party: { ...config.party, attackLast: on }
      }),
      held: (): HeldSwitches => HELD_DEFAULTS,
      heardOff: false
    }
  ] as const)('@$remote', ({ remote, setting, at, held, heardOff }) => {
    let switched: Array<[AutomationSwitch, boolean]>;
    let writes: boolean;
    const name = SWITCH_REMOTES[remote];
    const remotes = (switchOn: boolean): Remotes =>
      new Remotes(at(switchOn), queue, {
        notice: (m) => notices.push(m),
        heldSwitches: () => held(switchOn),
        switchAutomation: (which, on) => {
          switched.push([which, on]);
          return writes;
        }
      });
    const words = (word: 'on' | 'off') => ({ from: 'Rand', remote, setting, word });
    beforeEach(() => {
      switched = [];
      writes = true;
    });

    it('is a remote a grant can carry', () => {
      expect(REMOTES[remote].support).toBe('acted');
    });

    it('turns the switch off and answers {ok}', () => {
      remotes(true).onBlock(said('conversation-telepath', 'Rand', `@${remote} off`), who());
      drain();
      expect(switched).toEqual([[name, false]]);
      expect(sent).toEqual(['/Rand {ok}']);
      expect(notices).toContain(t('automation.remotes.switchSet', words('off')));
    });

    it('turns it on, whatever case the word is in', () => {
      remotes(false).onBlock(said('conversation-telepath', 'Rand', `@${remote} ON`), who());
      drain();
      expect(switched).toEqual([[name, true]]);
      expect(sent).toEqual(['/Rand {ok}']);
      expect(notices).toContain(t('automation.remotes.switchSet', words('on')));
    });

    it('answers {ok} without writing when the switch already says so', () => {
      remotes(true).onBlock(said('conversation-telepath', 'Rand', `@${remote} on`), who());
      drain();
      expect(switched).toEqual([]);
      expect(sent).toEqual(['/Rand {ok}']);
    });

    it('answers nothing when the file could not be written, and says so', () => {
      writes = false;
      remotes(true).onBlock(said('conversation-telepath', 'Rand', `@${remote} off`), who());
      drain();
      expect(switched).toEqual([[name, false]]);
      expect(sent).toEqual([]);
      expect(notices).toContain(t('automation.remotes.switchNotWritten', words('off')));
    });

    it('changes nothing without on or off', () => {
      remotes(true).onBlock(said('conversation-telepath', 'Rand', `@${remote}`), who());
      remotes(true).onBlock(said('conversation-telepath', 'Rand', `@${remote} maybe`), who());
      drain();
      expect(switched).toEqual([]);
      expect(sent).toEqual([]);
      const unread = t('automation.remotes.switchUnread', { from: 'Rand', remote, setting });
      expect(notices.filter((n) => n === unread)).toHaveLength(2);
    });

    it('answers nobody it was not granted to', () => {
      const refusing = remotes(true);
      refusing.configure({
        ...at(true),
        remotes: { ...config.remotes, players: {} }
      });
      refusing.onBlock(said('conversation-telepath', 'Rand', `@${remote} off`), who());
      drain();
      expect(switched).toEqual([]);
      expect(sent).toEqual([]);
      expect(notices).toContain(
        t('automation.remotes.refusedNotGranted', {
          from: 'Rand',
          raw: remote,
          unresolvedClause: ''
        })
      );
    });

    // Rayzor's `/brak @attack-last on` to Brakkle, allowed `@do` only (2026-11-02 03:33).
    it('tells somebody granted something else that it is not allowed', () => {
      const refusing = remotes(true);
      const onlyDo = {
        allow: ['do' as const],
        deny: [],
        allowAll: false,
        autoInvite: false,
        ...NO_PEER_GRANT
      };
      refusing.configure({
        ...at(true),
        remotes: { ...config.remotes, players: { rand: onlyDo } }
      });
      refusing.onBlock(said('conversation-telepath', 'Rand', `@${remote} on`), who());
      drain();
      expect(switched).toEqual([]);
      expect(sent).toEqual(['/Rand {command invalid or not allowed}']);
    });

    it('refuses out loud with automation off only what is heard then, and says it here', () => {
      const refusing = remotes(true);
      const onlyDo = {
        allow: ['do' as const],
        deny: [],
        allowAll: false,
        autoInvite: false,
        ...NO_PEER_GRANT
      };
      refusing.configure({
        ...at(true),
        enabled: false,
        remotes: { ...config.remotes, players: { rand: onlyDo } }
      });
      refusing.onBlock(said('conversation-telepath', 'Rand', `@${remote} on`), who());
      drain();
      expect(sent).toEqual(heardOff ? ['/Rand {command invalid or not allowed}'] : []);
      expect(notices).toContain(
        t('automation.remotes.refusedNotGranted', {
          from: 'Rand',
          raw: remote,
          unresolvedClause: ''
        })
      );
    });

    it(`is ${heardOff ? 'heard' : 'held'} with automation off`, () => {
      const off = remotes(true);
      off.configure({ ...at(true), enabled: false });
      off.onBlock(said('conversation-telepath', 'Rand', `@${remote} on`), who());
      drain();
      expect(sent).toEqual(heardOff ? ['/Rand {ok}'] : []);
      if (!heardOff)
        expect(notices).toContain(
          t('automation.remotes.refusedSwitchedOff', { from: 'Rand', raw: remote })
        );
    });
  });

  /* Each switch remote is one row, and each row is a remote `REMOTES` says is acted. */
  it('has a test row for every switch remote', () => {
    expect(Object.keys(SWITCH_REMOTES).sort()).toEqual([
      'attack-last',
      'auto-all',
      'auto-combat',
      'auto-sneak'
    ]);
  });

  it('joins the sender’s party on @join', () => {
    peers.onBlock(said('conversation-telepath', 'Buster', '@join'), who());
    drain();
    expect(sent).toEqual(['join Buster']);
  });

  /* `uninvite`, not `disband`: disband ends the whole party. */
  it('drops the sender on @forget', () => {
    peers.onBlock(said('conversation-telepath', 'Hugeguy', '@forget'), who());
    drain();
    expect(sent).toEqual(['uninvite Hugeguy']);
  });

  /*
   * The room's own maintained listing is what says what is on the floor. No
   * `get all` is sent: no capture shows this server accepting one, and a
   * command it does not know is said out loud in the room.
   */
  it('takes what the room listing names on @get-all', () => {
    peers.onBlock(
      said('conversation-local', 'Rend', '@get-all'),
      who({
        room: { ...EMPTY_CHARACTER.room, items: [wireItem('torch'), wireItem('padded helm')] }
      })
    );
    drain();
    expect(sent).toEqual(['get torch', 'get padded helm']);
  });

  it('takes every copy of a counted row on @get-all', () => {
    peers.onBlock(
      said('conversation-local', 'Rend', '@get-all'),
      who({
        room: { ...EMPTY_CHARACTER.room, items: [wireItem('torch', { count: 3 })] }
      })
    );
    drain();
    expect(sent).toEqual(['get torch', 'get torch', 'get torch']);
  });

  // The case above takes both at the shipped count: the positive control.
  it('takes no more than the remotes block allows on @get-all, and says so', () => {
    peers.configure({ ...config, remotes: { ...config.remotes, maxGets: 1 } });
    peers.onBlock(
      said('conversation-local', 'Rend', '@get-all'),
      who({
        room: { ...EMPTY_CHARACTER.room, items: [wireItem('torch'), wireItem('padded helm')] }
      })
    );
    drain();
    expect(sent).toEqual(['get torch']);
    expect(notices).toContain(
      t('automation.remotes.getAllCapped', { from: 'Rend', max: 1, total: 2 })
    );
  });

  it('says so rather than sending anything when the floor is empty', () => {
    peers.onBlock(said('conversation-local', 'Rend', '@get-all'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.getAllEmpty', { from: 'Rend' }));
  });

  /* Ray, 2026-12-22: `{ok}` so the leader sees each member ran it; MegaMUD answers nothing. */
  it('runs what the leader tells the party to run, and answers {ok} behind it', () => {
    peers.onBlock(said('conversation-local', 'Swampfox', '@party go rift'), who());
    drain();
    expect(sent).toEqual(['go rift', '>Swampfox {ok}']);
  });

  it('answers no {ok} for a @party command the queue dropped', () => {
    // Held behind a half-typed line, then dropped by a clear.
    queue.noteTyping(true);
    peers.onBlock(said('conversation-local', 'Swampfox', '@party go rift'), who());
    drain();
    expect(sent).toEqual([]);
    queue.clear();
    queue.noteTyping(false);
    peers.onBlock(said('conversation-local', 'Swampfox', '@party n'), who());
    drain();
    expect(sent).toEqual(['n', '>Swampfox {ok}']);
  });

  /* Ray, 2026-12-14: `/myrd @do enter portal^Mspit^Ma lich^M`, MegaMUD's Enter between commands. */
  it('runs each command an @do or @party cuts at ^M, and answers each once', () => {
    peers.onBlock(
      said('conversation-telepath', 'Sesub', '@do enter portal^Mspit^Ma lich^M'),
      who()
    );
    drain();
    expect(sent).toEqual(['enter portal', 'spit', 'a lich', '/Sesub {ok}']);
    sent.length = 0;
    peers.onBlock(said('conversation-local', 'Swampfox', '@party go rift^Mn'), who());
    drain();
    expect(sent).toEqual(['go rift', 'n', '>Swampfox {ok}']);
  });

  it('says an @do or @party of nothing but ^M, and sends nothing', () => {
    peers.onBlock(said('conversation-telepath', 'Sesub', '@do ^M ^M'), who());
    peers.onBlock(said('conversation-local', 'Swampfox', '@party ^M'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.emptyDo', { from: 'Sesub' }));
    expect(notices).toContain(t('automation.remotes.emptyParty', { from: 'Swampfox' }));
  });

  it('keeps the ^M in an @do that telepaths an @do on, for the other client to cut', () => {
    peers.onBlock(said('conversation-telepath', 'Sesub', '@do /Brakkle @do n^Ms'), who());
    drain();
    expect(sent).toEqual(['/Brakkle @do n^Ms', '/Sesub {ok}']);
  });

  /*
   * The user, 2026-11-25: a grant is passed on. Rayzor's `/brakk @do .@ok`
   * has Brakkle say `@ok` in the room, and `@do /rayz @ok` telepaths it.
   */
  describe('a remote that passes a remote on', () => {
    it.each([
      ['.@ok', '.@ok'],
      ['/Brakkle @do n', '/Brakkle @do n'],
      ['bg @party n', 'bg @party n']
    ])('runs %s through @do and answers it', (inner, sentLine) => {
      peers.onBlock(said('conversation-telepath', 'Sesub', `@do ${inner}`), who());
      drain();
      expect(sent).toEqual([sentLine, '/Sesub {ok}']);
    });

    it('runs one through @party and answers it', () => {
      peers.onBlock(said('conversation-telepath', 'Sesub', '@party .@ok'), who());
      drain();
      expect(sent).toEqual(['.@ok', '/Sesub {ok}']);
    });
  });

  /*
   * The one command not from MegaMUD's manual: mudengine's own peer
   * extension. The event is the whole of it — what to do about an expired
   * blessing is `Blessings`' decision — and nothing is answered, because the
   * recast the sender sees land on them is the acknowledgement.
   */
  it('reports @bless-expired to the blessing tracker and answers nothing', () => {
    const expired: string[] = [];
    const listening = new Remotes(config, queue, {
      blessExpired: (from, spell) => expired.push(`${from}:${spell}`)
    });
    listening.onBlock(said('conversation-telepath', 'Soul', '@bless-expired bless'), who());
    drain();
    expect(expired).toEqual(['Soul:bless']);
    expect(sent).toEqual([]);
  });

  it('ignores a bare @bless-expired with no spell named', () => {
    const expired: string[] = [];
    const listening = new Remotes(config, queue, {
      blessExpired: (from, spell) => expired.push(`${from}:${spell}`)
    });
    listening.onBlock(said('conversation-telepath', 'Soul', '@bless-expired'), who());
    drain();
    expect(expired).toEqual([]);
  });
});

/*
 * Todo 07: an invitation is the ask, so `join` goes out without the `@join`
 * the leader would telepath next (captures/112: `Swampfox has invited you to
 * follow him.`, `Swampfox telepaths: @join`, `join Swampfox`).
 */
describe('joining when invited', () => {
  const invited = (leader: string): Block =>
    ({
      type: 'party-invited',
      domain: 'party',
      raw: '',
      plain: '',
      text: '',
      groups: { leader },
      confidence: 1,
      at: 0,
      seq: 1
    }) as unknown as Block;

  const joining = (over: Partial<AutomationConfig['remotes']> = {}): Remotes =>
    new Remotes({ ...config, remotes: { ...config.remotes, autoJoin: true, ...over } }, queue, {
      notice: (m) => notices.push(m)
    });

  it('joins a leader allowed @join as soon as they invite', () => {
    joining().onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual(['join Swampfox']);
  });

  // Ray, 2026-12-09: a member with automation off stays in the party.
  it('joins with automation off', () => {
    const remotes = joining();
    remotes.configure({
      ...config,
      enabled: false,
      remotes: { ...config.remotes, autoJoin: true }
    });
    remotes.onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual(['join Swampfox']);
  });

  it('sends one join for the invitation and the @join behind it', () => {
    const remotes = joining();
    remotes.onBlock(invited('Swampfox'), who());
    remotes.onBlock(said('conversation-telepath', 'Swampfox', '@join'), who());
    drain();
    expect(sent).toEqual(['join Swampfox']);
  });

  it('waits for @join while the switch is off', () => {
    peers.onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('does not join a leader without @join, and says so', () => {
    joining({ players: {} }).onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.remotes.autoJoinNotGranted', { from: 'Swampfox', unresolvedClause: '' })
    ]);
  });

  it('says the gang is unresolved rather than that the leader is not granted', () => {
    joining({ players: {}, gang: ['join'] }).onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.remotes.autoJoinNotGranted', {
        from: 'Swampfox',
        unresolvedClause: t('automation.remotes.unresolvedGang')
      })
    ]);
  });

  it('says a leader denied @join by name is denied', () => {
    const players = {
      swampfox: {
        allow: [],
        deny: ['join' as const],
        allowAll: false,
        autoInvite: false,
        ...NO_PEER_GRANT
      }
    };
    joining({ players }).onBlock(invited('Swampfox'), who());
    drain();
    expect(notices).toEqual([t('automation.remotes.autoJoinDenied', { from: 'Swampfox' })]);
  });

  it('answers a later @join once the prompt after the join has come', () => {
    const remotes = joining();
    remotes.onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual(['join Swampfox']);
    remotes.onBlock(
      { ...invited('x'), type: 'status-line', groups: {} } as unknown as Block,
      who()
    );
    remotes.onBlock(said('conversation-telepath', 'Swampfox', '@join'), who());
    drain();
    expect(sent).toEqual(['join Swampfox', 'join Swampfox']);
  });

  it('does not wait on a join the queue dropped', () => {
    // Held behind a half-typed line, so the join waits in the queue, then dropped with it.
    queue.noteTyping(true);
    const remotes = joining();
    remotes.onBlock(invited('Swampfox'), who());
    drain();
    expect(sent).toEqual([]);
    queue.clear();
    remotes.onBlock(said('conversation-telepath', 'Swampfox', '@join'), who());
    drain();
    expect(sent).toEqual(['join Swampfox']);
  });

  it('does not join while following somebody else, and says so', () => {
    const party = { ...EMPTY_CHARACTER.party, following: 'Buster' };
    joining().onBlock(invited('Swampfox'), who({ party }));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.autoJoinInParty', { from: 'Swampfox' })]);
  });

  // Bob's log, Paradigm, 2026-12-28: `join Yang` refused ten times, Yin's invitation unanswered.
  const ownInvitation = {
    ...EMPTY_CHARACTER.party,
    members: [partyMember('Vaelor'), partyMember('Yin', { invited: true })]
  };

  it('disbands a party nobody has joined, then joins, for a @join and for an invitation', () => {
    const state = who({ name: 'Vaelor', party: ownInvitation });
    peers.onBlock(said('conversation-telepath', 'Yang', '@join'), state);
    drain();
    expect(sent).toEqual(['disband party', 'join Yang']);
    expect(notices).toEqual([
      t('automation.remotes.joinDisbands', { from: 'Yang', members: 'Yin' })
    ]);
    sent.length = 0;
    joining().onBlock(invited('Swampfox'), state);
    drain();
    expect(sent).toEqual(['disband party', 'join Swampfox']);
  });

  it('keeps the party when the invitation is answered before the disband goes', () => {
    queue.noteTyping(true);
    peers.onBlock(
      said('conversation-telepath', 'Yang', '@join'),
      who({ name: 'Vaelor', party: ownInvitation })
    );
    const party = {
      ...EMPTY_CHARACTER.party,
      members: [partyMember('Vaelor'), partyMember('Yin')]
    };
    peers.onBlock(
      { ...invited('x'), type: 'party-joined', groups: {} } as unknown as Block,
      who({ name: 'Vaelor', party })
    );
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.joinLeading', { from: 'Yang' })]);
  });

  it('answers @join with whom it follows, as MegaMUD does, and stays', () => {
    const party = {
      ...EMPTY_CHARACTER.party,
      following: 'Yin',
      members: [partyMember('Yin'), partyMember('Soul')]
    };
    peers.onBlock(said('conversation-telepath', 'Yang', '@join'), who({ party }));
    drain();
    expect(sent).toEqual(['party', '/Yang {following Yin}']);
    expect(notices).toEqual([
      t('automation.remotes.joinFollowing', { from: 'Yang', leader: 'Yin' })
    ]);
    // Somebody in the same party may be taking it over.
    sent.length = 0;
    peers.onBlock(said('conversation-telepath', 'Soul', '@join'), who({ party }));
    drain();
    expect(sent).toEqual(['join Soul']);
  });

  it('asks for the listing with automation off, in case the leader it holds is gone', () => {
    // The send gate reads the live switch, as `CommandQueue.test.ts` does.
    const off = { ...config, enabled: false };
    queue.configure(off);
    peers.configure(off);
    const party = { ...EMPTY_CHARACTER.party, following: 'Yin' };
    peers.onBlock(said('conversation-telepath', 'Yang', '@join'), who({ party }));
    drain();
    expect(sent).toEqual(['party', '/Yang {following Yin}']);
  });

  it('answers @join with the party it leads, and keeps it', () => {
    const party = {
      ...EMPTY_CHARACTER.party,
      members: [partyMember('Vaelor'), partyMember('Yin')]
    };
    peers.onBlock(said('conversation-telepath', 'Yang', '@join'), who({ name: 'Vaelor', party }));
    drain();
    expect(sent).toEqual(['party', '/Yang {no: leading a party of 2}']);
  });

  it('reads nothing into this character inviting somebody', () => {
    const own = { ...invited('x'), groups: { player: 'Swampfox' } } as unknown as Block;
    joining().onBlock(own, who());
    drain();
    expect(sent).toEqual([]);
  });
});

describe('the two it refuses', () => {
  /*
   * Refused *to the sender*, not merely dropped: somebody who sent one and
   * heard nothing would reasonably conclude it had worked.
   */
  it('will not relog, and says so', () => {
    // A local say is answered as a directed one, the channel that reaches
    // somebody in the room (captures/058's `@kill Gambit` arrived that way).
    peers.onBlock(said('conversation-local', 'Sirkilla', '@relog'), who());
    drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^>Sirkilla \{no: /);
    expect(notices).toContain(
      t('automation.remotes.refusedUnsupported', {
        from: 'Sirkilla',
        raw: 'relog',
        reason: t('automation.remotes.refusal.relog')
      })
    );
  });

  it('will not panic', () => {
    peers.onBlock(said('conversation-telepath', 'Rend', '@panic!'), who());
    drain();
    expect(sent[0]).toMatch(/^\/Rend \{no: /);
  });
});

/*
 * @kill and @hangup go to a grant like any other remote (the user, 2026-11-28);
 * Allow @relog and @panic! lets those two through to a grant (todo 118).
 */
describe('acting on @kill, @hangup, @relog and @panic!', () => {
  let hangUps: string[];
  let relogs: string[];
  let panics: string[];
  /** Sirkilla granted all four by name; Ardren Allow all; Rend nothing past the answerable ones. */
  const standing = (allowRelogAndPanic: boolean): Remotes => {
    hangUps = [];
    relogs = [];
    panics = [];
    const standingTwo: RemoteName[] = ['relog', 'panic!'];
    const remotes: AutomationConfig['remotes'] = {
      ...config.remotes,
      allowRelogAndPanic,
      players: {
        ...config.remotes.players,
        sirkilla: {
          allow: [...ACTIONABLE_REMOTES, ...standingTwo],
          deny: [],
          allowAll: false,
          autoInvite: false,
          ...NO_PEER_GRANT
        },
        ardren: {
          allow: [],
          deny: [],
          allowAll: true,
          autoInvite: false,
          ...NO_PEER_GRANT
        }
      }
    };
    return new Remotes({ ...config, remotes }, queue, {
      notice: (m) => notices.push(m),
      hangUp: (why) => {
        hangUps.push(why);
        return true;
      },
      relog: (why) => {
        relogs.push(why);
        return true;
      },
      panic: (why) => {
        panics.push(why);
        return true;
      }
    });
  };

  const occupant = (name: string, kind: 'player' | 'mob'): RoomOccupant => ({
    name,
    kind,
    disposition: null,
    uncertain: false,
    costly: 'never',
    charmed: false,
    petrified: false,
    hidden: false,
    free: false
  });
  const room = (...occupants: RoomOccupant[]): CharacterState =>
    who({ room: { ...EMPTY_CHARACTER.room, occupants } });

  it('attacks the named player for a sender granted @kill, with the switch off', () => {
    const here = room(occupant('Gambit', 'player'), occupant('goblin', 'mob'));
    standing(false).onBlock(said('conversation-telepath', 'Sirkilla', '@kill gam'), here);
    drain();
    expect(sent).toEqual(['a Gambit']);
  });

  it('attacks and hangs up for a sender granted Allow all', () => {
    const here = room(occupant('Gambit', 'player'));
    const peers = standing(false);
    peers.onBlock(said('conversation-local', 'Ardren', '@kill Gambit'), here);
    peers.onBlock(said('conversation-local', 'Ardren', '@hangup'), here);
    drain();
    expect(sent).toEqual(['a Gambit']);
    expect(hangUps).toEqual([t('automation.remotes.whyRemote', { from: 'Ardren', raw: 'hangup' })]);
  });

  it('attacks nobody the room does not name as exactly one player, and says who matched', () => {
    const here = room(
      occupant('Gambit', 'player'),
      occupant('Gamble', 'player'),
      occupant('gambling orc', 'mob')
    );
    const peers = standing(true);
    peers.onBlock(said('conversation-telepath', 'Sirkilla', '@kill gam'), here);
    peers.onBlock(said('conversation-telepath', 'Sirkilla', '@kill Rend'), here);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.killAmbiguous', {
        from: 'Sirkilla',
        player: 'gam',
        candidates: 'Gambit, Gamble'
      })
    );
    expect(notices).toContain(
      t('automation.remotes.killNotHere', { from: 'Sirkilla', player: 'Rend' })
    );
  });

  it('still refuses a sender granted @relog while the switch is off, and names the setting', () => {
    standing(false).onBlock(said('conversation-telepath', 'Sirkilla', '@relog'), who());
    drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\/Sirkilla \{no: /);
    expect(relogs).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedUnsupported', {
        from: 'Sirkilla',
        raw: 'relog',
        reason: t('automation.remotes.refusal.relog')
      })
    );
  });

  it('refuses a sender not granted it, with the switch on', () => {
    standing(true).onBlock(said('conversation-telepath', 'Rend', '@panic!'), who());
    drain();
    expect(sent).toEqual(['/Rend {command invalid or not allowed}']);
    expect(hangUps).toEqual([]);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'panic!',
        unresolvedClause: ''
      })
    );
  });

  it('hangs up for @hangup, panics for @panic!, and relogs for @relog', () => {
    const peers = standing(true);
    for (const raw of ['@hangup', '@panic!', '@relog']) {
      peers.onBlock(said('conversation-telepath', 'Sirkilla', raw), who());
    }
    expect(hangUps).toEqual([
      t('automation.remotes.whyRemote', { from: 'Sirkilla', raw: 'hangup' })
    ]);
    expect(panics).toEqual([
      t('automation.remotes.whyRemote', { from: 'Sirkilla', raw: 'panic!' })
    ]);
    expect(relogs).toEqual([t('automation.remotes.whyRemote', { from: 'Sirkilla', raw: 'relog' })]);
  });
});

/* Todo 118: a changed @stats sheet goes out under the gate its first answer did. */
describe('sending a changed @stats sheet on', () => {
  const member = partyMember('Rand', { health: 1 });
  const atLevel = (level: number): CharacterState =>
    who({
      progress: {
        ...EMPTY_CHARACTER.progress,
        strength: 60,
        intellect: 45,
        willpower: 50,
        agility: 55,
        health: 45,
        charm: 40,
        level
      },
      party: { ...EMPTY_CHARACTER.party, following: null, members: [member] }
    });

  it('sends the new sheet with automation on, and nothing with it off', () => {
    peers.onBlock(said('conversation-telepath', 'Rand', '@stats'), atLevel(10));
    drain();
    sent.length = 0;
    peers.configure({ ...config, enabled: false });
    peers.onCharacter(atLevel(11));
    drain();
    expect(sent).toEqual([]);
    // The positive control: the same change, automation back on.
    peers.configure(config);
    peers.onCharacter(atLevel(11));
    drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^\/Rand \{STR=60/);
  });

  /*
   * Cretin, 2026-12-24: Festus asked 23 s before Cretin's first `st`, was never
   * told Picklocks 0, and sent Cretin at a locked gate. Cretin was following,
   * with automation off when asked and no party list read.
   */
  it('sends the sheet once it is read, when it was asked for before that', () => {
    const read = {
      ...atLevel(10),
      party: { ...EMPTY_CHARACTER.party, following: 'Rand', members: [] }
    };
    const unread = { ...read, progress: EMPTY_CHARACTER.progress };
    peers.configure({ ...config, enabled: false });
    peers.onBlock(said('conversation-telepath', 'Rand', '@stats'), unread);
    peers.configure(config);
    peers.onCharacter(unread);
    drain();
    expect(sent).toEqual([]);
    const sheet = { ...read, progress: { ...read.progress, traps: 0, picklocks: 0 } };
    peers.onCharacter(sheet);
    peers.onCharacter(sheet);
    drain();
    expect(sent).toEqual(['/Rand {STR=60,INT=45,WIL=50,AGI=55,HEA=45,CHA=40,LVL=10,TRA=0,PIC=0}']);
  });
});

describe('the ones with no captured reply', () => {
  /*
   * Reported and not answered. Inventing a format would put this client's guess
   * on another player's screen in a shape their client cannot read.
   */
  it('says it cannot answer, and sends nothing', () => {
    peers.onBlock(said('conversation-telepath', 'Rend', '@seen'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.remotes.unread', { from: 'Rend', raw: 'seen' }));
  });
});

describe('what it will not be driven by', () => {
  it('is off unless the options file turns it on', () => {
    peers.configure({ ...config, remotes: { ...config.remotes, enabled: false } });
    peers.onBlock(
      said('conversation-telepath', 'Rend', '@health'),
      who({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 10, hpMax: 10 } })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* The master switch holds the answer; the remote is still read, recorded and refused out loud. */
  it('is off with automation off, whatever its own switch says, and says so', () => {
    peers.configure({ ...config, enabled: false });
    peers.onBlock(said('conversation-telepath', 'Rend', '@get-all'), who());
    drain();
    expect(sent).toEqual([]);
    expect(commanded).toEqual(['Rend:get-all']);
    expect(notices).toContain(
      t('automation.remotes.refusedSwitchedOff', { from: 'Rend', raw: 'get-all' })
    );
  });

  /*
   * A member with automation off stays in the party and answers its leader
   * (Ray, 2026-12-09: Rayzor sent Brakkle `@join` for two minutes while
   * Brakkle's automation was off). The case above is the control.
   */
  it('joins and answers a question with automation off', () => {
    peers.configure({ ...config, enabled: false });
    peers.onBlock(said('conversation-telepath', 'Rend', '@join'), who());
    peers.onBlock(said('conversation-telepath', 'Rend', '@version'), who());
    drain();
    expect(sent[0]).toBe('join Rend');
    expect(sent[1]).toMatch(/^\/Rend \{/);
    expect(notices).not.toContain(
      t('automation.remotes.refusedSwitchedOff', { from: 'Rend', raw: 'join' })
    );
  });

  /* This character's own words come back on the local channel. */
  it('does not answer itself', () => {
    peers.onBlock(said('conversation-local', 'Vaelor', '@join'), who());
    drain();
    expect(sent).toEqual([]);
  });

  /* A yell names a direction and no player, so there is nobody to answer. */
  it('ignores a channel that names nobody', () => {
    peers.onBlock(
      { ...said('conversation-yell', 'x', '@health'), groups: { message: '@health' } } as Block,
      who()
    );
    drain();
    expect(sent).toEqual([]);
  });
});

describe('asking, which is the other half of the same vocabulary', () => {
  it('asks somebody joining the party for its numbers and which client it runs', () => {
    peers.onBlock(joins('player', 'Soul'), who());
    drain();
    // The second question decides the wording of every question after this one.
    expect(sent).toEqual(['/Soul @health', '/Soul @version']);
  });

  /*
   * The leader disbanding sent both to the member who had just left
   * (festus, 2026-09-25). A second join asks `@health` again, and `@version`
   * only while nothing has answered or lapsed.
   */
  it('asks which client somebody runs once, however often they join', () => {
    peers.onBlock(joins('player', 'Soul'), who());
    drain();
    peers.onBlock(joins('leader', 'Soul'), who());
    drain();
    expect(sent).toEqual(['/Soul @health', '/Soul @version', '/Soul @health']);
  });

  /*
   * `@wait` and `@ok` are the pacing pair, sent on the **crossing** rather than
   * on every status line — a character resting for a minute is one message.
   */
  it('tells the leader it is under its floor, once, and that it is up again', () => {
    const low = (hp: number): CharacterState =>
      who({
        party: { engaged: {}, threatened: {}, following: 'Soul', members: [] },
        vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100 }
      });
    const floor = DEFAULT_CONFIG.automation.health.restBelow * 100;
    peers.onCharacter(low(floor - 1));
    peers.onCharacter(low(floor - 1));
    peers.onCharacter(low(100));
    drain();
    expect(sent).toEqual(["/Soul @wait (HP's too low)", '/Soul @ok']);
  });

  /* A leader telling itself to wait would be talking to nobody. */
  it('says nothing when this character is not following anybody', () => {
    peers.onCharacter(who({ vitals: { ...EMPTY_CHARACTER.vitals, resting: true } }));
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * `@heal`, both halves. Received, it is the member's word handed to the
 * healer and nothing said back — captures/081 answers `Death telepaths: @heal`
 * with `mend death` and no reply. Sent, it is MegaMUD's *Ask For Healing*: the
 * room say most of the corpus shows (`Kindred says "@heal"`, captures/167).
 */
describe('@heal', () => {
  const row = (name: string, invited = false) => partyMember(name, { health: 1, invited });
  // Known to be seen, so the ask is the room say; `hidden` below covers the rest.
  const inParty = (hp: number | null, ...others: string[]): CharacterState =>
    who({
      stealth: 'seen',
      vitals: { ...EMPTY_CHARACTER.vitals, hp, hpMax: 100 },
      party: {
        ...EMPTY_CHARACTER.party,
        members: [row('Vaelor'), ...others.map((name) => row(name))]
      }
    });
  const asking = (below: number, over: Partial<AutomationConfig> = {}): AutomationConfig => ({
    ...config,
    party: { ...config.party, askForHealBelow: below },
    ...over
  });

  it('hands a request to the healer, said in the room or telepathed, and answers nothing', () => {
    const wanted: string[] = [];
    const healer = new Remotes(config, queue, { healRequested: (from) => wanted.push(from) });
    healer.onBlock(said('conversation-local', 'Soul', '@heal'), inParty(100, 'Soul'));
    healer.onBlock(said('conversation-telepath', 'Yang', '@heal'), inParty(100, 'Yang'));
    drain();
    expect(wanted).toEqual(['Soul', 'Yang']);
    // No answer to either; the one `par` is for their unlisted bars (todo 142, `ParOnWord`).
    expect(sent).toEqual([config.onPartyChange || 'par']);
  });

  it('is granted to a party member by the shipped list', () => {
    const wanted: string[] = [];
    const shipped: AutomationConfig = {
      ...config,
      remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
    };
    const healer = new Remotes(shipped, queue, {
      healRequested: (from) => wanted.push(from),
      notice: (m) => notices.push(m)
    });
    healer.onBlock(said('conversation-local', 'Soul', '@heal'), inParty(100, 'Soul'));
    // And not to somebody who is not in the party.
    healer.onBlock(said('conversation-local', 'Rend', '@heal'), inParty(100, 'Soul'));
    expect(wanted).toEqual(['Soul']);
    expect(notices).toContain(
      t('automation.remotes.refusedNotGranted', {
        from: 'Rend',
        raw: 'heal',
        unresolvedClause: t('automation.remotes.notInParty')
      })
    );
  });

  it('asks the room once on the crossing, not on every status line', () => {
    peers.configure(asking(0.5));
    peers.onCharacter(inParty(80, 'Soul'));
    peers.onCharacter(inParty(40, 'Soul'));
    peers.onCharacter(inParty(38, 'Soul'));
    drain();
    peers.onCharacter(inParty(35, 'Soul'));
    drain();
    expect(sent).toEqual(['.@heal']);
  });

  it('asks again after the interval while still under the line', () => {
    peers.configure(asking(0.5));
    peers.onCharacter(inParty(40, 'Soul'));
    drain();
    vi.advanceTimersByTime(15_000);
    peers.onCharacter(inParty(40, 'Soul'));
    drain();
    expect(sent).toEqual(['.@heal', '.@heal']);
  });

  it('asks no oftener than the interval, however the bar bobs round the line', () => {
    peers.configure(asking(0.5));
    peers.onCharacter(inParty(48, 'Soul'));
    drain();
    peers.onCharacter(inParty(52, 'Soul'));
    peers.onCharacter(inParty(48, 'Soul'));
    drain();
    expect(sent).toEqual(['.@heal']);
    vi.advanceTimersByTime(15_000);
    peers.onCharacter(inParty(48, 'Soul'));
    drain();
    expect(sent).toEqual(['.@heal', '.@heal']);
  });

  /*
   * A say is `CommType.Talk`, which calls `BreakStealth()` on GreaterMUD
   * (`CommManager.cs:243`, the server's source); a telepath does not. So only a
   * character known to be seen says it; one sneaking, or nobody has placed
   * either way, telepaths each member instead.
   */
  it('telepaths each member instead of saying it unless known to be seen', () => {
    peers.configure(asking(0.5));
    for (const stealth of ['sneaking', 'unknown'] as const) {
      sent.length = 0;
      peers.reset();
      peers.onCharacter({ ...inParty(40, 'Soul', 'Yang'), stealth });
      drain();
      expect(sent).toEqual(['/Soul @heal', '/Yang @heal']);
    }
  });

  /*
   * A heal ask is another question to the member, so their refusal is not read
   * as the answer to a remote the player typed to them (2026-11-02). The `{ok}`
   * after it is, which is the positive control.
   */
  it('reads no refusal of a heal ask as the answer to a typed remote', () => {
    peers.configure(asking(0.5));
    for (const stealth of ['seen', 'sneaking'] as const) {
      notices.length = 0;
      peers.reset();
      peers.noteTyped('/soul @auto-combat on');
      peers.onCharacter({ ...inParty(40, 'Soul'), stealth });
      drain();
      const refused = said('conversation-telepath', 'Soul', '{command invalid or not allowed}');
      peers.onBlock(refused, inParty(40, 'Soul'));
      expect(notices).not.toContain(
        t('automation.remotes.heardRefused', { who: 'Soul', raw: 'auto-combat on' })
      );
      peers.onBlock(said('conversation-telepath', 'Soul', '{ok}'), inParty(40, 'Soul'));
      expect(notices).toContain(
        t('automation.remotes.heardOk', { who: 'Soul', raw: 'auto-combat' })
      );
    }
  });

  it('drops a say queued while seen once the character is hiding', () => {
    peers.configure(asking(0.5));
    queue.noteTyping(true);
    peers.onCharacter(inParty(40, 'Soul'));
    peers.onCharacter({ ...inParty(40, 'Soul'), stealth: 'sneaking' });
    queue.noteTyping(false);
    drain();
    // The telepath went instead; the say never left.
    expect(sent).toEqual(['/Soul @heal']);
  });

  it('does not ask outside a party, at 0, on an unknown bar, or with automation off', () => {
    peers.configure(asking(0.5));
    peers.onCharacter(inParty(10));
    peers.onCharacter(who({ party: inParty(10, 'Soul').party }));
    peers.onCharacter(
      who({
        vitals: { ...EMPTY_CHARACTER.vitals, hp: 10, hpMax: 100 },
        party: { ...EMPTY_CHARACTER.party, members: [row('Rend', true)] }
      })
    );
    peers.configure(asking(0));
    peers.onCharacter(inParty(10, 'Soul'));
    peers.configure(asking(0.5, { enabled: false }));
    peers.onCharacter(inParty(10, 'Soul'));
    drain();
    // Rend's invitation is followed up with `@join` (todo 01); no heal is asked.
    expect(sent).toEqual(['/Rend @join']);
    // The positive control: the same bar, in a party, with it on.
    peers.configure(asking(0.5));
    peers.onCharacter(inParty(10, 'Soul'));
    drain();
    expect(sent).toEqual(['/Rend @join', '.@heal']);
  });

  it('asks on its own setting, with answering other players switched off', () => {
    peers.configure(asking(0.5, { remotes: { ...config.remotes, enabled: false } }));
    peers.onCharacter(inParty(40, 'Soul'));
    drain();
    expect(sent).toEqual(['.@heal']);
  });

  it('drops an ask the bar recovered from before it could go out', () => {
    peers.configure(asking(0.5));
    queue.noteTyping(true);
    peers.onCharacter(inParty(40, 'Soul'));
    peers.onCharacter(inParty(70, 'Soul'));
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
    // Nothing went out, so nothing was counted: the next crossing asks at once.
    queue.noteTyping(true);
    peers.onCharacter(inParty(40, 'Soul'));
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual(['.@heal']);
  });
});

describe('@reset', () => {
  const baseline = (base: CombatTally | null = null) => {
    const port = { base, resets: 0, rebase: () => void port.resets++ };
    return port;
  };

  it('starts the combat statistics again, says so, and answers nothing', () => {
    const stats = baseline();
    const remotes = new Remotes(config, queue, { stats, notice: (m) => notices.push(m) });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@reset'), who());
    drain();
    expect(stats.resets).toBe(1);
    expect(notices).toContain(t('automation.remotes.statsReset', { from: 'Soul' }));
    expect(sent).toEqual([]);
  });

  it('is not granted by the shipped lists', () => {
    const stats = baseline();
    const shipped: AutomationConfig = {
      ...config,
      remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
    };
    new Remotes(shipped, queue, { stats }).onBlock(
      said('conversation-telepath', 'Soul', '@reset'),
      who()
    );
    expect(stats.resets).toBe(0);
  });

  /* Todo 03: @exp is the Combat Stats card's figures, so a reset starts it again. */
  it('answers @exp and @level from the card, since the last reset', () => {
    const HOUR = 3_600_000;
    const now = Date.now();
    const since = now - 2 * HOUR;
    const tally: CombatTally = {
      ...NO_TALLY,
      since,
      at: now,
      experience: 3_000,
      onlineMs: 2 * HOUR,
      onlineSince: null
    };
    const progress = { ...EMPTY_CHARACTER.progress, level: 1, expNeeded: 4_500 };
    const state = who({ tally, progress });
    // Drained each time: two replies to one asker in the queue are one reply.
    const ask = (stats: ReturnType<typeof baseline>, raw: string) => {
      new Remotes(config, queue, { stats }).onBlock(
        said('conversation-telepath', 'Rand', raw),
        state
      );
      drain();
    };

    ask(baseline(), '@exp');
    // Reset an hour in, at 1,000: 2,000 made in the hour since.
    const reset = { ...tally, at: now - HOUR, experience: 1_000, onlineMs: HOUR };
    ask(baseline(reset), '@exp');
    ask(baseline(reset), '@level');
    // A baseline from another series is not subtracted.
    ask(baseline({ ...reset, since: since - 1 }), '@exp');
    expect(sent).toEqual([
      '/Rand {Made: 3,000  Needed: 4,500  Rate: 1.5 k/hr  Will level in: 3h 0m}',
      '/Rand {Made: 2,000  Needed: 4,500  Rate: 2.0 k/hr  Will level in: 2h 15m}',
      '/Rand {Level: 1  Needed: 4,500  Will level in: 2h 15m}',
      '/Rand {Made: 3,000  Needed: 4,500  Rate: 1.5 k/hr  Will level in: 3h 0m}'
    ]);
  });
});

/* Todo 15: the player's own Stop and Play on the sender's word. */
describe('@stop and @rego', () => {
  const driven = (answers: boolean) => {
    const asked: string[] = [];
    const remotes = new Remotes(config, queue, {
      stopMoving: (from) => (asked.push(`stop:${from}`), answers),
      resumeMoving: (from) => (asked.push(`rego:${from}`), answers)
    });
    return { asked, remotes };
  };

  it('answers {ok} on the channel it came in on when something was stopped or resumed', () => {
    const { asked, remotes } = driven(true);
    remotes.onBlock(said('conversation-telepath', 'Soul', '@stop'), who());
    drain();
    remotes.onBlock(said('conversation-telepath', 'Soul', '@rego'), who());
    drain();
    expect(asked).toEqual(['stop:Soul', 'rego:Soul']);
    expect(sent).toEqual(['/Soul {ok}', '/Soul {ok}']);
  });

  it('sends nothing back when there was nothing to stop or resume', () => {
    const { asked, remotes } = driven(false);
    remotes.onBlock(said('conversation-telepath', 'Soul', '@stop'), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@rego'), who());
    drain();
    expect(asked).toEqual(['stop:Soul', 'rego:Soul']);
    expect(sent).toEqual([]);
  });

  it('is not granted by the shipped lists', () => {
    const shipped: AutomationConfig = {
      ...config,
      remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
    };
    const asked: string[] = [];
    const remotes = new Remotes(shipped, queue, {
      stopMoving: (from) => (asked.push(from), true),
      resumeMoving: (from) => (asked.push(from), true)
    });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@stop'), who());
    remotes.onBlock(said('conversation-telepath', 'Soul', '@rego'), who());
    drain();
    expect(asked).toEqual([]);
  });

  it('answers @status with what a @stop stopped and who sent it', () => {
    const remotes = new Remotes(config, queue, {
      progress: () => ({
        walk: IDLE_WALK,
        loop: { ...NO_LOOP, status: 'stopped', name: 'Overgrown Trail' },
        stopped: { by: 'Brackle', name: 'Overgrown Trail' }
      })
    });
    remotes.onBlock(said('conversation-telepath', 'Rand', '@status'), who({ stealth: 'seen' }));
    drain();
    expect(sent).toEqual(['/Rand {IDLE: Overgrown Trail stopped by Brackle}']);
  });
});

/* Todo 16: one of this character's loops, on the sender's word; todo 32: every answer goes back. */
describe('@loop', () => {
  const driven = (answers: MoveAnswer, on: AutomationConfig = config) => {
    const asked: string[] = [];
    const notices: string[] = [];
    const remotes = new Remotes(on, queue, {
      notice: (message) => notices.push(message),
      startLoop: (from, request) => (asked.push(`${from}:${request}`), answers)
    });
    return { asked, notices, remotes };
  };

  it('hands the name over whole, and answers {ok} when a loop started', () => {
    const { asked, remotes } = driven({ kind: 'ok' });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@loop Overgrown Trail'), who());
    drain();
    expect(asked).toEqual(['Soul:Overgrown Trail']);
    expect(sent).toEqual(['/Soul {ok}']);
  });

  it('answers {failed} when a loop matched and could not start', () => {
    const { remotes } = driven({ kind: 'failed' });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@loop 17/16'), who());
    drain();
    expect(sent).toEqual(['/Soul {failed}']);
  });

  it('answers {unknown - "<name>"} when nothing matched', () => {
    const { remotes } = driven({ kind: 'unknown', request: 'Rats', candidates: [] });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@loop Rats'), who());
    drain();
    expect(sent).toEqual(['/Soul {unknown - "Rats"}']);
  });

  it('answers a bare @loop {unknown - ""}, and says so', () => {
    const { asked, notices, remotes } = driven({ kind: 'ok' });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@loop'), who());
    drain();
    expect(asked).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.loopUnnamed', { from: 'Soul' })]);
    expect(sent).toEqual(['/Soul {unknown - ""}']);
  });

  it('lists what fits in one telepath, the whole line counted', () => {
    const candidates = Array.from({ length: 40 }, (_, at) => `Black House: Caveworm Area ${at}`);
    const { remotes } = driven({ kind: 'unknown', request: 'cave', candidates });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@loop cave'), who());
    drain();
    const line = sent[0]!;
    expect(line.length).toBeLessThanOrEqual(255);
    expect(line).toMatch(
      /^\/Soul \{unknown - "cave": Black House: Caveworm Area 0; .* \+\d+ more\}$/
    );
    const reply = parseRemoteReply(line.slice('/Soul '.length));
    expect(reply).toMatchObject({ kind: 'unknown', request: 'cave' });
    if (reply?.kind !== 'unknown') return;
    expect(reply.candidates.length + reply.more).toBe(40);
  });

  it('is not granted by the shipped lists', () => {
    const shipped: AutomationConfig = {
      ...config,
      remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
    };
    const { asked, remotes } = driven({ kind: 'ok' }, shipped);
    remotes.onBlock(said('conversation-telepath', 'Soul', '@loop Rats'), who());
    drain();
    expect(asked).toEqual([]);
  });
});

/* Todo 17: a room named as a loop stop names one, on the sender's word; todo 32: answered. */
describe('@goto', () => {
  const driven = (answers: MoveAnswer, on: AutomationConfig = config) => {
    const asked: string[] = [];
    const notices: string[] = [];
    const remotes = new Remotes(on, queue, {
      notice: (message) => notices.push(message),
      goTo: (from, request) => (asked.push(`${from}:${request}`), answers)
    });
    return { asked, notices, remotes };
  };

  it('hands the room over whole, and answers {ok} when the walk started', () => {
    const { asked, remotes } = driven({ kind: 'ok' });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@goto Town Gates 1/2150'), who());
    drain();
    expect(asked).toEqual(['Soul:Town Gates 1/2150']);
    expect(sent).toEqual(['/Soul {ok}']);
  });

  it('answers the rooms a shared name could be, by map/room', () => {
    const { remotes } = driven({
      kind: 'unknown',
      request: 'Sewer Tunnel',
      candidates: ['1/766', '1/1348']
    });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@goto Sewer Tunnel'), who());
    drain();
    expect(sent).toEqual(['/Soul {unknown - "Sewer Tunnel": 1/766; 1/1348}']);
  });

  it('walks nothing without a room, says so, and answers {unknown - ""}', () => {
    const { asked, notices, remotes } = driven({ kind: 'ok' });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@goto'), who());
    drain();
    expect(asked).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.gotoUnnamed', { from: 'Soul' })]);
    expect(sent).toEqual(['/Soul {unknown - ""}']);
  });

  it('is not granted by the shipped lists', () => {
    const shipped: AutomationConfig = {
      ...config,
      remotes: { ...DEFAULT_CONFIG.automation.remotes, enabled: true }
    };
    const { asked, remotes } = driven({ kind: 'ok' }, shipped);
    remotes.onBlock(said('conversation-telepath', 'Soul', '@goto 17/16'), who());
    drain();
    expect(asked).toEqual([]);
  });
});

/* Todo 32: where the character is going, in MegaMUD's frame; and the answers this one hears. */
describe('@path', () => {
  it('answers what the session reports, and {none} for nothing', () => {
    const report: PathReport = {
      path: 'DCCWLOOP.mp',
      title: 'Sewers: CaveWorm',
      to: null,
      why: null,
      steps: 4,
      end: 'lap end'
    };
    let now: PathReport | null = report;
    const remotes = new Remotes(config, queue, { path: () => now });
    remotes.onBlock(said('conversation-telepath', 'Soul', '@path'), who());
    drain();
    now = null;
    remotes.onBlock(said('conversation-telepath', 'Rand', '@path'), who());
    drain();
    expect(sent).toEqual([
      '/Soul {DCCWLOOP.mp (Sewers: CaveWorm) - 4 steps to lap end}',
      '/Rand {none}'
    ]);
  });

  it('reads the answer to a typed /<name> @path, and to nothing else', () => {
    const notices: string[] = [];
    const remotes = new Remotes(config, queue, { notice: (message) => notices.push(message) });
    const answer = '{DCCWLOOP.mp (Sewers: CaveWorm) - 4 steps to lap end}';
    remotes.onBlock(said('conversation-telepath', 'Soul', answer), who());
    expect(notices).toEqual([]);
    remotes.noteTyped('/soul @path');
    remotes.onBlock(said('conversation-telepath', 'Soul', answer), who());
    expect(notices).toEqual([t('automation.remotes.heardPath', { who: 'Soul', path: answer })]);
  });
});

/*
 * Todo 20261102-2217-02: an `@` word with no entry, answered as MegaMUD 2.1
 * answers `@seen` (captures/215), and a typed `@do` read and said.
 */
describe('an @ word this client has no entry for', () => {
  /** Quirk, a player the client has a record of. */
  const quirkKnown = (): PlayerRegistry => ({
    quirk: {
      ...{ name: 'Quirk', alignment: null, title: null, flags: null, gang: null, level: null },
      ...{ race: null, className: null, gangRank: null, client: null, extendedRemotes: 'unknown' },
      ...{ clientAt: null, equipment: null, equipmentAt: null, lookedAt: null },
      ...{ lastRoom: null, lastRoomName: null },
      ...{ lastRoomAt: null, lastSeen: 0, online: true, vitals: null, vitalsAt: null },
      ...{ inParty: false, commandsSent: 0, lastCommand: null, lastCommandAt: null }
    }
  });
  const refused = (to: string, prefix = '/'): string => `${prefix}${to} ${REFUSED_REPLY}`;
  const unknownSaid = (from: string, raw: string): string =>
    t('automation.remotes.refusedUnknown', { from, raw });
  const toUs = (player: string, message: string): Block =>
    ({
      ...said('conversation-directed', player, message),
      groups: { player, message, target: 'you' }
    }) as Block;

  it('answers it on a telepath, says it, and counts it', () => {
    peers.onBlock(said('conversation-telepath', 'Soul', '@auto-attack on'), who());
    drain();
    expect(sent).toEqual([refused('Soul')]);
    expect(notices).toEqual([unknownSaid('Soul', 'auto-attack')]);
    expect(commanded).toEqual(['Soul:auto-attack']);
  });

  it('answers it on a say to this character, the way MegaMUD answers a say', () => {
    peers.onBlock(toUs('Soul', '@auto-attack'), who());
    drain();
    expect(sent).toEqual([refused('Soul', '>')]);
  });

  // Each case below ends with the same sender's telepath, answered once: its positive control.
  const control = (): void => {
    peers.onBlock(said('conversation-telepath', 'Soul', '@auto-attack on'), who());
    drain();
    expect(sent).toEqual([refused('Soul')]);
  };

  it('answers nobody it does not talk to, and says nothing', () => {
    peers.onBlock(said('conversation-telepath', 'Deacon', '@auto-attack on'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
    expect(commanded).toEqual([]);
    control();
  });

  // Rayzor's session log, 2026-10-29 01:34: `Deacon gossips: @quirk you hung`.
  it.each([
    'conversation-gossip',
    'conversation-local',
    'conversation-gangpath',
    'conversation-broadcast'
  ])('reads it as talk on %s', (channel) => {
    peers.onBlock(said(channel, 'Soul', '@quirk you hung'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
    control();
  });

  it.each([
    'hi @auto-attack on',
    'mail me at soul@gmail.com',
    '@gmail.com',
    '@ the gates',
    '@health{L7} @auto-attack'
  ])('reads %s on a telepath as talk', (message) => {
    peers.onBlock(said('conversation-telepath', 'Soul', message), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
    control();
  });

  it('reads a word that names a player it knows, or itself, as talk', () => {
    setRegistry(quirkKnown());
    peers.onBlock(said('conversation-telepath', 'Soul', '@quirk you hung'), who());
    peers.onBlock(said('conversation-telepath', 'Soul', '@vaelor hi'), who());
    drain();
    expect(sent).toEqual([]);
    control();
  });

  // The positive control is the typed `@auto-attack on` beside it, which lapses.
  it('keeps no typed word that names a player it knows', () => {
    setRegistry(quirkKnown());
    peers.noteTyped('/brak @quirk you hung');
    peers.noteTyped('/soul @auto-attack on');
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.remotes.replyMs);
    peers.onCharacter(who());
    expect(notices).toEqual([
      t('automation.remotes.heardNothing', { who: 'soul', raw: 'auto-attack on' })
    ]);
  });

  it('sends nothing with automation off, and still says it', () => {
    peers.configure({ ...config, enabled: false });
    peers.onBlock(said('conversation-telepath', 'Soul', '@auto-attack on'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([unknownSaid('Soul', 'auto-attack')]);
    peers.configure(config);
    control();
  });

  it('reads nothing with remotes off', () => {
    peers.configure({ ...config, remotes: { ...config.remotes, enabled: false } });
    peers.onBlock(said('conversation-telepath', 'Soul', '@auto-attack on'), who());
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
    peers.configure(config);
    control();
  });
});

describe('a typed @do, beside a door hand’s', () => {
  const ok = (from: string): Block => said('conversation-telepath', from, '{ok}');
  const heardOk = (name: string): string =>
    t('automation.remotes.heardOk', { who: name, raw: 'do' });
  const lapsed = (name: string): string =>
    t('automation.remotes.heardNothing', { who: name, raw: 'do bas s' });

  it('says the {ok} to a typed @do', () => {
    peers.noteTyped('/ran @do bas s');
    peers.onBlock(ok('Rand'), who());
    expect(notices).toEqual([heardOk('Rand')]);
  });

  it('says a typed @do nobody answered, once', () => {
    peers.noteTyped('/ran @do bas s');
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.remotes.replyMs - 1);
    peers.onCharacter(who());
    expect(notices).toEqual([]);
    vi.advanceTimersByTime(1);
    peers.onCharacter(who());
    peers.onCharacter(who());
    expect(notices).toEqual([lapsed('ran')]);
  });

  // The positive control is the typed `@do` to Soul, which lapses beside it.
  it('keeps no @do the client sends itself', () => {
    peers.ask('Rand', 'do', who(), 'buy torch');
    peers.noteTyped('/soul @do bas s');
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.remotes.replyMs);
    peers.onCharacter(who());
    expect(notices).toEqual([lapsed('soul')]);
  });

  it('gives the first {ok} to the hand asked first, and the next to the typed @do', () => {
    peers.askHand('Rand', 'pick', 'e');
    vi.advanceTimersByTime(1);
    peers.noteTyped('/rand @do bas s');
    peers.onBlock(ok('Rand'), who());
    expect(handed).toEqual(['Rand:tried']);
    expect(notices).toEqual([]);
    peers.onBlock(ok('Rand'), who());
    expect(notices).toEqual([heardOk('Rand')]);
  });

  it('gives the first {ok} to the typed @do asked first, and the next to the hand', () => {
    peers.noteTyped('/rand @do bas s');
    vi.advanceTimersByTime(1);
    peers.askHand('Rand', 'pick', 'e');
    peers.onBlock(ok('Rand'), who());
    expect(notices).toEqual([heardOk('Rand')]);
    expect(handed).toEqual([]);
    peers.onBlock(ok('Rand'), who());
    expect(handed).toEqual(['Rand:tried']);
  });

  // A refusal does not say which it refuses, and the typed one is no longer the only question.
  it('hands a refusal to the hand when the typed @do came first', () => {
    peers.noteTyped('/rand @do bas s');
    vi.advanceTimersByTime(1);
    peers.askHand('Rand', 'pick', 'e');
    peers.onBlock(said('conversation-telepath', 'Rand', REFUSED_REPLY), who());
    expect(handed).toEqual(['Rand:failed']);
    expect(notices).toEqual([]);
  });
});

describe("a member's counter for the quest being run", () => {
  it('is read off what they say aloud, and off nobody a run does not follow', () => {
    const words = '{DaoLordQuest(134) - 2 (ask guard sergeant saracen) -> 3 (ask Meia tolgard)}';
    const aloud = (): void => {
      const block = said('conversation-directed', 'Rand', words);
      peers.onBlock({ ...block, groups: { ...block.groups, target: 'you' } }, who());
    };
    aloud();
    expect(peers.counters.counterOf('Rand')).toBeUndefined();
    peers.counters.follow(134, ['Rand']);
    aloud();
    expect(peers.counters.counterOf('Rand')?.rank).toBe(2);
  });
});
