import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { indexHunt, type BuiltHunt } from './huntIndex';
import type { RealmSource } from './RealmSource';
import {
  ATTACK_SLOTS,
  BLANK_AS_NUMBER,
  MID_SPELL_SLOTS,
  RESTRICTION_SLOTS,
  abilityPairs,
  dropSlots,
  inGame,
  itemAbilityPairs,
  number,
  shopSlots,
  statedClock,
  text
} from './values';
import type { ArchiveIdentity, ShippedWorld } from '../../shared/worlds';
import { itemsInScripts, leversAsked, leversInScript, parseRoomScript } from './roomScript';
import { parseAction } from './instructions';
import { baseName } from '../../shared/files';
import { itemKind } from '../../shared/items';
import { MIN_LEVEL_ABILITY } from '../../shared/abilities';
import type { Gate } from '../../shared/gates';
import type { Quest } from '../../shared/quests';
import {
  blocksInReach,
  indexQuests,
  itemsInReach,
  landingsOfItems,
  roomsHoldingItems,
  spellsTaughtInReach
} from './indexQuests';
import type { BuiltItemFrom, ItemLanding } from './indexQuests';
import { openingsIn, withOpenings, type CounterOpening } from './questOpenings';
import { indexSpellHazards } from './spellHazard';
import { gateNames, nameGate } from './navigation/stepGates';
import type { ScriptLine } from '../../shared/world';
import { scriptLines } from './navigation/scriptWays';
import { spellNegates, type NegateRow } from './navigation/scriptNegates';
import { readTextblocks } from './navigation/textblock';
import { scriptDraw, spellWaysOf, type LandingSpell } from './navigation/scriptLandings';
import { markSpellDoors } from './navigation/spellDoors';
import { AskWays, askingMonsters } from './askWays';
import { ItemWays, usedItems } from './itemWays';
import { askTable, type BuiltAsk } from './mobAsks';
import {
  indexSupply,
  itemsInSupply,
  slotRestocks,
  spellSummons,
  type BuiltPicks,
  type BuiltSupply
} from './supplyIndex';
import { groupedRooms, groupWanderers } from './monsterGroups';
import {
  parseLair,
  roomId,
  type MobAttack,
  type MobCast,
  type MobProfile,
  type RequirementAction
} from '../../shared/world';
import { familyOfBuild, isEmptyBuild, type RealmBuild, type RealmFamily } from '../../shared/realm';
import {
  costsAlignment,
  isEvilAlignment,
  shareOfRows,
  DISPOSITION_CODE,
  dispositionOf,
  foldDisposition,
  type MobDisposition
} from '../../shared/mobs';
import { DENOMINATIONS, type Denomination } from '../../shared/character';
import { coinMaximaOf, expectedCopper, type CoinMaxima } from '../../shared/coins';
import {
  NO_BLANK_ROOM_NAMES,
  nameOfRoom,
  paradigmNameOf,
  type BlankRoomNames
} from './blankRoomNames';
import { NO_KEEP_MOVING_ROOMS, type KeepMovingRooms } from './keepMovingRooms';
import { NO_PINNED_WAYS, type PinnedWays } from './pinnedWays';
import { NO_PROTECTED_ROOMS, type ProtectedRooms } from './protectedRooms';

/**
 * Turning a realm database into the one normalised form the client loads.
 *
 * **Normalisation happens here, once, and never at runtime per line.**
 * docs/legacy-assessment.md §5 consequence 4: the CoffeeScript engine issued
 * synchronous SQLite queries from inside block parsing, on the main thread, per
 * line of server output. This function is what makes that impossible — the
 * whole realm is read, indexed and written out in one pass, and nothing
 * downstream has a database handle to misuse.
 *
 * Shared by the build script and by the runtime path that converts a realm file
 * a player has chosen. One implementation, so a client-converted realm and a
 * shipped one cannot disagree about what a room is.
 */

