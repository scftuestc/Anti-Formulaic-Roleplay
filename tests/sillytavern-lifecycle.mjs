import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindHostLifecycleEvents } from '../src/host/lifecycleEvents.js';
import { initAppContext } from '../src/host/appContext.js';
import { streamingRuntimeState } from '../src/host/streamingState.js';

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
