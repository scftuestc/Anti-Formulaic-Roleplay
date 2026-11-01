import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanseMessageDataAtIndex } from '../src/chat/cleanse.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

const todo = 'enabled by the PR-2 fix';

test('final cleanup never commits an AI preview from the streaming frame', { todo }, () => {
    installDocumentStub();
    const settings = makeSettings({
        rules: [{
            name: 'Fixture',
            enabled: true,
            subRules: [
                { enabled: true, mode: 'text', rewriteMode: 'ai', targets: ['极其'], replacements: ['认真'] },
                { enabled: true, mode: 'regex', rewriteMode: 'program', targets: ['—+'], replacements: ['，'] },
            ],
        }],
        aiRewrite: { ...structuredClone(defaultAiRewriteSettings), enabled: true, xmlScopeTag: '' },
    });
    const original = '他极其认真地检查桌面——随后停下。';
    const msg = makeAssistantMessage(original);
    installFakeHost({ chat: [msg], settings, chatId: 'fixture-chat' });
    cleanseMessageDataAtIndex(0, {
        streamingFrame: {
            originalText: original,
            programText: '他认真地检查桌面，随后停下。',
        },
    });
    assert.equal(msg.mes, '他极其认真地检查桌面，随后停下。');
    assert.doesNotMatch(msg.mes, /认真/u);
});