/**
 * The realm file format.
 *
 * Bumped whenever the header gains something a consumer would otherwise have to
 * guess at. It is folded into the cache key a converted realm is stored under
 * (`RealmLibrary`), because the alternative is a client that keeps reading a
 * conversion made by an older build and silently lacks whatever the bump added
 * — which for v5 is *whether a monster attacks on sight*, a question auto-combat
 * answers `no` to when nothing says otherwise.
 *
 * | v | What it added |
 * |---|---|
 * | 3 | The monster index, by name |
 * | 4 | Shops and their stock |
 * | 5 | Monster disposition — `Align` and `Type`, per `shared/mobs.ts` |
 * | 6 | Item kind, slot, and a weapon's or armour's own numbers, per `shared/items.ts` |
 * | 7 | What kind of shop a shop is — bank, temple, inn — from `Shops.ShopType` |
 * | 8 | Stockless places kept for their kind — a bank sells nothing and is still a bank |
 * | 9 | A lair names its monsters by number, and an exit's level gate |
 * | 10 | The race and class indexes — the two words on every `look` at a player |
 * | 11 | Every item name, so a thing on the floor is recognised as one |
 * | 12 | What a monster is worth and what it takes — `EXP`, `ArmourClass`, `DamageResist`, `MagicRes`, `HPRegen`, `Follow%`, `Undead`, its coin drop and its drop table — and an item's `Abil-n` effects |
 * | 13 | The words a room answers: `Rooms.CMD` through `TBInfo.Action`, and the spell a room casts on whoever stands in it |
 * | 14 | `Abil-n` effects on the other four tables — monsters, spells, races and classes. Only the item half was ever written out, so a spell card said its level and mana and never what casting it does, and a monster's fire resistance was in the realm and on no screen |
 * | 15 | Who may use an item — `Items.ClassRest-n`, `RaceRest-n` and the `MinLevel` gate. Columns of the realm's own, read by nothing until now, so the pack offered a `wear` button for an item the realm already said this class could not have, and the server answered `You may not wear that item!` |
 * | 16 | A spell's own magnitude — `MinBase`, `MaxBase`, `Cap` and the three per-level growth pairs. The `Abil-n` row names *what* a spell affects and 1,410 spells put *how much* in these columns instead, so a card drew `M.R. 0` off a genuine zero while the 10 sat in a column nothing wrote out |
 * | 17 | `Spells.Targets` — who a spell may be cast on. Without it a heal picker had to offer all 1,990 rows, so `way of the swan` (self only) and `minor healing` (self or another) were indistinguishable, and configuring the party heal with a self-only spell produced a refusal once a round |
 * | 18 | What an entity needs that the file did not carry: `Items.Gettable`, `Not Droppable` and `Limit`; `Monsters.Type` (undecoded), `AvgDmg`, `CharmLVL`, `MidSpell-0..4` and `DeathSpell`. `Rooms.NPC` had been *written* since the file began and read by nothing — the read side arrives here |
 * | 19 | No new column: `ExpTable` on a race and a class is written when it is **non-zero** rather than when it is positive. Stock MajorMUD prices a Thief at `-20`, and it is a term of `100 + race + class` — the multiplier the whole experience table is built from — so dropping the sign charged one a fifth more per level than the realm does. The number is bumped for the *cache*: `RealmLibrary.identity` keys a converted realm on the format, the path, the size and the mtime, and none of the last three moves when the converter changes, so a player who had already converted their own database would have kept the bug this fixes, silently |
 * | 20 | How a monster fights, **per row**: the five `Att…` slot groups (type, effective chance, accuracy or spell, damage or cast odds and level, energy, hit spell) and the five `MidSpell…` groups with their marginal per-round chance and cast level — `BuiltMob.pf` — and `Spells.TypeOfResists`. Auto-combat had every monster's `AvgDmg` and nothing about *how* it was dealt, so it could not weigh a paralysing caster against a biter, and took the room in the order the server listed it |
 * | 22 | `Spells.Diff` — how much easier or harder a spell is than the caster's own spellcasting figure, signed and ranging −200 to 200 across both databases on this machine. `indexSpells` read twelve columns and never that one, so the client held every input to the server's cast-success roll except the one that varies per spell, and a caster could not be told which of two spells would actually land |
 * | 23 | **The levers.** A room's ten direction columns hold what it *does* as well as where it leads, in two shapes surveyed out of both databases (`Action#1 [on the S exit of this room]: pull lever, move lever` and `Action [on the N exit of room 1/1331]: …`) — 299 cells in each, and `parseExit` returns null for every one, so the converter had dropped the lot since it was written. Both ends are joined here: the room holding a lever gains it as a word it answers (`RoomCommand.opens`), and an exit stating `Hidden/Needs N Actions` gains the phrases (`Requirement.actions`) where the count matches and every lever is in the room the exit leaves. Without it the realm said *there is a concealed passage south and the lever is in this room*, the client walked into it, was refused, and struck a real corridor out of every route for the session — todo 01 |
 * | 21 | The database's own account of itself — the `Info` table, whole (`build`), and the formula family read off it (`family`). A table `buildRealm.ts` had never opened, so the client could not say which of the two lineages' arithmetic a realm runs, nor which build of which data set any derived number came from |
 * | 24 | **The quests.** No realm database has a Quests table, and both on this machine hold the same ten without one — but `TBInfo` holds 4,355 scripts, and between their gates and their rewards they state every quest completely. `indexQuests.ts` finds the counters by which abilities are both granted and demanded, walks the blocks forward from every monster's greeting and every room's script, and comes out with who to ask, where they stand, the word to say, what it costs and what it pays. The client had 1,914 monsters and no way to tell which of them wanted anything |
 * | 25 | `Items.UseCount` keeps the realm's **`-1`** instead of dropping it. Absent had meant both *the realm says nothing* and *the realm says for ever*, which are opposite answers to the one question that decides whether invoking an item costs anything — and 39 items in the shipped realm, nine of them weapons casting a bless, read as unstated. See `AutoInvoke` |
 * | 29 | **Where a scripted spell lands.** A room command's `cast <spell>` step was narration to the parser, so a phrase whose only movement is a spell carrying `TeleportRoom`/`TeleportMap` had no `to`: the three holes down from Dragon's Teeth Hills into the Stone Tunnel are `cast 336` (*fall*), and the router had the climb back up (`teleport 487 2`) and not the drop — ten rooms in Paradigm, eight in stock — which is why a route from Silvermere to the Black Mountains went round through the Black House and map 7. `parseRoomScript` takes the spell table's landings and `linkPortals` walks them like any other |
 * | 28 | **The item a lever needs.** `lift up talisman (Item: 815)` ended 172 of Paradigm's lever cells and 170 of stock's, and `parseAction` split it into the phrases like any other — so the router priced a passage the server refuses without the talisman at the cost of a free lever, and the walker said the words to a wall. `RequirementAction.item` carries the number; the router walls the exit for a pack that lacks it and names the item in the refusal; the item is indexed like a key so the name is there to say — todo 13 |
 * | 27 | **Which bundled world this is, and the archive it came from.** `world` names one of the two the client ships and `archive` is that file's name, size and SHA-1, so a database a player names can be recognised as the very bytes a bundled world was built from and loaded as that world rather than converted into a second copy keyed under a second name. And `Custom: Default` — the stock v1.11p data set's own name for itself, read off `mdb/majormud-v1.11p.zip` — reads as the MajorMUD family; it read as no family at all, so every calculator declined on the one world that ships for MajorMUD realms. Bumped for the cache, like 19 and 26 |
 * | 26 | **A quest step's alternatives, kept apart.** A text block holds one line per class — fifteen on the alignment chains — and each line is a complete route with its own gate, its own price and its own reward. `stepsInBlock` merged lines advancing the same counter to the same rank by *unioning* them, so a step said **be a Warrior and a Witchunter**, be level 22 and level 20 at once, and take all fifteen classes' perks: a wrong answer rather than a long one, on 23 of the 251 steps and every one of the three great chains. What every route shares stays on the step; the rest is `QuestStep.ways` (`shareRoutes`). Bumped for the **cache**, like format 19: a player who had already converted their own database would otherwise keep the union for ever, since none of the path, size or mtime `RealmLibrary.identity` also keys on moves when the converter changes |
 * | 30 | **What a room's own spell does, and what stops it.** `Rooms.Spell` has been written out since format 13 and read by nothing, so the router priced the whole Silver River — 845 rooms whose spell bashes anybody without a boat against the rocks — at one step a room, and a route from the Pier to the Gnoll Encampment went eighty-eight of them rather than a hundred and four through the slums. The harm is one step down a chain the runtime cannot walk: `river damage` carries no magnitude at all, only `TextBlock 2750`, which reads `failitem 690:failitem 691:failitem 1181:failitem 3609:message 2096:cast 754` — a log raft, a wooden skiff, a silverbark canoe or a river punt stops it, and otherwise `battered` takes 10–20. `TBInfo` is not converted, so `indexSpellHazards` follows the chain here and writes the answer onto the spell (`BuiltSpell.hz`); the router prices the room by it and un-prices it for a pack holding one of the items — todo 01 |
 * | 31 | **A lair's monsters are its own rows, and a room's spell can summon.** A lair names its monsters by row number and the index folded every row sharing a name into one record, so `Hillside Path, Guard Post` — row 224, a 100-HP gnoll scout that lands one blow in twenty-five — was weighed as row 2204, an 830-HP gnoll scout that swings four times a round, and a level-12 Paladin was told the room was expected to kill it. `BuiltMob.pr` and `pd` carry each row's own profile and disposition beside its number, so `WorldGraph.lairEntities` weighs the row the lair actually spawns; a name off the wire still folds, because the wire carries no number. And `spellHazard.ts` reads a roll table (`77:addexp 0`, `81:message 2645`) as the dice it is rather than as an unknown verb, and `summon` as a fact (`BuiltSpellHazard.sm`) rather than as a chain it cannot follow: 71 of Paradigm's 159 room spells were unread, and 29 rooms of the Silvermere's own weather were priced as a hazard — todo 01 |
 * | 32 | **A row's own numbers, so a name standing in a room can be resolved to one of them.** Format 31 gave a lair the row it spawns; the wire still carried only a name, so the Reference card answered *gnoll scout* with the fold of rows 224 and 2204 — `100–830 hp`, 75 AC, and a fight it priced at 2,161 hp of chewing. But a room is a very strong clue to which row is standing in it: the Gnoll Tent's own lair names 224, and the nearest room row 2204 spawns in is on another map. `BuiltMob.rw` carries every row's own health, defence, worth, regeneration, pursuit and average blow beside its number — subsuming `pr` and `pd`, which were the same per-row shape written as two parallel arrays — and `WorldGraph.resolveMobRow` picks the row by the room, saying which and how. Written only where a name holds several rows, because with one row the fold *is* the row — todo 02 |
 * | 33 | **The realm's own clocks: a lair's respawn and a placed monster's.** `Rooms.Delay` was in every room row and read by nothing, so the client could price what a lair *costs* and never what it *pays*, and it sat a character down in a room that makes monsters every twenty seconds (todos 05 and 08). `BuiltRoom.dl` carries the column as the realm states it — minutes, except an Arena room and a negative figure are seconds (`Room.GetDelayInSeconds`), and GreaterMUD's regen adds thirty seconds to the elapsed time before comparing (`RegenSlot.cs:33`), so the reading lives in `src/shared/hunting.ts` behind the family. `BuiltMobRow.rt` is `Monsters.RegenTime` in hours, the clock a *placed* monster comes back on (`MobType.Regen * 3600`) — a boss's, never a lair's — todo 05 |
 * | 34 | **A spell's element.** `Spells.AttType` was in every spell row and read by nothing, so a lightning bolt could not be told from a fireball when the monster in front of the character resisted lightning; `BuiltSpell.at` carries the column as the realm states it and `WorldSpell.element` is `Spell.GetSpellAttackType`'s reading (0 cold, 1 hot, 2 stone, 3 lightning, 4 normal, 5 water, 6 poison), so `chooseAttackSpell` can take the monster's `Rlit` off the damage the way `Spell.CheckResistance` does — todo 09 |
 * | 35 | **Who a trainer takes, and what it charges.** `Shops.MinLVL`, `MaxLVL` and `ClassRest` were in every shop row and read by nothing, so a client that wanted to go and collect a level had no way to pick a room: the Ninja Training Room trains 1–10 and a level 30 Ninja walking to the obvious place is told *You have progressed too far*. 46 trainers in Paradigm, in bands that overlap heavily (21–50, 31–52, 41–54, 51–75), one class id per row where the row is restricted and 0 where it is not. And `markup` was written only where positive, which is right for a price and wrong for a *choice*: `Titan Trainer` (21–50) charges 6,000% and `Sixty Seven` (1–67) 1,200% for the same level, so the column decides which room to walk to — todo 18 |
 * | 36 | **A monster's own clock survives a name that holds one row.** `BuiltMobRow.rt` (format 33) was the one per-row column with no counterpart on the fold, and `rw` is written only where a name holds several rows — so for a *uniquely named* monster, which is what a boss is, `Monsters.RegenTime` reached nothing: 305 of Paradigm's 381 stated clocks and 228 of stock's 311 were dropped on the floor, `WorldMob.regenHours` was declared and set by nobody, and todo 09's cycle weighting was inert for exactly the case it was written for. The Hunting card offered a two-room Graveyard loop at 128,862 exp/h because a 1,500-point Gravedigger on an hour's regeneration was averaged in whole, one of four equally likely rows coming back every thirty seconds. `BuiltMob.rt` is written only where every row of the name agrees, a row stating none voting `0`, so a clock is never invented for a lair row whose twin is a boss — todo 15 |
 * | 37 | **A quest step you kill for.** `traverse` rooted only at `Monsters.GreetTXT` and `Rooms.CMD`, so a block reached by neither was built owning nothing: no place to go, nobody to ask, no word to say — a rank and a reward floating on the track. 37 of Paradigm's 218 quest-step blocks and 13 of stock's 95 were in that state, and **32 and 12 of them are a monster's death**. `Monsters.DeathSpell` is cast on the corpse and chains one link — the dread mystic's `dread mystic temp` ends (`EndCast`) in `dread mystic text`, whose `TextBlock` is 1417: *be at Phoenix rank 1, take the yellowed note, go to rank 2*. They are the chains' bosses, which is the whole point of them: reported as *the flag is given in a death message from dread mystic and that isn't shown anywhere*. `QuestStep.kill` carries the monster, the room is its `Summoned By`, and the death root is queued **after** the other two so a block the smuggler boss also greets you with stays a conversation |
 * | 38 | **A lever the room's own script pulls, and the one behind a conversation.** A lever reaches the realm two ways and the converter read one: format 23 took the direction columns (`Action [on the N exit of room 1/1331]: pull lever`) and every `remoteaction` step in a text block was dropped as an unknown verb. `TextBlockPart` reads it as `remoteaction <room> <message> <ordinal> <exit>` — the room on the map the player is standing on, the exit by the server's own numbering, a `Door` opened outright and a `HiddenExit` performing its ordinal's action. 101 steps over 30 exits in Paradigm and 82 over 25 in stock, and **one** of those exits had a lever already: 68 of Paradigm's steps open an exit reading `Hidden/Needs N Actions` that states no action at all, and 27 open a door priced at 251 to 1,000 picklocks, which is a wall to everybody. The portcullis in 8/909 is lifted by saying `lift portcullis`, and the client had the words on the Room card with nothing joining them to the west exit they raise. Five more sit behind a monster's `GreetTXT` — the shadow guard who opens the door to Morukai, four stone sphinxes — where the phrase is `ask <monster> <word>` and **a reached block's lines are steps rather than `phrase:steps`**, which is what three of the four sphinxes turn on. `RoomCommand.opens` and `RemoteLever` gained the item the realm says must be carried (92 of Paradigm's 314 levers, 91 of stock's 296), because a door's own requirement is not where its lever is written and `use crowbar` is not a free lever |
 * | 39 | **Where a script hands an item over.** `neededItems` was fed by exits, levers, shops, monster drop lists and **room-owned** scripts, so an item the realm hands over in a text block no room owns had no row at all: `acid gland`, `unfertilized eggs` and `double-terminated quartz` are `giveitem` in three blocks run by a monster's **death** (a white jelly's, a queen ant's, Leo the Quick's), and the Reference card answered *Named in the world data, with no further detail* about three of the four things the Phoenix quest sends a player to fetch — reported as *these are real sundry items and are dropped through the textblocks of monsters or rooms*. `itemsInReach` reads the quest traversal — every block a greeting, a room's script or a death spell can run — for items rather than for counters. That closes the naming half (1,226 → 1,296 rows in stock, 1,942 → 2,056 in Paradigm; items with no source at all fall from 109 to 33 and from 128 to 23) and answers the other one: `BuiltItem.from` carries the owner's kind, its name, the `map/room` the realm places it in and the words that reach the line, so an item is a monster to look up and a room to walk to. 221 of stock's items carry one and 389 of Paradigm's |
 * | 40 | **An item can be a door, and a block whose line is one step places nothing.** Two halves of one report — *it is showing the titanium fork but it is not showing the potion of levitation*, and *when I click the fork there is no way to figure out how to get it*. The first: the only entrance the Catacombs have is the **potion of levitation**, which the corridor table says nothing about at all — the realm states it as `Items.Abil-n = CastsSp 607`, that spell's `TextBlock 1421`, and `teleport 1009 9` inside it, so an item is a *way in* exactly as a key on a door is. `landingsOfItems` follows the three hops at build time (the middle one is `TBInfo`, which does not ship) into `BuiltItem.lands`, and the router walks it as an edge into the landing: 4 items in Paradigm and 4 in stock. The second: `itemsGivenInLine` read a line as `phrase:steps` and dropped the first field, which is true of a **room**'s script and of nothing else — so a block whose whole action is `giveitem 983` placed nothing, and the fork the Catacombs are locked behind came from nobody. 26 items in Paradigm and 15 in stock get their only source back, the gnome inventor's fork among them |
 * | 41 | **And where that item may be used, because a teleport is not an *anywhere*.** Format 40 read the `teleport` step out of an item's text block and dropped every other step in it, so a conditional effect was recorded as an unconditional one — the client planned `use potion of levitation` in the Alchemist's Hut, the server answered with nothing at all, and the walk stopped on its own eight-second timeout. `TBInfo 1421` is `roomitem 993 1834:message 1835:teleport 1009 9:message 1836`, and `roomitem` is a **guard**: `TextBlockPart.cs` returns `Failed` when the room lacks the item, its own comment on the branch reading *used for potion of levitation for example*, so the block stops on step one and the teleport never runs. Item 993 is `waterfall`, which `Items."Obtained From"` places in `Room 3/1` — the pool under the waterfall, reached by boat up the Silvermere from the Pier (`BOATMOST.mp` wants a `wooden skiff`), and the one room MegaMUD's own 4,501 path files ever use the potion in. `BuiltItem.landsFrom` carries those rooms and `linkPortals` makes the landing an ordinary portal out of each of them, so the router walks to the waterfall and uses it there. Paradigm's seven recall tokens carry `nomonsters 3509` and `failroomitem 3391` instead — conditions on the moment and not on the place — and stay usable anywhere, which is why no path file paths one. A `roomitem` whose item the realm places nowhere **withholds the landing**, rather than claiming it works everywhere |
 * | 42 | **What a room holds by the realm's own hand.** `Rooms.Placed` was written as the raw string since the file began and read by nothing, so the client could not say where a thing lies nor what a room is furnished with. The server puts each placed item on the room's floor at start and **puts it back at every nightly cleanup** where it is missing, within its game limit (`RoomManager.LoadPlacedItems`, `DoCleanup`), and it is listed like any other item — `You notice log raft here.` on the wire. `BuiltRoom.pl` carries the ids and each one is named: 554 rooms and 268 items in Paradigm (200 of them newly named), 362 and 193 in stock; 211 and 140 of them the realm will not let anybody pick up — signs, coffins, trees, portals. `WorldGraph` indexes the other direction at load, so the fact is written once |
 * | 43 | **The spell a room's own command puts on you, and a gate is followed rather than called unread.** `dive pool` at the Bountiful Oasis (`Rooms.CMD` 2500) is `message 1943:teleport 121 12:cast 512`, and `roomScript.ts` read the landing (format 29) and dropped the cast as narration — so *holding breath* (25 ticks, `EndCast` into *drowning* at 5–20 a tick, into *drowned to death*) was written nowhere, and the eleven Muddy Underwater Passage rooms between the pool and the way up were a free corridor to the router and to a quest's plan. `RoomCommand.casts` carries the spell and `WorldGraph.corridorFrom` reads its chain for the route and the plan. And `spellHazard.ts` follows a gate on the character — `checkitem`, `checkspell`, `checkability`, `minlevel`, `maxlevel`, `class`, `race`, the alignment pair — at full weight instead of calling the chain unread: `TextBlockPart.cs` answers each from the sheet with `Succeeded` or `Failed`, so what stands behind one happens to *some* character and the pessimistic reading is to follow it. The desert's spell (683) is 85% nothing, a sandstorm teleport for level ≤ 19 and a one-in-a-hundred summons, all of it behind `failspell 711` — the waterskin — and the gates open its chain (it stays *unread* for a one-tick spell whose `EndCast` is the sandstorm, which is the `EndCast` rule doing its job); the oasis pools' *stop drowning* (515) is `checkspell 512 4099:cast 515`, which removes the spell and hurts nobody, and read as a hazard on eight rooms of every route to the Golden Spire. The block a spell gate names is run for a character without the spell, so it is followed too |
 * | 44 | **The quest indexer keeps the roll and the delay** (todo 106). `testskill <stat> <value>` is a roll — the stat less the value, clamped 2..98, against 1–100 (`TextBlockPart.cs:1139`) — and `adddelay N` holds the rest of the block N seconds (`ContinueTextblockCommand`); `roomScript.ts` dropped both. `readQuestScript` keeps the roll as a `skill` gate and the delay on the line, `stepsInBlock` carries the longest onto `QuestStep.delaySeconds`, and the runner reads them: a step that rolls is asked again, after its delay, a bounded number of times. The red book at 12/2248 is the one case in the Dao Lord chain |
 * | 45 | **`checkspell` is what the waterskin does to the desert, on the data that spells it that way.** Format 43 followed a `checkspell <spell> <block>` gate and deliberately declined to read it as *this spell stops the room*, on the ground that the two GreaterMUD builds answer the verb opposite ways. `TextBlockPart.cs:479` returns `Failed` unconditionally and runs the block only for a character the spell is **not** on, and `ExecuteOnMatch` breaks the line on `Failed`, so the block is the whole of what the room does and it is `failspell`'s shape exactly. Live, Festus took *You suffer in the desert heat…* 24 times, typed `drink water` — spell 711 — and crossed 26 more desert rooms without it printing once. The two shipped worlds spell the desert's own gate differently: Paradigm and GreaterMUD write `failspell 711 2654` and already named the ward, MajorMUD's v1.11p data writes `checkspell 711 2654` and named none — so stock goes from **0 warded room spells to 3** (946 rooms, 945 of them desert) and Paradigm from 2 to 4 (+57 rooms). No hazard loses a figure, since the block was already followed. Bumped for the **cache**, like 19, 26 and 27 — todo 02 |
 * | 46 | **A gate on level says *which* character, and the router is planning for one.** Format 43 follows `minlevel` / `maxlevel` at full weight — what stands behind a gate happens to *somebody* — and then flattened it, so the desert's sandstorm (`86:maxlevel 19:cast 713`, a one-in-a-hundred teleport) was priced as *it moves you somewhere else* on all 979 of Paradigm's desert rooms, for a level 21 character it cannot touch. Reported as *it is set to maxlevel 19 so in this case festus is level 21 so it wont execute and can be ignored*. `BuiltSpellHazard.lv` carries the band each of `d`, `tp` and `sm` was recorded under — a gate governs the rest of its own line, so the band is taken back at the end of each — and `hazardFor` (`src/shared/world.ts`) narrows a hazard to the character's level at `WorldGraph.hazardOf`, the one join. **An unstated level keeps the whole hazard**, and an effect recorded both inside a gate and outside one is ungated: the reassuring answer here is *it cannot happen to you* — todo 01 |
 * | 47 | **The coin a price is counted in.** `Items.Currency` was never read, so the realm's `Price` was a number in no unit and a counter's charge could not be known before `list` was spent on it: a quest run walked to the General Store for two waterskins, was quoted 50 silver nobles each against an empty purse, and stood there with 8.6 million copper in the Bank of Godfrey. `BuiltItem.cur` carries the code (0 copper … 4 runic, `BuyCommand.GetCopperValue`) where it is not copper, and `WorldGraph.priceAt` multiplies it through the shop's markup exactly as the server does, so the supplies errand knows what to withdraw before it walks — todo 00 |
 * | 48 | **What a class may wield and wear.** `Classes.WeaponType` and `ArmourType` were in every class row and read by nothing, so the client could not say that a Mage wears cloth (1) and a Priest swings a staff (9): `ItemType.CanPlayerUseItem` refuses armour heavier than the class's `Armour` and a weapon kind the class's `Weapon` rules out (4 one-handed, 7 blunt, 9 none but what the item names the class for), and a slot's quick view listed plate first for a Mage. `BuiltClass.wpn` and `arm` carry the codes |
 * | 49 | **What a monster carries.** `Monsters.R`, `P`, `G`, `S` and `C`, the most of each coin it is made with, were read by nothing, so the Hunting grounds could say what a lair pays in exp and never in cash. `BuiltMob.cs` and `BuiltMobRow.cs` carry them, and `expectedCopper` (`src/shared/coins.ts`) reads them as the server rolls them — todo 62 |
 * | 50 | **A shelf that sells, and one that only buys.** `Shops.Max-n`, `Amount-n` and `%-n` were never read, so a counter that only buys was offered as a place to buy: every Recycler Shop (all type 0, every `Max` zero) and the idle slots of 39 more in MajorMUD's data and 100 more in Paradigm's. `Shop.FillShop` stocks a slot only where `RegenAmount` is above zero and `Regen` refills it by chance, so a slot with any of the three at zero holds only what a player sold it; a gang house shop never refills and a deed shop always does (`slotRestocks`). `BuiltShop.idle` names the items on no restocking slot; `WorldShopItem.restocks` is false for them, buying looks only at the rest and selling at every counter |
 * | 51 | **One reader of the text blocks** (`navigation/textblock.ts`). The room commands, the quest steps, the levers, the item landings and the room spells each split `TBInfo` themselves and disagreed with the server. Two corrections in the output: `roomitem` is the server checking that an item already lies in the room, never a place to get one, so scenery such as the huge broken willow and the frozen hydra loses an invented source and each dragon carving names only the fang that drops it (`droproomitem` is the step that puts one down); and a room spell whose chain holds `takeitem`, `roomitem` or the server's no-op `check` is no longer unread on that account |
 * | 52 | **One gate vocabulary** (`src/shared/gates.ts`). A quest step's conditions are the gates an exit's instruction states and the router judges, so `QuestGate` is gone: `item` is `carry`, `item-absent` is `lack`, `ability-absent` is an ability gate marked `absent`, `skill` is `roll`, `price` is `copper`, and `checkspell`/`failspell` are `spell-off`, the server failing both while the spell is on (read before as being *under* it). A step's room checks are kept: an item lying in the room, no monsters, a named monster present |
 * | 53 | **A room's commands ship their gates typed** (`RoomCommand.gates`, by the one `gatesOf`), and a portal's conditions are judged by the router as any exit's: a script's level, class, race, alignment, ability, carried item or price walls the way when it shuts, and what only standing there settles (an empty room, an item on the floor, a roll) is priced, never pruned. `need` strings, `Requirement.unread` and the runtime string readers (`readAbilityGate`, the summons pattern) are gone. A line stops at a step the server cannot run, so `17/10747`'s misspelt `nononsters` lever no longer opens anything. What a command summons is `summons` |
 * | 54 | **What a spell's script does to whoever it is cast on** (`BuiltSpell.st`, `navigation/scriptWays.ts`). A cast exit runs its post-spell after the step, and a script that can move the character (a teleport, a cast that lands elsewhere, a roll or a shown block that does) was a flat unread price. Such a spell carries its lines in order, each the gates ahead of its first moving step and whether it moves; the first line that passes is what happens, and a run where none does moves nobody. The Great Pyramid's fourth-floor arch is `checkability 134 9:addexp 0` ahead of two lines that cast `arch fail`, so it is free at DaoLordQuest 9 and a scatter's wall below. In the shipped Paradigm (`pmud.zip`), 63 spells: 48 always move, 6 have a line that moves nobody, 9 a chain that cannot be followed |
 * | 55 | **Who may learn a spell.** `Spells.Magery` and `MageryLVL` and `Classes.MageryType` were read by nothing, so a scroll could not be told apart from one the class is refused: `Spell.CanPlayerUseSpell` refuses a spell whose magery type is not the class's (0 is any class's) or whose magery level is above the class's, and `read` answers `Unable to learn magic missile!` to a Warrior. `BuiltSpell.mt`/`ml` and `BuiltClass.mt` carry the codes, read as the server's `SpellMageryType` (1 Mage, 2 Priest, 3 Druid, 4 Bard, 5 Mystic): gmud.zip, pmud.zip and stock 1.11p all give the Mage, Gypsy and Warlock 1 and magic missile 1, the four holy classes 2 and minor healing 2, the Mystic 5 — todo 20 |
 * | 56 | **How often the realm makes each item** (`BuiltSupply`, `supplyIndex.ts`). `Shops.Time-n` was never read, `DropItem%-n` and `RegenTime` without a `GameLimit` were dropped, and what a chest, a monster's `CreateSpell` or fight spells, or a typed phrase hands over at what odds was in `TBInfo`, which does not ship. The header's `supply` carries the restocking shelves, the stated clocks, the roaming groups and every run with the items and monsters one run makes, read through the one text-block reader; `itemRarity.ts` settles the rates and `Catalogue.summonersOf` reads the runs, so a monster brought in by another's `CreateSpell` is found where its summoner is. Every item the supply names joins the item index |
 * | 57 | **What each row is, for a spell.** `BuiltMobRow` dropped `Abil-n`, so a name's effects were the union of its rows and a spell could not be told it has no effect: a `zombie` is three rows, all `NonLiving`, and a Priest at level 1 cast `harm` (`AffectsLivingOnly`) at one, was told *Your spell has no effect on big zombie.* and lost the round. `BuiltMobRow.ab` carries each row's own pairs; `Catalogue` overlays them on a resolved row and reads what every row agrees the name is (`natureOf`) for `spellReaches` (2026-10-06)
 * | 58 | **A room no monster can follow into.** The server moves a monster only into a room of its own group (`Mob.CanMoveThroughExit`), and the export lists each monster's group rooms in `Summoned By`. A room nobody lists is `WorldRoom.noFollow`: Fortress of the Crimson Flame, Main Gate (15/1054) among the fortress's hallways, 5,096 of gmud.zip's 55,806 rooms. The run takes an exit into one first (`monsterGroups.ts`) |
 * | 59 | **What a token's trip costs.** A recall token's block runs `price 200000` ahead of its `teleport`, and the server takes that copper from cash on hand or refuses the use and spends nothing. `ItemLanding.fare` adds up the chain's `price` steps ahead of the teleport, and `BuiltItem.fare` carries it, so a cash run knows before it uses a token whether the cash it carries pays for the trip: 20 platinum for Silvermere and Rhudaur, 30 for Khazarad, in both gmud.zip and pmud.zip |
 * | 60 | **Who a monster's spell brings into the fight.** A call for aid is a spell whose Summon ability (12) names a monster row (`Spell.ApplySpellAbilities`, `Room.TrySummon`), and the runs (format 56) kept what a monster's casts make but not which cast made it, so the fight odds could not tie a summons to the round's one roll. `BuiltSpell.sm` is who one cast brings in, a pick of `[row, chance]` per Summon modifier, as the server summons once per modifier (`Makings.summonPicks`): the half-orc sentry's *summon orc warrior* (593) brings row 480, a fat orc warrior |
 * | 61 | **Who a room's group may put in it as a player walks in.** `Room.Regen` (Room.cs:520-535) gives a room with no lair a 10% chance a player, each regen pass, of one monster of its group's rows, and a player walking in runs a pass (Player.cs:782). The export lists those rows per monster as a plain `Group:` entry; `BuiltRoom.wd` is them per room (`groupWanderers`), so a run and a walk past Slum Street price its thugs and orc rogues. 39,097 of pmud.zip's 57,511 rooms, none of them a lair |
 * | 62 | **Whether a charged item survives its last use.** `Items.Retain After Uses` (`BuiltItem.ret`): the server destroys a copy at zero uses unless it is set, and then answers a `use` with `There are no more uses in X.` until the cleanup's `Recharge` refills it (`UseCommand.cs`). Without it a cloak of faith and a green potion read alike, and spending a use on a bless could not be told from spending the item (todo 44) |
 * | 63 | **A spell that takes every spell off whoever it is cast on** (`BuiltSpell.ng`, `navigation/scriptNegates.ts`). `DispellMagic` 0 removes every timed effect (`Spell.cs:1601`), and every recall token's block runs `cast 310`, negate magic, ahead of its teleport, so blessings cast just before a token is used are wiped by it. Set on the spell itself or on one whose script casts such a spell on the player: 7 tokens in both gmud.zip and pmud.zip |
 * | 64 | **An item the realm values at nothing.** `Items.Price` 0 was dropped with the unpriced, so `price` absent read as both *worth nothing* and *not stated*, and `drop.worthless` (which drops a `price` of 0) never dropped anything. `BuiltItem.price` is written when zero or more: 397 of the 1,563 items the shipped stock world carries state 0, and 395 of Paradigm's 2,342. Absent is now unknown only, and `Catalogue.priceAt` answers null for it rather than free |
 * | 65 | **What a kill pays is `EXP × ExpMulti`.** GreaterMUD's import stores the product as a monster's `Exp` (`[Exp Multiplier] * [Experience]`), and `Mob.Killed` pays that times the realm's `XPMultiplier`, split among everyone targeting it. `BuiltMob.xp` and `BuiltMobRow.xp` are the product: the cave bear is 100 × 3, and orohost paid 300 for one (todo 70). 147 of gmud.zip's rows with experience have an `ExpMulti` other than 1 (todo 48) |
 * | 66 | **A room nobody can attack in.** `RM_PROTECTED` (1) of `Rooms.Attributes`, which no `.mdb` export carries, is read from GreaterMUD's own `Rooms.sql` into `resources/world/protected-rooms.csv` (`scripts/build-protected-rooms.mjs`, control-room inheritance applied) and joined by map, room and name: `WorldRoom.safe`. Bank of Godfrey (1/297) is one; 105 of gmud.zip's rooms, 85 of Paradigm's, 83 of stock's. A room the table does not name is unknown (todo 87) |
 * | 67 | **Two level gates on one line keep the tighter.** `gatesOf` let the later `minlevel` overwrite the earlier, so Meditate's Mystic line (TBInfo 9046: `minlevel 27 2614` … `minlevel 23`) read level 23, where the server runs both and the 27 bars. A `minlevel` now keeps the highest and a `maxlevel` the lowest. One line on pmud.zip and on gmud.zip, none on the stock data (todo 81) |
 * | 68 | **Where a spell is learned.** A script's `learnspell` (Chancellor Annora's `knowledge` teaches a Druid `frozen spike`) was a quest reward and nothing else, so a spell's detail could not say where to go. `BuiltSpell.from` is `spellsTaughtInReach`, the owners, rooms and words an item's `from` carries, and each handover's `p` is the copper its line's `price` takes. A topic ending in a number is a word again (`isStepArgument`), so Naram Fireblade's `learn 3` (`flame enchantment`, 360,000 copper) and his three peers' tables are reached: 36 more blocks in gmud.zip, 54 in pmud.zip, and every `NPC #N` the export's `Spells."Learned From"` names is found (todo 71) |
 * | 69 | **A roll table's quest step carries the gates of the line that rolls it.** `random N` was not followed, so a counter granted in a roll table was a step with no gates and no owner but whoever greeted with the table: DarkbaneQuest's two steps (blocks 1810, 1811) read as open to everybody, asked of the orc warlord, where the realm rolls them from the Ghost of Justice Darkbane's `return` (block 1809) behind class, `minlevel 50`, `goodaligned -51`, `failability 205` and the holy item 1655. `Reached.rolledBy` carries each rolling line's gates and takes into the step's routes; a roll's threshold is never a phrase; a roll table is never a greeting's root. Four roll tables grant a counter in gmud.zip and pmud.zip alike (todo 132) |
 * | 70 | **`failroomitem` is a gate on the room, not an item to carry.** The server checks the room's floor, visible or hidden, for it (`TextBlockPart.cs:998`), and `spellHazard.ts` put it in `hz.av` beside `failitem`, which every reader takes as *carry this*: `rock check` (the rock outcropping its own script drops), `branch check` (the withered tree) and stock's `hydra boss check` (the great hydra statue). It is now followed at full weight as `roomitem` is (todo 135) |
 * | 71 | **The ways a quest counter lets through.** A room command or exit whose gate wants a counter at a rank (`Quest.opens`, `questOpenings.ts`), with its own level gate, less the ways the quest's own steps go on to use: a step, a command that gives an item a step takes back, a way into a step's room. A quest that pays nothing kept counts one its last rank goes through as its reward, at that way's level: MerchantCaptain's `secure passage to talkiran` at Blackwater Harbor, Wharf (14/759), level 65 on pmud.zip and 70 on gmud.zip (todo 155) |
 * | 72 | **What a monster answers to.** `Monsters.GreetTXT` was walked three times at build time (quests, levers, supply) and each kept only the words leading to its own kind of thing, so a monster's information could not list what it can be asked. `BuiltMob.ak` and `BuiltMobRow.ak` are its `ask` table (`mobAsks.ts`): every word, those running the same steps under the longest, with the items given and taken, spells taught and copper charged. The wounded messenger (243) answers eight in gmud.zip. The fold carries it only where every row's table agrees (todo 01) |
 * | 73 | **Where a command's run lands, and how often.** `parseRoomScript` took `to` from a `teleport` or a cast naming its map, and never followed `random`, a shown block's link or `EndCast`, so `dig grave` (7% to Musty Grottos behind `random 9121`, the shovel breaking on 2%) and every ship's `secure passage` (a draw into the Swiftwind, then three timed spells to the beach) led nowhere: 5,408 of pmud.zip's rooms were unreached with every gate open, Terra Fuego, Terra Ista and Tal'kiran among them. `navigation/scriptLandings.ts` follows the run; `RoomCommand.landings` carries each chance landing with its draw, its roll line's gates and a ship's passage's wait, `breaks` what a try that moves nobody takes, `takes` what passing takes. A monster's ask that moves somebody is a command of each room it stands in (`askWays.ts`), behind `monster-here`. Todo 20261024-0804-01 |
 * | 74 | **A room's resident keeps its clock with no `GameLimit`.** `ownClock` kept `Monsters.RegenTime` only where `GameLimit` is above zero, the lair slot's rule, but a resident placed by `Rooms.NPC` comes back through `NPCRegenSlot`, which reads the clock in both branches (`RegenSlot.cs:144-215`). gmud.zip has no `GameLimit` column, so 326 residents lost theirs; pmud's healer and practice dummy and stock's practice dummy did too. `BuiltMob.nr` and `BuiltMobRow.nr` carry it where `rt` does not, read for a resident only: 9 of gmud.zip's are lair rows too (the gravedigger), and a lair stays on the room's delay, as stock's minotaur does. Todo 20261021-0855-03 |
 * | 75 | **An item stops a room's spell only where it stops every way in.** `resolveHazard` put every `failitem` in `hz.av`, and `hazardAvoided` made the whole spell free for its carrier, but a `failitem` fails its own line and the server tries the next. Crystal Lake's `sea 1`–`sea 3` (block 9358) fail their first line for a log raft or a wooden skiff, and `maxlevel 49:checkitem 690:random 9445` teleports the raft's carrier on about two entries in three, so a raft in the pack walked 15 lake rooms that move you. `hz.r` replaces `hz.lv` and `hz.av`: per effect, each way in as `[min, max, ...failitems]`, `null` for an unbounded level, absent where a way reaches everybody (`hazardReach.ts`); `avoidedBy` is derived on reading. A `checkitem` or `takeitem` line is taken to run for anybody. On pmud.zip 11 room spells over 1,849 rooms change what stops them outright: the three seas (390) and the two desert spells (979), where the sunstone wristband still takes off desert spell 2's teleports, and the triggers' manhole, which was never holdable |
 * | 76 | **A spell check stops its own line too.** `checkspell` and `failspell` fail the line while the spell is up, as `failitem` does for an item, but `hz.sp` named every spell met as stopping the whole room spell. Each way in now carries the spells it fails on, `[min, max, failitems, wards]` (`hazardReach.ts`), and `avoidedBySpell` is derived on reading like `avoidedBy`. What takes part of a spell off is read per effect at the character's level (`hazardStoppers`): the route's *Carry* list, the fetch, the way carrying what stops it and the Room card's *Stops part of it* name the sunstone wristband for desert spell 2's teleports |
 * | 77 | **A room's own spell can be a way.** The server casts it on everyone in the room each spell tick, and an instant one as they walk in (`TimedEventManager.spellTick_Fire`, `Player.cs:765`), and `spellHazard.ts` read one that moves somebody as a hazard and nothing else, so the class passages behind 17/3247's training key, the Deep Black Pit's drop to the Platform of Stars, the Sandstone Cavern's fall and Crystal Lake's way aboard the Ancient Galleon led nowhere: 97 of pmud.zip's rooms were unreached with every gate open. `WorldRoom.spellWays` carries each landing and draw with its share of ticks and its line's gates (`spellWaysOf`), and the way is waited out standing in the room (a `room-spell` requirement). The router opens none where the spell wounds or a carried item stops the landing (2026-12-24, `commandWays.ts`): the Sandstone Cavern's fall is no way. Todo 20261024-0804-01 |
 * | 78 | **An item used in a room can land by chance.** `landingsOfItems` reads the first stated `teleport` of an item's chain, so the obsidian talisman, whose spell runs `roomitem 802` then `random 1092` (65% a draw of spell 434 over 1/2417–2430, 10% the talisman taken), had no landing, and five labyrinth dead ends and the rooms behind them were unreached with every gate open. A use with no stated landing is read through `scriptLandings` as a room command, `use <item>` behind carrying it, in each room holding every item its run wants lying there (`itemWays.ts`). Todo 20261025-0750-01 |
 * | 79 | **Whose blows meet `Prev`, and what a worn item takes off its wearer.** `sideOf` read a monster as evil only off a disposition, so a stationary NeutralEvil or LawfulEvil one (`passive`) met no `Prev` and the sheet's `AC vs Evil` never reached its roll. `BuiltMob.ev` folds `isEvilAlignment` over the name's rows as `ep` folds the cost. And `Items.NegateSpell-0..9` was never read, so the large silvery cross's drain life and the gazes a sunstone wristband stops were charged in full; `BuiltItem.neg` carries them for `spellWard.ts`. Todo 20261027-2322-01 |
 * | 80 | **How many of a limited row may be up at once.** A lair slot takes a row on its own clock only while fewer than `GameLimit` of it are alive across the realm (`RegenSlot.cs:69`), but the limit was not carried, so the Hunting card filled every slot of Paradigm's Webbed Lair with its crowned spider (2,600 health, limit 1, 15 hours) and left the lair out as deadly while Festus hunted its horned spiders there at 3.1M an hour. `BuiltMob.gl` and `BuiltMobRow.gl` carry it where `rt` is written, folded as `rt` is (`gameLimit`). 622 of pmud.zip's limited rows allow one, the rest up to 100; gmud.zip has no `GameLimit` column and carries none |
 * | 81 | **A room spell's gates on who you are stay on its ways in.** `spellHazard.ts` followed every gate at full weight and kept only level, `failitem` and the spell checks, so the Arlysian Temple's altar (`nomonsters:evilaligned 40:cast 1135`, 75 a tick) read as hurting a good Festus with Pastor Lander standing there, and the session walked him out. Each way now carries the alignment, class, race, ability, lives and room gates ahead of it (`HazardReach.gates`, a fifth tuple element), and `hazardFor` drops a way a gate is read as failing. The White Forest (`white forest noise`, 110 rooms) no longer burns or moves a Good or Saint character. Todo 20261113-1105-01 |
 * | 82 | **A room the stock database leaves unnamed.** Stock v1.11p ships 134 gang house rooms (map 15) with `Name` blank, so `WorldGraph.byName` held them under `""`: a room block's `Entrance Silver House Room` matched nothing, goto never listed them and `rm` placed nobody. `resources/world/blank-room-names.csv` names them (`blankRoomNames.ts`) where the database's own name is blank. The names are Paradigm's for the same rooms (the ten houses are identical in both), except the ten Main Road shops 15/973-982 and the eight in-house shops, which the 1.11p server prints as `Shop <Colour> House Room` (live captures of Soul and Yang; Paradigm says `<Colour> Road Shop` and `<Colour> House Shop`). Only the Main Road shops and Silver's are captured; the other seven in-house shop names follow Silver's |
 * | 83 | **Paradigm's name for a room the server names another way.** MegaMUD's room list is tied to Paradigm's names (`resources/rooms/megamud.yaml`), and an entry is kept only where the realm's room at that address has that name, so on stock v1.11p the ten Main Road shops (`MRSS`, *Main Road Shop, Silver House*, at `Silver Road Shop 15/980`) were left out: the room prints `Shop Silver House Room`. The `paradigm` column of `blank-room-names.csv` names the 18 rows that differ, written as `pn` where the database's name is blank, read as `WorldRoom.paradigmName`, which `RoomNicknames` also fits against |
 * | 84 | **The spelling the server runs, typed first.** A block's lines were read in stored order, and the quest step, the item's source and the room's command each type the first phrase, so the Phoenix quest typed `get roots` in the Earthy Cave (9/500), which MajorMUD v1.11p reads as its own get command: no cave roots. `cut roots` on the same block 1446 hands them over (the user, live, 2026-11-27), and `TYPED_FIRST` (now `typedFirst.ts`) reads its line first |
 * | 85 | **The catacombs' fork, aimed.** The hidden exits the titanium fork opens list `use fork <direction>`, `use titanium fork <direction>` and `aim fork <direction>`, and MajorMUD v1.11p opens the way only for `aim fork` (the user, live, 2026-11-27), so the walk typed a phrase that did nothing. `TYPED_FIRST` (`typedFirst.ts`, now read by the exit column readers as well as `readLines`) puts `aim fork` first, over 158 such exits |
 * | 86 | **The tables the hunting simulator reads.** The Hunting grounds card priced a lair from the stat sheet and the weapon, with no armour, no monster's energy or backstab defence and no spell's own roll, so it could not say what a change of gear is worth. The header's `hunt` (`huntIndex.ts`, `src/shared/huntData.ts`) carries MMUD Explorer's columns as they are stated, zeros included: classes, races, every wearable item, every monster a lair makes with its attack slots, the spells those and a character cast, and the `Lairs` groups split into the places they cover (rooms of one group more than 20 apart are two places) with the other places within 6 rooms. Absent for a database with no `Lairs` table |
 * | 87 | **A cell the export got wrong.** The Paradigm export's Dais 12/2231 lacks the pearl, west lever 2 of the six that open 12/2227's west wall, and holds east lever 2 (onyx) twice, so the converter found 5 of 6 and left the exit with no levers. `resources/world/room-corrections.csv` (`roomCorrections.ts`) replaces a `Rooms` cell before any reader sees it, where map, room, name and the exported text all match; the pearl rests on MegaMUD's recorded path `SDTDCTNS.mp` |
 * | 88 | **The monsters and rooms the hunting simulator had no row for.** The header's `hunt` listed only the monsters a lair makes, and only lair places, so a room's own monster and a room timed refilling with no lair (the Newhaven Arena) could not be rated beside the lairs. `hunt.monsters` is every monster in the game, and after the lair places `hunt.lairs` has a row for each room that places a monster paying experience on a stated clock (`huntOneRoom.ts`, `via: 'resident'`, `g` `npc-<map>-<room>`, its `RegenTime` in minutes). A header older than this is not read for the simulator (`HUNT_FORMAT`) |
 * | 89 | **What a player's own spell makes.** The supply's runs held a monster's spell and an item's, and no spell a player casts, so the light ball (`Items` 1085) had a name and no row: its one source is illuminate, whose text block 4012 is `giveitem 1085`, in stock MajorMUD and gmud.zip. A carried one had no kind and no reach, and `AutoLight` answered *no light source in your inventory* over it. A spell with a magery type and a casting word (`BuiltSpell.mt` and `short`, the spells a class learns) is a run `{ k: 'cast', sp }` with what one cast makes, which gives each item it hands over a row and a source |
 * | 90 | **What a script takes before it hands an item over.** `BuiltItem.from` carried the owner, the words and the price, and no item the line asks for first, so a plan sent Festus to `ask sleazy shopkeeper brooch` for the glowing key without the opal brooch the line takes (`takeitem 811 1368:giveitem 808`, Paradigm 8/486, 2026-12-11). `BuiltItemFrom.t` is the items taken ahead of the first handing over and `c` the items only checked for; the plan fetches them first (`navigation/sources.ts`, `wantedFirst`) |
 * | 91 | **A room on a timer.** The realm runs a timer on the first floor of the Great Pyramid (12/1800 to 12/1920, 121 rooms, the same in stock MajorMUD and Paradigm), and a walk led through it stopped for a rest and for a member's `@wait` (Festus leading Cretin, 2026-12-12). `resources/world/keep-moving-rooms.csv` (`keepMovingRooms.ts`) names them, joined by map, room and name as the protected rooms are: `WorldRoom.keepMoving`, where no rest is taken and nothing waits for the party's health or mana |
 * | 92 | **A door the room's own spell opens.** On the Great Pyramid's door floor (12/2002 to 12/2051, the same in stock MajorMUD and Paradigm) every `Door [1000 picklocks/strength]` was read as a wall, so a walk from 12/2002 to the room above the sphinx (12/2052) was planned through 12/2004's south door, which nothing opens, and refused as locked (Festus, 2026-12-11). The floor's spell 700 runs `random 2529` ten times a tick, a table of 53 `remoteaction <room> 0 0 <exit>` lines, and the server opens a `Door` a `remoteaction` names outright, from both sides. `BuiltExit.o` is the share of ticks that open the door for whoever stands on that side (`navigation/spellDoors.ts`, 104 sides in 49 rooms), read as `Requirement.spellOpens`; the router prices the wait and the walk tries the door again until it opens |
 * | 93 | **A spell cast on another player only.** `Spells.Targets` 0 is the server's `User`, and it was left out like every zero, so `annointed hands` read as a spell the realm cannot name, which a self heal may use: Auto Choose sent a bare `anno` and the server answered `You must specify a target for that spell!` each time (GitHub #17, 2026-12-17). `BuiltSpell.tg` keeps 0, read as `player` (`spellTargeting`); 65 rows in stock MajorMUD and 73 in Paradigm hold it |
 * | 94 | **A fare a text exit takes.** Stock 16/637's `go wellspring` and `go fountain` read as free, and the router sent Soul through the wellspring to the king crab, though it takes a runic coin each trip (the user, 2026-12-18). `room-corrections.csv` writes `[Toll: 10000]` after the words and `parseInstruction` reads it as a copper gate, judged against the fare share as any fare is |
 * | 95 | **Where a script always lands whoever it is cast on.** The vine bridge's trap (16/1206 east, spell 851) runs `random 2776`, six lines each a `teleport` to a mud pit and `cast 850`, `fall from bridge` at 80–150, and a script that moves anybody was read as a wall, so the walk from the wreck to the Large Mound bought a skiff and went through Tasloi Village, where Cretin hung up at 12% health (2026-12-18). `BuiltSpell.dw` is the map, each room with its share of tries and the spells the run casts (`scriptDraw`), read as a draw with its hit (`drawAfter`), or a teleport where it is one room; 12 spells in Paradigm on 42 exits (the bridge, the Great Pyramid's fourth floor, 14/10023's `study`), 5 in stock on 41 |
 * | 96 | **A way walked one fixed way.** On the Great Pyramid's fourth floor (12/2052 to 12/2076, the same in stock MajorMUD and Paradigm) the way in (12/2058 w, spell 735, block 2687) lets through only a character carrying spell 734, which the way out (12/2072 s, spell 733) casts, and sends anybody else to a random room; no exit can say what the character carries, so the router walked `e,e,n,n,n,w,s,u` from 12/2052. `resources/world/pinned-ways.csv` (`pinnedWays.ts`) names the first room and its moves, joined by map, room and name as the protected rooms are: `WorldRoom.pinnedWays` (`pw`), walked as one way by the router (`navigation/pinnedWays.ts`) |
 * | 97 | **A gang house's inner rooms by the names the stock server prints.** Format 82 gave the 106 rooms of the ten houses that are neither an entrance nor a shop Paradigm's names (`Violet House Room`, `Violet House Vault`, `White House Room, Upstairs`), and the 1.11p server prints `Normal Violet House Room` and `Vault Violet House Room` (Yang on Omniverse, 2026-12-20, 22 and 2 blocks; Soul's `Normal Blue House Room`, 31), so no room block inside a house matched and the Map card never placed the character there. `blank-room-names.csv` names them `Normal <Colour> House Room` and `Vault <Colour> House Room` with Paradigm's in the `paradigm` column. Only Violet's vault and the Violet and Blue rooms are captured; the six upstairs rooms of White and Gold carry nothing in the database that tells them from a normal room and take the normal name. The vault finder reads Paradigm's name (`ganghouseVaults.ts`) |
 * | 99 | **An item's accuracy, below zero and on armour.** `Items.Accy` was written for weapons alone and only above zero, so a halberd's -5, a tower shield's -6 and a golden belt's +2 were shown nowhere and weighed nothing. The server loads the column as the item's Accuracy row (`ItemType.cs:83`), and `BuiltItem.ab` carries it as that row for every item (`itemAbilityPairs`); `wpn.acc` is gone. 261 items in stock MajorMUD state one, 72 of them below zero; 479 and 123 in Paradigm. 98 is taken by unmerged routing work |
 * | 100 | **A text block the export left out.** Both GreaterMUD exports drop a block named only by a `failspell`, so Paradigm's desert spells 683 and 684 had no damage figure: a leader never asked the party about waterskins, and Brakkle was led into the desert without one (2026-12-27). `resources/world/block-corrections.csv` (`blockCorrections.ts`) adds blocks 2654 and 2659 with the text stock v1.11p holds, where the block is absent and the one naming it reads the same: 13 a tick, stopped by a waterskin or the sunstone wristband |
 * | 101 | **What attacking one row costs.** `BuiltMob.ep` was folded over a name's rows and never narrowed by the room, so every `giant rat` in the Newhaven dungeon was refused at Hostile / Aggressive Only for row 1116, a Good one that lives in one cavern (1/2216), while rows 1 and 109 cost nothing (Yang, 2026-12-27). `BuiltMobRow.ep` marks the rows that cost, read as `WorldMobRow.costsAlignment` |
 * | 102 | **What a room's spell does to the floor is no harm.** `spellHazard.ts` marked any effect it cannot price as unread, `droproomitem` and `clearitem` among them, so Paradigm's `cleric quest item place` (block 3309, `failitem 349:failroomitem 349:droproomitem 349`, which leaves a black flail in the cleric's tomb, 1/2258) read as a harm that carrying the flail stops, and the route to the Cleric Spirit fetched one first (Ray, 2026-12-30). 15 class tombs in pmud.zip and gmud.zip, and `tapestry check` over 38 rooms in all three databases, no longer carry a hazard; `enigma summon`, `branch check` and stock's `hydra boss check` keep their summons and lose the unread mark |
 */
