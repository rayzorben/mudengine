<p align="center">
  <img src=".github/readme/hero.svg" alt="mudengine: a client for MajorMUD, GreaterMUD and Paradigm" width="100%">
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.12.0-14b8a6?style=for-the-badge">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-334155?style=for-the-badge">
  <img alt="Windows" src="https://img.shields.io/badge/Windows-0f172a?style=for-the-badge&logo=windows&logoColor=white">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-0f172a?style=for-the-badge&logo=apple&logoColor=white">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-0f172a?style=for-the-badge&logo=linux&logoColor=white">
  <img alt="Docker" src="https://img.shields.io/badge/Docker-0f172a?style=for-the-badge&logo=docker&logoColor=white">
</p>

<p align="center">
  <a href="#play">Play</a> ·
  <a href="#fight">Fight</a> ·
  <a href="#walk">Walk</a> ·
  <a href="#script">Script</a> ·
  <a href="#gear-and-goods">Gear and goods</a> ·
  <a href="#quests">Quests</a> ·
  <a href="#people">People</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#running-it-in-docker">Docker</a>
</p>

<br>

# mudengine

mudengine is a client for MajorMUD and the realms built on it, GreaterMUD and
Paradigm. It plays where MegaMUD played: a terminal for the game, cards that
read what the server prints, and scripting that hunts a loop, rests, runs,
banks and trains while you watch or while you don't.

Every picture below is the client itself, playing back forty minutes of Yang
Yin, a level 22 Nekojin Mystic, hunting Huge Cave on OmniverseBBS. Nothing in
them is made up.

![Yang hunting Huge Cave on OmniverseBBS, with the map, vitals, fight odds, Combat Stats, the loops and the who list around the terminal](.github/readme/cards/screen.png)

<table>
<tr>
<td width="33%" valign="top">
<img src=".github/readme/icons/terminal.svg" width="44"><br>
<b>Terminal</b><br>
<sub>The game as the server sends it, ANSI colours and CP437, with backscroll search.</sub>
</td>
<td width="33%" valign="top">
<img src=".github/readme/icons/dashboard.svg" width="44"><br>
<b>Cards</b><br>
<sub>Twenty-one of them, filled from what the server prints. Drag, dock, float or roll up any of them.</sub>
</td>
<td width="33%" valign="top">
<img src=".github/readme/icons/swords.svg" width="44"><br>
<b>Fight odds</b><br>
<sub>Chance to survive and rounds to kill, worked out from the world database before and during each fight.</sub>
</td>
</tr>
<tr>
<td valign="top">
<img src=".github/readme/icons/map.svg" width="44"><br>
<b>Map and goto</b><br>
<sub>Every room in the realm's world database. Click one and walk there through gates, doors and keys.</sub>
</td>
<td valign="top">
<img src=".github/readme/icons/autorenew.svg" width="44"><br>
<b>Loops</b><br>
<sub>421 of MegaMUD's paths ship as loops. Draw your own on the map.</sub>
</td>
<td valign="top">
<img src=".github/readme/icons/bolt.svg" width="44"><br>
<b>Scripting</b><br>
<sub>Auto-Combat, spells, rest, run, hangup, sneak, light, cash, trips and quests.</sub>
</td>
</tr>
<tr>
<td valign="top">
<img src=".github/readme/icons/shield.svg" width="44"><br>
<b>Gear</b><br>
<sub>The best item for every slot you can afford, and a trip that buys them.</sub>
</td>
<td valign="top">
<img src=".github/readme/icons/group.svg" width="44"><br>
<b>Many characters</b><br>
<sub>A tab each, split view, or a window each. Alerts from the ones you are not watching.</sub>
</td>
<td valign="top">
<img src=".github/readme/icons/settings_remote.svg" width="44"><br>
<b>Remote control</b><br>
<sub>Answers MegaMUD <code>@</code> commands from the players, gang or party you allow.</sub>
</td>
</tr>
</table>

| | |
|---|---|
| Games | MajorMUD, GreaterMUD, Paradigm |
| Runs on | Windows, macOS (Intel and Apple Silicon), Linux, or in a browser through Docker |
| World data | MajorMUD and Paradigm built in, or load your realm's own `.mdb` |
| Realms included | 35: Paradigm's six and 29 MajorMUD BBSes |
| Status | 0.12.0, played daily on live realms |

## Play

