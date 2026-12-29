import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { generationLifecycle } from '../src/host/generationLifecycle.js';
import { onMessageReceived } from '../src/host/messageEvents.js';
import { installGlobals } from './helpers/globals.mjs';
import { installDisplayFrames, installFakeHost, installHostEvents } from './helpers/host.mjs';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { scheduleDiffReinjectionAfterGeneration } from '../src/diff/bottomEntryPlacement.js';

async function checkMvuOrder(t, luker) {
    installFakeHost({ t });
    const events = installHostEvents(t, ['GENERATION_STARTED', 'MESSAGE_RECEIVED'], { luker });
    const paint = installDisplayFrames(t);
    const previous = streamingRuntimeState.isStreamingGeneration;
    t.after(installGlobals({ Mvu: undefined }));
    t.after(() => {
        generationLifecycle.cancelActive('test-reset');
        streamingRuntimeState.isStreamingGeneration = previous;
    });
    const before = () => {};
    const after = () => {};
    events.on('MESSAGE_RECEIVED', before);
    bindHostLifecycleEvents();
    events.on('MESSAGE_RECEIVED', after);
    bindHostLifecycleEvents();
    assert.deepEqual(events.listeners('MESSAGE_RECEIVED'), [before, onMessageReceived, after]);
    async function checkOrder(enabled, expected) {
        globalThis.Mvu = enabled ? {} : undefined;
        await events.emit('GENERATION_STARTED', 'normal', {}, false);
        paint();
        assert.deepEqual(events.listeners('MESSAGE_RECEIVED'), expected);
    }
    await checkOrder(true, [onMessageReceived, before, after]);
    // Without a transition the next generation must respect another extension's move.
    events.makeFirst('MESSAGE_RECEIVED', before);
    await checkOrder(true, [before, onMessageReceived, after]);
    await checkOrder(false, [before, after, onMessageReceived]);
    events.makeLast('MESSAGE_RECEIVED', after);
    await checkOrder(false, [before, onMessageReceived, after]);
    const late = () => {};
    events.on('MESSAGE_RECEIVED', late);
    const tail = luker ? [late, after] : [after, late];
    await checkOrder(false, [before, onMessageReceived, ...tail]);
    await checkOrder(true, [onMessageReceived, before, ...tail]);
}

test('Luker keeps one receipt listener across MVU transitions and late registrations', t => checkMvuOrder(t, true));
test('MVU transitions move the single receipt listener before or after other extensions', t => checkMvuOrder(t, false));

test('generation-entry reinjection is a no-op without a host document', t => {
    let frame;
    t.after(installGlobals({ document: undefined, requestAnimationFrame: callback => { frame = callback; } }));
    let injections = 0;
    scheduleDiffReinjectionAfterGeneration(() => { injections++; });
    assert.equal(injections, 0);
    frame();
    assert.equal(injections, 0);
});

test('helper stop events for plugin background requests do not clear host streaming state', async t => {
    installFakeHost({ t });
    const events = installHostEvents(t, ['GENERATION_STOPPED']);
    bindHostLifecycleEvents();
    const previous = streamingRuntimeState.isStreamingGeneration;
    t.after(() => { streamingRuntimeState.isStreamingGeneration = previous; });
    streamingRuntimeState.isStreamingGeneration = true;
    await events.emit('GENERATION_STOPPED', 'veridis-ai-rewrite-generation-1-123');
    assert.equal(streamingRuntimeState.isStreamingGeneration, true);
    await events.emit('GENERATION_STOPPED', 'veridis-deep-clean-123-1');
    assert.equal(streamingRuntimeState.isStreamingGeneration, true);

    await events.emit('GENERATION_STOPPED', 'another-extension-generation');
    assert.equal(streamingRuntimeState.isStreamingGeneration, false);
    streamingRuntimeState.isStreamingGeneration = true;
    await events.emit('GENERATION_STOPPED');
    assert.equal(streamingRuntimeState.isStreamingGeneration, false);
});
