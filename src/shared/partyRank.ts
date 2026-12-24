/**
 * The ranks of a party and what `automation.party.rank` may say of them
 * (`AutoRank`). Out of `config.ts`, which only names the setting's type.
 */

/** The ranks of a party, in the order the party list prints them (`PartyMember.rank`). */
export const PARTY_RANKS = ['front', 'mid', 'back'] as const;
export type PartyRank = (typeof PARTY_RANKS)[number];

/** What `party.rank` may say: a rank to stand in, or `none` to stay where the party put you. */
export const PARTY_RANK_CHOICES = ['none', ...PARTY_RANKS] as const;
export type PartyRankChoice = (typeof PARTY_RANK_CHOICES)[number];

/**
 * Where this character stands, which MajorMUD prints on `st` between the
 * figures and the spell effects while in a party (themajorbbs, 2026-12-23;
 * captures/065:97). Front and back are on the wire (OCI logs); the middle is as
 * `You have moved to the middle ranks of your group.` spells it. Any case: the
 * monster notes key a sentence in lower case (`effectKey`).
 */
export const OWN_RANK_LINE =
  /^You are in the (?<rank>front|mid(?:dle)?|back) ranks? of your group\.$/i;