The terminal is the game as the server sends it. Around it sit cards that read
what the server prints and keep themselves current, so you are not typing `st`
and `i` over and over. Drag, resize, dock, float or roll up any of them, and
save the arrangement as a layout.

<table>
<tr>
<td width="50%" valign="top">
<img src=".github/readme/icons/dashboard.svg" width="36" align="left">
<b>Vitals</b><br>
<sub>HP and mana or kai as rings and bars, level, exp to the next level, exp this session and the exp rate. The Exp tab has the whole level table.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/vitals.png" alt="Vitals card: Yang at 137 of 189 HP, 6 of 21 kai, 811,774 exp to level 23, 45,250 exp this session at 68,071 an hour" width="100%">
</td>
<td width="50%" valign="top">
<img src=".github/readme/icons/door_open.svg" width="36" align="left">
<b>Room</b><br>
<sub>Where you are, its picture, the exits, the light, and what is here, with each monster marked hostile when the world database says it attacks on sight.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/room.png" alt="Room card: Huge Cave, Refuse Pit, a slime beast lair, dimly lit, with a fierce slime beast marked hostile and three kobold slaves" width="100%">
</td>
</tr>
<tr>
<td valign="top">
<img src=".github/readme/icons/person.svg" width="36" align="left">
<b>Self</b><br>
<sub>The stat sheet: attributes against the race's range, what is worn in every slot, skills, AC and DR, magic resistance, and how far you can see in the dark.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/self.png" alt="Self card: Yang Yin, Nekojin Mystic level 22, 9 lives, attributes, worn items and skills" width="100%">
</td>
<td valign="top">
<img src=".github/readme/icons/notifications.svg" width="36" align="left">
<b>Alerts</b><br>
<sub>Low HP and mana, monsters that attack on sight walking in, players arriving, PvP, hangups and route ends, ranked and searchable, with a timeline of the session. Five of them can also be desktop notifications.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/alerts.png" alt="Alerts card: forty minutes of slime beasts in the room and a mana critical warning" width="100%">
</td>
</tr>
</table>

## Fight

<table>
<tr>
<td width="50%" valign="top">
<img src=".github/readme/icons/swords.svg" width="36" align="left">
<b>Combat</b><br>
<sub>What you are attacking, how hurt it is and what you have dealt, its AC, magic resistance and exp from the world database, and what else is in the room. Where the fight can be simulated it also shows the chance to survive and the rounds to kill.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/combat.png" alt="Combat card: Yang attacking a fierce slime beast at 38 of 170 HP, 132 damage dealt" width="100%">
</td>
<td width="50%" valign="top">
<img src=".github/readme/icons/manage_search.svg" width="36" align="left">
<b>Reference</b><br>
<sub>Any monster, item or spell in the realm: HP, AC and DR, exp, what it drops, where it lives, how fast it comes back, and how your own fights with it went.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/reference.png" alt="Reference card: the slave-master, 250 HP, 2,500 exp, drops a green metal key and serpent scourge, regenerates an hour after it is killed" width="100%">
</td>
</tr>
<tr>
<td colspan="2" valign="top">
<img src=".github/readme/icons/monitoring.svg" width="36" align="left">
<b>Combat Stats</b><br>
<sub>Exp rate, kill rate, time to the next level, damage dealt and taken, an exp graph for the last two hours, and the hit, miss and crit rates for each attack type.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/stats.png" alt="Combat Stats card: 45,250 exp in 40 minutes, 68.1k an hour, 181 killed at 272 an hour, level 23 in 11 hours 55 minutes" width="100%">
</td>
</tr>
<tr>
<td colspan="2" valign="top">
<img src=".github/readme/icons/explore.svg" width="36" align="left">
<b>Hunting Grounds</b><br>
<sub>Every lair in reach, rated for this character from its own fights: exp an hour, how many rooms, how many steps away and what share of your HP it costs. Lairs that are too dangerous or below your level are left out, and the card says how many.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/hunting.png" alt="Hunting Grounds card: 235 lairs rated across 25,573 rooms from Huge Cave, best first" width="100%">
</td>
</tr>
</table>

## Walk

