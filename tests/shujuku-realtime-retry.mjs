// Owns queued Shujuku callbacks, partial writes and retries after row failures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { getAiRewriteRuntimeLog, getShareableRuntimeEvents } from '../src/aiRewrite/debug.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { markLatestMessageShujukuRewritePending } from '../src/shujuku/realtime.js';
import { deferred } from './helpers/async.mjs';
import { installChatChangeEvents } from './helpers/host.mjs';
import {
    programRule, makeFrame, makeEntry, makeRowUpsert, makeMessage, initialFrame, appendFrameEntry,
    setupRealtimeRewrite, findCheckEvent, useHistoryContext,
} from './helpers/shujuku-realtime.mjs';

async function checkPendingFollowUp(t, firstFails) {
    const firstGate = deferred();
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const realtime = setupRealtimeRewrite(t, {
        rows: [['row1', '极其认真'], ['row2', '极其认真2']],
        message,
        updateRow: async (payload, count) => {
            if (count === 1) await firstGate.promise;
            return count !== 1 || !firstFails;
        },
    });
    try {
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');
        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, 1);

        const nextMessage = makeMessage('iso-b', initialFrame(1, 'row2', '极其认真2'));
        realtime.chat.push(nextMessage);
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(nextMessage.TavernDB_ACU_IsolatedData['iso-b'].storageFrame, 1, 'row2', '极其认真2', 'r2');
        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, 1);
        firstGate.resolve();

        await settle();
        assert.equal(realtime.calls.length, 2);
        assert.deepEqual(realtime.calls[1].data, { content: '严肃认真2' });
    } finally {
        firstGate.resolve();
    }
}

test('a callback during an active rewrite drains the pending follow-up', t => checkPendingFollowUp(t, false));
test('failure of an old rewrite does not drop a newly armed callback', t => checkPendingFollowUp(t, true));

for (const scenario of ['queued fill', 'before CRUD log', 'after CRUD log', 'retry', 'replaced parent on retry']) {
    test(`a new frame follows the earlier frame's verified revision (${scenario})`, async t => {
        const prior = makeFrame('r1');
        const reply = makeMessage('iso', null);
        const retry = scenario === 'retry' || scenario === 'replaced parent on retry';
        const realtime = setupRealtimeRewrite(t, {
            message: makeMessage('iso', prior), rows: [['a', '极其认真'], ['b', '极其安静']],
            updateRow({ rowIndex, data }, count, table) {
                if (retry && count === 2) return false;
                if (count === 1 && scenario === 'before CRUD log') fillReply();
                const row = table.sheet1.content[rowIndex];
                row[1] = data.content;
                // Native CRUD can append to an earlier floor after a later frame has already linked to it.
                const index = rowIndex - 1;
                const frame = index === 0 ? prior : reply.TavernDB_ACU_IsolatedData.iso.storageFrame;
                appendFrameEntry(frame, index, row[0], row[1], 'saved-' + count);
                frame.logEntries.at(-1).source = 'manual_crud';
                if (count === 1 && scenario === 'after CRUD log') fillReply();
                return true;
            },
        });
        function fillReply() {
            const fill = makeFrame(prior.headRevision);
            appendFrameEntry(fill, 1, 'b', '极其安静', 'r3');
            reply.TavernDB_ACU_IsolatedData.iso.storageFrame = fill;
            realtime.notify();
        }
        realtime.chat.push(reply);
        useHistoryContext('iso');
        assert.equal(markLatestMessageShujukuRewritePending(1), true);
        appendFrameEntry(prior, 0, 'a', '极其认真', 'r2');
        if (!retry) realtime.notify();
        if (retry || scenario === 'queued fill') fillReply();
        await settle();
        if (retry) {
            assert.equal(findCheckEvent('partial').details.changedCount, 1);
            if (scenario === 'replaced parent on retry') {
                prior.logEntries[0].commitRevision = 'replacement';
                prior.logEntries[1].parentRevision = 'replacement';
            }
            realtime.notify();
            await settle();
        }
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), scenario === 'retry' ? [1, 2, 2] : [1, 2]);
        const second = scenario === 'replaced parent on retry' ? '极其安静' : '严肃安静';
        assert.deepEqual(realtime.table.sheet1.content.slice(1), [['a', '严肃认真'], ['b', second]]);
    });
}

test('a failed row update keeps the rewrite armed for the next callback', async t => {
    const commits = () => getAiRewriteRuntimeLog().filter(event => event.stage === 'shujuku-program-commit');
    const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
    const realtime = setupRealtimeRewrite(t, {
        rows: [['row1', '极其认真']],
        message,
        updateRow: async (_payload, count) => {
            if (count === 1) throw new Error('fixture update failure');
            return true;
        },
    });
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    appendFrameEntry(message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame, 0, 'row1', '极其认真', 'r2');

    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 1);
    assert.equal(commits().length, 0);

    realtime.notify();
    await settle();
    assert.equal(realtime.calls.length, 2);
    assert.deepEqual(realtime.calls[1], realtime.calls[0]);
    assert.equal(commits().length, 1);
});

