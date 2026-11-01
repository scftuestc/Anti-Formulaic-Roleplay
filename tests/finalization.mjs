import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import {
    buildAiRewriteTaskCheck,
    cancelAiRewriteTask,
    markAiRewriteFinalCleanseReady,
    resetAiRewriteRuntimeState,
    scheduleAiRewriteForMessage,
} from '../src/aiRewrite/runtime.js';
import { getTaskFreshnessIssue } from '../src/aiRewrite/task.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import {
    installDocumentStub,
    installFakeHost,
    installTavernHelper,
    makeAssistantMessage,
    makeSettings,
    resetHostGlobals,
} from './helpers/host.mjs';

const todo = 'enabled by the PR-2 fix';

function setup({ text = '他极其认真地检查桌面。', ai = {}, extra = [], rules } = {}) {
    resetAiRewriteRuntimeState();
    generationLifecycle.cancelActive('test-reset');
    installDocumentStub();
    resetHostGlobals();
    const settings = makeSettings({
        rules: rules || [{
            name: 'Fixture',
            enabled: true,
            subRules: [{
                enabled: true,
                mode: 'text',
                rewriteMode: 'ai',
                targets: ['极其'],
                replacements: ['认真'],
                aiPromptTemplate: 'Rewrite the marked sentence.',
            }],
        }],
        aiRewrite: {
            ...structuredClone(defaultAiRewriteSettings),
            enabled: true,
            xmlScopeTag: '',
            baseUrl: 'https://fixture.invalid/v1',
            apiKey: 'fixture-key',
            model: 'fixture-model',
            maxRetries: 0,
            ...ai,
        },
    });
    const msg = makeAssistantMessage(text);
    const chat = [msg, ...extra];
    installFakeHost({ chat, settings, chatId: 'fixture-chat' });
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
    return { chat, msg, settings, session, generationId: session.generationId, chatId, payload };
}

function installReply(counter) {
    return installTavernHelper(async (config) => {
        counter.calls += 1;
        const prompt = config.ordered_prompts[0].content;
        const ids = [...prompt.matchAll(/<rewrite_target id="([^"]+)"/g)].map((match) => match[1]);
        return JSON.stringify(Object.fromEntries(ids.map((id) => [id, '认真'])));
    });
}

async function waitFor(predicate, timeoutMs = 500) {
    const startedAt = Date.now();
    while (!predicate()) {
        if (Date.now() - startedAt > timeoutMs) {
            const stages = (globalThis.__veridisAiRewriteLog || [])
                .slice(-10)
                .map((event) => `${event.stage}: ${JSON.stringify(event.details)}`)
                .join('\n');
            throw new Error(`waitFor timeout\n${stages}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

test('failed deferred apply releases final ownership to the normal cleanse', async () => {
    const h = setup();
    const counter = { calls: 0 };
    const restore = installReply(counter);
    try {
        const task = buildAiRewriteTaskCheck(h.payload).task;
        assert.ok(task, 'fixture task should build');
        assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 0, preparedTask: task }), true);
        await waitFor(() => generationLifecycle.getSession(h.generationId)?.requestState === 'succeeded');
        h.msg.mes = '完全不同的正文。';
        assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
    } finally {
        restore();
    }
});

test('fallback that cannot apply does not claim the final commit', () => {
    const h = setup({
        ai: { apiKey: '' },
        extra: [makeAssistantMessage('后面的消息。')],
    });
    assert.equal(markAiRewriteFinalCleanseReady(h.payload), false);
});

test('automatic targets become stale after a user edit', async () => {
    const h = setup();
    const restore = installTavernHelper(async () => '{}');
    try {
        const taskCheck = buildAiRewriteTaskCheck(h.payload);
        const task = taskCheck.task;
        assert.ok(task, taskCheck.reason);
        const runtime = await import('../src/aiRewrite/runtime.js');
        assert.equal(typeof runtime.markAiRewriteTargetEdited, 'function');
        runtime.markAiRewriteTargetEdited(0, task.branchKey);
        h.msg.mes = `${h.msg.mes} 用户改动`;
        assert.equal(getTaskFreshnessIssue(task), 'message-text-changed');
    } finally {
        restore();
    }
});

test('cancelling a scheduled automatic run prevents it from starting', { todo }, async () => {
    const h = setup();
    const counter = { calls: 0 };
    const restore = installReply(counter);
    try {
        const task = buildAiRewriteTaskCheck(h.payload).task;
        assert.ok(task, 'fixture task should build');
        assert.equal(scheduleAiRewriteForMessage(h.payload, { delayMs: 30, preparedTask: task }), true);
        cancelAiRewriteTask('test-cancel');
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(counter.calls, 0);
        assert.equal(generationLifecycle.getSession(h.generationId)?.requestState, 'cancelled');
    } finally {
        restore();
    }
});
