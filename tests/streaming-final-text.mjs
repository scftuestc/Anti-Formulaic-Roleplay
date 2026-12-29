import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanseMessageDataAtIndex } from '../src/chat/cleanse.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { resetAiRewriteRuntimeState } from '../src/aiRewrite/runtime.js';
import { collectAiMatches } from '../src/aiRewrite/matching.js';
import { getMessageDiffMeta } from '../src/diff/messageMeta.js';
import { initAppContext } from '../src/host/appContext.js';
import { getCurrentChatIdentity } from '../src/host/context.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { handleStreamingToken } from '../src/host/streaming.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { markProcessorsDirty, markRulesDataDirty } from '../src/rules/state.js';
import { applyScopedReplacements, applyStreamingProgram } from '../src/rules/engine.js';
import { defaultAiRewriteSettings } from '../src/settings/defaults.js';
import { installGlobals } from './helpers/globals.mjs';
import { installDocumentStub, installFakeHost, installHostEvents, installTavernHelper, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

test('plain text rule edits invalidate both final and streaming processors', t => {
    const { settings } = installFakeHost({ t });
    t.after(() => markProcessorsDirty());
    for (const replacement of ['first', 'second']) {
        settings.rules = [{ subRules: [
            { targets: ['X'], replacements: [replacement] },
            { targets: ['Y'], replacements: ['preview'], rewriteMode: 'ai' },
        ] }];
        markRulesDataDirty({ rulesUi: false });
        assert.equal(applyScopedReplacements('X Y'), replacement + ' Y');
        assert.equal(applyStreamingProgram('X Y', []), replacement + ' preview');
    }
});

test('Luker auto-continue suppresses intermediate finalization but not a deferred final or ordinary finish', async (t) => {
    const { chat, host, restore } = installFakeHost({ chat: [makeAssistantMessage('')], settings: makeSettings({ rules: [] }) });
    const processor = {
        async onProgressStreaming(id, text) { chat[id].mes = text; },
        async finalizeIntermediaryMessage(id, text, options) {
            await this.onProgressStreaming(id, text, true);
            if (options.fail) throw new Error('host failure');
        },
    };
    markProcessorsDirty();
    t.after(() => {
        markProcessorsDirty();
        generationLifecycle.cancelActive('page-unload');
    });
    t.after(restore);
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

test('stream choices are local to the previous frame, processor, scope, offset and matched text', t => {
    const settings = makeSettings({
        scopeTags: [{ startTag: '<keep>' }],
        rules: [{ subRules: [
            { mode: 'regex', targets: ['[xy]'], replacements: ['x', 'x!'] },
            { mode: 'regex', rewriteMode: 'ai', targets: ['x'], replacements: ['M', 'N'] },
        ] }],
    });
    installFakeHost({ t, settings });
    markProcessorsDirty();
    t.after(() => markProcessorsDirty());
    const draws = [0, 0.9, 0.9, 0, 0.9];
    const random = t.mock.method(Math, 'random', () => draws.shift() ?? 0);
    const choices = [];
    const preview = text => applyStreamingProgram(text, choices);
    const frame = 'x<keep>x</keep>x';
    assert.equal(preview(frame), 'N<keep>x</keep>M!');
    assert.equal(preview(frame), 'N<keep>x</keep>M!');
    assert.equal(random.mock.callCount(), 4);
    assert.equal(preview('y<keep>x</keep>x'), 'N!<keep>x</keep>M!');
    assert.equal(random.mock.callCount(), 5);
    assert.equal(preview('y'), 'N!');
    assert.equal(choices.length, 2);
    assert.equal(preview('y<keep>x</keep>x'), 'N!<keep>x</keep>M');
    assert.equal(random.mock.callCount(), 7);
    markProcessorsDirty();
    assert.equal(preview('y'), 'M');
    assert.equal(random.mock.callCount(), 9);
});

test('dense streaming frames reuse each offset without scanning the full previous frame per hit', t => {
    const rules = [{ subRules: [{ targets: ['x'], replacements: ['A', 'B'] }] }];
    installFakeHost({ t, settings: makeSettings({ rules }) });
    markProcessorsDirty();
    t.after(() => markProcessorsDirty());
    let draws = 0, reads = 0;
    t.mock.method(Math, 'random', () => draws++ % 2 ? 0.9 : 0);
    const source = 'xx'.repeat(128);
    const choices = [];
    const expected = 'AB'.repeat(128);
    assert.equal(applyStreamingProgram(source, choices), expected);
    for (const choice of choices) {
        const { processor } = choice;
        Object.defineProperty(choice, 'processor', { get() { reads++; return processor; } });
    }
    assert.equal(applyStreamingProgram(source, choices), expected);
    assert.equal(draws, source.length);
    assert.ok(reads <= source.length * 4, 'previous choices should be visited a bounded number of times');
});

test('final cleanup applies only program rules and never AI replacements', t => {
    t.after(installDocumentStub());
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
    installFakeHost({ t, chat: [msg], settings });
    cleanseMessageDataAtIndex(0);
    assert.equal(msg.mes, '他极其认真地检查桌面，随后停下。');
    assert.doesNotMatch(msg.mes, /严肃/u);
});

function previewFixture(t, withFrames = true) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const frames = new Map();
    const rendered = [];
    let nextFrame = 0;
    const restoreFrames = installGlobals({
        requestAnimationFrame: withFrames ? callback => {
            frames.set(++nextFrame, callback);
            return nextFrame;
        } : undefined,
        cancelAnimationFrame: withFrames ? id => frames.delete(id) : undefined,
    });
    const restoreDocument = installDocumentStub();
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
    const { chat, host, restore } = installFakeHost({
        settings, chat: [makeAssistantMessage('')],
        context: {
            powerUserSettings: {},
            messageFormatting(text) { rendered.push(text); return text; },
        },
    });
    const processor = {
        async onProgressStreaming(id, text) {
            chat[id].mes = text.trim();
            surface.innerHTML = chat[id].mes;
            return text;
        },
        async finalizeIntermediaryMessage(id, text) {
            await this.onProgressStreaming(id, text, true);
            const msg = chat[id];
            if (msg.swipes) msg.swipes[msg.swipe_id] = msg.mes;
        },
        onErrorStreaming() {},
    };
    markProcessorsDirty();
    t.after(() => {
        resetAiRewriteRuntimeState();
        // Drain the shared Diff projection timer while this chat and DOM are still installed.
        t.mock.timers.tick(100);
        // A final frame can leave a receipt waiting for MESSAGE_RECEIVED.
        generationLifecycle.cancelActive('page-unload');
        streamingRuntimeState.isStreamingGeneration = false;
        markProcessorsDirty();
    });
    t.after(restore);
    t.after(restoreFrames);
    t.after(restoreDocument);
    function paint() {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(callback => callback());
    }
    return { chat, host, settings, processor, rendered, frames, paint, surface };
}

function previewHost(t, withFrames) {
    const fixture = previewFixture(t, withFrames);
    const { chat, processor } = fixture;
    const finals = [];
    initAppContext({ getStreamingProcessor: () => processor });
    const session = generationLifecycle.startGeneration({ chatId: getCurrentChatIdentity(), chat });
    streamingRuntimeState.isStreamingGeneration = true;
    handleStreamingToken(id => { finals.push(chat[id].mes); });
    return { ...fixture, session, finals };
}

test('Luker auto-continue replaces the processor and saves only the merged Program final across both rounds', async t => {
    const { chat, host, settings, processor, rendered, frames } = previewFixture(t);
    const events = installHostEvents(t, [
        'GENERATION_STARTED', 'STREAM_TOKEN_RECEIVED', 'GENERATION_ENDED', 'MESSAGE_RECEIVED', 'CHARACTER_MESSAGE_RENDERED',
    ]);
    const saves = [];
    let current;
    initAppContext({ getStreamingProcessor: () => current });
    settings.aiRewrite.autoTriggerEnabled = false;
    settings.rules[0].subRules[0].replacements = ['abX']; // A second pass would append another X.
    chat[0] = { is_user: true, mes: 'start' };
    const msg = { ...makeAssistantMessage(''), swipe_id: 0, swipes: [''], swipe_info: [{}] };
    host.saveChat = async () => { saves.push(structuredClone(msg)); };
    t.after(resetIncrementalChatSaveState);
    bindHostLifecycleEvents();

    await events.emit('GENERATION_STARTED', 'normal', {}, false);
    const first = generationLifecycle.getActive();
    chat.push(msg);
    current = { ...processor, type: 'normal' };
    await events.emit('STREAM_TOKEN_RECEIVED', 'ab!');
    await current.onProgressStreaming(1, 'ab!');
    const [lateFrame] = frames.values();
    await events.emit('STREAM_TOKEN_RECEIVED', 'ab! a');
    await current.finalizeIntermediaryMessage(1, 'ab! a', { unlockUI: false, deferEmit: true, suppressEmit: true });
    assert.deepEqual(rendered, ['abX? a']);
    assert.equal(msg.mes, 'ab! a');
    assert.deepEqual(msg.swipes, ['ab! a']);
    assert.equal(getMessageDiffMeta(msg), null);
    assert.equal(await flushIncrementalChatSave(), false);
    assert.deepEqual(saves, []);

    // No receipt between rounds. The token event carries only the continuation, progress sees the full text.
    current = null;
    await events.emit('GENERATION_STARTED', 'continue', {}, false);
    assert.notEqual(generationLifecycle.getActive().generationId, first.generationId);
    current = { ...processor, type: 'continue' };
    const merged = msg.mes + 'b!';
    await events.emit('STREAM_TOKEN_RECEIVED', 'b!');
    await current.onProgressStreaming(1, merged);
    lateFrame();
    assert.deepEqual(rendered, ['abX? a']);
    assert.equal(msg.mes, merged);
    assert.deepEqual(saves, []);
    await current.finalizeIntermediaryMessage(1, merged, { unlockUI: false, deferEmit: true });
    await flushIncrementalChatSave();
    assert.equal(msg.mes, 'abX! abX!');
    assert.deepEqual(msg.swipes, [msg.mes]);
    assert.deepEqual(getMessageDiffMeta(msg), {
        originalMes: 'ab! ab!', programMes: msg.mes, aiMes: null, reverted: false,
    });
    assert.deepEqual(saves, [msg]);

    await events.emit('GENERATION_ENDED', chat.length);
    await events.emit('MESSAGE_RECEIVED', 1, 'continue');
    await events.emit('CHARACTER_MESSAGE_RENDERED', 1, 'continue');
    assert.equal(await flushIncrementalChatSave(), false);
    assert.deepEqual(saves, [msg]);
});

test('streamed tag boundaries isolate anchored Program captures and reject cross-tag AI matches', async t => {
    const { chat, settings, processor, rendered, paint } = previewHost(t);
    settings.scopeTags = [{ startTag: '<keep>' }];
    settings.aiRewrite.xmlScopeTag = '';
    settings.rules[0].subRules = [
        { mode: 'regex', targets: ['^ab.+aab$'], replacements: ['crossed'] },
        { mode: 'regex', targets: ['^(a+)(?=b)b$'], replacements: ['$1X'] },
        { mode: 'regex', rewriteMode: 'ai', targets: ['^ab.+aab$', 'ab!'], replacements: ['preview'] },
    ];
    markProcessorsDirty();
    const source = 'ab<keep>ab!</keep>aab';
    for (const part of ['a', 'ab<ke', 'ab<keep>ab!</ke', source]) {
        await processor.onProgressStreaming(0, part);
        paint();
        assert.equal(chat[0].mes, part);
        assert.equal(getMessageDiffMeta(chat[0]), null);
    }
    const expected = 'aX<keep>ab!</keep>aaX';
    assert.equal(rendered.at(-1), expected);
    assert.ok(collectAiMatches(source, { ...settings, scopeTags: [] }, settings.aiRewrite).length > 0);
    assert.deepEqual(collectAiMatches(source, settings, settings.aiRewrite), []);
    assert.equal(cleanseMessageDataAtIndex(0), true);
    assert.equal(chat[0].mes, expected);
    assert.equal(getMessageDiffMeta(chat[0]).originalMes, source);
});

test('stream previews coalesce on the latest full host text without delaying the host or changing chat', async t => {
    const { chat, processor, rendered, frames, paint } = previewHost(t);
    const scan = t.mock.method(document, 'querySelectorAll');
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
    assert.equal(scan.mock.callCount(), 0);
    t.mock.timers.tick(100);
    assert.equal(scan.mock.callCount(), 1);
});

for (const [name, options] of [
    ['Luker', { unlockUI: false, deferEmit: true }],
    ['SillyTavern', { unlockUI: true }],
]) {
    test(`${name} leaves the host final visible after an AI-only preview with automatic rewriting off`, async t => {
        const { chat, host, settings, processor, surface, rendered, paint } = previewFixture(t);
        const events = installHostEvents(t, ['GENERATION_STARTED', 'STREAM_TOKEN_RECEIVED'], { luker: name === 'Luker' });
        settings.aiRewrite.autoTriggerEnabled = false;
        host.updateMessageBlock = t.mock.fn();
        initAppContext({ getStreamingProcessor: () => processor });
        t.after(resetIncrementalChatSaveState);
        bindHostLifecycleEvents();
        chat[0] = { is_user: true, mes: 'start' };
        await events.emit('GENERATION_STARTED', 'normal', {}, false);
        const msg = { ...makeAssistantMessage(''), swipe_id: 0, swipes: [''], swipe_info: [{}] };
        chat.push(msg);
        await events.emit('STREAM_TOKEN_RECEIVED', 'Hi!');
        await processor.onProgressStreaming(1, 'Hi!');
        paint();
        assert.equal(surface.innerHTML, 'Hi?');
        await processor.finalizeIntermediaryMessage(1, 'Hi!', options);
        paint();
        assert.equal(msg.mes, 'Hi!');
        assert.deepEqual(msg.swipes, [msg.mes]);
        assert.equal(surface.innerHTML, msg.mes);
        assert.deepEqual(rendered, ['Hi?']);
        assert.equal(host.updateMessageBlock.mock.callCount(), 0);
        assert.deepEqual(getMessageDiffMeta(msg), {
            originalMes: msg.mes, programMes: msg.mes, aiMes: null, reverted: false,
        });
    });
}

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
    assert.deepEqual(rendered, ['X round']);
});

test('a final host callback cancels the pending preview before awaiting the host', async t => {
    const { chat, processor, rendered, paint } = previewHost(t);
    t.after(() => assert.equal(generationLifecycle.consumeStreamingHostReceipt(0, chat[0]), null));
    await processor.onProgressStreaming(0, 'ab');
    const finishing = processor.onProgressStreaming(0, 'ab', true);
    paint();
    await finishing;
    assert.deepEqual(rendered, []);
});

test('closing the AI scope schedules the request before the next visual frame', async t => {
    const { processor, settings, session, rendered } = previewHost(t);
    t.after(installTavernHelper(async () => '{}'));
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
