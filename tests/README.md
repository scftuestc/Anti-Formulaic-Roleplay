# Regression tests

The tests use Node's built-in runner with synthetic messages, mocked transports, and lightweight DOM/host fixtures. They cover rule/text processing, AI ownership and privacy, message/Swipe persistence, the “深度清理” workflow, and UI behavior. They do not install dependencies, call a model API, or require host source fixtures.

From the repository root, run:

```sh
npm test
# or
node --test tests/*.mjs
```

Shared fake-host setup lives in `tests/helpers/host.mjs`; it installs a synthetic chat, settings, and save function without a browser. New tests should prefer it over duplicating host stubs.

The writeback tests mock `TavernHelper.generateRaw`; streaming tests use an in-test SSE parser rather than the host parser. They do not verify compatibility with a live SillyTavern or Luker host. That still requires manual testing on the target installation.

The full testing map, known coverage gaps, and manual acceptance matrix are documented in [docs/testing.md](../docs/testing.md).
