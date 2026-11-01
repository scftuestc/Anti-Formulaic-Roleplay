# Regression tests

The tests use Node's built-in runner with synthetic messages, mocked transports, and an in-test SSE parser. They cover boundary protection/writeback, manual-source rebasing, request options, isolated proxy streaming and cancellation, Deep Clean stop/integrity handling, Luker host detection, font scaling, communication redaction, and the read-only version check. They do not install dependencies, call a model API, or require host source fixtures.

From the repository root, run:

```sh
node --test tests/*.mjs
```

The writeback tests mock `TavernHelper.generateRaw`; streaming tests use an in-test SSE parser rather than the host parser. They do not verify compatibility with a live SillyTavern or Luker host. That still requires manual testing on the target installation.
