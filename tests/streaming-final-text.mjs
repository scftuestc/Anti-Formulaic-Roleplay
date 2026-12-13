import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanseMessageDataAtIndex } from '../src/chat/cleanse.js';
import { initAppContext } from '../src/host/appContext.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { handleStreamingToken } from '../src/host/streaming.js';
import { markRegexDirty } from '../src/rules/state.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

test('Luker auto-continue suppresses intermediate finalization but not a deferred final or ordinary finish', async (t) => {
    const { chat, host } = installFakeHost({ chat: [makeAssistantMessage('')], settings: makeSettings({ rules: [] }) });
    const processor = {
        async onProgressStreaming(id, text) { chat[id].mes = text; },
        async finalizeIntermediaryMessage(id, text, options) {
            await this.onProgressStreaming(id, text, true);
            if (options.fail) throw new Error('host failure');
        },
    };
    markRegexDirty();
    t.after(() => {
        markRegexDirty();
        initAppContext({ getStreamingProcessor: null });
        generationLifecycle.cancelActive('test');
    });
    const finals = [];
    for (const finishOptions of [{ deferEmit: true }, { unlockUI: true }]) {
        const session = generationLifecycle.startGeneration({ chatId: host.chatId, chat });
        const current = { ...processor };
        initAppContext({ getStreamingProcessor: () => current });
        handleStreamingToken((id) => finals.push(chat[id].mes));
        const intermediate = { deferEmit: true, suppressEmit: true };
        await current.finalizeIntermediaryMessage(0, 'partial', intermediate);
        assert.equal(chat[0].mes, 'partial');
        assert.deepEqual(finals, []);
        assert.equal(session.requestState, 'idle');
        await assert.rejects(current.finalizeIntermediaryMessage(0, 'partial', { ...intermediate, fail: true }), /host failure/);
        await current.finalizeIntermediaryMessage(0, 'complete', finishOptions);
        assert.deepEqual(finals.splice(0), ['complete']);
    }
});

test('final cleanup applies only program rules and never AI replacements', () => {
    installDocumentStub();
    const settings = makeSettings({
        rules: [{
            name: 'Fixture',
            enabled: true,
            subRules: [
                { enabled: true, mode: 'text', rewriteMode: 'ai', targets: ['极其'], replacements: ['严肃'] },
                { enabled: true, mode: 'regex', rewriteMode: 'program', targets: ['—+'], replacements: ['，'] },
            ],
        }],
        aiRewrite: { ...structuredClone(defaultAiRewriteSettings), enabled: true, xmlScopeTag: '' },
    });
    const original = '他极其认真地检查桌面——随后停下。';
    const msg = makeAssistantMessage(original);
    installFakeHost({ chat: [msg], settings, chatId: 'fixture-chat' });
    cleanseMessageDataAtIndex(0);
    assert.equal(msg.mes, '他极其认真地检查桌面，随后停下。');
    assert.doesNotMatch(msg.mes, /严肃/u);
});