export const REALM_FORMAT = 102;

/**
 * The slowest room-spell way the file keeps (format 77), in ticks expected:
 * the river's sweep at 143 would quadruple the ways for 1,170 rooms of hazard,
 * and every line kept was 20 MB. `world.spellWayTicks` can only lower it, when
 * the world loads (`spellWays`).
 */
const SPELL_WAY_KEPT_TICKS = 100;

/**
 * What `build-world.mjs` says about a world it is bundling: which of the two
 * it is, and the archive it read. The runtime conversion path passes nothing —
 * a player's realm is named after its file and recognised by nothing else.
 */
export interface ShippedBuild {
  world: ShippedWorld;
  archive: ArchiveIdentity;
}

/**
 * A file's identity by content: its name, its size and the SHA-1 of its bytes.
 *
 * Read by the build script for the archive it bundles, and by `RealmLibrary`
 * for a database a player names, so the two can be compared. The size is
 * cheap and is checked first; the hash is what settles it.
 */
export function identityOfArchive(file: string): ArchiveIdentity {
  const bytes = fs.readFileSync(file);
  return {
    name: path.basename(file),
    size: bytes.length,
    sha1: crypto.createHash('sha1').update(bytes).digest('hex')
  };
}

/** The ten directions, in the column order every export of this table uses. */
export const DIRECTIONS = ['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'U', 'D'] as const;

export interface BuiltRealm {
  /** The gzipped JSON-lines body, ready to write. */
  lines: string[];
  header: {
    v: number;
    source: string;
    rooms: number;
    generatedAt: string;
    items: BuiltItem[];
    mobs: BuiltMob[];
    shops: BuiltShop[];
    spells: BuiltSpell[];
    races: BuiltRace[];
    classes: BuiltClass[];
    /**
     * The database's own account of itself — format 21, the `Info` row whole.
     *
     * Absent when the file has no `Info` table or its row is empty, which is
     * the honest answer for a derivative that dropped it: a realm that cannot
     * say what build it is does not get given one.
     */
    build?: RealmBuild;
    /**
     * Which lineage's arithmetic this data set belongs to, read from `build`.
     *
     * Written out rather than re-derived on load so that the *conversion* is
     * where the reading happens — one place, versioned by `REALM_FORMAT`, so a
     * change to how the family is read reconverts every player's realm instead
     * of quietly disagreeing with the file already on their disk. Absent when
     * the database does not say, which is never a fallback to the other family.
     */
    family?: RealmFamily;
    /**
     * Which of the two bundled worlds this is, and the archive it was built
     * from — format 27, written only by `build-world.mjs`. A realm a player
     * converts carries neither: it is theirs, named after its file.
     */
    world?: ShippedWorld;
    archive?: ArchiveIdentity;
    /**
     * Every item name the realm has, for recognising one in a line of text.
     *
     * Deliberately separate from `items`, which is the *detail* index and is
     * kept narrow on purpose — about a hundred keys some exit references, plus
     * what the shops stock. That narrowness is right for "what is this worth,
     * what does it weigh"; it is wrong for "is this a thing", and the two were
     * the same list. `You notice large sign, small sign here.` — the realm's
     * own furniture, sold by nobody and needed by no exit — was therefore not
     * recognised as items at all, so the two things named in a room the
     * character was standing in were the two words on the line that could not
     * be clicked. Names alone: 2,559 of them is 41KB, where the whole detail
     * table would be an order of magnitude more for facts nothing asked for.
     */
    itemNames: string[];
    /**
     * The realm's quests, assembled from its text blocks. See `indexQuests.ts`.
     *
     * Empty for a realm with no `TBInfo` table, and for one whose blocks chain
     * no ability — which is the honest answer for a derivative that scripts
     * nothing, rather than a promise of a book with nothing in it.
     */
    quests: Quest[];
    /** What the realm makes and how often its tables say (format 56). See `supplyIndex.ts`. */
    supply: BuiltSupply;
    /** The hunting simulator's tables (format 86). Absent where the database has no `Lairs`. */
    hunt?: BuiltHunt;
  };
  /** Counts worth reporting, and worth refusing an empty realm on. */
  stats: {
    rooms: number;
    withExits: number;
    withInstructions: number;
    /** Rooms that answer a typed word, from `Rooms.CMD`. */
    scripted: number;
    /** Rooms holding a lever — a direction column that is not an exit. */
    levered: number;
    /**
     * Levers dropped because several of the room's own commands answer to the
     * phrase, so which one opens the exit is not a thing the data says.
     */
    ambiguousLevers: number;
    /** Action-gated exits whose every lever is pulled in the room they leave. */
    openableHere: number;
    items: number;
    mobs: number;
    shops: number;
    spells: number;
    races: number;
    classes: number;
    itemNames: number;
    quests: number;
    questSteps: number;
  };
}

export interface BuiltItem {
  id: number;
  n: string;
  shops?: string[];
  mobs?: string[];
  /**
   * Where a script hands one over — format 39. See `itemsInReach`.
   *
   * The third answer to *where does this come from*, beside the shop that
   * stocks it and the monster whose `DropItem-n` names it, and the only one
   * that is not a column: a realm hands its quest components over in a text
   * block, run by a word said to an NPC, a word said in a room, or a monster's
   * death. Absent for the great majority; written for 46 of the stock realm's
   * items and 47 of Paradigm's.
   */
  from?: BuiltItemFrom[];
  /**
   * Where **using one** puts the character, as `map/room` — format 40.
   *
   * Not a column: `Items.Abil-n = CastsSp <spell>`, that spell's `TextBlock`,
   * and a `teleport <room> <map>` step inside it. Derived at build time
   * because the middle hop is `TBInfo`, which does not ship
   * (`landingsOfItems`). Written for the handful of items that are doors —
   * the potion of levitation is the only entrance the Catacombs have, and the
   * exit table says nothing about it.
   */
  lands?: string;
  /**
   * The rooms using it works in, as `map/room` — format 41.
   *
   * Absent where the chain carries no `roomitem` guard, which means *wherever
   * you stand* (the recall tokens). Never empty: a guard the realm places
   * nowhere drops `lands` with it, because a way this converter cannot
   * describe is not one to offer. See `landingsOfItems`.
   */
  landsFrom?: string[];
  /** The copper a use takes from cash on hand — format 59. See `ItemLanding.fare`. */
  fare?: number;
  /**
   * What the realm charges for one, before a shop's markup.
   *
   * Carried because the client can then answer "what is this worth" without
   * spending a command on `appraise` — the standing rule of the world layer:
   * asking the server for something the shipped data already knows is a command
   * spent for nothing (docs/greatermud/rooms-and-items.md). Zero is the realm
   * valuing it at nothing (format 64); absent is unknown.
   */
  price?: number;
  /**
   * `Items.Currency`, the coin `price` is counted in (format 47): 1 silver,
   * 2 gold, 3 platinum, 4 runic. Written only where not copper, so absent on a
   * file of format 47 or later is copper, and on an older one is unknown.
   */
  cur?: number;
  /** What it weighs, in the units the status line's encumbrance is counted in. */
  enc?: number;
  /**
   * `ItemType`, kept as the realm's number rather than a word.
   *
   * The word is `shared/items.ts`'s reading of the number and may be
   * corrected; the number is what the realm said. Absent when the column is
   * missing, never defaulted — a derivative without it names no kinds.
   */
  type?: number;
  /** `Worn`, the realm's number. Absent when zero. */
  worn?: number;
  /** A weapon's `Min`, `Max`, `Speed`, `StrReq`, `WeaponType`. Only when `type` is a weapon's. */
  wpn?: { min: number; max: number; spd?: number; str?: number; kind?: number };
  /** Armour's `ArmourClass`, `DamageResist`, `ArmourType`. Only when `type` is armour's. */
  arm?: { ac?: number; dr?: number; kind?: number };
  /**
   * `UseCount`: how many times the item may be used, and **`-1` for
   * unlimited**, which is written out rather than dropped — format 25.
   *
   * It used to be dropped, on the reasoning that a card showing `-1 uses` is
   * nonsense. That is true of the *display* and it cost the fact: absent then
   * meant both *the realm says nothing* and *the realm says for ever*, which
   * are opposite answers to the one question that decides whether invoking an
   * item is free. Thirty-nine items in the shipped realm are unlimited-use
   * spell casters — nine of them weapons that cast a sixty-tick bless — and
   * every one of them read as *unstated*.
   *
   * `0` is still left out: it is the realm's empty cell, not a count.
   */
  uses?: number;
  /** `Retain After Uses`: a charged copy is kept at none left, not destroyed. Only when true. Format 62. */
  ret?: 1;
  /**
   * `Abil-n` / `AbilVal-n`, the realm's effect system — format 12.
   * An item's `Accy` column is the Accuracy row among them (format 99, `itemAbilityPairs`).
   *
   * `[id, value]` pairs in the realm's own numbering, decoded by
   * `src/shared/abilities.ts` at the point of display rather than here: the
   * numbering is stable and the *reading* of it is a claim from another
   * client's source that may be corrected, so what is written to disk is the
   * realm's own answer and never an interpretation of it.
   *
   * Only pairs the ability table can name are kept — `abilityIsNotable` is
   * deliberately **not** the filter, because that is a display judgement and
   * this is the file every future card reads. Empty slots (`Abil-n = 0`) are
   * dropped: an item with `Abil-3 = 0` has three effects, not four.
   */
  ab?: Array<[number, number]>;
  /**
   * `ClassRest-0..9` and `RaceRest-0..9` — who may use it. Format 15.
   *
   * Their own columns, and nothing to do with the `Abil-n` pairs: `ClassOk`
   * (ability 59) is a separate question the realm answers separately, and the
   * two disagree wherever both are stated. Row ids in `Classes` and `Races`,
   * kept as the realm's numbers for the reason `ab` is — the *reading* is the
   * client's and the number is the realm's. Zero is the empty slot.
   */
  cls?: number[];
  race?: number[];
  /** `MinLevel` (ability 135), lifted out of `ab` because it gates rather than describes. */
  lvl?: number;
  /**
   * `Items.Gettable` — **0 when the realm refuses to let it be picked up**.
   * Format 18.
   *
   * Written only for the refusal, because that is the fact worth carrying:
   * 2,594 of the shipped realm's 2,639 items are gettable, so writing the
   * ordinary answer would be a byte per item to say nothing. Absent is
   * gettable, which is also the right answer for a derivative realm without
   * the column — refusing to loot on an absent column would be the client's
   * ignorance stopping an automation that works.
   */
  ngt?: 1;
  /** `Items.Not Droppable`, written only when true. Format 18. */
  ndr?: 1;
  /** `Items.Limit` — how many may exist at once. Format 18. */
  lim?: number;
  /**
   * `NegateSpell-0..9`: the spell ids a worn copy takes off its wearer
   * (`Spell.Cast`, `ItemType.DoesNegateSpell`). Format 79.
   */
  neg?: number[];
}

/**
 * A shop, and what the realm says it stocks.
 *
 * A shop is a property of a *room* — `Rooms.Shop` holds the number — so this is
 * what turns "you are standing in a shop" into "you are standing in a General
 * Store that sells a torch, a lantern and a crowbar". Which is the whole point:
 * the alternative is typing `list`, and a command is the scarce resource.
 *
 * **Stock is item ids, not names.** A name here would be a second copy of a
 * string the item index already holds, 1,386 times over, and two copies of a
 * name are two things that can disagree.
 */
export interface BuiltShop {
  id: number;
  n: string;
  /** Item numbers, in the order the realm lists them. */
  items: number[];
  /** Percentage the shop adds to the base price, when it states one. */
  markup?: number;
  /** `MinLVL` — the lowest level this place serves. Format 35. */
  min?: number;
  /** `MaxLVL` — the first level it no longer serves. Format 35. */
  max?: number;
  /** `ClassRest` — the one class id it is restricted to; absent means anybody. Format 35. */
  cls?: number;
  /**
   * `ShopType`, the realm's number. Sampled: 5 temple, 6 tavern, 7 bank, 8
   * training room, 9 inn, 10 an ordinary shop; the rest are placeholders,
   * gang and deed shops. The legacy client's `shopTypes.coffee` names the
   * same numbers. Kept as the number; `WorldGraph` turns it into a word.
   */
  t?: number;
  /**
   * Format 50: the items only on slots the realm never restocks (`Max`,
   * `Amount` or `%` zero; `Shop.FillShop` stocks only a slot whose
   * `RegenAmount` is above zero). The counter buys them and sells only what a
   * player sold it: every Recycler Shop is all of these.
   */
  idle?: number[];
}

/**
 * A spell the realm knows.
 *
 * The reference a MegaMUD-era player kept on paper: what it costs, what it
 * needs, how long it lasts. Every row with a name is kept rather than a subset,
 * because unlike an exit's key there is no way to know in advance which spell
 * somebody will want to look up.
 */
export interface BuiltSpell {
  id: number;
  n: string;
  /** The abbreviation the realm accepts in place of the name. */
  short?: string;
  /** Level required to cast it. */
  level?: number;
  mana?: number;
  energy?: number;
  /** Duration, in the realm's own units. */
  dur?: number;
  /**
   * `Spells.Diff` — format 22. Signed; see the write side for why.
   *
   * Short, like every key here, because this file is 55,806 lines of JSON and
   * a full word per spell is a megabyte for nothing.
   */
  dif?: number;
  /** `Spells.AttType`, as stated — the element (format 34). */
  at?: number;
  /**
   * `Abil-n` / `AbilVal-n` — format 14, and the same pairs an item carries.
   *
   * Written verbatim, decoded by `src/shared/abilities.ts` at the point of
   * display. See `abilityPairs`.
   */
  ab?: Array<[number, number]>;
  /**
   * `MinBase`–`MaxBase` — how much the spell does before level scales it, and
   * the columns a spell's numbers actually live in. Format 16.
   *
   * Written because the `Abil-n` row names *what* a spell affects and often
   * says nothing about how much: `way of the owl` is `M.R.` with `AbilVal 0`
   * and a power of 10, and the card read `M.R. 0` off the column the realm
   * genuinely holds a zero in. 1,410 of 1,990 spells state a power.
   */
  pw?: [number, number];
  /** `Cap` — the ceiling the scaling reaches. 508 spells. */
  cap?: number;
  /**
   * `Spells.Targets` — who the realm lets this spell be cast on. Format 17.
   *
   * The realm's own number, written verbatim and read by
   * `spellTargeting` in `src/shared/spellcraft.ts`, for the reason
   * `ab` is written verbatim: the *reading* of an enum this database
   * writes down nowhere is a claim that may be corrected, and a
   * correction must not require every realm to be converted again.
   * Written at `0` too since format 93: the server's `User`, one other player.
   */
  tg?: number;
  /** `[MinIncLVLs, MinInc]`, and the `Max` and `Dur` pairs beside it. */
  mig?: [number, number];
  mag?: [number, number];
  dug?: [number, number];
  /**
   * `Spells.TypeOfResists` — format 20, verbatim, for the reason `tg` is.
   * Omitted for `0`, the realm's *never resisted*, which reads back as the
   * cast that lands.
   */
  res?: number;
  /**
   * What this spell does to somebody standing in a room that casts it, and
   * what stops it — format 30. Written only for the spells rooms actually
   * cast, and only where the chain reaches harm, a relocation or something
   * this client cannot read. See `spellHazard.ts`.
   */
  hz?: BuiltSpellHazard;
  /**
   * Its script's lines in order (`scriptLines`), for a spell whose script can
   * move whoever it is cast on. Format 54: the pyramid's arches.
   */
  st?: ScriptLine[];
  /**
   * Where that script always lands whoever it is cast on (`scriptDraw`,
   * format 95): the map, each room with its share of tries, and the spells
   * the run casts on them.
   */
  dw?: { m: number; r: Array<[number, number]>; c?: number[] };
  /**
   * `Spells.Magery`, the magery type a class must have to learn it, and
   * `MageryLVL`, the least magery level (format 55). Omitted for 0: type 0
   * is any class's, level 0 asks for none.
   */
  mt?: number;
  ml?: number;
  /**
   * Who one cast brings into the caster's room (format 60, `spellSummons`):
   * a pick per Summon modifier, a script's `summon`, the spell a chain ends in.
   */
  sm?: BuiltPicks;
  /** Takes every spell off whoever it is cast on (format 63, `spellNegates`). */
  ng?: 1;
  /** Where a reached script teaches it (`learnspell`), as `BuiltItem.from` (format 68). */
  from?: BuiltItemFrom[];
}

/**
 * A room spell's effect on whoever is in the room, resolved at build time.
 *
 * Short keys like every other row in this file, which is tens of thousands of
 * lines of JSON. `d` is hit points a tick; `av` the items that stop it; `sp`
 * the spells that do; `tp` that it moves the character; `u` that the chain ran
 * into something the reader could not follow — which is discouraging, never
 * reassuring.
 */
export interface BuiltSpellHazard {
  d?: number;
  tp?: 1;
  /** 1 when the chain can put a monster in the room. Format 31. */
  sm?: 1;
  u?: 1;
  /**
   * Each effect's ways in, where any is narrower than *everybody* — format
   * 81: `[min, max, failitems?, wards?, gates?]`, `null` for an unbounded
   * level. An effect absent here reaches everybody. See `HazardReach`.
   */
  r?: { d?: BuiltReachWay[]; tp?: BuiltReachWay[]; sm?: BuiltReachWay[]; u?: BuiltReachWay[] };
}

/** One way in to a hazard's effect on disk: the level band, the items whose carrier it fails on, the spells whose being up fails it, the gates on who and what is in the room. */
export type BuiltReachWay =
  | [number | null, number | null]
  | [number | null, number | null, number[]]
  | [number | null, number | null, number[], number[]]
  | [number | null, number | null, number[], number[], Gate[]];

/**
 * One row's fighting profile on disk — format 20 — in the compact shape the
 * rest of the file uses. `a` is the attack slots, each `[1, chance, accuracy,
 * min, max, energy, hitSpell]` for a blow or `[2, chance, spell, castChance,
 * level, energy]` for a cast in a blow's place; `c` is the between-round
 * spells, each `[spell, chance, level]`. Both omitted when empty; a row with
 * neither is not written at all. `readProfiles` in `Catalogue.ts` is the reader.
 */
export interface BuiltProfile {
  a?: number[][];
  c?: number[][];
}

/**
 * A race the realm offers, and the six stat ranges that distinguish one.
 *
 * The `Races` table is thirteen rows, and every one of them is a word the wire
 * prints on `look <player>` and in a gang listing — `Soul is a thin, moderately
 * built **Human Warrior**`. It was never indexed, so the two words that say
 * most about what somebody can do were the only ones on that line the client
 * could not answer a question about.
 *
 * The stat pair is a **range**, minimum to maximum, and both ends matter: the
 * minimum is what the race starts at and the maximum is the ceiling it can ever
 * train to, which is the number that decides whether a Half-Ogre Mage is a
 * plan or a mistake.
 */
export interface BuiltRace {
  id: number;
  n: string;
  /** `[minimum, maximum]` per stat, omitted where the realm states neither. */
  int?: [number, number];
  wil?: [number, number];
  str?: [number, number];
  hea?: [number, number];
  agl?: [number, number];
  chm?: [number, number];
  /** Extra hit points per level, over what the class gives. Absent when none. */
  hpPerLevel?: number;
  /**
   * The experience multiplier, as a percentage: a race on 150 needs half again
   * as much experience per level as one on 100. Kept verbatim — the realm's own
   * number, not converted, because nothing here has measured what it scales.
   */
  expTable?: number;
  /**
   * `Abil-n` / `AbilVal-n` — format 14, and the same pairs an item carries.
   *
   * Written verbatim, decoded by `src/shared/abilities.ts` at the point of
   * display. See `abilityPairs`.
   */
  ab?: Array<[number, number]>;
}

/**
 * A class the realm offers.
 *
 * Fifteen rows, and the other half of `Human Warrior`. Only the fields whose
 * meaning is settled are carried: `MinHits`/`MaxHits` are **not**, because the
 * first is larger than the second in all fifteen rows (`7-4`, `5-3`) and
 * nothing read so far says which way round they are — a hit-dice range printed
 * backwards is a claim the realm data does not make. `MageryType` is carried
 * since format 55, read as the server's `SpellMageryType`.
 */
export interface BuiltClass {
  id: number;
  n: string;
  /** Experience multiplier as a percentage, as on a race. */
  expTable?: number;
  /** Magery level, 1–3. Absent for a class that casts nothing. */
  magery?: number;
  /** How well it fights, on the realm's own 1–7 scale. */
  combat?: number;
  /** `WeaponType`: which weapon kinds it may wield (4, 7, 8, 9). Format 48. */
  wpn?: number;
  /** `ArmourType`: the heaviest armour kind it may wear, `ARMOUR_TYPE`'s code. Format 48. */
  arm?: number;
  /** `MageryType`: the spells it may learn, 0 for none but a spell of type 0. Format 55. */
  mt?: number;
  /**
   * `Abil-n` / `AbilVal-n` — format 14, and the same pairs an item carries.
   *
   * Written verbatim, decoded by `src/shared/abilities.ts` at the point of
   * display. See `abilityPairs`.
   */
  ab?: Array<[number, number]>;
}

/**
 * A monster the realm can name a maximum health for.
 *
 * Keyed by **name**, because a name is all the wire ever gives: `You slash the
 * giant rat for 12 damage!` carries no number, and nothing in the stream ever
 * names a monster's record id. The realm data is keyed by id and several rows
 * frequently share a name — a `cocoon` is five different monsters between 100
 * and 250 health — so a name genuinely resolves to a *range*, and this says so
 * rather than picking one and sounding certain.
 *
 * `hp` is the low end and `hi` the high, omitted when they agree. A consumer
 * showing a bar works from the **high** end: over-stating a monster's health
 * makes it die sooner than the bar promised, and under-stating it says "nearly
 * dead" about something that is not, which is the error that gets a character
 * killed.
 */
export interface BuiltMob {
  /** Lowercased and trimmed — the form the wire produces after the article. */
  n: string;
  /**
   * The realm's own numbers for every row sharing this name. Format 9: a
   * lair names its monsters by number (`(Max 2): 781,190,`) and the number
   * is the only key the room table has for them.
   */
  i?: number[];
  /**
   * Each row in `i`, in `i`'s order, answering for itself — format 32.
   *
   * The fold above is right for a name nothing can place, and wrong wherever
   * the row *is* known: weighed by name, a 100-HP gnoll scout became the
   * 830-HP one that shares its name, and a guard post was called deadly to a
   * character it could barely hit. A lair names its rows outright (format 31)
   * and a room resolves a name standing in it to one of them
   * (`WorldGraph.resolveMobRow`), and both then want the row's own numbers
   * rather than the worst of its twins'.
   *
   * Written **only where `i` holds more than one row**: with one row the fold
   * is that row already, and writing it twice would be the same fact in two
   * places for every one of the realm's 1,300 unshared names.
   */
  rw?: BuiltMobRow[];
  /** Lowest maximum health any row with this name has. */
  hp: number;
  /** Highest, when the rows disagree. Absent when they do not. */
  hi?: number;
  /**
   * Whether it starts the fight: `h`, `g`, `e` or `p`. See `shared/mobs.ts`.
   *
   * A letter rather than a word because it is written once per name into a file
   * that ships with the client, and the word buys nothing a lookup does not.
   * Absent when the realm states neither column, which is a realm that cannot
   * answer the question rather than one whose monsters are all peaceable.
   */
  d?: string;
  /** 1 when the rows sharing this name disagree about `d`. Absent otherwise. */
  x?: 1;
  /**
   * What it is worth, and what it costs to take — format 12.
   *
   * Every one of these is a **span collapsed to the answer that cannot get
   * somebody killed**, on the rule the health span already follows and for the
   * same reason: a name resolves to several rows, and the reassuring end of a
   * range is the dangerous one to act on.
   *
   * - `ac`, `dr`, `mr` take the **highest** of the rows: the hardest to hit,
   *   the most absorbed, the most resistant.
   * - `xp` takes the **lowest**: the least it might be worth. It is `EXP ×
   *   ExpMulti` (format 65, `killPay`), what the database says a kill pays.
   * - `rgn` takes the **highest**: never claim a monster is closer to death
   *   than it is. It is per regeneration tick, and the tick is realm-wide —
   *   see `MOB_REGEN_ROUNDS` in `src/shared/mobs.ts`.
   * - `fol` takes the **highest**: assume it follows when you leave.
   * - `und` is set when *any* row sharing the name is undead.
   *
   * All absent where no row states them, which is a realm that does not say
   * rather than a monster with no armour.
   */
  ac?: number;
  dr?: number;
  mr?: number;
  xp?: number;
  rgn?: number;
  fol?: number;
  und?: 1;
  /**
   * `Monsters.RegenTime`, hours — format 36.
   *
   * The clock is the one per-row column with no fold, and `rw` is written only
   * where a name holds several rows, so for a *uniquely named* monster — which
   * is what a boss is — it reached nothing: 305 of Paradigm's 381 stated
   * clocks and 228 of stock's 311 were dropped, and the survey priced a
   * 1,500-point Gravedigger on an hour's regeneration as though it came back
   * with the skeletons around it.
   *
   * Not a span collapsed to its worst end like the magnitudes above, because
   * a clock is not a magnitude: `0` means *on the room's own clock*, so
   * `wild dog [0,0,1]` folded to its highest would price an ordinary lair row
   * at one an hour. Written **only where every row of the name agrees**,
   * silence counted as a voice — the rule `SlotLoreEntry` already follows for
   * the realm's slot words. Disagreement states nothing rather than voting,
   * and costs nothing: a name holding several rows carries `rw`, so a lair or
   * a resident still resolves its own row outright.
   */
  rt?: number;
  /** A room's resident's clock where `rt` states none (format 74, `residentClock`), folded as `rt`. */
  nr?: number;
  /** `Monsters.GameLimit` where `rt` is written (format 80, `gameLimit`), folded as `rt`. */
  gl?: number;
  /** Its `ask` table (format 72), only where every row of the name has the same one, as `rt`. */
  ak?: BuiltAsk[];
  /**
   * Its coin maxima, `Monsters.R P G S C` in `DENOMINATIONS` order (format 49).
   * The fold takes the row whose coins are worth least, as `xp` takes the
   * least exp. Absent where every coin is none.
   */
  cs?: number[];
  /**
   * What it drops, by item name, capped — format 12.
   *
   * The reverse of `BuiltItem.mobs`, which has always been built: that answers
   * *where do I get one of these* and this answers *what is in this thing*,
   * and they are the two halves of the question every MUD player asks about a
   * monster. Names rather than numbers, because a number is not something
   * anybody can act on and the item index does not carry every item.
   */
  drops?: string[];
  /**
   * `Monsters.Type`, undecoded — format 18.
   *
   * Every distinct value the rows sharing this name state, gathered rather
   * than reduced, because there is no reading to reduce *toward*. Measured
   * 2026-09-02 on the shipped realm: four values (905 / 221 / 247 / 460) and
   * none of the obvious readings survives — it does not separate named
   * characters from wandering monsters (69% of the largest value are
   * lower-case), nor greeters from mutes, nor the charmable from the rest. It
   * is carried so a later capture can decode it without reconverting every
   * realm, and read by nothing until one does.
   */
  ty?: number[];
  /**
   * The average damage a blow does, from `Monsters.AvgDmg` — format 18.
   *
   * The **highest** of the rows sharing the name, on the rule every other span
   * here follows: the reassuring end of a range is the dangerous one to act
   * on.
   */
  dmg?: number;
  /** `Monsters.CharmLVL` — the level at which it can be charmed. Format 18. */
  chl?: number;
  /**
   * The spells it casts mid-fight and on death — `MidSpell-0..4` and
   * `DeathSpell`, as realm spell ids. Format 18.
   *
   * The fact behind *avoid anything that casts a death spell*: a monster that
   * detonates when it dies is one an automation should decline, and nothing in
   * the stream says so until it has already happened.
   */
  cast?: number[];
  ds?: number;
  /**
   * How each row sharing this name fights — format 20, one entry per
   * *distinct* row profile, in the order the rows came.
   *
   * Per row and not folded, which is the one place besides `ab` this file
   * refuses to reduce, and for a different reason: `ab` cannot be reduced
   * without a display judgement, and this cannot be reduced without the
   * *character* — which of two rows is the more dangerous depends on the
   * armour class standing in front of them. `src/shared/menace.ts` folds it
   * at the moment of the decision. See `BuiltProfile` for the shape.
   */
  pf?: BuiltProfile[];
  /**
   * Whether attacking one costs ten evil points: `a` always, `s` sometimes.
   *
   * Absent means never. Its own field rather than something derivable from `d`,
   * because the two questions come apart: a `LawfulGood` monster on a gate is
   * `passive` and still charges for being hit. `s` is the case where the rows
   * sharing a name disagree — see `AlignmentCost`.
   */
  ep?: 'a' | 's';
  /**
   * Whether it is of an evil alignment (`isEvilAlignment`), so its blows meet
   * `Prev`: `a` every row, `s` some. Absent is none, or a realm that states no
   * alignment. Format 79.
   */
  ev?: 'a' | 's';
  /**
   * `Abil-n` / `AbilVal-n` — format 14. What it resists, what it ignores, what
   * it calls for help.
   *
   * **Every distinct value every row sharing the name states**, gathered and
   * not reduced — which is the one place this differs from `hp`, `ac` and the
   * rest, and deliberately.
   *
   * It matters: 100 of the 234 shared names disagree about their effects, and
   * `zombie` is three rows where one is 100% cold-resistant and another is
   * not. The first attempt folded to the maximum on the reasoning `hp` uses —
   * the reassuring end of a range is the dangerous one to plan a fight on —
   * and that is right for a magnitude and wrong for a row id. `SpellImmu 40`
   * and `45` are two different spells rather than a bigger number, and
   * `dwarven warrior` row 446 states `MonsGuards` twice in one row; a maximum
   * silently dropped one of each.
   *
   * Choosing per id would mean reading `ABILITY_SHAPE` here, and that is the
   * display judgement this file refuses to make — see `BuiltItem.ab`. So the
   * realm's own answer is written whole and the card reduces it
   * (`effectValues`), where the shape is known and a correction to it takes
   * effect without a rebuild.
   */
  ab?: Array<[number, number]>;
}

/**
 * One of the realm's `Monsters` rows, answering for itself — format 32.
 *
 * Every field here is the same column `BuiltMob` folds, taken from this row
 * alone and folded with nothing. The fold is the answer for a name nothing
 * can place to a row; this is the answer wherever something can, and the two
 * are different questions rather than two accuracies of one.
 *
 * The short keys match `BuiltMob`'s so a reader can overlay one on the other
 * field by field. Absent means *this row states no such column*, which is the
 * same absence `BuiltMob` uses and reads the same way: not zero.
 */
export interface BuiltMobRow {
  /** Index into `BuiltMob.pf`, absent for a row that states no attack at all. */
  p?: number;
  /** This row's `Monsters.Align`/`Type` reading, absent where it states none. */
  d?: string;
  /** Attacking this row costs evil points (format 101, `costsAlignment`). */
  ep?: 1;
  /** `Monsters.HP` — this row's own maximum, never a span. */
  hp: number;
  ac?: number;
  dr?: number;
  mr?: number;
  xp?: number;
  rgn?: number;
  /** `Monsters.RegenTime`, hours: a placed monster's clock (format 33). */
  rt?: number;
  /** A room's resident's clock where `rt` states none (format 74, `residentClock`). */
  nr?: number;
  /** How many may be up across the realm at once, where `rt` is written (format 80, `gameLimit`). */
  gl?: number;
  /** This row's coin maxima (format 49), as `BuiltMob.cs`. */
  cs?: number[];
  fol?: number;
  dmg?: number;
  chl?: number;
  und?: 1;
  /** This row's own `Abil-n` pairs (format 57), absent where it states none. */
  ab?: Array<[number, number]>;
  /** This row's `ask` table (format 72), absent where it has none. */
  ak?: BuiltAsk[];
}

/**
 * `1/41 (Door [1000 picklocks/strength])` → destination plus raw instruction.
 * `0` means no exit at all.
 */
/**
 * One exit as the world file writes it: where it goes, the realm's own
 * instruction, and — format 23 — the levers that open it where they are all in
 * the room it leaves from. See `RequirementAction`.
 */
export interface BuiltExit {
  m: number;
  r: number;
  i?: string;
  a?: RequirementAction[];
  /** The share of the room's own spell's ticks that open this door (format 92, `markSpellDoors`). */
  o?: number;
}

/**
 * A lever as the first pass found it, before either join.
 *
 * `in` is the room whose column held it — where it is pulled. `at` is the room
 * whose exit it opens, which is usually but not always the same one. Keeping
 * both is the whole of what makes the two joins possible, and the difference
 * between them is what decides whether an exit can be opened where it stands.
 */
interface Lever {
  in: { map: number; room: number };
  at: { map: number; room: number };
  direction: string;
  say: string[];
  /** The item the realm says must be carried to pull it. See `parseAction`. */
  item?: number;
  index?: number;
}

export function parseExit(raw: unknown): BuiltExit | null {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text.length === 0 || text === '0') return null;
  const match = /^(\d+)\/(\d+)(?:\s*\((.+)\))?$/.exec(text);
  if (!match) return null;
  const exit: BuiltExit = {
    m: Number(match[1]),
    r: Number(match[2])
  };
  if (match[3]) exit.i = match[3];
  return exit;
}

