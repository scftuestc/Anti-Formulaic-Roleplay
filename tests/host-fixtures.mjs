import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAppContext, initAppContext } from '../src/host/appContext.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { deferred, waitForAbort } from './helpers/async.mjs';
import { setupFinalization } from './helpers/finalization.mjs';
import { installGlobals, withGlobals } from './helpers/globals.mjs';
import { installAppContext, installDisplayFrames, installFakeHost, installHostEvents } from './helpers/host.mjs';

test('host events move one registration at a time and preserve duplicate on calls', async t => {
    const events = installHostEvents(t, ['MESSAGE_RECEIVED']);
    const calls = [];
    const first = () => calls.push('first');
    const other = () => calls.push('other');
    const last = () => calls.push('last');
    events.on('MESSAGE_RECEIVED', other);
    events.on('MESSAGE_RECEIVED', first);
    events.makeLast('MESSAGE_RECEIVED', last);
    events.on('MESSAGE_RECEIVED', other);
    events.makeFirst('MESSAGE_RECEIVED', first);
    events.makeFirst('MESSAGE_RECEIVED', first);
    events.makeLast('MESSAGE_RECEIVED', other);
    await events.emit('MESSAGE_RECEIVED');
    assert.deepEqual(calls, ['first', 'last', 'other', 'other']);
});

for (const [host, expected] of [['Luker', ['a', 'c', 'b']], ['SillyTavern', ['a', 'b', 'c']]]) {
    test(`${host} orders a late registration after two makeLast calls`, async t => {
        const event = 'MESSAGE_RECEIVED';
        const events = installHostEvents(t, [event], { luker: host === 'Luker' });
        const calls = [];
        const a = () => calls.push('a');
        const b = () => calls.push('b');
        const c = () => calls.push('c');
        events.on(event, a);
        events.on(event, b);
        events.makeLast(event, a);
        events.makeLast(event, b);
        events.on(event, c);
        await events.emit(event);
        assert.deepEqual(calls, expected);
        events.makeFirst(event, b);
        assert.deepEqual(events.listeners(event), [b, a, c]);
    });
}

test('host dispatch waits for each listener and uses the order captured at dispatch', async t => {
    const events = installHostEvents(t, ['MESSAGE_RECEIVED']);
    const gate = deferred();
    t.after(gate.resolve);
    const calls = [];
    const second = () => calls.push('second');
    events.on('MESSAGE_RECEIVED', second);
    events.makeFirst('MESSAGE_RECEIVED', async function (index, type) {
        assert.equal(this, events);
        calls.push([index, type]);
        await gate.promise;
        calls.push('resumed');
    });
    const dispatched = events.emit('MESSAGE_RECEIVED', 0, 'continue');
    events.makeFirst('MESSAGE_RECEIVED', second);
    assert.deepEqual(calls, [[0, 'continue']]);
    gate.resolve();
    await dispatched;
    assert.deepEqual(calls, [[0, 'continue'], 'resumed', 'second']);
    calls.length = 0;
    await events.emit('MESSAGE_RECEIVED', 1, 'normal');
    assert.deepEqual(calls, ['second', [1, 'normal'], 'resumed']);
});

test('a failed listener does not skip later listeners or hide a test failure', async t => {
    const events = installHostEvents(t, ['MESSAGE_RECEIVED']);
    const failure = new Error('fixture listener');
    const last = t.mock.fn();
    events.on('MESSAGE_RECEIVED', async () => { throw failure; });
    events.on('MESSAGE_RECEIVED', last);
    await assert.rejects(events.emit('MESSAGE_RECEIVED'), error => error.errors?.[0] === failure);
    assert.equal(last.mock.callCount(), 1);
});

test('finalization releases its active session before the next test', t => {
    const { session } = setupFinalization(t);
    assert.equal(generationLifecycle.getActive(), session);
    t.after(() => assert.equal(generationLifecycle.getActive(), null));
});

test('display callbacks and their layout frames finish before the fake host is restored', t => {
    const { host } = installFakeHost({ t });
    installDisplayFrames(t);
    const paints = [];
    requestAnimationFrame(() => {
        paints.push(getAppContext().getSillyTavernContext());
        requestAnimationFrame(() => paints.push(getAppContext().getSillyTavernContext()));
    });
    assert.equal(paints.length, 0);
    t.after(() => assert.deepEqual(paints, [host, host]));
});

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
