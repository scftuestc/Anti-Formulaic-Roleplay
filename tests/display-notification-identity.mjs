import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { deferred } from './helpers/async.mjs';
import { initAppContext } from '../src/host/appContext.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { refreshMessageDisplay } from '../src/chat/display.js';
import { installGlobals } from './helpers/globals.mjs';
import { installAppContext, installDocumentStub, installFakeHost } from './helpers/host.mjs';

// LoreFrame's presence check is cached per module instance; enable it once so
// MESSAGE_UPDATED cases are exercised without depending on real DOM globals.
after(installGlobals({ 'online-content-floating-window': true }));

beforeEach(t => {
    installAppContext(t);
    t.after(installDocumentStub());
});

const boundaries = [
    'none', 'chat', 'chat-id', 'message', 'swipe', 'unmaterialized',
    'generation', 'generation-cancelled', 'text', 'display', 'host-hook',
];

for (const scheduler of ['raf', 'timeout']) {
    for (const event of ['rendered', 'updated']) {
        for (const boundary of boundaries) {
            test(`${scheduler} ${event}: deferred notification ${boundary}`, async t => {
                generationLifecycle.cancelActive();
                const frames = [];
                const emitted = [];
                const msg = {
                    is_user: false,
                    mes: 'original',
                    swipe_id: 0,
                    swipes: ['original', 'other'],
                    extra: { qianqianjie: { keep: true } },
                };
                const host = {
                    chat: [msg],
                    chatId: 'one',
                    eventSource: { emit: async (...args) => emitted.push(args) },
                    eventTypes: { CHARACTER_MESSAGE_RENDERED: 'rendered', MESSAGE_UPDATED: 'updated' },
                    updateMessageBlock() {
                        if (boundary === 'host-hook') host.chat = [];
                    },
                };
                initAppContext({ chat: host.chat, getSillyTavernContext: () => host });

                const schedule = fn => frames.push(fn);
                t.after(installGlobals(scheduler === 'raf'
                    ? { requestAnimationFrame: schedule }
                    : { requestAnimationFrame: undefined, setTimeout: schedule }));
                try {
                    if (boundary === 'unmaterialized') msg.swipe_id = 2;
                    const before = JSON.stringify(msg);
                    let released = 0;
                    assert.equal(refreshMessageDisplay(0, {
                        emitRenderedEvent: event === 'rendered',
                        atomicSwap: { release() { released += 1; } },
                    }), true);

                    if (boundary === 'chat') host.chat = [msg];
                    if (boundary === 'chat-id') host.chatId = 'two';
                    if (boundary === 'message') host.chat[0] = structuredClone(msg);
                    if (boundary === 'swipe') { msg.swipe_id = 1; msg.mes = 'other'; }
                    if (boundary === 'text') msg.mes = 'edited';
                    if (boundary === 'display') msg.extra.display_text = 'edited display';
                    if (boundary === 'generation' || boundary === 'generation-cancelled') {
                        generationLifecycle.startGeneration({ chat: host.chat, chatId: 'one' });
                        if (boundary === 'generation-cancelled') generationLifecycle.cancelActive();
                    }

                    assert.equal(frames.length, 1);
                    assert.deepEqual(emitted, []);
                    frames.shift()();
                    await settle();
                    assert.deepEqual(emitted, boundary === 'none' ? [[event, 0]] : []);
                    assert.equal(released, 0);
                    assert.equal(frames.length, 1);
                    frames.shift()();
                    assert.equal(released, 1);
                    assert.equal(frames.length, 0);
                    assert.deepEqual(msg.extra.qianqianjie, { keep: true });
                    if (!['chat', 'chat-id', 'message', 'swipe', 'text', 'display', 'host-hook'].includes(boundary)) {
                        assert.equal(JSON.stringify(msg), before);
                    }
                } finally {
                    generationLifecycle.cancelActive();
                }
            });
        }
    }
}

test('atomic display releases the snapshot before projecting the Difference button', async t => {
    const msg = { is_user: false, mes: 'answer', swipe_id: 0, swipes: ['answer'] };
    const messageNode = {
        nodeType: 1,
        mesid: '0',
        attributes: { mesid: '0' },
        matches: selector => selector === '.mes',
        closest: selector => selector === '.mes' ? messageNode : null,
        getAttribute: name => messageNode.attributes[name],
        querySelectorAll: () => [],
        querySelector: () => null,
        children: [],
        style: {},
    };
    const buttonArea = {
        children: [], parentElement: messageNode,
        querySelector: () => null,
        appendChild(button) { button.parentElement = this; this.children.push(button); },
    };
    messageNode.querySelector = selector => selector === '.mes_buttons' ? buttonArea : null;
    const chatEl = { querySelector: () => messageNode, querySelectorAll: () => [messageNode] };
    document.getElementById = id => id === 'chat' ? chatEl : null;
    document.querySelectorAll = () => [];
    document.createElement = () => ({
        attributes: {}, style: {}, children: [],
        setAttribute(name, value) { this.attributes[name] = String(value); },
        getAttribute(name) { return this.attributes[name]; },
    });
    const { host } = installFakeHost({ chat: [msg] });
    host.updateMessageBlock = () => {};
    const order = [];
    const frames = [];
    t.after(installGlobals({ requestAnimationFrame: fn => frames.push(fn) }));
    refreshMessageDisplay(0, {
        atomicSwap: { release() { order.push('release'); messageNode.attributes.mesid = '0'; } },
    });
    await settle();
    assert.equal(frames.length, 1);
    messageNode.attributes.mesid = 'hidden';
    frames.shift()();
    assert.deepEqual(order, ['release']);
    assert.equal(buttonArea.children.length, 1);
});

test('a rejected user render notification releases the display once after the listener settles', async (t) => {
    const frames = [];
    t.after(installGlobals({ requestAnimationFrame: fn => frames.push(fn) }));
    const emitted = [];
    const host = {
        chat: [{ is_user: true, mes: 'fixture' }], chatId: 'one',
        updateMessageBlock() {},
        event_types: { USER_MESSAGE_RENDERED: 'user-rendered', MESSAGE_UPDATED: 'updated' },
    };
    const listener = deferred();
    initAppContext({
        chat: host.chat, getSillyTavernContext: () => host,
        eventSource: { emit(...args) {
            emitted.push(args);
            return listener.promise;
        } },
    });
    let released = 0;
    assert.equal(refreshMessageDisplay(0, {
        emitRenderedEvent: true, atomicSwap: { release() { released++; } },
    }), true);
    assert.deepEqual(emitted, []);
    frames.shift()();
    await settle();
    assert.deepEqual(emitted, [['user-rendered', 0]]);
    assert.equal(released, 0);
    assert.equal(frames.length, 0);
    listener.reject(new Error('fixture'));
    await settle();
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.equal(released, 1);
});
