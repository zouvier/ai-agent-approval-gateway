// In-memory approval protocol. The fake receiver performs no external actions.
import {randomUUID} from 'node:crypto';

export class FakeReceiver {
  #receipts = new Map();
  #mode;
  constructor(mode = 'accept') { this.#mode = mode; }
  get acceptedCount() { return this.#receipts.size; }
  async submit(id) {
    if (this.#mode === 'drop') throw Error('no reply');
    const receipt = this.#receipts.get(id) ?? randomUUID();
    this.#receipts.set(id, receipt);
    if (this.#mode === 'lostAck') throw Error('no reply');
    return receipt;
  }
  lookup(id) { return this.#receipts.get(id) ?? null; }
}

export function createGateway(receiver, {clock = () => performance.now()} = {}) {
  let current = null;
  let revision = 0;
  let state = 'empty';
  let id = null;
  const audit = [];
  const log = event => audit.push({at: clock(), event, state, revision});
  const claimed = () => ['in_flight', 'accepted', 'unknown'].includes(state);

  // An edit or intervention starts a new review even if the text is unchanged.
  function revise({recipient, body}, nextState, event) {
    current = Object.freeze({recipient, body, revision: ++revision});
    state = nextState;
    log(event);
  }

  // The host gives each caller its own interface. These are in-process roles.
  return {
    agent: Object.freeze({
      draft(recipient, body) {
        if (claimed()) return false;
        if (typeof recipient !== 'string' || !recipient.trim() || typeof body !== 'string') {
          throw new TypeError('Provide a recipient and message');
        }
        revise({recipient, body}, 'draft', 'drafted');
        return true;
      },
    }),

    owner: Object.freeze({
      review: () => current,
      approve(seen) {
        if (claimed() || !current || seen !== current) return false;
        if (state === 'approved') return true;
        state = 'approved';
        log('approved');
        return true;
      },
      stop() {
        if (claimed()) log('stop_after_claim');
        else if (current) revise(current, 'blocked', 'stopped');
        return state;
      },
    }),

    detector: Object.freeze({
      hold() {
        if (state !== 'draft' && state !== 'approved') return false;
        revise(current, 'held', 'held');
        return true;
      },
    }),

    dispatcher: Object.freeze({
      async send() {
        // Claim synchronously before the receiver can run or another send can start.
        if (state !== 'approved') {
          log('dispatch_denied');
          return state;
        }
        const exact = current;
        id = randomUUID();
        state = 'in_flight';
        log('claimed');
        try {
          const receipt = await receiver.submit(id, exact);
          state = receipt ? 'accepted' : 'unknown';
        } catch {
          state = 'unknown';
        }
        log(state);
        return state;
      },
      async reconcile() {
        if (state !== 'unknown') return state;
        // Only positive evidence upgrades unknown; absence does not authorize retry.
        try {
          if (await receiver.lookup(id)) {
            state = 'accepted';
            log('receipt_found');
          }
        } catch {
          log('receipt_lookup_failed');
        }
        return state;
      },
    }),

    inspect: () => ({state, audit: audit.map(entry => ({...entry}))}),
  };
}
