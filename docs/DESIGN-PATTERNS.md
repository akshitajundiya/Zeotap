# Design patterns — LLD walkthrough

Two patterns are explicitly required by the spec; one more emerged naturally
from the producer/consumer separation.

---

## 1. State pattern → Incident lifecycle

**File:** `backend/src/workflow/states.ts`

Each `IncidentState` is a class. Transitions are computed by polymorphic
dispatch — the current state's `transition()` decides whether the requested
target is legal, computes any derived fields (e.g. MTTR), or throws a typed
error.

```ts
abstract class State {
  abstract readonly name: IncidentState;
  abstract transition(incident: IncidentLike, to: IncidentState, rca?: RcaInput): TransitionResult;
}

class ResolvedState extends State {
  readonly name = "RESOLVED";
  transition(inc, to, rca) {
    if (to === "CLOSED") {
      const v = RcaValidator.validate(rca);
      if (!v.ok) throw new RcaRequiredError(v.reason);
      const mttrSeconds = Math.floor((Date.now() - inc.firstSeenAt.getTime()) / 1000);
      return { state: "CLOSED", resolvedAt: inc.resolvedAt ?? new Date(), closedAt: new Date(), mttrSeconds };
    }
    if (to === "INVESTIGATING") {
      return { state: "INVESTIGATING", resolvedAt: null, closedAt: null, mttrSeconds: null };
    }
    this.illegal(to);
  }
}
```

### Why a State class per state, not a switch?

* **Single responsibility.** Each class owns the gating rules and side-effects
  for one state. Easier to extend, easier to read.
* **Compile-time discrimination.** Typescript knows what each `transition`
  returns — bugs surface in the type checker.
* **Testability.** The transition function is pure: takes an incident shape +
  target, returns the new shape (or throws). 22 unit tests cover every branch.

### Errors are first-class

```ts
class IllegalTransitionError extends Error { /* HTTP 409 */ }
class RcaRequiredError extends Error      { /* HTTP 422 */ }
```

The route handler catches these by `instanceof` and maps to the correct status
code — no string matching, no generic 500s.

---

## 2. Strategy pattern → Alert dispatch

**File:** `backend/src/workflow/alertStrategy.ts`

Every channel implements:

```ts
interface AlertStrategy {
  readonly channel: string;
  dispatch(ctx: AlertContext): Promise<AlertOutcome>;
}
```

`AlertRouter.route(ctx)` is the policy — given `(severity, componentType)` it
returns the **list** of strategies to fire. `dispatchAll` runs them with
`Promise.allSettled` so one slow channel doesn't block the others.

### Adding a channel

Concrete steps (e.g. add Microsoft Teams):

1. New class `TeamsStrategy implements AlertStrategy { channel = "teams"; ... }`
2. Register: `REGISTRY.teams = new TeamsStrategy()`
3. Update `AlertRouter.route` rules — possibly add it to the P0 list.

No other code touches the workflow engine. That's the point of the strategy
pattern: routing rules are isolated from delivery mechanics.

### Why a router instead of a chain-of-responsibility?

A chain-of-responsibility would require each strategy to know whether to
forward — coupling that defeats the purpose. The Router *centralises policy*
and *decentralises delivery*. The unit tests can assert the policy
independently of the channels, which is much cleaner.

---

## 3. Producer/Consumer with bounded buffer (de facto pattern)

The spec says “high-throughput ingestion … cannot crash if persistence is
slow.” That's textbook producer-consumer with a bounded queue.

* **Producer:** `producer.enqueue()` — synchronous, O(1), never blocks.
* **Buffer:** `RingBuffer` — bounded, drop-oldest on overflow.
* **Consumer 1 (durability):** flush worker → MongoDB `insertMany`.
* **Consumer 2 (workflow):** BullMQ worker → debounce + state machine.

Splitting durability and workflow into two consumers means a slow PG never
slows down the audit lake (and vice versa). The system **degrades gracefully
along whichever axis is sick**.

---

## 4. Optimistic locking on Incident.version

Not a GoF pattern, but a *very* important reliability pattern in this domain.

```sql
UPDATE "Incident"
   SET state = 'CLOSED', version = version + 1
 WHERE id = ? AND version = ?
```

If two operators both attempt to close incident X simultaneously, exactly one
update affects 0 rows (Prisma raises) and the API returns 409 with the current
version — the dashboard refreshes and the operator decides.

Without this, the last write would silently win and you'd have an MTTR computed
against the wrong `firstSeenAt` because the second close happened after the row
moved to a new state.
