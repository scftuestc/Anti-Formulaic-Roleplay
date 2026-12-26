import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { initAppContext } from '../src/host/appContext.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';
import { scheduleDiffReinjectionAfterGeneration } from '../src/diff/bottomEntryPlacement.js';

test('generation-entry reinjection is a no-op without a host document', () => {
    const previousDocument = globalThis.document;
    const previousRaf = globalThis.requestAnimationFrame;
    delete globalThis.document;
    let frame;
    globalThis.requestAnimationFrame = callback => { frame = callback; };
    try {
        let injections = 0;
        scheduleDiffReinjectionAfterGeneration(() => { injections++; });
        assert.equal(injections, 0);
        frame();
        assert.equal(injections, 0);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousRaf === undefined) delete globalThis.requestAnimationFrame;
        else globalThis.requestAnimationFrame = previousRaf;
    }
});

test('helper stop events for plugin background requests do not clear host streaming state', () => {
    const listeners = new Map();
    const previousWindow = globalThis.window;
    globalThis.window = { addEventListener() {} };
    try {
        initAppContext({
            eventSource: { on(name, listener) { listeners.set(name, listener); } },
            event_types: { GENERATION_STOPPED: 'generation-stopped' },
            getSillyTavernContext: () => ({}),
        });
        bindHostLifecycleEvents();
        const stopped = listeners.get('generation-stopped');
        assert.equal(typeof stopped, 'function');

        streamingRuntimeState.isStreamingGeneration = true;
        stopped('veridis-ai-rewrite-generation-1-123');
        assert.equal(streamingRuntimeState.isStreamingGeneration, true);
        stopped('veridis-deep-clean-123-1');
        assert.equal(streamingRuntimeState.isStreamingGeneration, true);

        stopped('another-extension-generation');
        assert.equal(streamingRuntimeState.isStreamingGeneration, false);
        streamingRuntimeState.isStreamingGeneration = true;
        stopped();
        assert.equal(streamingRuntimeState.isStreamingGeneration, false);
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});