/**
 * `Rooms.Placed` as item numbers — format 42.
 *
 * Stored as a comma-*terminated* list (`1410,1417,`), which is the shape the
 * server's own reader walked comma by comma (`Room.GetPlacedItems`, now
 * commented out; the import fills `RoomPlacedItems` from `Placed Item 0..9`
 * columns, the same fact in another shape). A token
 * that is not a positive whole number is dropped rather than repaired; a
 * repeat is one item, since the server puts one back only where none lies
 * (`LoadPlacedItems`) — 15 of Paradigm's 77 coffin rooms repeat it, up to
 * four times; and a number the item table lacks is kept: the server skips it
 * (`RoomManager`'s `TryGetValue`), and the reader drops what it cannot name.
 */
export function placedItems(raw: unknown): number[] {
  if (raw === null || raw === undefined) return [];
  const ids: number[] = [];
  for (const token of String(raw).split(',')) {
    const id = Number(token.trim());
    if (token.trim().length > 0 && Number.isInteger(id) && id > 0 && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

/**
 * A monster's own regeneration clock in hours, or null where it has none —
 * format 36.
 *
 * `Monsters.RegenTime` is **not** a clock on its own: `RegenSlot.Regenerate`
 * consults `MobType.Regen` only down the `GameLimit != 0` branch
 * (`RegenSlot.cs:69`), where the server counts the instances of that monster
 * alive in the world and holds a killed one for `Regen * 3600` seconds. With
 * `GameLimit == 0` the slot respawns on the room's own `GetDelayInSeconds()`
 * and the column is never read (`RegenSlot.cs:39-54`). Five rows in the two
 * shipped archives state a `RegenTime` the server ignores — stock's `minotaur`
 * (48 hours, in 25 lairs on a five-minute delay) among them — and weighting
 * their experience by a clock nothing runs would take those lairs off the
 * card entirely.
 *
 * Read from the server's own source rather than guessed: `docs/greatermud/`.
 */
function ownClock(row: Record<string, unknown>): number | null {
  const limit = number(row['GameLimit']);
  if (limit === null || limit === 0 || limit === BLANK_AS_NUMBER) return null;
  return statedClock(row);
}

/** A draft room's resident (`Rooms.NPC`), as a list of none or one. */
function residentOf(room: Record<string, unknown>): number[] {
  return typeof room['npc'] === 'number' ? [room['npc']] : [];
}

/**
 * The clock a room's resident (`Rooms.NPC`) comes back on, where it differs
 * from `ownClock` (format 74). A resident goes through `NPCRegenSlot`, which
 * reads `Regen` in both branches (`RegenSlot.cs:144-215`), so with no
 * `GameLimit` it still comes back `Regen × 60` minutes after the kill and the
 * room's `Delay` plays no part. gmud.zip has no `GameLimit` column: 326 of its
 * residents state a clock, 9 of them lair rows too (the gravedigger), whose
 * lairs stay on the room's delay. Null for a row no room places.
 */
function residentClock(row: Record<string, unknown>, resident: boolean): number | null {
  return resident && ownClock(row) === null ? statedClock(row) : null;
}

/**
 * How many of a row may be up across the realm at once, where it is on its
 * own clock (format 80): `RegenSlot` counts the live instances against
 * `MobType.GameLimit` before a lair slot may take the row (`RegenSlot.cs:69`),
 * so a lair of three slots holds at most one crowned spider. Null where
 * `ownClock` is: no limit, or a realm with no `GameLimit` column.
 */
function gameLimit(row: Record<string, unknown>): number | null {
  if (ownClock(row) === null) return null;
  const limit = number(row['GameLimit']);
  return limit === null || limit <= 0 || limit === BLANK_AS_NUMBER ? null : limit;
}

/**
 * What the database says a kill of this row pays, before the realm's
 * `XPMultiplier` and the party's split (format 65). GreaterMUD's import stores
 * `[Exp Multiplier] * [Experience]` as the monster's `Exp`, so a row with
 * `ExpMulti` 0 pays nothing. A derivative with no `ExpMulti` column pays `EXP`.
 */
function killPay(row: Record<string, unknown>): number | null {
  const exp = number(row['EXP']);
  if (exp === null || exp === BLANK_AS_NUMBER) return null;
  const multi = number(row['ExpMulti']);
  return multi === null || multi === BLANK_AS_NUMBER ? exp : exp * multi;
}

/** The `Monsters` column holding each coin's maximum. */
const COIN_COLUMN: Readonly<Record<Denomination, string>> = {
  runic: 'R',
  platinum: 'P',
  gold: 'G',
  silver: 'S',
  copper: 'C'
};

/**
 * A row's coin maxima (format 49), or null where it carries none of any
 * coin, which is also how a realm without the columns reads.
 */
function coinMaxima(row: Record<string, unknown>): CoinMaxima | null {
  const at = (coin: Denomination): number => {
    const value = number(row[COIN_COLUMN[coin]]);
    return value === null || value <= 0 || value === BLANK_AS_NUMBER ? 0 : value;
  };
  const maxima = coinMaximaOf(at);
  return DENOMINATIONS.some((coin) => maxima[coin] > 0) ? maxima : null;
}

/** Coin maxima as the file writes them: one figure per coin, in `DENOMINATIONS` order. */
function compactCoins(maxima: CoinMaxima): number[] {
  return DENOMINATIONS.map((coin) => maxima[coin]);
}

export { ATTACK_SLOTS, MID_SPELL_SLOTS, RESTRICTION_SLOTS };

/**
 * The effective chance of each attack slot, transcribed from
 * `Mob.GetAttackType` rather than derived from it.
 *
 * The realm stores the slots' `Att%` as **cumulative thresholds**: one roll
 * of 1–100 walks the slots in order and takes the first whose threshold covers
 * it, with `covered` advanced to each slot's threshold whether or not it
 * matched — so a threshold *lower* than the one before it can never fire and
 * pulls the floor back down for the slot after. A roll above the last
 * threshold falls back to the first slot. That is a loop with two quirks, so
 * the hundred rolls are walked exactly as the server walks them and counted,
 * rather than turned into arithmetic that would have to get both quirks
 * right.
 *
 * The editor's `AttTrue%` column is **not** read, and not because it is
 * redundant: measured 2026-09-04 over the 1,610 GMUD rows whose column
 * states a total of 100, it agrees with this walk within a point on half the
 * slots and disagrees by up to 73 points on others (`hooded man`, thresholds
 * 5/100, stated 78.3 for the first slot where the server rolls it 5 times in
 * 100). Whatever model produced it, it is not this server's loop, and a
 * cached column that can be edited out from under is exactly the kind of
 * figure the wire outranks. `profiles.realm.test.ts` keeps the measurement.
 */
export function attackChances(thresholds: readonly number[]): number[] {
  const counts = thresholds.map(() => 0);
  if (thresholds.length === 0) return counts;
  for (let roll = 1; roll <= 100; roll += 1) {
    let covered = 0;
    let taken = -1;
    for (let slot = 0; slot < thresholds.length; slot += 1) {
      const threshold = thresholds[slot]!;
      if (roll > covered && roll <= threshold) {
        taken = slot;
        break;
      }
      covered = threshold;
    }
    const landed = taken === -1 ? 0 : taken;
    counts[landed] = (counts[landed] ?? 0) + 1;
  }
  return counts.map((count) => count / 100);
}

/**
 * The marginal per-round chance of each between-round spell, transcribed
 * from the loop in `TimedEventManager` that fires them.
 *
 * **One roll per monster per round**, checked against each slot's `Spell
 * Cast %` in order, and the first slot it falls under fires — so the column
 * is a cumulative figure too, and a second slot at 20% behind a first at 10%
 * fires on a tenth of rounds. Walked and counted for the reason
 * `attackChances` is.
 */
export function castChances(thresholds: readonly number[]): number[] {
  const counts = thresholds.map(() => 0);
  for (let roll = 1; roll <= 100; roll += 1) {
    const slot = thresholds.findIndex((threshold) => roll <= threshold);
    if (slot !== -1) counts[slot] = (counts[slot] ?? 0) + 1;
  }
  return counts.map((count) => count / 100);
}

/**
 * One monster row's fighting profile, or null for a row that states neither
 * an attack nor a between-round spell.
 *
 * Only slot types 1 (a blow) and 2 (a spell in a blow's place) are loaded,
 * because those are the only two `MobType.GetAttackTypes` loads — the GMUD
 * database's one `3`, on the first `giant rat` row, is a slot the server never
 * rolls. A slot the walk gives no chance to is left out the same way: it is
 * not an attack this monster can make.
 */
export function rowProfile(row: Record<string, unknown>): MobProfile | null {
  const cell = (value: unknown): number => {
    const figure = number(value);
    return figure === null || figure === BLANK_AS_NUMBER ? 0 : figure;
  };

  const slots: Array<{
    type: number;
    threshold: number;
    figure: number;
    min: number;
    max: number;
    energy: number;
    hit: number;
  }> = [];
  for (let slot = 0; slot < ATTACK_SLOTS; slot += 1) {
    const type = number(row[`AttType-${slot}`]);
    if (type !== 1 && type !== 2) continue;
    slots.push({
      type,
      threshold: cell(row[`Att%-${slot}`]),
      figure: cell(row[`AttAcc-${slot}`]),
      min: cell(row[`AttMin-${slot}`]),
      max: cell(row[`AttMax-${slot}`]),
      energy: cell(row[`AttEnergy-${slot}`]),
      hit: cell(row[`AttHitSpell-${slot}`])
    });
  }
  const chances = attackChances(slots.map((slot) => slot.threshold));
  const attacks: MobAttack[] = [];
  slots.forEach((slot, index) => {
    const chance = chances[index] ?? 0;
    if (chance <= 0) return;
    if (slot.type === 1) {
      const attack: MobAttack = {
        kind: 'melee',
        chance,
        accuracy: slot.figure,
        min: slot.min,
        max: slot.max,
        energy: slot.energy
      };
      if (slot.hit > 0) attack.onHit = slot.hit;
      attacks.push(attack);
    } else if (slot.figure > 0) {
      // `Attack Accu/Spell` is the spell id, `Min Hit/Cast %` the chance the
      // cast succeeds, `Max Hit/Cast LVL` the level it is cast at.
      attacks.push({
        kind: 'spell',
        chance,
        spell: slot.figure,
        castChance: Math.min(100, Math.max(0, slot.min)) / 100,
        level: slot.max,
        energy: slot.energy
      });
    }
  });

  const named: Array<{ spell: number; threshold: number; level: number }> = [];
  for (let slot = 0; slot < MID_SPELL_SLOTS; slot += 1) {
    const spell = cell(row[`MidSpell-${slot}`]);
    if (spell <= 0) continue;
    named.push({
      spell,
      threshold: cell(row[`MidSpell%-${slot}`]),
      level: cell(row[`MidSpellLVL-${slot}`])
    });
  }
  const odds = castChances(named.map((each) => each.threshold));
  const casts: MobCast[] = [];
  named.forEach((each, index) => {
    const chance = odds[index] ?? 0;
    if (chance > 0) casts.push({ spell: each.spell, chance, level: each.level });
  });

  if (attacks.length === 0 && casts.length === 0) return null;
  return { attacks, casts };
}

/** `MobProfile` in the file's compact shape — see `BuiltProfile`. */
function compactProfile(profile: MobProfile): BuiltProfile {
  const out: BuiltProfile = {};
  if (profile.attacks.length > 0) {
    out.a = profile.attacks.map((attack) =>
      attack.kind === 'melee'
        ? [
            1,
            attack.chance,
            attack.accuracy,
            attack.min,
            attack.max,
            attack.energy,
            attack.onHit ?? 0
          ]
        : [2, attack.chance, attack.spell, attack.castChance, attack.level, attack.energy]
    );
  }
  if (profile.casts.length > 0) {
    out.c = profile.casts.map((cast) => [cast.spell, cast.chance, cast.level]);
  }
  return out;
}

export class RealmBuildError extends Error {}

/**
 * Reads a whole realm and returns what to write.
 *
 * Refuses rather than producing a confident empty realm: a file with no `Rooms`
 * table, or one whose rooms carry no usable coordinates, is a file somebody
 * pointed at by mistake — and a client that accepts it stops knowing where it
 * is with nothing on screen saying why.
 */
export function buildRealm(
  source: RealmSource,
  today: string,
  shipped?: ShippedBuild,
  protectedRooms: ProtectedRooms = NO_PROTECTED_ROOMS,
  blankNames: BlankRoomNames = NO_BLANK_ROOM_NAMES,
  keepMoving: KeepMovingRooms = NO_KEEP_MOVING_ROOMS,
  pinned: PinnedWays = NO_PINNED_WAYS
): BuiltRealm {
  const rooms = source.table('Rooms');
  if (rooms === null) {
    throw new RealmBuildError(
      `${source.path} has no Rooms table. Its tables are: ${source.tableNames().join(', ') || '(none)'}.`
    );
  }

  /*
   * Rooms are held as objects and serialised at the end rather than as they are
   * read, because a room's command script names items and the item index is
   * built from what every room, shop and monster between them asked for. One
   * pass could not name a key it had not finished collecting.
   */
  const drafts: Array<{ room: Record<string, unknown>; cmd: number | null }> = [];
  /** Item numbers an exit refers to, so only those need naming. */
  const neededItems = new Set<number>();

  /*
   * The words each room answers, from `Rooms.CMD` into `TBInfo.Action`.
   *
   * Read before the room loop because the item index is built after it and the
   * scripts name 192 items of their own — a script that says `roomitem 3389` is
   * telling nobody anything, and `roomitem shimmering key` is telling them
   * where to start. See `roomScript.ts` for what this table is and why the
   * router is deliberately not given its thousand teleports yet.
   */
  const blocks = readTextblocks(source);
  const scriptedRooms = new Set<number>();
  for (const row of rooms.rows) {
    const cmd = number(row['CMD']);
    if (cmd !== null && cmd > 0 && (blocks.get(cmd)?.action.length ?? 0) > 0)
      scriptedRooms.add(cmd);
  }
  for (const id of itemsInScripts([...scriptedRooms].flatMap((id) => blocks.get(id) ?? []))) {
    neededItems.add(id);
  }
  let withExits = 0;
  let withInstructions = 0;
  let placed = 0;
  /*
   * Every lever in the realm, collected on the first pass and joined on the
   * second — the exit a lever opens is usually in another row and sometimes in
   * another map, so neither half can be finished while the rows are being read.
   */
  const levers: Lever[] = [];
  // Rooms some monster group may follow a player into (format 58).
  const grouped = groupedRooms(source);
  // And who each room's group may put in it as a player walks in (format 61).
  const wanderers = groupWanderers(source);

  // Sorted the way the build script's query sorted, so a realm converted at
  // runtime and one built at build time produce byte-identical output.
  const ordered = [...rooms.rows].sort(
    (a, b) =>
      (number(a['Map Number']) ?? 0) - (number(b['Map Number']) ?? 0) ||
      (number(a['Room Number']) ?? 0) - (number(b['Room Number']) ?? 0)
  );

  for (const row of ordered) {
    const map = number(row['Map Number']);
    const roomNumber = number(row['Room Number']);
    // A room with no address cannot be reached, referred to or drawn. Skipped
    // rather than given a zero, which would collide with every other skipped
    // room at 0/0.
    if (map === null || roomNumber === null) continue;
    placed += 1;

    const exits: Record<string, BuiltExit> = {};
    for (const direction of DIRECTIONS) {
      const exit = parseExit(row[direction]);
      if (!exit) {
        /*
         * A direction column that is not a destination is a **lever** — format
         * 23. Both databases on this machine hold 299 of them and the
         * converter has dropped every one since it was written; see
         * `parseAction`. The storage column is a slot, not a direction, so
         * what is kept is which exit the lever opens and where it is pulled.
         */
        const lever = parseAction(row[direction]);
        if (lever) {
          levers.push({
            in: { map, room: roomNumber },
            at: { map: lever.map ?? map, room: lever.room ?? roomNumber },
            direction: lever.direction,
            say: lever.say,
            ...(lever.item === undefined ? {} : { item: lever.item }),
            ...(lever.index === undefined ? {} : { index: lever.index })
          });
          // Named like a keyed door's key, so the refusal can say *amber
          // talisman* rather than *item 815*.
          if (lever.item !== undefined) neededItems.add(lever.item);
        }
        continue;
      }
      exits[direction.toLowerCase()] = exit;
      if (exit.i) {
        withInstructions += 1;
        for (const match of exit.i.matchAll(/(?:Key|Item):\s*(\d+)/g)) {
          neededItems.add(Number(match[1]));
        }
      }
    }
    if (Object.keys(exits).length > 0) withExits += 1;

    const room: Record<string, unknown> = {
      m: map,
      r: roomNumber,
      n: nameOfRoom(blankNames, map, roomNumber, text(row['Name'])),
      x: exits
    };
    // Optional columns, omitted when empty so the file stays small.
    const paradigmName = paradigmNameOf(blankNames, map, roomNumber, text(row['Name']));
    if (paradigmName !== undefined) room['pn'] = paradigmName;
    if (row['Shop']) room['s'] = row['Shop'];
    if (row['NPC']) room['npc'] = row['NPC'];
    if (row['Light']) room['li'] = row['Light'];
    /*
     * The spell the room casts on whoever is standing in it — format 13.
     * 13,016 of the shipped realm's 55,806 rooms carry one, and it resolves
     * cleanly against the spell table: `bigheal`, `inn rest`, `stop drowning`,
     * `web spell`, `under level teleport`. Kept as the realm's id and named at
     * the point of display, like every other id here.
     */
    if (row['Spell']) room['sp'] = row['Spell'];
    if (row['Lair'] && row['Lair'] !== '') room['lair'] = row['Lair'];
    /*
     * The lair's respawn clock — format 33. As the realm states it, unit rules
     * and the family's offset applied where it is read (`respawnSeconds`), so
     * a MajorMUD conversion and a GreaterMUD one carry the same column.
     * Omitted at zero: no clock is stated, not a clock of nothing.
     */
    const delay = number(row['Delay']);
    if (delay !== null && delay !== 0 && delay !== BLANK_AS_NUMBER) room['dl'] = delay;
    // In no monster's group, so no monster follows a player in (format 58).
    if (grouped !== null && !grouped.has(roomId(map, roomNumber))) room['nf'] = 1;
    // Protected (`RM_PROTECTED`), where the official realm's room of this number has this name (format 66).
    if (protectedRooms.get(roomId(map, roomNumber)) === text(row['Name']).trim()) room['pt'] = 1;
    // On a timer, where the shipped table names this room by number and name (format 91).
    if (keepMoving.get(roomId(map, roomNumber)) === text(row['Name']).trim()) room['km'] = 1;
    // Walked one fixed way from here, where the shipped table names this room by number and name (format 96).
    const pins = pinned
      .get(roomId(map, roomNumber))
      ?.filter((way) => way.name === text(row['Name']).trim());
    if (pins !== undefined && pins.length > 0) room['pw'] = pins.map((way) => way.steps);
    // A room with regen slots never draws from its group (`Room.Regen`), so only a lair-less one.
    const wander = wanderers.get(roomId(map, roomNumber));
    if (wander !== undefined && text(row['Lair']).trim() === '') room['wd'] = wander;
    /*
     * What the realm puts on this room's floor and puts back at the nightly
     * cleanup, within each item's game limit — format 42
     * (`docs/greatermud/rooms-and-items.md` › *The nightly cleanup*). Written as the raw string since the file began and read by
     * nothing; ids now, and each one named, since the room refers to it the
     * way a shop refers to its stock.
     */
    const furnished = placedItems(row['Placed']);
    if (furnished.length > 0) {
      room['pl'] = furnished;
      for (const id of furnished) neededItems.add(id);
    }

    /*
     * And the levers this room's own script pulls — the same fact the
     * direction columns state, in the spelling `leversInScript` reads. Read
     * here rather than beside `parseRoomScript` below because both joins are
     * made from this one list and neither can be made while the rows are
     * still being read: the exit a lever opens is usually another row's.
     *
     * The script names the room alone and the server resolves it on the map
     * the player is standing on, which is this room's — so the map is filled
     * in from here and never from the script.
     */
    const script = number(row['CMD']);
    for (const lever of leversInScript(script === null ? '' : (blocks.get(script)?.action ?? ''))) {
      levers.push({
        in: { map, room: roomNumber },
        at: { map, room: lever.room ?? roomNumber },
        direction: lever.direction,
        say: lever.say,
        ...(lever.item === undefined ? {} : { item: lever.item }),
        ...(lever.index === undefined ? {} : { index: lever.index })
      });
      if (lever.item !== undefined) neededItems.add(lever.item);
    }

    drafts.push({ room, cmd: script });
  }

  /*
   * And the levers behind a conversation — format 38's second half.
   *
   * A monster's greeting reaches a script like any other and five of them
   * (identically in both databases) end in a `remoteaction`: the shadow guard
   * who opens the door to Morukai, and four stone sphinxes who open the way up
   * out of the room they sit in. See `leversAsked` for why the join is safe.
   *
   * **Only where the realm places the monster in the very room the step
   * names.** `remoteaction` states a room number and the server resolves it on
   * the map the player is standing on, so the map has to come from somewhere:
   * `Summoned By` is the realm's own list of where this monster is put, and a
   * placement whose room number the step names is the room the asking happens
   * in. Every placement that matches is kept, because the server's rule is
   * literally *this number, on your map* — a monster standing at 12/1920 and
   * 5/1920 opens whichever of the two the player is in.
   */
  for (const row of source.table('Monsters')?.rows ?? []) {
    const greet = number(row['GreetTXT']);
    const who = text(row['Name']).trim();
    if (greet === null || greet <= 0 || who.length === 0) continue;
    /*
     * A block with **no action at all** is still a link in the chain: 1435,
     * between the shadow guard's keyword table and the `remoteaction` that
     * opens the door, holds nothing but a `LinkTo`.
     */
    const asked = leversAsked(greet, who, (id) => blocks.get(id));
    if (asked.length === 0) continue;

    const places: Array<{ map: number; room: number }> = [];
    for (const match of text(row['Summoned By']).matchAll(/(\d+)\s*\/\s*(\d+)/g)) {
      places.push({ map: Number(match[1]), room: Number(match[2]) });
    }
    for (const lever of asked) {
      for (const place of places) {
        if (place.room !== lever.room) continue;
        levers.push({
          in: place,
          at: { map: place.map, room: place.room },
          direction: lever.direction,
          say: lever.say,
          ...(lever.item === undefined ? {} : { item: lever.item }),
          ...(lever.index === undefined ? {} : { index: lever.index })
        });
        if (lever.item !== undefined) neededItems.add(lever.item);
      }
    }
  }

  if (placed === 0) {
    throw new RealmBuildError(
      `${source.path} has a Rooms table with no addressable rooms in it. ` +
        'Expected "Map Number" and "Room Number" columns.'
    );
  }

  /*
   * Shops first: what they stock decides which items need naming. An exit's key
   * and a shop's stock are the same question — "what is item 1124" — asked from
   * two directions, and answering it once is what keeps the file small enough
   * to ship.
   */
  const shops = indexShops(source);
  for (const shop of shops) for (const id of shop.items) neededItems.add(id);

  /*
   * And what monsters drop, so `BuiltMob.drops` can name something. 237 more
   * items on the shipped realm (1,506 → 1,743 of 2,639), which is the price of
   * being able to answer *what is in this thing* — the question every MUD
   * player asks about a monster and the one the client could not answer at all.
   */
  const monsterTable = source.table('Monsters');
  for (const row of monsterTable?.rows ?? []) {
    for (const { item } of dropSlots(row)) neededItems.add(item);
  }

  /*
   * And what the realm's own scripts hand over — format 39.
   *
   * `indexSpells` is read here rather than beside the other tables below
   * because the walk needs it: a monster's `DeathSpell` reaches its text block
   * through the spell rows' `Abil-n` pairs, and re-reading `Spells` for them
   * would be a second opinion about the same columns.
   *
   * The walk is the realm's own reachability — every block a greeting, a room's
   * script or a death spell can run — and it answers two questions the item
   * index was getting wrong. `neededItems` was fed by exits, levers, shops,
   * monster drops and **room-owned** scripts, so `acid gland` (a white jelly's
   * death), `unfertilized eggs` (a queen ant's) and `double-terminated quartz`
   * (Leo the Quick's) were names with no row: no weight, no kind, and nothing
   * saying where to go. See `itemsInReach`.
   */
  const spells = indexSpells(source);
  const reach = blocksInReach(source, spells, blocks);
  const fromScripts = itemsInReach(reach);
  const taught = spellsTaughtInReach(reach);
  for (const spell of spells) {
    const from = taught.get(spell.id);
    if (from !== undefined) spell.from = from;
  }
  /*
   * And which items are *doors* — format 40. An item that casts a spell whose
   * text block teleports you is a way into somewhere, exactly as a key on a
   * corridor is, and no column says so. See `landingsOfItems`.
   */
  const itemLandings = landingsOfItems(source, spells, reach);
  for (const id of fromScripts.named) neededItems.add(id);

  /*
   * What each room spell does to whoever stands in the room — format 30.
   *
   * Folded onto the spell rows rather than onto the 13,603 rooms that name
   * one: 159 distinct spells cover them, and repeating the same answer eight
   * hundred and forty-five times down the Silver River is a megabyte for
   * nothing. The rooms already carry the id.
   */
  const hazards = indexSpellHazards(source, blocks);
  for (const spell of spells) {
    const hazard = hazards.get(spell.id);
    if (hazard !== undefined) spell.hz = hazard;
  }

  // What the realm makes and how often (format 56); every item it names is one somebody holds.
  const supply = indexSupply(source, blocks, spells, rowProfile);
  for (const id of itemsInSupply(supply)) neededItems.add(id);
  // Who each spell brings into the caster's room (format 60): the call for aid among them.
  const summoning = spellSummons(blocks, spells);
  for (const spell of spells) {
    const brings = summoning.get(spell.id);
    if (brings !== undefined) spell.sm = brings;
  }

  const items = indexItems(source, neededItems, fromScripts.from, itemLandings);
  const named = new Map(items.map((item) => [item.id, item.n]));
  const spellNames = new Map(spells.map((spell) => [spell.id, spell.n]));
  const residents = new Set(drafts.flatMap(({ room }) => residentOf(room)));
  const mobs = indexMobs(
    source,
    named,
    (greet) =>
      askTable(greet, blocks, { item: (id) => named.get(id), spell: (id) => spellNames.get(id) }),
    residents
  );
  // Every row a gate names, said by its name: a room's commands and the quests.
  const races = indexRaces(source);
  const classes = indexClasses(source);
  const names = gateNames(source, { classes, races, spells });
  // What each spell's script does to whoever it is cast on (format 54), and
  // whether it takes every spell off them (format 63).
  const abilitiesOf = new Map(
    spells.map((spell): [number, NegateRow] => [
      spell.id,
      {
        abilities: spell.ab ?? [],
        ...(spell.pw === undefined ? {} : { power: spell.pw }),
        ...(spell.tg === undefined ? {} : { targets: spell.tg })
      }
    ])
  );
  // Where a command's run lands (format 73): every spell's landing, scripts and chain.
  const landingSpells = new Map(
    spells.map((spell): [number, LandingSpell] => [
      spell.id,
      {
        abilities: spell.ab ?? [],
        ...(spell.pw === undefined ? {} : { power: spell.pw }),
        ...(spell.dur === undefined ? {} : { duration: spell.dur }),
        name: spell.n
      }
    ])
  );
  const asking = askingMonsters(source);
  const askWays = new AskWays(
    (id) => asking.get(id),
    { blocks, spell: (id) => landingSpells.get(id) },
    names
  );
  // Where using an item lands by chance or a draw (format 78), as commands of the rooms it works in.
  const itemWays = new ItemWays(
    usedItems(source),
    roomsHoldingItems(source),
    { blocks, spell: (id) => landingSpells.get(id) },
    names,
    (id) => itemLandings.has(id)
  );
  for (const spell of spells) {
    if (spellNegates(spell.id, (id) => abilitiesOf.get(id), blocks)) spell.ng = 1;
    const lines = scriptLines(spell.id, (id) => abilitiesOf.get(id), blocks);
    if (lines === null) continue;
    // Where the script always lands whoever it is cast on (format 95).
    const draw = scriptDraw(spell.id, { here: null, blocks, spell: (id) => landingSpells.get(id) });
    if (draw !== null) {
      spell.dw = {
        m: draw.map,
        r: draw.rooms.map(({ room, share }) => [room, share]),
        ...(draw.casts === undefined ? {} : { c: [...draw.casts] })
      };
    }
    spell.st = lines.map((line) => ({
      ...line,
      gates: line.gates.map((gate) => nameGate(gate, names))
    }));
  }

  /*
   * And now the rooms, with the words each one answers attached — format 13.
   * Serialised here rather than in the loop above because the phrases name
   * items, and the item index is only complete at this point.
   */
  /*
   * The levers, joined onto both ends — format 23.
   *
   * Two joins from one list, because a lever is two facts about two rooms: it
   * is a word the room holding it answers (`cmd`, with `opens` saying what
   * for), and it is what the gated exit needs (`Requirement.actions`, so the
   * router can price it and the walker can send it).
   */
  const byExit = new Map<string, Lever[]>();
  const byRoom = new Map<string, Lever[]>();
  /*
   * **The same lever stated twice is one lever.** The realm says it in two
   * columns (`12/2231` holds `Action#2 [on the E exit of room 12/2227]: push
   * onyx` in both its `E` and its `D` cell) and in a column *and* the room's
   * script (`8/560`'s `D` cell and its `turn wheel` line are the same wheel on
   * the same north exit). Kept as two, a lever counts twice against the
   * realm's own `Needs N Actions`, which is the test that decides whether an
   * exit can be opened where it stands — so the duplicate would quietly shut
   * a passage the realm says is openable.
   *
   * Identified by everything about it, so two levers that differ anywhere —
   * the exit, the phrases, the item, the order — stay two.
   */
  const seenLevers = new Set<string>();
  for (const lever of levers) {
    const identity = JSON.stringify([
      lever.in,
      lever.at,
      lever.direction,
      lever.say,
      lever.item ?? null,
      lever.index ?? null
    ]);
    if (seenLevers.has(identity)) continue;
    seenLevers.add(identity);
    const exitKey = `${lever.at.map}/${lever.at.room}:${lever.direction}`;
    const roomKey = `${lever.in.map}/${lever.in.room}`;
    (byExit.get(exitKey) ?? byExit.set(exitKey, []).get(exitKey)!).push(lever);
    (byRoom.get(roomKey) ?? byRoom.set(roomKey, []).get(roomKey)!).push(lever);
  }
  // The realm's own order where it numbers them, and the order the rows were
  // read in otherwise — which is what `any order` makes harmless.
  for (const found of byExit.values()) found.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  // The doors a room's own spell opens, marked on both sides (format 92).
  markSpellDoors(
    drafts.map((draft) => draft.room),
    { blocks, spell: (id) => landingSpells.get(id) }
  );

  const lines: string[] = [];
  let scripted = 0;
  let levered = 0;
  /** Levers whose phrase several of the room's own commands answer to. */
  let ambiguousLevers = 0;
  let openableHere = 0;
  /** The ways each quest counter lets through (format 71), told to their quests below. */
  const counterWays: CounterOpening[] = [];
  for (const { room, cmd } of drafts) {
    const action = cmd === null ? undefined : blocks.get(cmd)?.action;
    const here = roomId(room['m'] as number, room['r'] as number);
    const standing = [
      ...residentOf(room),
      ...(typeof room['lair'] === 'string' ? parseLair(room['lair']).ids : [])
    ];
    const answers = [
      ...(action === undefined
        ? []
        : parseRoomScript(action, names, { here, blocks, spell: (id) => landingSpells.get(id) })),
      ...askWays.in(standing),
      ...itemWays.in(here)
    ];
    if (answers.length > 0) scripted += 1;

    /*
     * The levers pulled *in* this room become words it answers, each saying
     * which exit it opens. A lever whose exit is somewhere else says so with
     * its full address; one in this room says the direction alone, because
     * repeating the room somebody is standing in is noise.
     */
    const mine = byRoom.get(here) ?? [];
    for (const lever of mine) {
      const opens = {
        room: `${lever.at.map}/${lever.at.room}`,
        direction: lever.direction,
        ...(lever.item === undefined ? {} : { item: lever.item })
      };
      /*
       * A lever out of this room's own script is already one of the words the
       * script answers, and it is the *same* word: `parseRoomScript` has it
       * with its guards, this has what it opens. So the two halves go on one
       * command rather than printing `lift portcullis` twice, once with a
       * condition and once with a destination.
       *
       * **Matched on every spelling, and only where exactly one command has
       * it.** The two sides group differently — `parseRoomScript` folds lines
       * with identical steps, this folds lines that pull the same lever — so
       * a first phrase is not an identity, and two commands answering to one
       * word is an ambiguity rather than a licence for the last writer to
       * win. Neither shipped realm holds one; a player's own database is
       * converted through this same function.
       */
      const sharing = answers.filter((answer) =>
        answer.say.some((phrase) => lever.say.includes(phrase))
      );
      if (sharing.length === 1 && sharing[0]!.opens === undefined) sharing[0]!.opens = opens;
      else if (sharing.length === 0) answers.push({ say: lever.say, opens });
      // Said out loud, because a refusal is a decision and a decision nobody
      // can read did not happen. Neither shipped realm produces one; a
      // player's own database is converted through this same function.
      else ambiguousLevers += 1;
    }
    if (answers.length > 0) room['cmd'] = answers;
    // Where the room's own spell moves whoever stands in it (format 77).
    const ways =
      typeof room['sp'] === 'number'
        ? spellWaysOf(
            room['sp'],
            { here, blocks, spell: (id) => landingSpells.get(id) },
            names,
            SPELL_WAY_KEPT_TICKS
          )
        : null;
    if (ways !== null) room['sw'] = ways;
    if (mine.length > 0) levered += 1;
    const exits = room['x'] as Record<string, BuiltExit>;
    counterWays.push(...openingsIn({ here, commands: answers, exits }));

    /*
     * And the other end: an exit stating `Needs N Actions` gets the phrases,
     * but **only when the realm's count matches what was found and every one
     * of them is pulled in this very room**. Either half short and the exit
     * keeps the pricing it has always had: sending some of the levers for a
     * passage that needs more is a command spent on a wall, and a detour to
     * another room is a route this planner does not plan. What is recorded
     * either way is *where* each lever is, so the client can say so.
     */
    for (const [direction, exit] of Object.entries(exits)) {
      if (exit.i === undefined) continue;
      const found = byExit.get(`${here}:${direction}`);
      if (found === undefined || found.length === 0) continue;
      const needs = /Needs\s+(\d+)\s+Actions?/i.exec(exit.i);
      if (needs === null || Number(needs[1]) !== found.length) continue;
      const acts = found.map((lever) => ({
        say: lever.say,
        ...(lever.item === undefined ? {} : { item: lever.item }),
        ...(lever.in.map === lever.at.map && lever.in.room === lever.at.room
          ? {}
          : { at: { map: lever.in.map, room: lever.in.room } })
      }));
      exit.a = acts;
      if (acts.every((act) => act.at === undefined)) openableHere += 1;
    }

    lines.push(JSON.stringify(room));
  }

  const itemNames = indexItemNames(source);
  const build = indexBuild(source);
  const family = familyOfBuild(build);
  const hunt = indexHunt(
    source,
    drafts.map((draft) => draft.room),
    build?.legit ?? null
  );
  /*
   * The realm's quests, assembled from its own text blocks — the realm has no
   * Quests table and never had one. See `indexQuests.ts` for the derivation,
   * and why the counters are found rather than listed.
   *
   * Late, because it wants the class, race and spell indexes to name what a
   * step demands and pays, and re-reading those tables for a name would be a
   * second opinion about the same rows. The walk itself was made before the
   * item index, which needs it too — see `blocks` above.
   */
  const quests = withOpenings(
    indexQuests(source, { classes, races, spells }, reach, names),
    counterWays,
    fromScripts.from
  );

  return {
    lines,
    header: {
      v: REALM_FORMAT,
      // A bundled world is named after itself; a player's is named after its file.
      source: shipped?.world ?? baseName(source.path),
      rooms: placed,
      generatedAt: today,
      items,
      mobs,
      shops,
      spells,
      races,
      classes,
      ...(build === null ? {} : { build }),
      ...(family === null ? {} : { family }),
      ...(shipped === undefined ? {} : { world: shipped.world, archive: shipped.archive }),
      itemNames,
      quests,
      supply,
      ...(hunt === null ? {} : { hunt })
    },
    stats: {
      rooms: placed,
      withExits,
      withInstructions,
      scripted,
      levered,
      ambiguousLevers,
      openableHere,
      items: items.length,
      mobs: mobs.length,
      shops: shops.length,
      spells: spells.length,
      races: races.length,
      classes: classes.length,
      itemNames: itemNames.length,
      quests: quests.length,
      questSteps: quests.reduce((total, quest) => total + quest.steps.length, 0)
    }
  };
}

/**
 * Every shop that stocks anything, and what.
 *
 * A shop with no stock is left out rather than carried empty: the table has 283
 * rows and 175 of them sell something, and the rest are placeholders — one is
 * literally called "Leave this blank". A room pointing at one of those is a
 * room the realm data cannot say anything useful about, and an empty card
 * saying "sells nothing" is worse than no card.
 *
 * Sorted by id, like every other index here, so a realm converted at runtime
 * and one built by the script produce byte-identical output.
 */

export function indexShops(source: RealmSource): BuiltShop[] {
  const shops = source.table('Shops');
  if (shops === null) return [];

  const built: BuiltShop[] = [];
  for (const row of shops.rows) {
    const id = number(row['Number']);
    if (id === null || id <= 0) continue;

    const kind = number(row['ShopType']);
    const items: number[] = [];
    const restocked = new Set<number>();
    for (const { item, figure } of shopSlots(row)) {
      items.push(item);
      if (slotRestocks(kind, figure)) restocked.add(item);
    }
    /*
     * A shop with nothing on its shelves is a placeholder — unless it is a
     * bank, a temple, an inn or a training room, which stock nothing and are
     * still the place they are. Those are kept for their kind alone: the
     * glyph beside `Bank of Godfrey` comes from exactly this row.
     */
    const placeOnly = kind !== null && [5, 7, 8, 9].includes(kind);
    if (items.length === 0 && !placeOnly) continue;

    const entry: BuiltShop = { id, n: text(row['Name']).trim(), items };
    const markup = number(row['Markup%']);
    if (markup !== null && markup > 0) entry.markup = markup;
    if (kind !== null && kind > 0) entry.t = kind;
    const idle = [...new Set(items.filter((item) => !restocked.has(item)))].sort((a, b) => a - b);
    if (idle.length > 0) entry.idle = idle;
    /*
     * Who this place serves and what it charges to — format 35.
     *
     * `MinLVL`/`MaxLVL` are the band a training room takes and `TrainCommand`
     * enforces both ends, so a client picking a trainer needs them or it walks
     * to the obvious room and is refused. `ClassRest` is one class id, 0 for
     * *anybody*, written only when it restricts — a zero here means the same
     * as absence and carrying it would cost a field on every shop row.
     *
     * Written for every shop rather than for trainers alone: the columns are
     * the row's whatever its type, the reading of them is the caller's, and a
     * band on a shop nobody has looked at yet is a fact the file should carry
     * rather than a question a later format has to reopen.
     */
    const minLevel = number(row['MinLVL']);
    const maxLevel = number(row['MaxLVL']);
    const classRest = number(row['ClassRest']);
    if (minLevel !== null && minLevel > 0) entry.min = minLevel;
    if (maxLevel !== null && maxLevel > 0) entry.max = maxLevel;
    if (classRest !== null && classRest > 0) entry.cls = classRest;
    built.push(entry);
  }

  return built.sort((a, b) => a.id - b.id);
}

/**
 * Every spell the realm names.
 *
 * The whole table, for the reason the monster index takes the whole table and
 * the item index does not: an exit tells you in advance which key it wants, and
 * nothing tells you in advance which spell somebody will look up.
 *
 * A row with no name is a gap in the table rather than a spell, and is skipped.
 */
export function indexSpells(source: RealmSource): BuiltSpell[] {
  const spells = source.table('Spells');
  if (spells === null) return [];

  const built: BuiltSpell[] = [];
  for (const row of spells.rows) {
    const id = number(row['Number']);
    const name = text(row['Name']).trim();
    if (id === null || name.length === 0) continue;

    const entry: BuiltSpell = { id, n: name };
    const short = text(row['Short']).trim();
    if (short.length > 0 && short.toLowerCase() !== name.toLowerCase()) entry.short = short;
    // Each omitted when the realm does not state it: zero mana is a real
    // answer for some spells, and absent is not zero.
    const level = number(row['ReqLevel']);
    if (level !== null && level > 0) entry.level = level;
    const mana = number(row['ManaCost']);
    if (mana !== null && mana > 0) entry.mana = mana;
    const energy = number(row['EnergyCost']);
    if (energy !== null && energy > 0) entry.energy = energy;
    const dur = number(row['Dur']);
    if (dur !== null && dur > 0) entry.dur = dur;
    // Who it may be cast on. Kept at zero, unlike the columns around it: zero
    // is the server's `User`, one other player (format 93, `spellTargeting`).
    const targets = number(row['Targets']);
    if (targets !== null && targets >= 0) entry.tg = targets;
    // Format 20. Zero is the realm's *never resisted* and is left out like
    // every zero here; absent reads back as the cast that lands.
    const resists = number(row['TypeOfResists']);
    if (resists !== null && resists > 0 && resists !== BLANK_AS_NUMBER) entry.res = resists;
    /*
     * How much easier or harder this spell is than the caster's own figure —
     * format 22, and the one input to `Spell.Cast`'s roll that varies per
     * spell (`chance = min(100, SpellCasting + Diff)`).
     *
     * **Signed, and written whenever it is not zero** rather than when it is
     * positive. 167 spells state a negative power for the same reason and this
     * column has the same shape: `ethereal shield` is −5 on the Paradigm
     * database, which is a spell that is *harder* than the caster's figure
     * suggests, and dropping the sign would make it easier. Zero is the
     * realm's *neither*, left out like every other zero here and read back as
     * the spell that costs its caster nothing either way.
     */
    const difficulty = number(row['Diff']);
    if (difficulty !== null && difficulty !== 0 && difficulty !== BLANK_AS_NUMBER) {
      entry.dif = difficulty;
    }
    const ab = abilityPairs(row);
    if (ab.length > 0) entry.ab = ab;
    /*
     * The spell's own magnitude — format 16.
     *
     * Signed and kept as stated: 167 spells state a negative power, which is a
     * spell that takes something away, and clamping those to zero would turn a
     * debuff into a no-op on the card. A growth pair is written only when both
     * halves are real, because `+3 every 0 levels` is not a rate — measured on
     * the shipped realm, no row states one without the other.
     */
    const minBase = number(row['MinBase']) ?? 0;
    const maxBase = number(row['MaxBase']) ?? 0;
    if (minBase !== 0 || maxBase !== 0) entry.pw = [minBase, maxBase];
    const cap = number(row['Cap']);
    if (cap !== null && cap > 0) entry.cap = cap;
    // The element — format 34. Zero is cold, so only a blank is omitted.
    const attackType = number(row['AttType']);
    if (attackType !== null && attackType !== BLANK_AS_NUMBER) entry.at = attackType;
    // Who may learn it — format 55. Zero is any class's type and no level.
    const mageryType = number(row['Magery']);
    if (mageryType !== null && mageryType > 0) entry.mt = mageryType;
    const mageryLevel = number(row['MageryLVL']);
    if (mageryLevel !== null && mageryLevel > 0) entry.ml = mageryLevel;
    for (const [levels, amount, field] of [
      ['MinIncLVLs', 'MinInc', 'mig'],
      ['MaxIncLVLs', 'MaxInc', 'mag'],
      ['DurIncLVLs', 'DurInc', 'dug']
    ] as const) {
      const per = number(row[levels]);
      const step = number(row[amount]);
      if (per !== null && per > 0 && step !== null && step !== 0) entry[field] = [per, step];
    }
    built.push(entry);
  }

  return built.sort((a, b) => a.id - b.id);
}

/**
 * A stat's `[minimum, maximum]`, or nothing.
 *
 * Both ends or neither: half a range is not a range, and a maximum drawn
 * against a missing minimum reads as a range starting at zero.
 */
function span(row: Record<string, unknown>, stat: string): [number, number] | undefined {
  const low = number(row[`m${stat}`]);
  const high = number(row[`x${stat}`]);
  if (low === null || high === null || low <= 0 || high <= 0) return undefined;
  return [low, high];
}

/**
 * The database's own account of itself — the `Info` table.
 *
 * One row of seven columns, and until format 21 `buildRealm.ts` never opened
 * it: not the family, not the data set's version, not its build date, not its
 * update URL. All of that was in the file and invisible to the client, not
 * even as a warning.
 *
 * Carried whole rather than reduced to the family, because **provenance is
 * part of the answer**: every derived number this client will grow has to be
 * able to say which build of which data set it came from, and `Custom` on the
 * shipped realm reading `Gmud 1.6 Final` beside a `Dat File Version` of
 * `v1.11p` is what makes *how does it know that* answerable.
 *
 * More than one row is not something any distribution does; the first is taken
 * and the rest ignored rather than refused, for the same reason every other
 * reader here is forgiving — a realm file is a file a player points at.
 */
export function indexBuild(source: RealmSource): RealmBuild | null {
  const info = source.table('Info');
  const row = info?.rows[0];
  if (row === undefined) return null;

  const word = (column: string): string | null => {
    const value = text(row[column]).trim();
    return value.length === 0 ? null : value;
  };

  const build: RealmBuild = {
    nmr: word('NMR Version'),
    data: word('Dat File Version'),
    date: word('Date'),
    time: word('Time'),
    custom: word('Custom'),
    legit: number(row['Legit']),
    updateUrl: word('UpdateURL')
  };
  return isEmptyBuild(build) ? null : build;
}

/**
 * Every race the realm offers.
 *
 * Thirteen rows on the shipped realm, and small enough to carry whole. Unlike
 * the monster table there is no `In Game` flag here: a race in the table is a
 * race the character-creation screen offers.
 */
export function indexRaces(source: RealmSource): BuiltRace[] {
  const races = source.table('Races');
  if (races === null) return [];

  const built: BuiltRace[] = [];
  for (const row of races.rows) {
    const id = number(row['Number']);
    const name = text(row['Name']).trim();
    if (id === null || name.length === 0) continue;

    const entry: BuiltRace = { id, n: name };
    for (const [key, stat] of [
      ['int', 'INT'],
      ['wil', 'WIL'],
      ['str', 'STR'],
      ['hea', 'HEA'],
      ['agl', 'AGL'],
      ['chm', 'CHM']
    ] as const) {
      const range = span(row, stat);
      if (range) entry[key] = range;
    }
    // Zero is "no bonus" and is left out rather than drawn as a bonus of none;
    // only the Half-Ogre states one on the shipped realm.
    const hp = number(row['HPPerLVL']);
    if (hp !== null && hp > 0) entry.hpPerLevel = hp;
    /*
     * **Any stated number is kept, including a negative one**, unlike the hit
     * points above. This is not a bonus that zero means nothing about — it is
     * one of the two terms of `100 + race + class`, which is the multiplier the
     * whole experience table is built from (`src/shared/experience.ts`). Stock
     * MajorMUD prices a Thief at **-20**, and dropping the sign there costs
     * every Thief a fifth more experience per level than the realm charges.
     * Zero is left out because zero contributes nothing to a sum.
     */
    const exp = number(row['ExpTable']);
    if (exp !== null && exp !== 0) entry.expTable = exp;
    const ab = abilityPairs(row);
    if (ab.length > 0) entry.ab = ab;
    built.push(entry);
  }

  return built.sort((a, b) => a.id - b.id);
}

/**
 * Every class the realm offers.
 *
 * Fifteen rows. See `BuiltClass` for the hit-dice pair deliberately not
 * carried: nothing has settled its order.
 */
export function indexClasses(source: RealmSource): BuiltClass[] {
  const classes = source.table('Classes');
  if (classes === null) return [];

  const built: BuiltClass[] = [];
  for (const row of classes.rows) {
    const id = number(row['Number']);
    const name = text(row['Name']).trim();
    if (id === null || name.length === 0) continue;

    const entry: BuiltClass = { id, n: name };
    // Negative is a real price and zero is not; see `indexRaces`.
    const exp = number(row['ExpTable']);
    if (exp !== null && exp !== 0) entry.expTable = exp;
    // A class with no magery states level 0, which is an absence rather than a
    // level: a Warrior drawn as "magery 0" reads as a caster with none left.
    const magery = number(row['MageryLVL']);
    if (magery !== null && magery > 0) entry.magery = magery;
    const combat = number(row['CombatLVL']);
    if (combat !== null && combat > 0) entry.combat = combat;
    // Zero is a real code for both (no armour, any weapon), so only absent is dropped.
    const weapon = number(row['WeaponType']);
    if (weapon !== null) entry.wpn = weapon;
    const armour = number(row['ArmourType']);
    if (armour !== null) entry.arm = armour;
    // Format 55. Zero is a code here (no magery), so only absent is dropped.
    const mageryType = number(row['MageryType']);
    if (mageryType !== null) entry.mt = mageryType;
    const ab = abilityPairs(row);
    if (ab.length > 0) entry.ab = ab;
    built.push(entry);
  }

  return built.sort((a, b) => a.id - b.id);
}

/**
 * Every monster the realm has, by name, with the health it is worth.
 *
 * The whole table rather than the referenced subset the item index takes, and
 * deliberately: an item index only needs the hundred-odd keys some exit asks
 * for, while *any* monster in the realm can walk into the room and start
 * hitting somebody. About 1,800 rows collapse to roughly 1,450 names and a few
 * tens of kilobytes before compression, which is a fair price for the one
 * number a fight is judged on.
 *
 * **Rows the realm has switched off are left out.** `In Game` is the realm
 * builder's own flag for content that exists in the table and not in the world;
 * including it would let a retired monster's health widen the range of a name a
 * live one shares, and the widening is invisible from the outside.
 *
 * Sorted by name so a realm converted at runtime and one built by the script
 * produce byte-identical output.
 */
export function indexMobs(
  source: RealmSource,
  itemNames?: Map<number, string>,
  asksOf?: (greet: number) => BuiltAsk[],
  residents: ReadonlySet<number> = new Set()
): BuiltMob[] {
  const monsters = source.table('Monsters');
  if (monsters === null) return [];

  /**
   * The worst of the rows sharing a name, for a column where "worst" is
   * *higher*.
   *
   * The health span's rule applied to every number added in format 12: a name
   * resolves to several rows, and the reassuring end of a range is the
   * dangerous one to act on. `8224` is refused along the way — it is two ASCII
   * spaces in a numeric column, which `mdb-reader` surfaces as an integer, and
   * it appears on 348 rows of the shipped realm's `Items.Speed` alone.
   */
  const worse = (held: number | undefined, value: number | null): number | undefined => {
    if (value === null || value <= 0 || value === BLANK_AS_NUMBER) return held;
    return held === undefined || value > held ? value : held;
  };
  /** And for a column where the cautious answer is *lower* — what it is worth. */
  const least = (held: number | undefined, value: number | null): number | undefined => {
    if (value === null || value <= 0 || value === BLANK_AS_NUMBER) return held;
    return held === undefined || value < held ? value : held;
  };

  const spans = new Map<
    string,
    {
      lo: number;
      hi: number;
      how: Set<MobDisposition>;
      costs: boolean[];
      evils: boolean[];
      ids: number[];
      ac?: number;
      dr?: number;
      mr?: number;
      xp?: number;
      /** Format 49: the coins worth least of any row's, a row of none counting. */
      coins: CoinMaxima | null;
      rgn?: number;
      fol?: number;
      und?: 1;
      /**
       * Format 36: every clock the rows state, a row stating none counted as
       * `0` so that silence is a voice. Gathered rather than reduced for the
       * reason `BuiltMob.rt` gives — one value means the name agrees.
       */
      rts: Set<number>;
      /** Format 74: each row's `residentClock`, gathered as `rts` is. */
      nrs: Set<number>;
      /** Format 80: each row's `gameLimit`, gathered as `rts` is. */
      gls: Set<number>;
      /** Format 72: each row's `ask` table as JSON, a row with none counted as `[]`. */
      asks: Map<string, BuiltAsk[]>;
      /** Format 18: gathered rather than reduced, for the reason `ty` states. */
      types: Set<number>;
      dmg?: number;
      chl?: number;
      /** Every spell any row casts mid-fight, and every death spell. */
      casts: Set<number>;
      deathSpell?: number;
      /** Format 20: each distinct row profile, keyed on its own JSON. */
      profiles: Map<string, MobProfile>;
      /**
       * Format 32: every row that has a number, in `ids` order, answering for
       * itself — its profile's index in `profiles` and its own columns, folded
       * with nothing. See `BuiltMobRow`.
       */
      rows: BuiltMobRow[];
      drops: Set<string>;
      /**
       * Ability id → every value the rows sharing this name state for it.
       *
       * A **set**, not the maximum, because "worst" only means "highest" for a
       * magnitude. See the fold below.
       */
      abil: Map<number, Set<number>>;
    }
  >();
  for (const row of monsters.rows) {
    // Absent column and present-but-zero are both "this realm does not say",
    // and neither may become a maximum of zero — a bar against zero is a
    // division nobody can read.
    const hp = number(row['HP']);
    if (hp === null || hp <= 0) continue;
    if (!inGame(row)) continue;

    const name = text(row['Name']).trim().toLowerCase();
    if (name.length === 0) continue;

    /*
     * Whether it starts the fight, from the two columns the server reads.
     *
     * Spelled `Align` in the `.mdb` every derivative distributes and
     * `Alignment` in the extraction the GreaterMUD server itself loads, which
     * is the same drift `In Game` has — so both are accepted rather than one
     * of them producing a realm whose monsters are all silently peaceable.
     * A realm stating neither column contributes nothing, and the name is
     * written without a disposition rather than with a made-up one.
     */
    const align = number(row['Align'] ?? row['Alignment']);
    const kind = number(row['Type']);

    const span = spans.get(name);
    const how = span?.how ?? new Set<MobDisposition>();
    const rowHow = align === null ? null : dispositionOf(align, kind ?? 0);
    if (rowHow !== null) how.add(rowHow);
    /*
     * Every row's answer is kept rather than folded to a single flag, because
     * *all of them* and *some of them* are different facts and the difference
     * is what keeps the refusal from swallowing the first monster anybody
     * meets. `giant rat` is two ChaoticEvil rows and one Good one.
     */
    const costs = span?.costs ?? [];
    if (align !== null) costs.push(costsAlignment(align));
    const evils = span?.evils ?? [];
    if (align !== null) evils.push(isEvilAlignment(align));

    const id = number(row['Number']);
    const resident = id !== null && residents.has(id);
    const entry = span ?? {
      lo: hp,
      hi: hp,
      how,
      costs,
      evils,
      ids: id === null ? [] : [id],
      coins: coinMaxima(row),
      rts: new Set<number>(),
      nrs: new Set<number>(),
      gls: new Set<number>(),
      asks: new Map<string, BuiltAsk[]>(),
      types: new Set<number>(),
      casts: new Set<number>(),
      profiles: new Map<string, MobProfile>(),
      rows: [],
      drops: new Set<string>(),
      abil: new Map<number, Set<number>>()
    };
    if (span) {
      if (id !== null) entry.ids.push(id);
      if (hp < entry.lo) entry.lo = hp;
      if (hp > entry.hi) entry.hi = hp;
    }

    /*
     * Format 12. Every one of these is optional in the realm data and several
     * derivatives omit whole columns, so each is folded through `worse`/`least`
     * rather than read — a column this realm does not have contributes nothing
     * instead of contributing a zero.
     */
    entry.ac = worse(entry.ac, number(row['ArmourClass']));
    entry.dr = worse(entry.dr, number(row['DamageResist']));
    entry.mr = worse(entry.mr, number(row['MagicRes']));
    entry.xp = least(entry.xp, killPay(row));
    // Format 49. A row carrying no coin is worth the least, so it wins the fold.
    const coins = coinMaxima(row);
    if (
      span &&
      entry.coins !== null &&
      (coins === null || expectedCopper(coins) < expectedCopper(entry.coins))
    ) {
      entry.coins = coins;
    }
    entry.rgn = worse(entry.rgn, number(row['HPRegen']));
    entry.fol = worse(entry.fol, number(row['Follow%']));
    if (number(row['Undead']) === 1) entry.und = 1;
    /*
     * Format 36. Not folded through `worse`: a clock is not a magnitude, and a
     * row that states none is on the room's own clock rather than absent from
     * the question — so it votes `0` and a disagreeing name states nothing.
     */
    entry.rts.add(ownClock(row) ?? 0);
    entry.nrs.add(residentClock(row, resident) ?? 0);
    entry.gls.add(gameLimit(row) ?? 0);
    // Format 72, gathered as the clocks are: one table is the whole name agreeing.
    const greet = number(row['GreetTXT']);
    const asked = asksOf !== undefined && greet !== null && greet > 0 ? asksOf(greet) : [];
    entry.asks.set(JSON.stringify(asked), asked);
    /*
     * Format 18. `ty` is gathered because nothing reduces it — see the field.
     * `dmg` takes the worst, like `ac` and `dr`; `chl` takes the worst too,
     * which here is the *highest* level required to charm it. The spells are
     * gathered: a name that resolves to several rows may have one row that
     * detonates on death, and that is the row an automation must decline.
     */
    const kindOf = number(row['Type']);
    if (kindOf !== null) entry.types.add(kindOf);
    entry.dmg = worse(entry.dmg, number(row['AvgDmg']));
    entry.chl = worse(entry.chl, number(row['CharmLVL']));
    for (let slot = 0; slot < MID_SPELL_SLOTS; slot += 1) {
      const cast = number(row[`MidSpell-${slot}`]);
      if (cast !== null && cast > 0) entry.casts.add(cast);
    }
    const onDeath = number(row['DeathSpell']);
    if (onDeath !== null && onDeath > 0) entry.deathSpell = onDeath;
    /*
     * Format 20: how this row fights, kept per row and de-duplicated on its
     * own JSON so four identical `barmaid` rows are one profile. The insertion
     * order is the rows' order, which is what keeps two builds byte-identical.
     */
    const profile = rowProfile(row);
    let which = -1;
    if (profile !== null) {
      const key = JSON.stringify(profile);
      if (!entry.profiles.has(key)) entry.profiles.set(key, profile);
      which = [...entry.profiles.keys()].indexOf(key);
    }
    /*
     * Format 32: this row's own answers, kept in step with `ids` so a lair —
     * or a name resolved to a row by the room it is standing in — is weighed
     * by the row rather than by the worst of its twins. Read straight off the
     * columns rather than through `worse`/`least`, which fold across rows and
     * have nothing to fold here.
     */
    if (id !== null) {
      const own: BuiltMobRow = { hp };
      if (which >= 0) own.p = which;
      if (rowHow !== null) own.d = DISPOSITION_CODE[rowHow];
      if (align !== null && costsAlignment(align)) own.ep = 1;
      const stated = (column: string): number | undefined => {
        const value = number(row[column]);
        return value === null || value <= 0 || value === BLANK_AS_NUMBER ? undefined : value;
      };
      own.ac = stated('ArmourClass');
      own.dr = stated('DamageResist');
      own.mr = stated('MagicRes');
      const pays = killPay(row);
      own.xp = pays === null || pays <= 0 ? undefined : pays;
      own.rgn = stated('HPRegen');
      // Only where `GameLimit` makes it one — see `ownClock`.
      own.rt = ownClock(row) ?? undefined;
      own.nr = residentClock(row, resident) ?? undefined;
      own.gl = gameLimit(row) ?? undefined;
      if (coins !== null) own.cs = compactCoins(coins);
      own.fol = stated('Follow%');
      own.dmg = stated('AvgDmg');
      own.chl = stated('CharmLVL');
      if (number(row['Undead']) === 1) own.und = 1;
      const effects = abilityPairs(row);
      if (effects.length > 0) own.ab = effects;
      if (asked.length > 0) own.ak = asked;
      entry.rows.push(own);
    }
    /*
     * The effect system — format 14. Every value every row states, gathered
     * here and reduced per id below, because how to reduce depends on the id.
     *
     * 100 of the 234 names shared by several rows disagree about their effects
     * (measured against `gmud20230902`, 2026-08-31): a `zombie` is three rows,
     * one of them 100% cold-resistant and another not.
     */
    for (const [which, value] of abilityPairs(row)) {
      const held = entry.abil.get(which);
      if (held === undefined) entry.abil.set(which, new Set([value]));
      else held.add(value);
    }
    /*
     * Its drop table, by name. The item numbers are useless to a reader and the
     * item index does not carry every item, so a drop whose name nothing knows
     * is left out rather than written as a number.
     */
    if (itemNames !== undefined) {
      for (const { item } of dropSlots(row)) {
        const named = itemNames.get(item);
        if (named !== undefined && named.length > 0) entry.drops.add(named);
      }
    }

    if (!span) spans.set(name, entry);
  }

  return [...spans.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([n, span]) => {
      const mob: BuiltMob = { n, hp: span.lo };
      if (span.ids.length > 0) mob.i = span.ids;
      if (span.hi > span.lo) mob.hi = span.hi;
      const temper = foldDisposition(span.how);
      if (span.how.size > 0) mob.d = DISPOSITION_CODE[temper.disposition];
      // 21 of 1,514 names in the shipped realm, `giant rat` among them. The
      // flag is what stops the worst case being acted on as though it were the
      // answer; see `WorldMob.uncertain`.
      if (temper.uncertain) mob.x = 1;
      const cost = shareOfRows(span.costs);
      if (cost !== 'never') mob.ep = cost === 'always' ? 'a' : 's';
      // Format 79, as `ep` is.
      const evil = shareOfRows(span.evils);
      if (evil !== 'never') mob.ev = evil === 'always' ? 'a' : 's';
      // Format 12, each omitted where the realm said nothing.
      if (span.ac !== undefined) mob.ac = span.ac;
      if (span.dr !== undefined) mob.dr = span.dr;
      if (span.mr !== undefined) mob.mr = span.mr;
      if (span.xp !== undefined) mob.xp = span.xp;
      if (span.coins !== null) mob.cs = compactCoins(span.coins);
      if (span.rgn !== undefined) mob.rgn = span.rgn;
      if (span.fol !== undefined) mob.fol = span.fol;
      if (span.und !== undefined) mob.und = span.und;
      // Format 36. One value is the whole name agreeing; `0` is every row
      // saying *on the room's clock*, which is not a clock of its own.
      if (span.rts.size === 1) {
        const only = [...span.rts][0]!;
        if (only > 0) mob.rt = only;
      }
      // Format 74, folded as `rt` is.
      if (span.nrs.size === 1) {
        const only = [...span.nrs][0]!;
        if (only > 0) mob.nr = only;
      }
      // Format 80, folded as `rt` is.
      if (span.gls.size === 1) {
        const only = [...span.gls][0]!;
        if (only > 0) mob.gl = only;
      }
      if (span.asks.size === 1) {
        const only = [...span.asks.values()][0]!;
        if (only.length > 0) mob.ak = only;
      }
      // Format 18. Sorted so a file written twice from one database matches.
      if (span.types.size > 0) mob.ty = [...span.types].sort((a, b) => a - b);
      if (span.dmg !== undefined) mob.dmg = span.dmg;
      if (span.chl !== undefined) mob.chl = span.chl;
      if (span.casts.size > 0) mob.cast = [...span.casts].sort((a, b) => a - b);
      if (span.deathSpell !== undefined) mob.ds = span.deathSpell;
      // Format 20. Row order, not sorted: a profile has no natural key and
      // the rows' order is the one order every build of one database shares.
      if (span.profiles.size > 0) mob.pf = [...span.profiles.values()].map(compactProfile);
      /*
       * Format 32. Only where the rows can be told apart at all: with one row
       * the fold *is* the row, and a realm whose rows carry no number has
       * nothing for a lair or a room to name. Kept in step with `i` or not
       * written at all — a reader indexes one by the other, and a list one
       * short would answer for the row beside the one asked about.
       */
      if (span.ids.length > 1 && span.rows.length === span.ids.length) mob.rw = span.rows;
      // Capped and sorted: "one of these six" is a lead, a list of forty is
      // not, and a stable order is what keeps two builds byte-identical.
      if (span.drops.size > 0) mob.drops = [...span.drops].sort().slice(0, 6);
      /*
       * **Every distinct value every row states**, and no reduction here.
       *
       * The first attempt folded to the maximum, on the reading that the worst
       * of the rows is the highest — which is right for a magnitude and wrong
       * for the two shapes whose value is a *row id*. `SpellImmu 40` and
       * `SpellImmu 45` on the two `ancient sand dragon` rows are two different
       * spells, not a bigger number, and `dwarven warrior` row 446 states
       * `MonsGuards` twice in one row (424 and 426): a maximum silently drops
       * one of them.
       *
       * Deciding per id would mean reading `ABILITY_SHAPE` here, and that is
       * exactly the display judgement this file refuses to make — see the note
       * on `BuiltItem.ab`. A shape is a claim from another client's source and
       * may be corrected; baking one into the file every future card reads
       * would make the correction unreachable without a rebuild.
       *
       * So the realm's own answer is written whole, one pair per distinct
       * value — which is the shape `EffectRows` already collects by id, the
       * same way `ClassOk` lists several classes. It costs 178 extra pairs
       * across the whole realm (measured 2026-08-31), and the card decides how
       * to read them: the *high* end of a magnitude, every one of a reference.
       *
       * Sorted throughout rather than kept in the realm's slot order, because
       * the fold is across rows and "the order" is no longer any one row's. A
       * stable order is what keeps a realm converted at runtime byte-identical
       * to one built by the script.
       */
      if (span.abil.size > 0) {
        const pairs: Array<[number, number]> = [];
        for (const [which, values] of [...span.abil.entries()].sort(([a], [b]) => a - b)) {
          for (const value of [...values].sort((a, b) => a - b)) pairs.push([which, value]);
        }
        mob.ab = pairs;
      }
      return mob;
    });
}

/**
 * Every item name the realm has, lower-cased and sorted.
 *
 * The recognition half of the item table, kept apart from `indexItems`'s
 * detail half — see `BuiltRealm.header.itemNames` for why the two are not one
 * list. A row with no name is a gap in the table rather than an item.
 */
export function indexItemNames(source: RealmSource): string[] {
  const items = source.table('Items');
  if (items === null) return [];

  const names = new Set<string>();
  for (const row of items.rows) {
    const name = text(row['Name']).trim().toLowerCase();
    if (name.length > 0) names.add(name);
  }
  // Sorted so a realm converted at runtime and one built by the script produce
  // byte-identical output, as every other index here is.
  return [...names].sort();
}

/**
 * Which items somebody could actually be holding, and where a player might get
 * one.
 *
 * A locked door says `Key: 1124`, which tells nobody anything. The index is
 * kept to the items something in the realm refers to — an exit's key, a shop's
 * stock, a monster's drop list, a script's `giveitem` — so this costs a few
 * tens of kilobytes rather than carrying the whole item table.
 *
 * Provenance is best-effort and says so. Roughly half of these keys are dropped
 * by a monster and a handful are sold in a shop; the rest are not answerable
 * from this database at all, and an entry with neither is more honest than a
 * guess. `from` is the third answer and the only one that is not a column —
 * see `itemsInReach`.
 */
export function indexItems(
  source: RealmSource,
  needed: Set<number>,
  from: Map<number, BuiltItemFrom[]> = new Map(),
  lands: Map<number, ItemLanding> = new Map()
): BuiltItem[] {
  if (needed.size === 0) return [];

  const rowsOf = (name: string): Record<string, unknown>[] => source.table(name)?.rows ?? [];

  const names = new Map<number, string>();
  const prices = new Map<number, number>();
  const currencies = new Map<number, number>();
  const weights = new Map<number, number>();
  /** Format 18: `Gettable`, `Not Droppable` and `Limit`, only where notable. */
  const flags = new Map<number, { ngt?: 1; ndr?: 1; lim?: number }>();
  const abilities = new Map<number, Array<[number, number]>>();
  /** Who the realm lets use a thing — `ClassRest-n` / `RaceRest-n`, format 15. */
  const restrictions = new Map<number, Pick<BuiltItem, 'cls' | 'race'>>();
  const negations = new Map<number, number[]>();
  /** Everything about an item that depends on what kind of thing it is. */
  const kinds = new Map<number, Pick<BuiltItem, 'type' | 'worn' | 'wpn' | 'arm' | 'uses'>>();
  /** A column's value when it is a positive number, else undefined. */
  const positive = (row: Record<string, unknown>, column: string): number | undefined => {
    const value = number(row[column]);
    return value !== null && value > 0 ? value : undefined;
  };
  for (const item of rowsOf('Items')) {
    const id = number(item['Number']);
    if (id === null || !needed.has(id)) continue;
    names.set(id, text(item['Name']));
    const price = number(item['Price']);
    if (price !== null && price >= 0) prices.set(id, price);
    const currency = number(item['Currency']);
    if (price !== null && price > 0 && currency !== null && currency > 0) {
      currencies.set(id, currency);
    }
    const encumbrance = number(item['Encum']);
    if (encumbrance !== null && encumbrance > 0) weights.set(id, encumbrance);
    /*
     * Format 18: the two refusals and the cap.
     *
     * Only the refusals are written. 2,594 of the shipped realm's 2,639 items
     * are gettable, so recording the ordinary answer costs a byte per item to
     * say nothing — and absent must read as *gettable*, because on a
     * derivative realm without the column the alternative is an automation
     * that quietly stops looting everything.
     */
    if (number(item['Gettable']) === 0) flags.set(id, { ...flags.get(id), ngt: 1 });
    if (number(item['Not Droppable']) === 1) flags.set(id, { ...flags.get(id), ndr: 1 });
    const limit = number(item['Limit']);
    if (limit !== null && limit > 0) flags.set(id, { ...flags.get(id), lim: limit });

    /*
     * Who may use it — `ClassRest-0..9` and `RaceRest-0..9`, format 15.
     *
     * Read **before** the kind gate below, which is a `continue`: a derivative
     * realm without `ItemType` would otherwise restrict nothing, and an item
     * whose restrictions the client cannot see is one it offers a button for
     * and the server refuses out loud. Same reason the ability pairs moved
     * above that gate.
     *
     * An allow-list where it is stated at all, and zero is the empty slot —
     * exactly like `Abil-n`. Sorted so a file written twice from the same
     * database is the same file.
     */
    const restrictedTo = (prefix: string): number[] | undefined => {
      const found = new Set<number>();
      for (let slot = 0; slot < RESTRICTION_SLOTS; slot += 1) {
        const which = positive(item, `${prefix}-${slot}`);
        if (which !== undefined) found.add(which);
      }
      return found.size > 0 ? [...found].sort((a, b) => a - b) : undefined;
    };
    const cls = restrictedTo('ClassRest');
    const race = restrictedTo('RaceRest');
    if (cls !== undefined || race !== undefined) {
      restrictions.set(id, { ...(cls ? { cls } : {}), ...(race ? { race } : {}) });
    }
    // Format 79: the spells it takes off its wearer (`ItemType.DoesNegateSpell`), before the kind gate too.
    const negates = restrictedTo('NegateSpell');
    if (negates !== undefined) negations.set(id, negates);

    /*
     * What it does — read **before** the kind, because the kind gate below is a
     * `continue`.
     *
     * The effect pairs used to be read after it, so an item on a derivative
     * whose `Items` table lacks `ItemType` was written with no effects at all,
     * silently. The read side had the identical bug in `WorldGraph` and was
     * fixed in the same change; a fix on only one side leaves a realm whose
     * effects were never *written*, which no reader can recover.
     */
    const pairs = itemAbilityPairs(item);
    if (pairs.length > 0) abilities.set(id, pairs);

    /*
     * The kind decides which of the other columns mean anything: `Min`/`Max`
     * are a weapon's and read as zero on a helm; `ArmourClass` is armour's and
     * reads as zero on a sword. Reading them all for every item would carry
     * six zeros per row and invite a card to print them. `ItemType` is a
     * column a derivative may lack, in which case nothing here is claimed.
     */
    const type = number(item['ItemType']);
    if (type === null) continue;
    const kind: Pick<BuiltItem, 'type' | 'worn' | 'wpn' | 'arm' | 'uses' | 'ret'> = { type };
    const worn = positive(item, 'Worn');
    if (worn !== undefined) kind.worn = worn;
    // Any non-zero count, so the realm's `-1` (unlimited) survives; see
    // `BuiltItem.uses` for what dropping it cost.
    const uses = number(item['UseCount']);
    if (uses !== null && uses !== 0) kind.uses = uses;
    // An Access yes/no column, read as a boolean; a derivative's number is the same claim.
    const retain = item['Retain After Uses'];
    if (uses !== null && uses > 0 && (retain === true || (number(retain) ?? 0) !== 0)) kind.ret = 1;
    if (itemKind(type) === 'weapon') {
      const min = number(item['Min']) ?? 0;
      const max = number(item['Max']) ?? 0;
      const wpn: NonNullable<BuiltItem['wpn']> = { min, max };
      const spd = positive(item, 'Speed');
      if (spd !== undefined) wpn.spd = spd;
      const str = positive(item, 'StrReq');
      if (str !== undefined) wpn.str = str;
      const weaponType = number(item['WeaponType']);
      if (weaponType !== null) wpn.kind = weaponType;
      kind.wpn = wpn;
    } else if (itemKind(type) === 'armour') {
      const arm: NonNullable<BuiltItem['arm']> = {};
      const ac = positive(item, 'ArmourClass');
      if (ac !== undefined) arm.ac = ac;
      const dr = positive(item, 'DamageResist');
      if (dr !== undefined) arm.dr = dr;
      const armourType = number(item['ArmourType']);
      if (armourType !== null) arm.kind = armourType;
      kind.arm = arm;
    }
    kinds.set(id, kind);

    /*
     * The effect system — format 12. Twenty slots, `Abil-n` naming what and
     * `AbilVal-n` how much, and `0` is the empty slot rather than ability zero.
     * Read in slot order and kept verbatim; `shared/abilities.ts` names them at
     * the point of display, because the *reading* is a claim from another
     * client's source and the number is what the realm said.
     */
  }

  const collect = (
    rows: Record<string, unknown>[],
    columnPattern: RegExp
  ): Map<number, Set<string>> => {
    const found = new Map<number, Set<string>>();
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (!columnPattern.test(column)) continue;
        const id = number(value);
        if (id === null || !needed.has(id)) continue;
        if (!found.has(id)) found.set(id, new Set());
        found.get(id)!.add(text(row['Name']));
      }
    }
    return found;
  };

  const soldBy = collect(rowsOf('Shops'), /^Item-\d+$/);
  const droppedBy = collect(rowsOf('Monsters'), /^DropItem-\d+$/);

  return [...needed]
    .sort((a, b) => a - b)
    .map((id) => {
      const entry: BuiltItem = { id, n: names.get(id) ?? '' };
      const price = prices.get(id);
      if (price !== undefined) entry.price = price;
      const currency = currencies.get(id);
      if (currency !== undefined) entry.cur = currency;
      const weight = weights.get(id);
      if (weight !== undefined) entry.enc = weight;
      const flag = flags.get(id);
      if (flag?.ngt !== undefined) entry.ngt = flag.ngt;
      if (flag?.ndr !== undefined) entry.ndr = flag.ndr;
      if (flag?.lim !== undefined) entry.lim = flag.lim;
      // Capped: "one of these six" is a lead; a list of forty is not.
      const sold = [...(soldBy.get(id) ?? [])].filter(Boolean).slice(0, 6);
      const dropped = [...(droppedBy.get(id) ?? [])].filter(Boolean).slice(0, 6);
      if (sold.length > 0) entry.shops = sold;
      if (dropped.length > 0) entry.mobs = dropped;
      // Capped on the same rule and for the same reason as the two above.
      const scripts = from.get(id)?.slice(0, 6) ?? [];
      if (scripts.length > 0) entry.from = scripts;
      // Where using it puts you, and where it may be used — formats 40 and
      // 41. See `landingsOfItems`.
      const landing = lands.get(id);
      if (landing !== undefined) {
        entry.lands = landing.to;
        if (landing.usableIn !== undefined) entry.landsFrom = [...landing.usableIn];
        if (landing.fare !== undefined) entry.fare = landing.fare;
      }
      const effects = abilities.get(id);
      if (effects !== undefined) entry.ab = effects;
      /*
       * The level gate, lifted out of the pairs into a field of its own.
       *
       * It stays in `ab` as well — that array is what the realm said and the
       * Reference card draws it from there — but a *gate* every equip check
       * consults must not make each caller re-scan an untyped pair list for
       * one id. `MinLevel` is ability 135; the realm states it on 953 items.
       */
      const gate = effects?.find(([which]) => which === MIN_LEVEL_ABILITY);
      if (gate !== undefined && gate[1] > 0) entry.lvl = gate[1];
      const neg = negations.get(id);
      return { ...entry, ...restrictions.get(id), ...kinds.get(id), ...(neg ? { neg } : {}) };
    });
}
