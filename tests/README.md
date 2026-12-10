# Regression tests

The tests use Node's built-in runner with synthetic messages, mocked transports, and an in-test SSE parser. They cover rules input/simple syntax, boundary protection/writeback, manual-source rebasing, finalization ownership and streaming final text, request options, isolated proxy streaming and cancellation, Deep Clean timeout/generation-id handling, incremental chat-save flushing, pending swipe-slot ordering, per-swipe extra preservation, deferred notification identity, live diff-button projection, diagnostics redaction, host API error classification, Deep Clean state/summary/concurrent-write/integrity handling, scoped resource-list updates and stable progress-node projection, preset migration/binding, ruleset dirty-state projection and terminology, built-in default preset migration and protection, removed Chinese-variant setting/cache cleanup, default global-prompt migration, Luker host detection, font scaling and minimum readable text bases, shared helper consolidation, sentence boundaries, explicit/automatic theme contrast, opaque theme surfaces, theme initialization/toggle behavior, rule-focus scrolling, modal cancellation/return flows, workspace focus trapping/restoration and non-stopping Deep Clean dismissal, obsolete event-binding cleanup and preserved keyboard paths, native Difference keyboard controls, modal ARIA markup, centralized overlay stacking, unreferenced component-style cleanup, reduced-motion helpers, unchanged-target annotation, diff document staging, and log timestamp/grouping. They do not install dependencies, call a model API, or require host source fixtures.

From the repository root, run:

```sh
npm test
# or
node --test tests/*.mjs
```

Shared fake-host setup lives in `tests/helpers/host.mjs`; it installs a synthetic chat, settings, and save function without a browser. New tests should prefer it over duplicating host stubs.

The writeback tests mock `TavernHelper.generateRaw`; streaming tests use an in-test SSE parser rather than the host parser. They do not verify compatibility with a live SillyTavern or Luker host. That still requires manual testing on the target installation.

The full testing map, known coverage gaps, and manual acceptance matrix are documented in [docs/testing.md](../docs/testing.md).
