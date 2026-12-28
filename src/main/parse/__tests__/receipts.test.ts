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

  /*
   * Rayzor's cleric to Hog on OmniverseBBS, 2026-12-28
   * (`2026-12-28_03-25-28_rayzor_cleric.mudcap.jsonl` t=2572502): the first got
   * an empty line and the prompt, and the Talk card ran one message behind.
   */
  const PROMPT = '[HP=166/194,MA=152/152]:';
  const TO_HOG = '--- Telepath Sent to Hog ---';

  it('drops a telepath answered by an empty line and the prompt', () => {
    const { send, read } = session();
    send('/hog necro is i');
    read('/hog necro is i');
    read('');
    read(PROMPT);
    send('/hog got skull mask lol');
    read('/hog got skull mask lol');
    expect(read(TO_HOG).groups['sent']).toBe('got skull mask lol');
  });

  it('keeps a telepath whose receipt follows an empty line', () => {
    // A bare Enter sent behind it echoes as the empty line.
    const { send, read } = session();
    send('/hog pretty much!');
    read('/hog pretty much!');
    read('');
    expect(read(TO_HOG).groups['sent']).toBe('pretty much!');
  });

  it('keeps a telepath whose receipt comes after a prompt with no empty line', () => {
    const { send, read } = session();
    send('/hog pretty much!');
    read('/hog pretty much!');
    read(PROMPT);
    expect(read(TO_HOG).groups['sent']).toBe('pretty much!');
  });

  it('drops a telepath to nobody online', () => {
    const { send, read } = session();
    send('/hog are you there');
    read('/hog are you there');
    read('Yang just entered the Realm.');
    const refused = read('Cannot find user!');
    expect(refused.type).toBe('telepath-no-user');
    expect(refused.groups).toMatchObject({ player: 'hog', sent: 'are you there' });
    send('/hog there you are');
    read('/hog there you are');
    expect(read(TO_HOG).groups['sent']).toBe('there you are');
  });

  it('drops a telepath the server answered with `slow down`', () => {
    const { send, read } = session();
    send('/Yang @health');
    read('/Yang @health');
    read("Why don't you slow down for a few seconds?");
    send('/Yang @stats');
    read('/Yang @stats');
    expect(read('--- Telepath Sent to Yang ---').groups['sent']).toBe('@stats');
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
