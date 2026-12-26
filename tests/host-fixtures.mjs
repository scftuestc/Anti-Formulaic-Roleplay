import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { installGlobals, withGlobals } from './helpers/globals.mjs';
import { installAppContext, installFakeHost, installHostEvents } from './helpers/host.mjs';

test('disposing a fake host restores the previous chat, callbacks and optional context fields', t => {
    const original = { ...getAppContext() };
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const events = installHostEvents(t, ['CHAT_CHANGED']);
    const first = installFakeHost({ t });
    const copyText = () => {};
    installAppContext(t, { copyText });
    const second = installFakeHost();
    try {
        assert.equal(getAppContext().chat, second.chat);
        initAppContext({ copyText: null, extraFixtureField: true });
    } finally {
        second.restore();
    }
    assert.equal(getAppContext().getSillyTavernContext(), first.host);
    assert.equal(getAppContext().eventSource, events);
    assert.equal(getAppContext().copyText, copyText);
    assert.equal(Object.hasOwn(getAppContext(), 'extraFixtureField'), false);
    const third = installFakeHost({ t });
    assert.equal(getAppContext().chat, third.chat);
    installHostEvents(t, ['GENERATION_STARTED']);
    t.after(() => {
        assert.deepEqual(getAppContext(), original);
        assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'window'), originalWindow);
    });
});

test('rejected host work restores a shadowed helper getter without inspecting it', async t => {
    const read = t.mock.fn();
    t.after(installGlobals({ get TavernHelper() { return read(); } }));
    const before = Object.getOwnPropertyDescriptor(globalThis, 'TavernHelper');
    const pending = deferred();
    const task = withGlobals({ TavernHelper: undefined }, () => pending.promise);
    assert.equal(Object.hasOwn(globalThis, 'TavernHelper'), false);
    pending.reject(new Error('fixture failure'));
    await assert.rejects(task, /fixture failure/u);
    assert.deepEqual(Object.getOwnPropertyDescriptor(globalThis, 'TavernHelper'), before);
    assert.equal(read.mock.callCount(), 0);
});

test('pending and already aborted requests reject with the original cancellation reason', async () => {
    const controller = new AbortController();
    const pending = waitForAbort(controller.signal);
    const reason = new Error('cancel fixture');
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
    await assert.rejects(waitForAbort(controller.signal), error => error === reason);
});
