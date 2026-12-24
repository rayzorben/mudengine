/**
 * Which send a receipt belongs to when an earlier one was never confirmed.
 *
 * Yang on OmniverseBBS, 2026-12-24 (`logs/2026-12-24_17-20-08_yang.mudcap.jsonl`):
 * two `>Dimebag {ok}` got no receipt, and the Talk card then showed
 * `--- Message Directed to Dimebag ---` for `>dimeb i ask myself that all of the time`.
 */
import { describe, expect, it } from 'vitest';
import { Classifier } from '../Classifier';
import { line } from './Classifier.harness';

const RECEIPT = '--- Message Directed to Dimebag ---';
const TYPED = '>dimeb i ask myself that all of the time';
const SAID = 'i ask myself that all of the time';

function session() {
  const classifier = new Classifier();
  return {
    send: (command: string) => classifier.observeCommand(command),
    read: (text: string) => classifier.classify(line(text)).block
  };
}

describe('a send the server never confirmed', () => {
  it('reads `Message Not Sent` and takes that say off the queue', () => {
    const { send, read } = session();
    send('>Dimebag {ok}');
    const refused = read('--- Message Not Sent ---');
    expect(refused.type).toBe('directed-refused');
    expect(refused.groups).toMatchObject({ player: 'Dimebag', sent: '{ok}' });
    send(TYPED);
    expect(read(RECEIPT).groups['sent']).toBe(SAID);
  });

  it('leaves a waiting telepath alone when a directed say is refused', () => {
    const { send, read } = session();
    send('/Dimebag @health');
    send('>Dimebag {ok}');
    expect(read('--- Message Not Sent ---').groups['sent']).toBe('{ok}');
    expect(read('--- Telepath Sent to Dimebag ---').groups['sent']).toBe('@health');
  });

  it('binds the send the server echoed over an older one it swallowed', () => {
    const { send, read } = session();
    send('>Dimebag {ok}');
    send(TYPED);
    expect(read(TYPED).type).toBe('command-echo');
    expect(read(RECEIPT).groups['sent']).toBe(SAID);
    // The swallowed one went with it: a second receipt has nothing to bind.
    expect(read(RECEIPT).groups['sent']).toBeUndefined();
  });

  it('shows the words after both of the sends Yang lost that day', () => {
    const { send, read } = session();
    send('>Dimebag {ok}'); // taken by Martok's `Hit any key to continue`
    send('>Dimebag {ok}');
    read('>Dimebag {ok}');
    read('--- Message Not Sent ---');
    send(TYPED);
    read(TYPED);
    expect(read(RECEIPT).groups['sent']).toBe(SAID);
  });

  it('binds two echoed before either receipt in the order they were sent', () => {
    const { send, read } = session();
    send('>Dimebag one');
    send('>Dimebag two');
    read('>Dimebag one');
    read('>Dimebag two');
    expect(read(RECEIPT).groups['sent']).toBe('one');
    expect(read(RECEIPT).groups['sent']).toBe('two');
  });
});
