import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { installGlobals, restoreAfter } from './globals.mjs';
import { getCurrentChatIdentity } from '../../src/host/context.js';
import { generationLifecycle } from '../../src/host/generationLifecycle.js';
import { streamingRuntimeState } from '../../src/host/streamingState.js';
import { flushIncrementalChatSave } from '../../src/chat/persistence.js';
import { buildAiRewriteTaskCheck, resetAiRewriteRuntimeState, scheduleAiRewriteForMessage } from '../../src/aiRewrite/runtime.js';
import {
    installDocumentStub,
    installFakeHost,
    installTavernHelper,
    makeAssistantMessage,
    makeRewriteSettings,
} from './host.mjs';

export function installFinalizationHost(t, { text = '他极其认真地检查桌面。', ai = {}, extra = [] } = {}) {
    resetAiRewriteRuntimeState();
    generationLifecycle.cancelActive('test-reset');
    const wasStreaming = streamingRuntimeState.isStreamingGeneration;
    // Register first so pending work finishes while its host, response stubs and DOM still exist.
    t.after(async () => {
        resetAiRewriteRuntimeState();
        generationLifecycle.cancelActive('page-unload');
        streamingRuntimeState.isStreamingGeneration = wasStreaming;
        await flushIncrementalChatSave();
    });
    restoreAfter(t, installDocumentStub());
    restoreAfter(t, installGlobals({ Luker: undefined, CultivationRuleRouter: undefined }));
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
    const { host } = installFakeHost({ t, chat, settings });
    return { chat, host, msg, settings };
}

export function setupFinalization(t, options) {
    const { chat, host, msg, settings } = installFinalizationHost(t, options);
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

export function installProgressToasts(t, { luker = false } = {}) {
    const toasts = [];
    const element = () => ({
        classList: new Set(),
        isConnected: true,
        setAttribute() {},
        addEventListener(type, action) {
            if (type === 'click') this.click = () => action({ preventDefault() {}, stopPropagation() {} });
        },
        appendChild(child) { this.child = child; },
        remove() { this.removed = true; this.isConnected = false; },
    });
    document.createElement = element;
    const toastr = {
        info(text, caption, options) {
            const close = element();
            const toast = element();
            const surface = luker ? element() : null;
            const body = luker ? element() : toast;
            const title = { textContent: caption };
            const message = { textContent: text };
            if (surface) {
                const nodes = { '.luker-toast-body': body, '.toast-title': title, '.toast-message': message };
                surface.querySelector = selector => nodes[selector] || null;
            }
            toast.querySelector = selector => {
                if (selector === '.toast-close-button') return close;
                if (selector === '.luker-toast-surface') return surface;
                return null;
            };
            toasts.push({ toast, body, title, message, options, dismiss: () => close.click(), stop: () => body.child.child.click() });
            return { jquery: true, 0: toast };
        },
    };
    t.after(installGlobals({ toastr }));
    return toasts;
}
