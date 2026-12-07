import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanseMessageDataAtIndex, performIncrementalCleanse } from '../src/chat/cleanse.js';
import { getMessageDiffBranchKey } from '../src/chat/messageBranch.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

const original = '他极其认真地检查桌面。';
const cleaned = '他严肃认真地检查桌面。';

function setup(message, options = {}) {
    installDocumentStub();
    const settings = makeSettings({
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
    const chat = [message];
    installFakeHost({ chat, settings, chatId: 'fixture-chat', saveChat: options.saveChat });
    const chatId = getCurrentChatIdentity();
    const session = generationLifecycle.startGeneration({ chatId, chat, mode: 'swipe' });
    generationLifecycle.bindMessage(0, { generationId: session.generationId, chatId, chat });
    generationLifecycle.markFinalSource(session.generationId, 'message-received');
    return { chat, msg: message, session };
}

test('streaming swipe order cleans the materialized slot and message', () => {
    const message = makeAssistantMessage(original);
    message.swipes = [''];
    message.swipe_id = 0;
    const { msg } = setup(message);
    try {
        assert.equal(cleanseMessageDataAtIndex(0), true);
        assert.equal(msg.mes, cleaned);
        assert.equal(msg.swipes[0], cleaned);
    } finally {
        generationLifecycle.cancelActive('test-reset');
    }
});

test('pending host swipe slots defer the incremental save until the host fills them', async () => {
    resetIncrementalChatSaveState();
    const message = makeAssistantMessage(original);
    message.swipes = [];
    message.swipes.length = 1;
    message.swipe_id = 0;
    let saves = 0;
    const { msg } = setup(message, {
        saveChat: async () => {
            saves += 1;
        },
    });
    try {
        performIncrementalCleanse(0);
        assert.equal(msg.mes, cleaned);
        assert.equal(saves, 0);
        msg.swipes[0] = msg.mes;
        await new Promise((resolve) => setTimeout(resolve, 0));
        await flushIncrementalChatSave();
        assert.equal(saves, 1);
        assert.equal(msg.swipes[0], cleaned);
    } finally {
        resetIncrementalChatSaveState();
        generationLifecycle.cancelActive('test-reset');
    }
});

test('non-streaming swipe order cleans the message before the host fills the slot', () => {
    const message = makeAssistantMessage(original);
    message.swipes = [];
    message.swipes.length = 1;
    message.swipe_id = 0;
    const { msg } = setup(message);
    try {
        assert.equal(cleanseMessageDataAtIndex(0), true);
        assert.equal(msg.mes, cleaned);
        assert.equal(Object.hasOwn(msg.swipes, 0), false);
        msg.swipes[0] = msg.mes;
        assert.equal(msg.swipes[0], cleaned);
    } finally {
        generationLifecycle.cancelActive('test-reset');
    }
});

test('pending swipe slots above zero keep their branch and defer saving', async () => {
    resetIncrementalChatSaveState();
    const message = makeAssistantMessage(original);
    message.swipes = ['first branch'];
    message.swipes.length = 2;
    message.swipe_id = 1;
    let saves = 0;
    const { msg } = setup(message, {
        saveChat: async () => {
            saves += 1;
        },
    });
    try {
        assert.equal(getMessageDiffBranchKey(msg), 'swipe:1');
        performIncrementalCleanse(0);
        assert.equal(msg.mes, cleaned);
        assert.equal(msg.swipes[0], 'first branch');
        assert.equal(Object.hasOwn(msg.swipes, 1), false);
        assert.equal(saves, 0);
        msg.swipes[1] = msg.mes;
        await new Promise((resolve) => setTimeout(resolve, 0));
        await flushIncrementalChatSave();
        assert.equal(saves, 1);
        assert.equal(msg.swipes[1], cleaned);
    } finally {
        resetIncrementalChatSaveState();
        generationLifecycle.cancelActive('test-reset');
    }
});
