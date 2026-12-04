/**
 * The client's dropdown (`src/renderer/src/components/Select.tsx`) as a harness
 * drives it: a `button.select` whose `data-value` is the value chosen and,
 * while it is open, a `.select-menu` of `[role="option"]` rows, each with its
 * own `data-value`. The list is in the document only while open, so reading
 * what a dropdown offers opens it and closes it again.
 *
 * One place for the smoke and `check:first-run`; each hands in how it
 * evaluates an expression in the page. A `selector` names the control itself.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long a list is waited for, opening or closing: 60 reads 50ms apart. */
const TRIES = 60;
const EVERY_MS = 50;

export function dropdowns(evaluate) {
  const until = async (expression) => {
    for (let i = 0; i < TRIES; i += 1) {
      if (await evaluate(expression)) return true;
      await sleep(EVERY_MS);
    }
    return false;
  };

  /** Presses the control where its list is in the state `open` is not; false with no control. */
  const press = (selector, open) =>
    evaluate(`
      (() => {
        const control = document.querySelector(${JSON.stringify(selector)});
        if (!control) return false;
        if ((control.getAttribute('aria-expanded') === 'true') !== ${open}) control.click();
        return true;
      })()
    `);

  /**
   * Opens the list and waits until its rows can be seen; false with no
   * control, or one that did not open. `.click()` reaches a row something is
   * drawn over, so the row the list opens on (the chosen one, else the first)
   * is hit-tested at its middle, so a list drawn under the settings panel counts
   * as not open.
   */
  const open = async (selector) =>
    (await press(selector, true)) &&
    (await until(`
      (() => {
        const row =
          document.querySelector('.select-menu [role="option"][aria-selected="true"]') ??
          document.querySelector('.select-menu [role="option"]');
        if (!row) return false;
        const box = row.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return top !== null && row.contains(top);
      })()
    `));

  /** Closes the list by the control, as a second click does, and waits for it to go. */
  const close = async (selector) =>
    (await press(selector, false)) && (await until(`!document.querySelector('.select-menu')`));

  /** The value the dropdown shows as chosen; null with no control. */
  const chosen = (selector) =>
    evaluate(`document.querySelector(${JSON.stringify(selector)})?.dataset.value ?? null`);

  /**
   * What the dropdown offers, in order: each row's value, its words, the
   * heading it is under ('' for none) and whether it is disabled. Null where
   * the control is missing or its list did not open.
   */
  const listed = async (selector) => {
    if (!(await open(selector))) return null;
    const rows = await evaluate(`
      (() => {
        let group = '';
        const rows = [];
        for (const node of document.querySelectorAll('.select-menu .select-options > *')) {
          if (node.matches('.select-group')) group = node.textContent.trim();
          else if (node.matches('[role="option"]')) {
            rows.push({
              value: node.dataset.value ?? '',
              label: node.querySelector('.select-label')?.textContent.trim() ?? '',
              group,
              disabled: node.disabled
            });
          }
        }
        return rows;
      })()
    `);
    await close(selector);
    return rows;
  };

  /**
   * Chooses the row whose value is `value`, as a click on the control and a
   * click on the row do. Answers `chosen`, or why not: `no control` (missing,
   * or its list did not open) or `no option`, with the list closed again.
   */
  const choose = async (selector, value) => {
    if (!(await open(selector))) return 'no control';
    const pressed = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.select-menu [role="option"]')].find(
          (each) => each.dataset.value === ${JSON.stringify(value)} && !each.disabled
        );
        row?.click();
        return row !== undefined;
      })()
    `);
    if (!pressed) {
      await close(selector);
      return 'no option';
    }
    await until(`!document.querySelector('.select-menu')`);
    return 'chosen';
  };

  return { chosen, choose, listed };
}
