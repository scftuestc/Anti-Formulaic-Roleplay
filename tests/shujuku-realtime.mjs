import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearAiRewriteDebugLog, getAiRewriteRuntimeLog } from '../src/aiRewrite/debug.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { clearPendingShujukuRewrite, markLatestMessageShujukuRewritePending } from '../src/shujuku/realtime.js';
import { installChatChangeEvents, installDocumentStub, installFakeHost, makeSettings } from './helpers/host.mjs';

const programRule = {
    name: 'Fixture',
    enabled: true,
    subRules: [{
        enabled: true,
        mode: 'text',
        rewriteMode: 'program',
        targets: ['极其'],
        replacements: ['严肃'],
    }],
};

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => new Promise(resolve => setImmediate(resolve));

function makeFrame(headRevision, entries = []) {
    return { version: 2, headRevision, logEntries: entries };
}

function makeEntry(targetMessageIndex, parentRevision, commitRevision, operations) {
    return { targetMessageIndex, parentRevision, commitRevision, operations };
}

function makeRowUpsert(sheetKey, rowId, cells) {
    return { kind: 'row_upsert', sheetKey, rowId, cells };
}

function makeMessage(isolationKey, frame) {
    return {
        is_user: false,
        mes: 'reply',
        TavernDB_ACU_Identity: isolationKey,
        TavernDB_ACU_IsolatedData: { [isolationKey]: { storageFrame: frame } },
    };
}

function makeTable(rows) {
    return {
        sheet1: {
            name: 'Sheet One',
            content: [['row_id', 'content'], ...rows.map((row) => [...row])],
            sourceData: { hiddenPhysicalColumns: [] },
        },
    };
}

function initialFrame(targetIndex, rowId, value) {
    return makeFrame('r1', [
        makeEntry(targetIndex, null, 'r1', [makeRowUpsert('sheet1', rowId, [rowId, value])]),
    ]);
}

function appendFrameEntry(frame, targetIndex, rowId, value, revision) {
    frame.logEntries.push(makeEntry(
        targetIndex,
        frame.headRevision,
        revision,
        [makeRowUpsert('sheet1', rowId, [rowId, value])],
    ));
    frame.headRevision = revision;
}

function setup({ rows, message, updateRow }) {
    clearPendingShujukuRewrite();
    clearAiRewriteDebugLog();
    installDocumentStub();
    const settings = makeSettings({
        shujukuAutoProgramRewriteEnabled: true,
        rules: [programRule],
    });
    const table = makeTable([...rows]);
    const chat = [message];
    const { host } = installFakeHost({ chat, settings, chatId: 'fixture-chat' });
    const callbacks = [];
    const calls = [];
    const api = {
        exportTableAsJson: () => table,
        updateRow: async (payload) => {
            calls.push(payload);
            return updateRow ? updateRow(payload, calls.length, table) : true;
        },
        registerTableUpdateCallback(callback) {
            callbacks[0] = callback;
        },
    };
    const previousWindow = globalThis.window;
    globalThis.window = { ...(previousWindow || {}), AutoCardUpdaterAPI: api };
    return {
        chat,
        host,
        table,
        callbacks,
        calls,
        restore() {
            clearPendingShujukuRewrite();
            if (previousWindow === undefined) delete globalThis.window;
            else globalThis.window = previousWindow;
        },
    };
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
        await tick(5);
    }
}

function findCheckEvent(result) {
    return getAiRewriteRuntimeLog().find((event) => (
        event.stage === 'shujuku-program-check' && event.details.result === result
    ));
}

test('a callback during an active rewrite drains the pending follow-up', async () => {
    let releaseFirst;
    let signalFirstStarted;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    const firstStarted = new Promise((resolve) => { signalFirstStarted = resolve; });
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setup({
        rows: [['row1', '极其认真'], ['row2', '极其认真2']],
        message,
        updateRow: async (payload, count) => {
            if (count === 1) {
                signalFirstStarted();
                await firstGate;
            }
            return true;
        },
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');
        ctx.callbacks[0]();
        await firstStarted;

        const nextMessage = makeMessage('iso-b', initialFrame(1, 'row2', '极其认真2'));
        ctx.chat.push(nextMessage);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(nextMessage.TavernDB_ACU_IsolatedData['iso-b'].storageFrame, 1, 'row2', '极其认真2', 'r2');
        ctx.callbacks[0]();
        releaseFirst();

        await waitFor(() => ctx.calls.length === 2);
        assert.deepEqual(ctx.calls[1].data, { content: '严肃认真2' });
    } finally {
        releaseFirst();
        ctx.restore();
    }
});

test('a failed row update keeps the rewrite armed for the next callback', async () => {
    let attempts = 0;
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setup({
        rows: [['row1', '极其认真']],
        message,
        updateRow: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('fixture update failure');
            return true;
        },
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');

        ctx.callbacks[0]();
        await waitFor(() => attempts === 1);
        await tick(10);

        ctx.callbacks[0]();
        await waitFor(() => attempts === 2);
        assert.equal(ctx.calls.length, 2);
    } finally {
        ctx.restore();
    }
});

function bindChatChanges(t) {
    const { AutoCardUpdaterAPI } = window;
    const events = installChatChangeEvents(t);
    window.AutoCardUpdaterAPI = AutoCardUpdaterAPI;
    bindHostLifecycleEvents();
    return events;
}

for (const [cause, reason] of [['external edit', 'row-validation-failed'], ['chat reopened', 'stale']]) {
    test(`partial row updates stop after the first write (${cause})`, async t => {
        const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
        const ctx = setup({
            rows: [['row1', '极其认真'], ['row2', '极其认真2']],
            message,
            updateRow: (payload, count, table) => {
                if (count !== 1) return true;
                if (events) {
                    // Reopen the same chat and reuse the message before the first write resolves.
                    for (const chatId of ['other-chat', 'fixture-chat']) {
                        ctx.host.chatId = chatId;
                        events.emit('CHAT_CHANGED', chatId);
                    }
                } else {
                    table.sheet1.content[2][1] = '外部修改';
                }
                return true;
            },
        });
        const events = cause === 'chat reopened' ? bindChatChanges(t) : null;
        t.after(ctx.restore);

        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const frame = message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame;
        frame.logEntries.push(makeEntry(0, 'r1', 'r2', [
            makeRowUpsert('sheet1', 'row1', ['row1', '极其认真']),
            makeRowUpsert('sheet1', 'row2', ['row2', '极其认真2']),
        ]));
        frame.headRevision = 'r2';

        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        const event = findCheckEvent('partial');
        assert.ok(event);
        assert.equal(event.details.reason, reason);
        assert.equal(event.details.changedCount, 1);
        assert.equal(event.details.attemptedCount, 1);
        assert.equal(event.details.batchCount, 2);
        assert.equal(event.details.stopped, true);
    });
}

test('a stale pending rewrite is cleared without writing after a chat change', async () => {
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const ctx = setup({
        rows: [['row1', '极其认真']],
        message,
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');
        ctx.host.chatId = 'other-chat';

        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 0);

        ctx.host.chatId = 'fixture-chat';
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 0);

        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r3');
        ctx.callbacks[0]();
        await settle();
        assert.equal(ctx.calls.length, 1);
        assert.deepEqual(ctx.calls[0].data, { content: '严肃认真' });
    } finally {
        ctx.restore();
    }
});
