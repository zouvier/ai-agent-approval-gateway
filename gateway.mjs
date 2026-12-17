// Defensive protocol prototype. No real mail, credentials, microphone, or network.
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
  let draft = null, revision = 0, approval = null, state = 'empty', id = null;
  const audit = [];
  const log = (event) => audit.push({at:clock(), event, state, revision});
  const terminal = () => ['in_flight', 'accepted', 'unknown'].includes(state);
  // Host supplies these capabilities to distinct callers. Never give agent
  // the owner or dispatcher capability; object separation isn't process isolation.
  const review = () => draft && {...draft, revision};
  return {
    agent: Object.freeze({
      draft(recipient, body) {
        if (terminal()) return false;
        if (typeof recipient !== 'string' || !recipient.trim() || typeof body !== 'string')
          throw new TypeError('Provide a recipient and message');
        draft = {recipient, body}; revision++; approval = null;
        state = 'draft'; log('drafted'); return true;
      },
    }),
    owner: Object.freeze({
      review,
      approve(seen) {
        if (terminal() || !draft || !seen || seen.revision !== revision ||
            seen.recipient !== draft.recipient || seen.body !== draft.body) return false;
        approval = {...draft, revision}; state = 'approved'; log('approved'); return true;
      },
      stop() {
        if (terminal()) { log('stop_after_claim'); return state; }
        if (draft) { approval = null; state = 'blocked'; log('stopped'); }
        return state;
      },
    }),
    detector: Object.freeze({
      hold() {
        if (state !== 'approved') return false;
        approval = null; state = 'held'; log('held'); return true;
      },
    }),
    dispatcher: Object.freeze({
      async send() {
        // Serialized in this single event loop; no await between check and claim.
        if (state !== 'approved' || !approval || approval.revision !== revision) {
          log('dispatch_denied'); return state;
        }
        const exact = approval;
        id = randomUUID(); approval = null;
        state = 'in_flight'; log('claimed');
        try {
          const receipt = await receiver.submit(id, exact);
          state = receipt ? 'accepted' : 'unknown';
        } catch { state = 'unknown'; }
        log(state); return state;
      },
      async reconcile() {
        if (state !== 'unknown') return state;
        // Only positive evidence upgrades unknown; absence does not authorize retry.
        try { if (await receiver.lookup(id)) { state = 'accepted'; log('receipt_found'); } }
        catch { log('receipt_lookup_failed'); }
        return state;
      },
    }),
    inspect: () => ({state, audit:audit.map(x => ({...x}))}),
  };
}

