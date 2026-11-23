# Design Problems Catalogue

Grouped by the review dimension that usually catches them. Each line is the symptom to look for.

## Change propagation (structure, rules)

- **Shotgun surgery**: one conceptual change forces edits across many files.
- **Divergent change**: one class edited for many unrelated reasons; more than one responsibility.
- **Parallel hierarchies / enums**: adding a variant here means adding one there.
- **Duplicated rule**: the same predicate or threshold implemented in two places that must agree
  and drift.
- **Leaky change radius**: changing a private detail breaks callers that depended on it.

## Coupling (API surface)

- **Feature envy**: a function mostly works another type's data.
- **Inappropriate intimacy**: two classes reaching into each other's internals.
- **Message chains**: `a.b().c().d()`; the caller knows the whole graph.
- **Middle man**: a class that only delegates.
- **Temporal coupling**: calls must happen in an order nothing enforces.
- **Hidden global state**: singletons, statics, ambient context read deep in a call tree.
- **Stamp coupling**: a whole object passed where one field would do.
- **Control coupling**: a boolean or mode flag that switches what the callee does.
- **Cyclic dependencies** between packages or modules.
- **Layer violations**: a lower layer knows a higher one, or a layer is skipped.

## Cohesion and size (structure)

- **God class / blob**: one type owns too much.
- **Long method**: mixed levels of abstraction in one body.
- **Long parameter list**: often a missing type.
- **Data clumps**: the same values always travel together.
- **Shallow modules**: interface as complex as the implementation.
- **Pass-through methods / variables**: threaded through layers that never use them.
- **Speculative generality**: hooks, parameters or abstractions with no consumer.
- **Lazy class**: too thin to justify existing.

## Types and modelling (API surface, hygiene)

- **Primitive obsession**: raw ints, floats, strings, packed longs for units or domain concepts.
- **Boolean blindness**: `f(true, false, true)`.
- **Stringly typed** keys, states or kinds.
- **Illegal states representable**: nullable fields that must be set together, mutually
  exclusive flags.
- **Type switches** repeated across the codebase instead of one sealed or polymorphic dispatch.
- **Refused bequest**: a subclass ignoring most of what it inherits.
- **Anemic model**: data classes with behaviour in managers and helpers.
- **Wrong precision or representation**: a quantity in a type too narrow or of the wrong kind.

## Consistency between models (rules, state)

- **Two models of one truth**: planner vs executor, client vs server, computing the same thing
  differently.
- **Cache without invalidation story**: derived state that can go stale with no rule for when.
- **Repaired is not fresh**: an incrementally maintained structure that differs from rebuilding
  it from the same inputs.
- **Aliasing**: a "frozen" snapshot still sharing mutable state with its source.
- **Order dependence**: output depends on iteration, hash or thread arrival order.
- **Implicit invariants**: correctness conditions that live in a head, not a type or assertion.
- **Modelling typical inputs, not the algorithm**: one value read where the source sums many, a
  clamp per term where the source clamps the total.

## Error handling and contracts (state, API)

- **Swallowed errors**: empty catches, failures replaced by defaults.
- **Sentinel returns** indistinguishable from "nothing found".
- **Exceptions as control flow.**
- **Inconsistent failure modes** for the same kind of failure.
- **Unbounded work**: loops or searches with no budget, deadline or exit.

## Abstraction quality (structure)

- **Leaky abstraction**: callers must know implementation details.
- **Wrong abstraction**: a shared helper bent by flags to fit callers that were never alike.
- **Premature abstraction**: an interface with one implementation and none coming.
- **Reinvented helpers**: local copies of what a library or core helper already does.
- **Inconsistent vocabulary**: one concept, several names; or one name, several concepts.

## Lifecycle and concurrency (state)

- **Ownership ambiguity**: unclear who creates, mutates, disposes.
- **Shared mutable state across threads** without a declared confinement rule.
- **Resource leaks**: listeners, handles, subscriptions never released.
- **Re-entrancy**: callbacks mutating the structure being iterated.
- **Unbounded growth**: memo or refusal sets that never shrink.

## Hot-path cost (hygiene)

- Allocation in inner loops: boxing, lambdas, pairs, iterators, boxed-key map lookups.
- Work repeated per element that could be hoisted.
- Debug or inspection paths left in hot code.

## Testability and observability (hygiene)

- **Untestable seams**: logic reachable only inside the full runtime.
- **Tests coupled to implementation**: break on refactor, miss bugs.
- **Mock-heavy tests**, usually signalling coupling in the code under test.
- **Opaque failures**: no log or telemetry that says why.

## Documentation drift (hygiene)

- **Stale comments or docs** describing old behaviour.
- **Facts stated twice** that now disagree.
- **Dead code and dead flags**: config or branches nothing reaches.