test('a retry skips successful native rows even when updateRow appends a matching manual_crud revision', async t => {
    const frame = makeFrame('r1');
    const message = makeMessage('iso', frame);
    const rows = [['a', 'X1'], ['b', 'X2'], ['c', 'X3']];
    const rule = { ...programRule, subRules: [{ ...programRule.subRules[0], targets: ['X'], replacements: ['XX'] }] };
    const realtime = setupRealtimeRewrite(t, {
        rows, message, rule,
        updateRow({ rowIndex, data }, count, table) {
            if (count === 2) return false;
            const row = table.sheet1.content[rowIndex];
            row[1] = data.content;
            // skipNotify still persists a row_upsert.
            appendFrameEntry(frame, 0, row[0], row[1], 'saved-' + count);
            frame.logEntries.at(-1).source = 'manual_crud';
            return true;
        },
    });
    useHistoryContext('iso');
    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    frame.logEntries.push(makeEntry(0, 'r1', 'r2', rows.map(row => makeRowUpsert('sheet1', row[0], row))));
    frame.headRevision = 'r2';
    realtime.notify();
    await settle();
    assert.equal(findCheckEvent('partial').details.changedCount, 1);
    assert.equal(frame.headRevision, 'saved-1');
    realtime.notify();
    await settle();
    assert.deepEqual(realtime.calls.map(call => call.rowIndex), [1, 2, 2, 3]);
    assert.deepEqual(realtime.table.sheet1.content.slice(1), [['a', 'XX1'], ['b', 'XX2'], ['c', 'XX3']]);

    assert.equal(markLatestMessageShujukuRewritePending(0), true);
    realtime.table.sheet1.content[1][1] = 'X4';
    appendFrameEntry(frame, 0, 'a', 'X4', 'new-fill');
    realtime.notify();
    await settle();
    assert.equal(realtime.table.sheet1.content[1][1], 'XX4');
});

for (const failure of ['throws', 'returns false']) {
    test(`a second row that ${failure} reports partial and retries only unchanged targets`, async t => {
        const message = makeMessage('iso-a', initialFrame(0, 'row1', '极其认真'));
        const rows = [['row1', '极其认真'], ['row2', '极其认真2'], ['row3', '极其认真3']];
        const realtime = setupRealtimeRewrite(t, {
            rows, message,
            updateRow({ rowIndex, data }, count, table) {
                if (count === 2) {
                    if (failure === 'throws') throw new Error('private fixture failure');
                    return false;
                }
                table.sheet1.content[rowIndex][1] = data.content;
                return true;
            },
        });
        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const frame = message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame;
        frame.logEntries.push(makeEntry(0, 'r1', 'r2', rows.map(row => makeRowUpsert('sheet1', row[0], row))));
        frame.headRevision = 'r2';
        realtime.notify();
        await settle();
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), [1, 2]);
        const partial = findCheckEvent('partial');
        assert.ok(partial);
        assert.equal(partial.details.reason, 'row-write-failed');
        assert.equal(partial.details.changedCount, 1);
        assert.equal(partial.details.attemptedCount, 2);
        assert.equal(partial.details.batchCount, 3);
        const shared = getShareableRuntimeEvents().find(event => event.details.result === 'partial');
        assert.equal(shared.details.reason, 'row-write-failed');
        assert.doesNotMatch(JSON.stringify(shared), /private fixture failure/);
        assert.equal(findCheckEvent('no-changes'), undefined);
        assert.ok(!getAiRewriteRuntimeLog().some(event => event.stage === 'shujuku-program-commit'));
        realtime.notify();
        await settle();
        assert.deepEqual(realtime.calls.map(call => call.rowIndex), [1, 2, 2, 3]);
        assert.equal(getAiRewriteRuntimeLog().find(event => event.stage === 'shujuku-program-commit').details.changedCount, 2);
    });
}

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
        const realtime = setupRealtimeRewrite(t, {
            rows: [['row1', '极其认真'], ['row2', '极其认真2']],
            message,
            updateRow: async (payload, count, table) => {
                if (count !== 1) return true;
                if (events) {
                    // Reopen the same chat and reuse the message before the first write resolves.
                    for (const chatId of ['other-chat', 'fixture-chat']) {
                        realtime.host.chatId = chatId;
                        await events.emit('CHAT_CHANGED', chatId);
                    }
                } else {
                    table.sheet1.content[2][1] = '外部修改';
                }
                return true;
            },
        });
        const events = cause === 'chat reopened' ? bindChatChanges(t) : null;

        assert.equal(markLatestMessageShujukuRewritePending(0), true);
        const frame = message.TavernDB_ACU_IsolatedData['iso-a'].storageFrame;
        frame.logEntries.push(makeEntry(0, 'r1', 'r2', [
            makeRowUpsert('sheet1', 'row1', ['row1', '极其认真']),
            makeRowUpsert('sheet1', 'row2', ['row2', '极其认真2']),
        ]));
        frame.headRevision = 'r2';

        realtime.notify();
        await settle();
        assert.equal(realtime.calls.length, 1);
        const event = findCheckEvent('partial');
        assert.ok(event);
        assert.equal(event.details.reason, reason);
        assert.equal(event.details.changedCount, 1);
        assert.equal(event.details.attemptedCount, 1);
        assert.equal(event.details.batchCount, 2);
        assert.equal(event.details.stopped, true);
    });
}
