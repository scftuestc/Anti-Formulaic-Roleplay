import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanseMessageDataAtIndex } from '../src/chat/cleanse.js';
import { resetAiRewriteRuntimeState } from '../src/aiRewrite/runtime.js';
import { initAppContext } from '../src/host/appContext.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { handleStreamingToken } from '../src/host/streaming.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { markRegexDirty } from '../src/rules/state.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installDocumentStub, installFakeHost, installTavernHelper, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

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

function previewHost(t, withFrames = true) {
    const frames = new Map();
    const rendered = [];
    const finals = [];
    let nextFrame = 0;
    if (withFrames) {
        globalThis.requestAnimationFrame = callback => {
            frames.set(++nextFrame, callback);
            return nextFrame;
        };
        globalThis.cancelAnimationFrame = id => frames.delete(id);
    }
    installDocumentStub();
    const surface = {};
    const node = { querySelector: selector => selector === '.mes_text' ? surface : null };
    document.getElementById = id => id === 'chat' ? { querySelector: () => node } : null;
    document.querySelectorAll = () => [];
    const settings = makeSettings({
        rules: [{ subRules: [
            { mode: 'regex', targets: ['a+b'], replacements: ['X'] },
            { mode: 'text', rewriteMode: 'ai', targets: ['!'], replacements: ['?'] },
        ] }],
    });
    const { chat } = installFakeHost({
        settings, chat: [makeAssistantMessage('')],
        context: {
            powerUserSettings: {},
            messageFormatting(text) { rendered.push(text); return text; },
        },
    });
    const processor = {
        async onProgressStreaming(id, text) { chat[id].mes = text.trim(); return text; },
        async finalizeIntermediaryMessage(id, text) { await this.onProgressStreaming(id, text, true); },
        onErrorStreaming() {},
    };
    initAppContext({ getStreamingProcessor: () => processor });
    markRegexDirty();
    const session = generationLifecycle.startGeneration({ chatId: getCurrentChatIdentity(), chat });
    streamingRuntimeState.isStreamingGeneration = true;
    handleStreamingToken(id => { finals.push(chat[id].mes); });
    t.after(() => {
        delete globalThis.requestAnimationFrame;
        delete globalThis.cancelAnimationFrame;
        initAppContext({ getStreamingProcessor: null });
        generationLifecycle.cancelActive('test');
        streamingRuntimeState.isStreamingGeneration = false;
        markRegexDirty();
        installDocumentStub();
        document.querySelectorAll = () => [];
    });
    function paint() {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(callback => callback());
    }
    return { chat, settings, processor, session, rendered, finals, frames, paint };
}

test('stream previews coalesce on the latest full host text without delaying the host or changing chat', async t => {
    const { chat, processor, rendered, frames, paint } = previewHost(t);
    assert.equal(await processor.onProgressStreaming(0, 'ab'), 'ab');
    await processor.onProgressStreaming(0, 'ab aa');
    await processor.onProgressStreaming(0, '  ab aab!  ');
    assert.deepEqual(rendered, []);
    assert.equal(frames.size, 1);
    paint();
    assert.deepEqual(rendered, ['X X?']);
    assert.equal(chat[0].mes, 'ab aab!');
    await processor.onProgressStreaming(0, 'ab aab! ab');
    paint();
    assert.deepEqual(rendered, ['X X?', 'X X? X']);
});

test('Luker auto-continue and the actual final frame supersede queued previews immediately', async t => {
    const { processor, rendered, finals, paint } = previewHost(t);
    await processor.onProgressStreaming(0, 'ab old');
    await processor.finalizeIntermediaryMessage(0, 'ab round', { suppressEmit: true, deferEmit: true });
    assert.deepEqual(rendered, ['X round']);
    assert.deepEqual(finals, []);
    await processor.onProgressStreaming(0, 'ab partial');
    await processor.finalizeIntermediaryMessage(0, 'ab done!', { deferEmit: true });
    assert.deepEqual(finals, ['ab done!']);
    paint();
    assert.deepEqual(rendered, ['X round', 'X done?']);
});

test('a final host callback cancels the pending preview before awaiting the host', async t => {
    const { processor, rendered, paint } = previewHost(t);
    await processor.onProgressStreaming(0, 'ab');
    const finishing = processor.onProgressStreaming(0, 'ab', true);
    paint();
    await finishing;
    assert.deepEqual(rendered, ['X']);
});

test('closing the AI scope schedules the request before the next visual frame', async t => {
    const { processor, settings, session, rendered } = previewHost(t);
    t.after(installTavernHelper(async () => '{}'));
    t.after(() => resetAiRewriteRuntimeState('test'));
    settings.rules[0].subRules[1].targets = ['ready'];
    settings.aiRewrite = {
        ...structuredClone(defaultAiRewriteSettings), xmlScopeTag: 'story',
        baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model',
    };
    await processor.onProgressStreaming(0, '<story>Case ready.');
    assert.equal(session.requestState, 'idle');
    await processor.onProgressStreaming(0, '<story>Case ready.</story>');
    assert.equal(session.requestState, 'scheduled');
    assert.deepEqual(rendered, []);
});

test('queued preview cannot repaint an edited, replaced, stopped, failed or superseded target', async t => {
    const { processor, session, chat, rendered, paint } = previewHost(t);
    const original = chat[0];
    for (const invalidate of [
        () => { original.mes = 'edited'; },
        () => { chat[0] = { ...original }; },
        () => { original.swipe_id = 1; },
        () => initAppContext({ chat: [...chat] }),
        () => initAppContext({ getStreamingProcessor: () => null }),
        () => { streamingRuntimeState.isStreamingGeneration = false; },
        () => processor.onErrorStreaming(),
        () => generationLifecycle.markFinalSource(session.generationId, 'message-received'),
        () => generationLifecycle.startGeneration({ chatId: session.chatId, chat }),
    ]) {
        initAppContext({ chat, getStreamingProcessor: () => processor });
        chat[0] = original;
        original.swipe_id = 0;
        streamingRuntimeState.isStreamingGeneration = true;
        await processor.onProgressStreaming(0, 'ab');
        invalidate();
        paint();
        assert.deepEqual(rendered, []);
    }
});

test('host without animation frames still previews synchronously', async t => {
    const { processor, rendered } = previewHost(t, false);
    await processor.onProgressStreaming(0, 'ab');
    assert.deepEqual(rendered, ['X']);
});