<table>
<tr>
<td colspan="2" valign="top">
<img src=".github/readme/icons/map.svg" width="36" align="left">
<b>Map and goto</b><br>
<sub>The rooms around you from the world database, with lairs, shops, banks, gates, traps and searched exits marked. Click a room to goto it, or type a room's name or number. The route goes through gates, doors and keys, picks up an item it needs on the way, and shows the fights along it with the odds of each.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/map.png" alt="Map card: the caves around Huge Cave on OmniverseBBS, room 3999" width="100%">
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src=".github/readme/icons/autorenew.svg" width="36" align="left">
<b>Loops</b><br>
<sub>Run a loop lap after lap, forward or backward. 421 of MegaMUD's paths ship as loops. Find one by "starts here", "passes through here" or "last walked". A collect loop goes where the monster that drops an item turns up soonest.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/navigation.png" alt="Navigation card: Yang's five loops, Building Rooftop, Dragon's Teeth Hills and others" width="100%">
</td>
<td width="50%" valign="top">
<img src=".github/readme/icons/edit_road.svg" width="36" align="left">
<b>Loop Builder</b><br>
<sub>Click rooms on the map to draw a loop or a route, and save it for this character, this realm or every character.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/builder.png" alt="Loop Builder card: the map of Huge Cave ready for a loop to be drawn" width="100%">
</td>
</tr>
</table>

If a step fails or the room is dark, the client says it is lost and resyncs
from the next room it recognises. If a route stops and you are far from it,
the client asks whether to walk back or stay.

<table>
<tr>
<td width="56" valign="top"><img src=".github/readme/icons/search_check.svg" width="40"></td>
<td><b>Search the area</b><br>Searches every room within a set number of steps for hidden items and exits.</td>
</tr>
<tr>
<td valign="top"><img src=".github/readme/icons/payments.svg" width="40"></td>
<td><b>Cash run</b><br>Walks a loop picking up coins, banks them, and walks back.</td>
</tr>
<tr>
<td valign="top"><img src=".github/readme/icons/route.svg" width="40"></td>
<td><b>Acquire item</b><br>Type an item in the command palette. The character buys it where a shop sells it, asks for it where a quest hands it over, or runs a loop to the monsters that drop it, then stops.</td>
</tr>
</table>

## Script

Every switch is on the toolbar and in the character's settings, and each is
off until you turn it on.

<p align="center"><img src=".github/readme/cards/toolbar.png" alt="The toolbar" width="70%"></p>

```mermaid
flowchart LR
    W([Walk to the next room]) --> M{Monster here?}
    M -- no --> C{Coins on the floor?}
    M -- yes --> F[Auto-Combat attacks]
    F --> H{HP too low?}
    H -- yes --> R[Auto-Run]
    H -- no --> K[Monster dies]
    K --> C
    C -- yes --> G[Auto-Get Cash]
    C -- no --> T
    G --> T{HP or mana low?}
    R --> T
    T -- yes --> S[Rest or meditate]
    T -- no --> B{Carrying too much?}
    S --> B
    B -- yes --> D[Detour to the bank or shop]
    B -- no --> W
    D --> W
```

| Switch | What it does |
|---|---|
| Auto-Combat | Attacks by your rules: which monsters to attack or leave alone, the opener (`bs`, `ju`) and the attack each round. |
| Spells | Up to three attack spells, each with a cast limit and a mana floor, plus drains, heals, cures, blesses and buffs. |
| Items | Potions and other items, used when HP drops or a condition hits. |
| Rest | Rests or meditates to a set percent or to full before moving on. |
| Auto-Run | Runs from a fight when HP is too low, or between rounds. |
| Auto-Teleport | A last way out when running is not enough. It can hold the loop until mana is back. |
| Auto-Hangup | Hangs up as a last resort. It warns you that hanging up while a player is attacking you carries a hangup penalty. |
| Auto-Sneak · Auto-Light · Auto-Search | Sneaks between rooms, lights dark rooms, searches for hidden exits. |
| Auto-Get Cash · Auto-Drop Junk | Picks up coins and drops what you set as junk. |
| Auto-Bless | Keeps your blesses up, cast again when they wear off. |
| Auto-Gear | Wears the best gear for each slot. Re-equip Gear puts back everything worn before a death. |
| Doors | Opens, picks or bashes closed doors on the way. |
| Training | Walks to the trainer and trains when a level is ready. |
| Auto-Quest | Walks a quest's steps from the Quest Book. |
| Leading and following | Follows a leader, assists, rests with the leader, joins when invited, heals the party. |
| Attacked by a player | What to do when another player attacks you, and whether to fight back. |
| Away From Keyboard | After a set number of minutes with no typing, answers telepaths with your away reply, such as MegaMUD's `{AFK}`. |

