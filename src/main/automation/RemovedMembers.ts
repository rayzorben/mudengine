/**
 * Who was taken out of the party for good, by the Party card's button
 * (`PartyRemoval`) or their own `@forget`, until they join again, the player
 * takes it back, or the connection ends. The server still lists them until it
 * answers the `uninvite`, and their client may still say `@wait` or hang up in
 * between, so the wait (`PartyWait`), the re-invite (`PartyRejoin`) and Invite
 * When Seen (`AutoInvite`) each ask here before taking them up again.
 */
export class RemovedMembers {
  private readonly names = new Set<string>();

  add(who: string): void {
    this.names.add(who.toLowerCase());
  }

  has(who: string): boolean {
    return this.names.has(who.toLowerCase());
  }

  /** They joined again, or the player took the removal back. */
  back(who: string): void {
    this.names.delete(who.toLowerCase());
  }

  clear(): void {
    this.names.clear();
  }
}
