# Regression tests

The boundary protection and writeback tests use Node's built-in test runner and synthetic messages. They do not install dependencies, call a model API, or require host source fixtures.

From the repository root, run:

```sh
node --test tests/*.mjs
```

The writeback tests mock `TavernHelper.generateRaw`; they do not verify compatibility with a live SillyTavern or Luker host. That still requires manual testing on the target installation.