> [!NOTE]
> Before logging in with scripting on, the client asks if your lives are
> below the floor you set.

## Gear and goods

<table>
<tr>
<td width="50%" valign="top">
<img src=".github/readme/icons/backpack.svg" width="36" align="left">
<b>Inventory</b><br>
<sub>What you carry and wear, its weight against what you can carry, coins by type, and keys. Equip or remove from the list, or pick items to sell and the character walks the shops that buy them.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/inventory.png" alt="Inventory card: 16 items carried, 1,073 of 4,320 weight, 49 platinum, 34 gold and 5 silver, two black serpent keys and a black star key" width="100%">
</td>
<td width="50%" valign="top">
<img src=".github/readme/icons/shield.svg" width="36" align="left">
<b>Gear</b><br>
<sub>The best item for each slot that this character can use, sold in this realm or dropped by a monster in reach, within the money you choose to spend. Plan the trip and the character buys them.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/gear.png" alt="Gear card: 11 items for 10,169,950 copper of 11,376,500, silver gloves, gold jeweled ring and black silk slippers among them" width="100%">
</td>
</tr>
<tr>
<td valign="top">
<img src=".github/readme/icons/account_balance.svg" width="36" align="left">
<b>Banks</b><br>
<sub>Your balance at every bank you have used, kept between sessions.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/banks.png" alt="Banks card: 10,883,050 copper in the Bank of Godfrey" width="100%">
</td>
<td valign="top">

These work like MegaMUD's detours. The client leaves the loop, does the job,
and comes back.

| | Trip | When |
|:---:|---|---|
| <img src=".github/readme/icons/account_balance.svg" width="28"> | Bank | Auto-Deposit, when you carry too many coins. |
| <img src=".github/readme/icons/storefront.svg" width="28"> | Shop | Auto-Buy Supplies when you run low, or to sell. |
| <img src=".github/readme/icons/school.svg" width="28"> | Trainer | When a level is ready. |
| <img src=".github/readme/icons/shield.svg" width="28"> | Gear | Buys the upgrades the Gear card found. |
| <img src=".github/readme/icons/flag.svg" width="28"> | Quest | Auto-Quest walks a quest's steps. |

The Shops card keeps every shop list you have seen, searchable, with a route
to each.

</td>
</tr>
</table>

## Quests

<table>
<tr>
<td valign="top">
<img src=".github/readme/icons/menu_book.svg" width="36" align="left">
<b>Quest Book</b><br>
<sub>The realm's quests, filtered by who can do them, with the exp each pays, the items each needs and the steps. Plan it shows the route; Run it walks it, fetching the items on the way.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/quests.png" alt="Quest Book card: 16 quests on OmniverseBBS, the good and neutral quests at 422.7 million exp each" width="100%">
</td>
</tr>
</table>

## People

<table>
<tr>
<td colspan="2" valign="top">
<img src=".github/readme/icons/forum.svg" width="36" align="left">
<b>Talk</b><br>
<sub>Gossip, broadcast, telepaths, gangpath, say, yell and who entered and left the realm, each on its own tab with search, two days kept. Type into it to talk.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/talk.png" alt="Talk card: the realm tab, players entering the realm on OmniverseBBS" width="100%">
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src=".github/readme/icons/public.svg" width="36" align="left">
<b>Realm</b><br>
<sub>The <code>who</code> list by alignment and gang, hostile players first. A player the client has no record of counts as unknown.</sub>
<br clear="left"><br>
<img src=".github/readme/cards/realm.png" alt="Realm card: 37 players on OmniverseBBS, 9 hostile, 3 neutral, 25 lawful, by gang" width="100%">
</td>
<td width="50%" valign="top">
<img src=".github/readme/icons/groups.svg" width="36" align="left">
<b>Players, Party and Gang</b><br>
<sub>Everyone you have seen and where. Your party in formation, with each member's HP, mana and what they are fighting. Your gang, and which <code>@</code> commands each member may use.</sub>
<br clear="left"><br>
<img src=".github/readme/icons/devices.svg" width="36" align="left">
<b>More than one character</b><br>
<sub>Each character has its own tab and connection, and the tab says what it is doing: fighting, resting, walking 121/131, looping, poisoned, held, offline. Split the window to show two side by side, move one to its own window, or press Alt 1 to Alt 9. A character you are not watching still raises alerts.</sub>
<br clear="left">
</td>
</tr>
</table>

