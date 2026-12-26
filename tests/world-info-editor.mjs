import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorldInfoCacheSynchronizer } from '../src/host/worldInfoEditor.js';
import { installGlobals } from './helpers/globals.mjs';

function installEditor(t, { open = true, textareas = [] } = {}) {
    const nodes = new Map(textareas.map(textarea => [`#world_entry_content_${textarea.key}`, textarea]));
    const popup = { offsetWidth: open ? 640 : 0, offsetHeight: open ? 480 : 0 };
    t.after(installGlobals({
        document: {
            querySelector(selector) {
                if (selector === '#WorldInfo') return popup;
                return nodes.get(selector) || null;
            },
        },
    }));
    return nodes;
}

test('world-book synchronization preserves editor object identity and updates only untouched textareas', async t => {
    const untouched = { key: 'a', value: 'old a' };
    const edited = { key: 'b', value: 'user draft' };
    installEditor(t, { textareas: [untouched, edited] });

    const previous = { entries: { a: { content: 'old a' }, b: { content: 'old b' }, c: { content: 'old c' } } };
    const verified = { entries: { a: { content: 'new a' }, b: { content: 'new b' }, c: { content: 'old c' } } };
    const cache = new Map([['book', previous]]);
    const redraws = [];
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async name => { redraws.push(name); },
    });

    await synchronize('book', verified);

    assert.equal(cache.get('book'), verified);
    assert.equal(previous.entries.a.content, 'new a');
    assert.equal(previous.entries.b.content, 'new b');
    assert.equal(previous.entries.c.content, 'old c');
    assert.equal(untouched.value, 'new a');
    assert.equal(edited.value, 'user draft');
    assert.deepEqual(redraws, ['book']);
});

test('world-book synchronization skips editor redraw when no visible editor needs it', async t => {
    installEditor(t, { open: false });
    const previous = { entries: { a: { content: 'old a' } } };
    const verified = { entries: { a: { content: 'new a' } } };
    const cache = new Map([['book', previous]]);
    let redraws = 0;
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async () => { redraws++; },
    });

    await synchronize('book', verified);

    assert.equal(previous.entries.a.content, 'new a');
    assert.equal(redraws, 0);
});

test('world-book synchronization preserves a textarea edited during redraw', async t => {
    const textarea = { key: 'a', value: 'old a' };
    installEditor(t, { textareas: [textarea] });
    const previous = { entries: { a: { content: 'old a' } } };
    const verified = { entries: { a: { content: 'new a' } } };
    const cache = new Map([['book', previous]]);
    let resolveRedraw;
    const redraw = new Promise(resolve => { resolveRedraw = resolve; });
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async () => {
            textarea.value = 'later user draft';
            await redraw;
        },
    });

    let settled = false;
    const synchronizing = synchronize('book', verified).finally(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    resolveRedraw();
    await synchronizing;

    assert.equal(previous.entries.a.content, 'new a');
    assert.equal(textarea.value, 'later user draft');
});

test('world-book synchronization does not redraw for an identical cached object', async t => {
    installEditor(t);
    const book = { entries: { a: { content: 'same' } } };
    const cache = new Map([['book', book]]);
    let redraws = 0;
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async () => { redraws++; },
    });

    await synchronize('book', book);

    assert.equal(cache.get('book'), book);
    assert.equal(redraws, 0);
});

test('world-book synchronization reports editor redraw failure after updating the cache', async t => {
    installEditor(t);
    const previous = { entries: { a: { content: 'old a' } } };
    const verified = { entries: { a: { content: 'new a' } } };
    const cache = new Map([['book', previous]]);
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async () => { throw new Error('private editor failure'); },
    });

    await assert.rejects(synchronize('book', verified), /private editor failure/);
    assert.equal(cache.get('book'), verified);
    assert.equal(previous.entries.a.content, 'new a');
});
