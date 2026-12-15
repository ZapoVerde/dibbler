/**
 * @file frontend/src/lib/durableChatTurnPending.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — the pending retry record for one chat
 * @description
 * Split out of durableChatTurn.ts along the persistence seam: this file owns the one value that
 * survives a reload — the intent a submit has not yet had acknowledged — and the rule that a retry
 * keeps its original request id. It wraps the injected storage boundary and never touches the
 * network or the turn itself.
 *
 * Persistence is deliberately best-effort: `begin` catches a storage failure and keeps the record
 * in memory, because losing the retry record is survivable while the turn has not been submitted
 * yet. `clear` is called once the server has the intent, because dedupe on request_id takes over
 * from there.
 *
 * @api-declaration
 * PendingTurnSlot — constructor(io with load/store/uuid); get(), reload(), begin(input), clear().
 *
 * @contract
 *   assertions:
 *     purity:          impure (browser storage via the injected boundary)
 *     state_ownership: [the pending retry record]
 *     external_io:     [injected pending storage]
 */
import type { DurableChatBoundaries, PendingTurn } from './durableChatTurnContracts';
import { pendingForRetry } from './durableChatTurnModel';

export class PendingTurnSlot {
  private pending: PendingTurn | null;

  constructor(private readonly io: Pick<DurableChatBoundaries, 'load' | 'store' | 'uuid'>) {
    this.pending = io.load();
  }

  get(): PendingTurn | null {
    return this.pending;
  }

  reload(): void {
    this.pending = this.io.load() ?? this.pending;
  }

  begin(input: Omit<PendingTurn, 'requestId'>): PendingTurn {
    const pending = pendingForRetry(input, this.pending, () => this.io.uuid());
    try {
      this.io.store(pending);
    } catch (err) {
      // Losing the retry record is survivable; the turn itself has not been submitted yet.
      console.warn('[chat-turn] could not persist the pending turn', err);
    }
    this.pending = pending;
    return pending;
  }

  clear(): void {
    this.io.store(null);
    this.pending = null;
  }
}