### <img src=".github/readme/icons/settings_remote.svg" width="28" align="top"> Remote control

The client answers MegaMUD `@` commands from the players, gang or party you
allow, on the channel the command came in on.

| | |
|---|---|
| Answers, 20 | `@health` `@exp` `@where` `@path` `@who` `@wealth` `@have` `@stats` and more |
| Acts on, 25 | `@do` `@join` `@party` `@goto` `@loop` `@stop` `@get-all` `@equip-all` `@heal` and more |
| Always refuses | `@kill` `@hangup` `@relog` `@panic!` |

## Settings and files

| | |
|---|---|
| <img src=".github/readme/icons/keyboard.svg" width="32"> | <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>K</kbd> opens the command palette: commands, rooms to goto, monsters and items to look up or acquire, cards to show. |
| <img src=".github/readme/icons/tune.svg" width="32"> | Settings has a page for each character, each realm and the client. It opens with the caret in **Find a setting**, which searches all of them. |
| <img src=".github/readme/icons/menu_book.svg" width="32"> | Everything is saved as YAML you can edit by hand. The client keeps your comments when it writes. Each realm has its own folder and login script, and Learn the Login records yours the first time you log in by hand. |
| <img src=".github/readme/icons/palette.svg" width="32"> | 27 themes, dark and light, such as Dracula, Nord, Gruvbox, Solarized and Vivid VGA, each shown as you click it. The terminal stays black. |
| <img src=".github/readme/icons/notifications.svg" width="32"> | Desktop notifications, switched on per event. |
| <img src=".github/readme/icons/monitoring.svg" width="32"> | Session logs, captures and the talk log are kept on disk, and every command the client sends is recorded with why. Rewrites change how lines look and set the statline format. |
| <img src=".github/readme/icons/extension.svg" width="32"> | Extensions are folders with a `manifest.json`, and can add their own card and buttons. |

## Getting started

From source, with Node 20 or later:

```sh
npm install --ignore-scripts
npm run dev
```

| Platform | Build command | You get |
|---|---|---|
| <img src="https://img.shields.io/badge/-Windows-0f172a?logo=windows&logoColor=white" alt="Windows"> | `npm run dist:win` | Installer, zip |
| <img src="https://img.shields.io/badge/-macOS-0f172a?logo=apple&logoColor=white" alt="macOS"> | `npm run dist:mac` | dmg, zip |
| <img src="https://img.shields.io/badge/-Linux-0f172a?logo=linux&logoColor=white" alt="Linux"> | `npm run dist:linux` | AppImage, deb, tar.gz |

On first start, add a character, pick a realm and connect. To use another
realm's world data, point the realm at its `.mdb`. The client converts it the
first time and keeps the result.

## Running it in Docker

The image serves the whole client to your browser. The game connections,
files and scripting run in the container.

```sh
docker run --rm -p 8080:8080 -v mudengine:/config rayzorben/mudengine:latest
```

Open `http://localhost:8080/` and sign in with the password the container
printed the first time it started.

> [!WARNING]
> The connection is not encrypted. If the port is reachable from anywhere
> other than your own machine, put a TLS proxy in front of it and set
> `MUDENGINE_TRUST_PROXY=1`.

<details>
<summary><b>Options and notes</b></summary>
<br>

| Option | Use |
|---|---|
| `-p 8080:8080` | The port your browser connects to. |
| `-v mudengine:/config` | Keeps your settings, realms, characters, logs and password. Without it they are deleted with the container. |
| `-e MUDENGINE_PASSWORD=…` | Sets your own password instead of a generated one. |
| `-e MUDENGINE_TRUST_PROXY=1` | Trusts a TLS proxy in front of the client. |

- The password is printed once and saved to `/config/.access-password`.
  Delete that file to get a new one.
- Only one client can run on the same `/config` at a time.
- A browser tab cannot move a character to its own window.
- The image runs as uid 1000. A bind-mounted folder has to be writable by
  that user. The named volume above needs no setup.
- `npm run docker:build` builds the image and `npm run docker:run` runs it.
  Without Docker, use `npm run build && npm run web`.

</details>

---

<p align="center">
<sub><a href="LICENSE">MIT licence</a>, except the world databases and fonts listed in <a href="NOTICE">NOTICE</a> · Icons from <a href="https://fonts.google.com/icons">Material Symbols</a> (Apache 2.0)</sub>
</p>
