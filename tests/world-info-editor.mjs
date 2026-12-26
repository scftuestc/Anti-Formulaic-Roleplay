import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createWorldInfoCacheSynchronizer } from '../src/host/worldInfoEditor.js';
import { installGlobals } from './helpers/globals.mjs';
import { deferred } from './helpers/async.mjs';

function installEditor(t, { open = true, textareas = [], selected = 'book' } = {}) {
    const nodes = new Map(textareas.map(textarea => [`#world_entry_content_${textarea.key}`, textarea]));
    nodes.set('#world_editor_select', { selectedOptions: [{ text: selected, value: '0' }] });
    const popup = { offsetWidth: open ? 640 : 0, offsetHeight: open ? 480 : 0 };
    t.after(installGlobals({
        document: {
            getElementById(id) { return nodes.get('#' + id); },
            querySelector(selector) {
                if (selector === '#WorldInfo') return popup;
                return nodes.get(selector) || null;
            },
        },
    }));
    return nodes;
}

function syncInfo(before, ...keys) {
    return { before: structuredClone(before), changes: keys.map(entryKey => ({
        locator: { entryKey }, originalText: before.entries[entryKey].content,
    })) };
}

test('world-book synchronization preserves drafts even if redrawing would replace the textarea', async t => {
    const untouched = { key: 'a', value: 'old a' };
    const edited = { key: 'b', value: 'user draft' };
    installEditor(t, { textareas: [untouched, edited] });

    const previous = { entries: { a: { content: 'old a' }, b: { content: 'old b' }, c: { content: 'old c' } } };
    const verified = { entries: { a: { content: 'new a' }, b: { content: 'new b' }, c: { content: 'old c' } } };
    const cache = new Map([['book', previous]]);
    const redraws = [];
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async name => { redraws.push(name); edited.value = 'new b'; },
    });

    await assert.rejects(synchronize('book', verified, syncInfo(previous, 'a', 'b')), /草稿/);

    assert.equal(cache.get('book'), verified);
    assert.equal(previous.entries.a.content, 'new a');
    assert.equal(previous.entries.b.content, 'new b');
    assert.equal(previous.entries.c.content, 'old c');
    assert.equal(untouched.value, 'new a');
    assert.equal(edited.value, 'user draft');
    assert.deepEqual(redraws, []);
});

for (const selected of ['other', '']) {
    test('world-book cache update leaves a different or unknown editor alone: ' + selected, async t => {
        const textarea = { key: 'a', value: 'old' };
        installEditor(t, { textareas: [textarea], selected });
        const previous = { entries: { a: { content: 'old' } } };
        const cache = new Map([['book', previous]]);
        const synchronize = createWorldInfoCacheSynchronizer({
            worldInfoCache: cache, showWorldEditor: async () => assert.fail('wrong editor'),
        });
        await synchronize('book', { entries: { a: { content: 'new' } } }, syncInfo(previous, 'a'));
        assert.equal(cache.get('book').entries.a.content, 'new');
        assert.equal(textarea.value, 'old');
    });
}

test('only selected entries are projected and an unselected local edit blocks redraw', async t => {
    const draft = { key: 'b', value: 'draft' };
    installEditor(t, { textareas: [draft] });
    const previous = { entries: { a: { content: 'old' }, b: { content: 'before' } } };
    const info = syncInfo(previous, 'a');
    previous.entries.b.content = 'draft';
    const cache = new Map([['book', previous]]);
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache, showWorldEditor: async () => assert.fail('draft must survive'),
    });
    await assert.rejects(synchronize('book', { entries: { a: { content: 'new' }, b: { content: 'server' } } }, info), /草稿/);
    assert.equal(previous.entries.a.content, 'new');
    assert.equal(previous.entries.b.content, 'draft');
    assert.equal(cache.get('book').entries.b.content, 'draft');
    assert.equal(draft.value, 'draft');
});

