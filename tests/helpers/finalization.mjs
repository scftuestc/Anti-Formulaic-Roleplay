import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { getCurrentChatIdentity } from '../../src/host/context.js';
import { generationLifecycle } from '../../src/host/generationLifecycle.js';
import { buildAiRewriteTaskCheck, resetAiRewriteRuntimeState, scheduleAiRewriteForMessage } from '../../src/aiRewrite/runtime.js';
import {
    installDocumentStub,
    installFakeHost,
    installTavernHelper,
    makeAssistantMessage,
    makeRewriteSettings,
    resetHostGlobals,
} from './host.mjs';

export function setupFinalization({ text = '他极其认真地检查桌面。', ai = {}, extra = [] } = {}) {
    resetAiRewriteRuntimeState();
    generationLifecycle.cancelActive('test-reset');
    installDocumentStub();
    resetHostGlobals();
    const settings = makeRewriteSettings([{
        enabled: true,
        mode: 'text',
        rewriteMode: 'ai',
        targets: ['极其'],
        replacements: ['认真'],
        aiPromptTemplate: 'Rewrite the marked sentence.',
    }], ai);
    const msg = makeAssistantMessage(text);
    const chat = [msg, ...extra];
    const { host } = installFakeHost({ chat, settings });
    const chatId = getCurrentChatIdentity();
    const session = generationLifecycle.startGeneration({ chatId, chat, mode: 'normal' });
    generationLifecycle.bindMessage(0, { generationId: session.generationId, chatId, chat });
    const payload = {
        automatic: true,
        generationId: session.generationId,
        chatId,
        messageId: 0,
        source: 'test',
        streamingSnapshot: true,
    };
    return { chat, host, msg, settings, session, generationId: session.generationId, payload };
}

// Dispatch the scheduled callback, leaving any deferred helper response under test control.
export async function startScheduledRewrite(t, payload) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { task, reason } = buildAiRewriteTaskCheck(payload);
    assert.ok(task, reason);
    assert.equal(scheduleAiRewriteForMessage(payload, { preparedTask: task }), true);
    t.mock.timers.tick(1);
    await settle();
    return task;
}

export function installReply(t) {
    const counter = { calls: 0 };
    t.after(installTavernHelper(async (config) => {
        counter.calls += 1;
        const prompt = config.ordered_prompts[0].content;
        const ids = [...prompt.matchAll(/<rewrite_target id="([^"]+)"/g)].map((match) => match[1]);
        return JSON.stringify(Object.fromEntries(ids.map((id) => [id, '认真'])));
    }));
    return counter;
}

export function installProgressToasts(t) {
    const toasts = [];
    const element = () => ({
        setAttribute() {},
        addEventListener(type, action) {
            if (type === 'click') this.click = () => action({ preventDefault() {}, stopPropagation() {} });
        },
        appendChild(child) { this.child = child; },
        remove() { this.removed = true; },
    });
    document.createElement = element;
    globalThis.toastr = {
        info() {
            const close = element();
            const toast = element();
            toast.querySelector = selector => selector === '.toast-close-button' ? close : null;
            toasts.push({ toast, dismiss: () => close.click(), stop: () => toast.child.child.click() });
            return { jquery: true, 0: toast };
        },
    };
    t.after(() => {
        resetAiRewriteRuntimeState();
        delete globalThis.toastr;
        delete document.createElement;
    });
    return toasts;
}
