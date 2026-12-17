// In-memory approval protocol. The fake receiver performs no external actions.
import {randomUUID} from 'node:crypto';

export class FakeReceiver {
  #receipts = new Map();
  #mode;

  constructor(mode = 'accept') {
    if (!['accept', 'drop', 'lostAck'].includes(mode)) {
      throw new RangeError('Unknown fake receiver mode');
    }
    this.#mode = mode;
  }

  get acceptedCount() { return this.#receipts.size; }

  async submit(id) {
    if (this.#mode === 'drop') throw new Error('No reply');
    if (!this.#receipts.has(id)) {
      this.#receipts.set(id, Object.freeze({submissionId: id, status: 'accepted'}));
    }
    if (this.#mode === 'lostAck') throw new Error('No reply');
    return this.#receipts.get(id);
  }

  lookup(id) { return this.#receipts.get(id) ?? null; }
}

export function createGateway(receiver, {clock = () => performance.now()} = {}) {
  let current = null;
  let revision = 0;
  let state = 'empty';
  let id = null;
  let pendingLookup = null;
  const audit = [];
  const log = event => audit.push({at: clock(), event, state, revision});
  const claimed = () => ['in_flight', 'accepted', 'unknown'].includes(state);

  // An edit or intervention starts a new review even if the text is unchanged.
  function revise({recipient, body}, nextState, event) {
    current = Object.freeze({recipient, body, revision: ++revision});
    state = nextState;
    log(event);
  }

  function confirmsAcceptance(receipt) {
    return receipt?.submissionId === id && receipt.status === 'accepted';
  }

  async function lookupReceipt() {
    try {
      const receipt = await receiver.lookup(id);
      if (confirmsAcceptance(receipt)) {
        state = 'accepted';
        log('receipt_found');
      } else {
        log('receipt_unconfirmed');
      }
    } catch {
      log('receipt_lookup_failed');
    }
    return state;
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
          state = confirmsAcceptance(receipt) ? 'accepted' : 'unknown';
        } catch {
          state = 'unknown';
        }
        log(state);
        return state;
      },

      async reconcile() {
        if (state !== 'unknown') return state;
        // Concurrent checks share a lookup. Only a later check may look again.
        if (!pendingLookup) {
          pendingLookup = Promise.resolve()
            .then(lookupReceipt)
            .finally(() => { pendingLookup = null; });
        }
        return pendingLookup;
      },
    }),

    inspect: () => ({state, audit: audit.map(entry => ({...entry}))}),
  };
}
