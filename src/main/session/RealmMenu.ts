/**
 * What a realm menu says about hanging up, and which realm was chosen (todo 01).
 *
 * Paradigm's menu lists each realm with its mode and, under one that charges
 * for it, `Hang Penalties 25%`. The choice is the next command after `Please
 * select a realm:`, the login script's or the player's. A realm marked `PvE`
 * that states no figure charges nothing; a PvP realm that states none is not
 * read, and the setting decides. See `mudengine-automation` › *Hanging up is
 * how you die, not how you escape*. The chosen realm's name is also told on,
 * penalty or not: it is half of which game this is (`Realm`, todo 34).
 *
 * The same menu lists the options a realm has on (`Lootboxes On`,
 * `realmOptions.ts`), and those of the realm chosen are kept beside its
 * penalty. A line read is the realm saying so; none read says nothing, so a
 * realm's own setting still stands where the menu was silent.
 */
import type { Block } from '../../shared/blocks';
import { asRealmOption, type RealmOption } from '../../shared/realmOptions';
import type { SessionModule } from '../automation/Module';

/** The realm chosen off a menu that said what a hang-up costs there. */
export interface RealmHangPenalty {
  realm: string;
  /** A share of maximum health, as the menu printed it; 0 charges nothing. */
  percent: number;
}

interface Listed {
  name: string;
  pve: boolean;
  percent: number | null;
  options: RealmOption[];
}

export class RealmMenu implements SessionModule {
  private readonly listed = new Map<string, Listed>();
  private latest: Listed | null = null;
  private asking = false;
  private chosen: RealmHangPenalty | null = null;
  private on: readonly RealmOption[] = [];

  /** `named` hears the name the menu printed for each choice it could read. */
  constructor(private readonly named: (realm: string) => void = () => {}) {}

  /** What the chosen realm charges, or null where no menu said. */
  get penalty(): RealmHangPenalty | null {
    return this.chosen;
  }

  /** Whether a menu was read and its answer has not gone out yet: the next command is the choice. */
  get awaitingChoice(): boolean {
    return this.asking;
  }

  /** The options the menu listed under the realm chosen; none where it listed none or was not read. */
  get options(): readonly RealmOption[] {
    return this.on;
  }

  onBlock(block: Block): void {
    switch (block.type) {
      case 'realm-listed': {
        const number = block.groups['number'];
        const name = block.groups['name'];
        if (number === undefined || name === undefined) return;
        // A menu drawn again after it was answered is a new menu.
        if (this.asking) this.forgetMenu();
        this.latest = { name, pve: block.groups['mode'] === 'PvE', percent: null, options: [] };
        this.listed.set(number, this.latest);
        return;
      }
      case 'realm-hang-penalty': {
        const percent = Number(block.groups['percent']);
        if (this.latest !== null && Number.isFinite(percent)) this.latest.percent = percent;
        return;
      }
      case 'realm-option': {
        const option = asRealmOption(block.groups['option']);
        if (this.latest !== null && option !== null) this.latest.options.push(option);
        return;
      }
      case 'prompt-realm':
        this.asking = this.listed.size > 0;
        return;
      default:
        return;
    }
  }

  /**
   * A command went out. At the realm prompt it is the choice, and a choice the
   * menu can answer is returned so the session can say what it read.
   */
  noteCommand(command: string): RealmHangPenalty | null {
    if (!this.asking) return null;
    const row = this.listed.get(command.trim());
    this.forgetMenu();
    // Any answer here replaces the last choice: an unlisted one is not read,
    // never the previous realm's figure left standing.
    this.chosen = null;
    this.on = row?.options ?? [];
    if (row === undefined) return null;
    this.named(row.name);
    const percent = row.percent ?? (row.pve ? 0 : null);
    this.chosen = percent === null ? null : { realm: row.name, percent };
    return this.chosen;
  }

  reset(): void {
    this.forgetMenu();
    this.chosen = null;
    this.on = [];
  }

  private forgetMenu(): void {
    this.listed.clear();
    this.latest = null;
    this.asking = false;
  }
}
