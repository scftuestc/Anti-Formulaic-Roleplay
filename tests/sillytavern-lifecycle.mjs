import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { installGlobals } from './helpers/globals.mjs';
import { installFakeHost, installHostEvents } from './helpers/host.mjs';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { scheduleDiffReinjectionAfterGeneration } from '../src/diff/bottomEntryPlacement.js';

test('generation-entry reinjection is a no-op without a host document', t => {
    let frame;
    t.after(installGlobals({ document: undefined, requestAnimationFrame: callback => { frame = callback; } }));
    let injections = 0;
    scheduleDiffReinjectionAfterGeneration(() => { injections++; });
    assert.equal(injections, 0);
    frame();
    assert.equal(injections, 0);
});

test('helper stop events for plugin background requests do not clear host streaming state', t => {
    installFakeHost({ t });
    const events = installHostEvents(t, ['GENERATION_STOPPED']);
    bindHostLifecycleEvents();
    const previous = streamingRuntimeState.isStreamingGeneration;
    t.after(() => { streamingRuntimeState.isStreamingGeneration = previous; });
    streamingRuntimeState.isStreamingGeneration = true;
    events.emit('GENERATION_STOPPED', 'veridis-ai-rewrite-generation-1-123');
    assert.equal(streamingRuntimeState.isStreamingGeneration, true);
    events.emit('GENERATION_STOPPED', 'veridis-deep-clean-123-1');
    assert.equal(streamingRuntimeState.isStreamingGeneration, true);

    events.emit('GENERATION_STOPPED', 'another-extension-generation');
    assert.equal(streamingRuntimeState.isStreamingGeneration, false);
    streamingRuntimeState.isStreamingGeneration = true;
    events.emit('GENERATION_STOPPED');
    assert.equal(streamingRuntimeState.isStreamingGeneration, false);
});