test('a changed selected entry in the live object is not overwritten', async t => {
    installEditor(t);
    const previous = { entries: { a: { content: 'old' } } };
    const info = syncInfo(previous, 'a');
    previous.entries.a.content = 'draft';
    const cache = new Map([['book', previous]]);
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache, showWorldEditor: async () => assert.fail('no redraw'),
    });
    await assert.rejects(synchronize('book', { entries: { a: { content: 'new' } } }, info), /草稿/);
    assert.equal(previous.entries.a.content, 'draft');
    assert.equal(cache.get('book').entries.a.content, 'draft');
});

for (const switchBook of [false, true]) {
    test('redraw rechecks editor identity and original content using the entry uid: switch=' + switchBook, async t => {
        const textarea = { key: '7', value: 'old' };
        const nodes = installEditor(t, { textareas: [textarea] });
        const previous = { entries: { a: { uid: 7, content: 'old' } } };
        const replacement = { value: 'old' };
        const synchronize = createWorldInfoCacheSynchronizer({
            worldInfoCache: new Map([['book', previous]]),
            showWorldEditor: async name => {
                assert.equal(name, 'book');
                assert.equal(textarea.value, 'new');
                nodes.set('#world_entry_content_7', replacement);
                if (switchBook) nodes.get('#world_editor_select').selectedOptions[0].text = 'other';
            },
        });
        await synchronize('book', { entries: { a: { uid: 7, content: 'new' } } }, syncInfo(previous, 'a'));
        assert.equal(replacement.value, switchBook ? 'old' : 'new');
    });
}

test('Luker rendered identity and unselected drafts guard whole-editor redraw', async t => {
    const target = { key: 'a', value: 'old' };
    const other = { key: 'b', value: 'local draft' };
    const nodes = installEditor(t, { textareas: [target, other] });
    nodes.set('#world_popup_entries_list', {});
    const rendered = { worldEntryRenderName: 'other', worldEntryRenderData: { entries: { a: { content: 'old' } } } };
    t.after(installGlobals({ jQuery: () => ({ data: key => rendered[key] }) }));
    const before = { entries: { a: { content: 'old' }, b: { content: 'stable' } } };
    const after = { entries: { a: { content: 'new' }, b: { content: 'stable' } } };
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: new Map(), showWorldEditor: async () => assert.fail('no redraw'),
    });
    await synchronize('book', after, syncInfo(before, 'a'));
    assert.equal(target.value, 'old');
    assert.equal(rendered.worldEntryRenderData.entries.a.content, 'old');
    rendered.worldEntryRenderName = 'book';
    await assert.rejects(synchronize('book', after, syncInfo(before, 'a')), /草稿/);
    assert.equal(rendered.worldEntryRenderData.entries.a.content, 'new');
    assert.equal(other.value, 'local draft');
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

    await synchronize('book', verified, syncInfo(previous, 'a'));

    assert.equal(previous.entries.a.content, 'new a');
    assert.equal(redraws, 0);
});

test('world-book synchronization preserves further edits to the replacement textarea during redraw', async t => {
    const textarea = { key: 'a', value: 'old a' };
    const nodes = installEditor(t, { textareas: [textarea] });
    const previous = { entries: { a: { content: 'old a' } } };
    const verified = { entries: { a: { content: 'new a' } } };
    const cache = new Map([['book', previous]]);
    const redraw = deferred();
    const replacement = { value: 'later user draft' };
    const synchronize = createWorldInfoCacheSynchronizer({
        worldInfoCache: cache,
        showWorldEditor: async () => {
            nodes.set('#world_entry_content_a', replacement);
            await redraw.promise;
        },
    });

    let settled = false;
    const synchronizing = synchronize('book', verified, syncInfo(previous, 'a')).finally(() => { settled = true; });
    await settle();
    assert.equal(settled, false);
    assert.equal(textarea.value, 'new a');
    replacement.value = 'newest user draft';
    redraw.resolve();
    await synchronizing;

    assert.equal(previous.entries.a.content, 'new a');
    assert.equal(replacement.value, 'newest user draft');
    assert.equal(cache.get('book').entries.a.content, 'new a');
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

    await synchronize('book', book, syncInfo(book, 'a'));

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

    await assert.rejects(synchronize('book', verified, syncInfo(previous, 'a')), /private editor failure/);
    assert.equal(cache.get('book'), verified);
    assert.equal(previous.entries.a.content, 'new a');
});
