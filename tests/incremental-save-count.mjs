import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performIncrementalCleanse } from '../src/chat/cleanse.js';
import { applyProgramFallbackRewrites } from '../src/aiRewrite/apply.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

function oldMeta(text) {
    return {
        main: { originalMes: text, aiMes: null, programMes: text, reverted: false },
    };
}

function setupRetention(t, text, rules = []) {
    resetIncrementalChatSaveState();
    t.after(resetIncrementalChatSaveState);
    t.after(installDocumentStub());
    const chat = Array.from({ length: 4 }, (_, i) => makeAssistantMessage(`旧消息 ${i}`));
    chat[0].__blai_diff_branch_meta = oldMeta(chat[0].mes);
    const message = makeAssistantMessage(text);
    const index = chat.push(message) - 1;
    const settings = makeSettings({ diffTrackedMessageLimit: 3, rules });
    const snapshots = [];
    installFakeHost({
        t, chat, settings,
        saveChat: async () => { snapshots.push(structuredClone(chat)); },
    });
    async function assertSingleSave(expected) {
        await flushIncrementalChatSave();
        assert.equal(snapshots.length, 1);
        const [saved] = snapshots;
        assert.equal(saved[index].mes, expected);
        assert.equal(Object.hasOwn(saved[0].__blai_diff_branch_meta || {}, 'main'), false);
    }
    return { message, index, settings, assertSingleSave };
}

test('one message cleanse queues one save including retention changes', async t => {
    const { index, assertSingleSave } = setupRetention(t, '他极其认真地检查桌面。', [{
        name: 'Fixture',
        enabled: true,
        subRules: [{
            enabled: true,
            mode: 'text',
            rewriteMode: 'program',
            targets: ['极其'],
            replacements: ['严肃'],
        }],
    }]);
    performIncrementalCleanse(index);
    await assertSingleSave('他严肃认真地检查桌面。');
});

test('one AI apply queues one save including retention changes', async t => {
    const { message, index, settings, assertSingleSave } = setupRetention(t, '当前正文');
    message.__blai_diff_branch_meta = oldMeta(message.mes);
    const result = applyProgramFallbackRewrites({
        automatic: false,
        index,
        messageRef: message,
        branchKey: 'main',
        claimedMessageText: message.mes,
        claimedMeta: message.__blai_diff_branch_meta.main,
        originalText: '旧原文',
        items: [],
        aiSettings: {},
        programProcessors: [],
        settings,
    });
    assert.equal(result.committed, true);
    await assertSingleSave('旧原文');
});
