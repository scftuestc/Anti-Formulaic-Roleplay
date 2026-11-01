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

test('one message cleanse queues one save including retention changes', async () => {
    resetIncrementalChatSaveState();
    installDocumentStub();
    const chat = [
        makeAssistantMessage('旧消息 0'),
        makeAssistantMessage('旧消息 1'),
        makeAssistantMessage('旧消息 2'),
        makeAssistantMessage('旧消息 3'),
        makeAssistantMessage('他极其认真地检查桌面。'),
    ];
    chat[0].__blai_diff_branch_meta = oldMeta('旧消息 0');
    let saves = 0;
    let savedChat = null;
    const settings = makeSettings({
        diffTrackedMessageLimit: 3,
        rules: [{
            name: 'Fixture',
            enabled: true,
            subRules: [{
                enabled: true,
                mode: 'text',
                rewriteMode: 'program',
                targets: ['极其'],
                replacements: ['严肃'],
            }],
        }],
    });
    installFakeHost({
        chat,
        settings,
        saveChat: async () => {
            saves += 1;
            savedChat = structuredClone(chat);
        },
    });
    try {
        performIncrementalCleanse(4);
        await flushIncrementalChatSave();
        assert.equal(saves, 1);
        assert.equal(savedChat[4].mes, '他严肃认真地检查桌面。');
        assert.equal(Object.hasOwn(savedChat[0].__blai_diff_branch_meta || {}, 'main'), false);
    } finally {
        resetIncrementalChatSaveState();
    }
});

test('one AI apply queues one save including retention changes', async () => {
    resetIncrementalChatSaveState();
    installDocumentStub();
    const chat = [
        makeAssistantMessage('旧消息 0'),
        makeAssistantMessage('旧消息 1'),
        makeAssistantMessage('旧消息 2'),
        makeAssistantMessage('旧消息 3'),
        makeAssistantMessage('当前正文'),
    ];
    chat[0].__blai_diff_branch_meta = oldMeta('旧消息 0');
    const previousMeta = { originalMes: '当前正文', aiMes: null, programMes: '当前正文', reverted: false };
    chat[4].__blai_diff_branch_meta = { main: previousMeta };
    let saves = 0;
    let savedChat = null;
    const settings = makeSettings({ diffTrackedMessageLimit: 3 });
    installFakeHost({
        chat,
        settings,
        saveChat: async () => {
            saves += 1;
            savedChat = structuredClone(chat);
        },
    });
    try {
        const result = applyProgramFallbackRewrites({
            automatic: false,
            index: 4,
            messageRef: chat[4],
            branchKey: 'main',
            claimedMessageText: '当前正文',
            claimedMeta: previousMeta,
            originalText: '旧原文',
            items: [],
            aiSettings: {},
            programProcessors: [],
            settings,
        });
        assert.equal(result.committed, true);
        await flushIncrementalChatSave();
        assert.equal(saves, 1);
        assert.equal(savedChat[4].mes, '旧原文');
        assert.equal(Object.hasOwn(savedChat[0].__blai_diff_branch_meta || {}, 'main'), false);
    } finally {
        resetIncrementalChatSaveState();
    }
});
