/**
 * What `GET /` answers: the control API explained to whoever holds the
 * password, a person at a shell or an AI agent, in one page of plain text.
 * A new route is added here in the same change.
 */
export function apiHelp(base: string): string {
  return `mudengine control API

Everything the client knows and everything it can do, for a script or an AI
agent. Send the password with every request, either way:

  curl -H 'Authorization: Bearer PASSWORD' ${base}/characters
  curl -u any:PASSWORD ${base}/characters

Answers are JSON unless a route says text. A refusal is {"error": "..."} with
a 4xx status. A character is named by its id or its name, in any case.

Looking

  GET /characters
      Every character: id, name, realm, whether it is loaded and connected.
  GET /characters/ID
      One character now: connection, the sheet (health, mana, room, party,
      inventory, spells), what automation is doing (the command queue, the
      last commands sent, rules that fired, run and rest decisions, the
      toolbar switches) and the route being walked.
  GET /characters/ID/settings
      "resolved" is every setting as the character plays with it. "own" is
      what the character's own file states; the rest is inherited. Passwords
      read "(set)".
  GET /characters/ID/screen?last=200
      The last lines the realm printed, as plain text in "plain".
  GET /characters/ID/debug?since=SEQ
      The client's trace of this session: lines read, commands sent and why,
      decisions, refusals. Pass the last "seq" you saw to get what is new.
  GET /settings
      The settings every new realm and character starts from, and the
      client's own (appearance, records, this API).
  GET /settings/guide?under=automation.party
      What each setting is: its path, the shipped value and its explanation.
      Leave "under" out for all of them.
  GET /settings/template
      The annotated settings file whole, as YAML text.

Log files

  GET /logs?character=ID&kind=activity&since=2026-12-05
      The files in the log folder. kind is session (what the realm printed),
      activity (every command, click, setting change, decision and refusal,
      timed), capture or other. since keeps the session records opened that
      day or later. All three filters are optional.
  GET /logs/NAME
      A file whole, as text.
  GET /logs/NAME?contains=heal&tail=200
      Only its lines holding that text, in any case; only the last 200 of
      them. Either filter works without the other.

  For "why did X stop": read the activity record first. It holds each
  command with its source, each refusal with its reason and each setting
  change as before and after.

Changing

  PATCH /characters/ID/settings
      {"automation.health.restBelow": 0.6, "automation.party.enabled": true}
      Writes settings under "automation" into the character's own file. It
      takes effect at once. The answer lists each as before and after. A path
      the client does not have, or a value of the wrong kind, refuses the
      whole request. Lists of rows (spell lists, monster rules) and settings
      outside "automation" are saved as a form: see saveProfile below.
  POST /characters/ID/command
      {"line": "par"}
      One command for the realm, through the client's command queue.
  POST /call/METHOD
      {"args": ["ID", "loop name"]}
      Anything a window can do. METHOD is a name from GET /channels, for
      example connect, disconnect, loadProfile, startLoop, stopMoving,
      setAutomationSwitch, settingsSnapshot, saveProfile, saveGlobal. The
      answer is {"result": ...}, exactly what a window is given. Arguments
      and results are described in GET /channels/source.
  GET /channels
      Every method name and its channel.
  GET /channels/source
      The client's own description of every method, its arguments and what
      it answers, as TypeScript text. Search it for a method's name.

Every change made here is written to the character's activity record first,
marked "api".
`;
}
