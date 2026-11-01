import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanseMessageDataAtIndex } from '../src/chat/cleanse.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

const original = '他极其认真地检查桌面。';
const cleaned = '他严肃认真地检查桌面。';

function setup(message) {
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
    installFakeHost({ chat, settings, chatId: 'fixture-chat' });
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
