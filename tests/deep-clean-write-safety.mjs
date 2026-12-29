import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { initAppContext } from '../src/host/appContext.js';
import { applyWorldBookUnit } from '../src/deepClean/apply/worldBook.js';
import { applyCharacterUnit } from '../src/deepClean/apply/character.js';
import { applyPersonaUnit } from '../src/deepClean/apply/persona.js';
import { DeepCleanPartialWriteError } from '../src/deepClean/apply/io.js';
import { persistDeepCleanProposedBatch } from '../src/deepClean/apply/index.js';
import { installAppContext, installRewriteHost } from './helpers/host.mjs';
import { deferred } from './helpers/async.mjs';
import {
    bookItem, chatBranch, chatChange, fakeFetch, useLuker, worldBook, worldBookChange, writeContext as context,
} from './helpers/deep-clean.mjs';

beforeEach(installAppContext);

test('world book write rejects a document changed after the first read', async () => {
    const changed = structuredClone(worldBook);
    changed.entries.b.content = 'concurrent edit';
    const fetchImpl = fakeFetch([worldBook, changed]);
    initAppContext({ setWorldInfoCache() {} });
    await assert.rejects(
        () => applyWorldBookUnit(fetchImpl, context, 'fixture-book', [worldBookChange]),
        /changed after Freeze|changed during|冻结后已变更|冻结期间已变更/i,
    );
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), ['/api/worldinfo/get', '/api/worldinfo/get']);
});

test('world book write saves only after an unchanged re-read', async () => {
    const fetchImpl = fakeFetch([worldBook, worldBook, { ok: true }]);
    initAppContext({ setWorldInfoCache() {} });
    await applyWorldBookUnit(fetchImpl, context, 'fixture-book', [worldBookChange]);
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), [
        '/api/worldinfo/get',
        '/api/worldinfo/get',
        '/api/worldinfo/edit',
    ]);
    assert.equal(fetchImpl.calls[2].body.data.entries.a.content, 'new a');
});

test('world book write waits for cache/editor synchronization and reports post-save failure', async t => {
    const fetchImpl = fakeFetch([worldBook, worldBook, { ok: true }]);
    const synchronization = deferred();
    const sync = t.mock.fn(() => synchronization.promise);
    initAppContext({ setWorldInfoCache: sync });
    let settled = false;
    const writing = applyWorldBookUnit(fetchImpl, context, 'fixture-book', [worldBookChange]);
    writing.finally(() => { settled = true; }).catch(() => {});
    await settle();
    assert.equal(settled, false);
    assert.equal(sync.mock.callCount(), 1);
    synchronization.resolve();
    await writing;

    initAppContext({ setWorldInfoCache: async () => { throw new Error('editor redraw failed'); } });
    const failingFetch = fakeFetch([worldBook, worldBook, { ok: true }]);
    await assert.rejects(
        applyWorldBookUnit(failingFetch, context, 'fixture-book', [worldBookChange]),
        error => error instanceof DeepCleanPartialWriteError && /编辑器或缓存同步失败/.test(error.message),
    );
});

test('Luker waits for editor synchronization and reports a rejected redraw as a partial write', async t => {
    useLuker(t);
    const verified = structuredClone(worldBook);
    verified.entries.a.content = bookItem.reviewedText;
    const fetchImpl = fakeFetch([worldBook, worldBook, { ok: true, applied: 2 }, verified]);
    const redraw = deferred();
    let started = false;
    initAppContext({ setWorldInfoCache: async () => {
        started = true;
        await redraw.promise;
        throw new Error('private editor failure');
    } });
    const progress = [];
    const pending = persistDeepCleanProposedBatch({
        contentItems: [bookItem],
        programProposedResults: [{ itemIndex: 0, programCandidate: bookItem.reviewedText }],
    }, [0], { context, fetchImpl, onProgress: event => progress.push(event) });
    await settle();
    assert.equal(started, true);
    assert.deepEqual(progress.map(event => event.completed), [0]);
    redraw.resolve();
    const { unitResults: [result] } = await pending;
    assert.equal(result.status, 'failed');
    assert.equal(result.partialWrite, true);
    assert.equal(result.failureReason, 'verification_failed');
    assert.doesNotMatch(result.error, /private editor failure/);
    assert.equal(fetchImpl.calls.filter(call => call.path.endsWith('/patch')).length, 1);
});

test('Luker patches only the selected world entry and caches the verified book with concurrent changes', async t => {
    useLuker(t);
    const book = { entries: { 'a~/b': { uid: 2, content: 'old a' }, b: { content: 'other' } } };
    const change = { ...worldBookChange, locator: { entryKey: 'a~/b' } };
    const saved = { entries: { 'a~/b': { uid: 2, content: 'new a' }, b: { content: 'later edit' } } };
    const cache = [];
    initAppContext({ setWorldInfoCache: (...args) => cache.push(args) });
    let stopped = false;
    const fetchImpl = fakeFetch([book, book, () => { stopped = true; return { ok: true, applied: 2 }; }, saved]);
    await applyWorldBookUnit(fetchImpl, context, 'fixture-book', [change], () => stopped);
    assert.deepEqual(fetchImpl.calls.map(call => call.path), [
        '/api/worldinfo/get', '/api/worldinfo/get', '/api/worldinfo/patch', '/api/worldinfo/get',
    ]);
    assert.deepEqual(fetchImpl.calls[2].body, { name: 'fixture-book', operations: [
        { op: 'test', path: '/entries/a~0~1b', value: book.entries['a~/b'] },
        { op: 'replace', path: '/entries/a~0~1b/content', value: 'new a' },
    ] });
    assert.deepEqual(cache, [['fixture-book', saved, { before: book, changes: [change] }]]);
});

test('Luker rejects a world patch conflict without a full save and flags unverified writes', async t => {
    useLuker(t);
    const cache = [];
    initAppContext({ setWorldInfoCache: (...args) => cache.push(args) });
    for (const [responses, error] of [
        [[new Response('privateMarker', { status: 409 })], /409/],
        [[{ ok: true, applied: 1 }], DeepCleanPartialWriteError],
        [[{ ok: true, applied: 2 }, worldBook], DeepCleanPartialWriteError],
        [[{ ok: true, applied: 2 }, new Response(null, { status: 500 })], DeepCleanPartialWriteError],
    ]) {
        const fetchImpl = fakeFetch([worldBook, worldBook, ...responses]);
        await assert.rejects(applyWorldBookUnit(fetchImpl, context, 'fixture-book', [worldBookChange]), error);
        assert.deepEqual(fetchImpl.calls.filter(call => !call.path.endsWith('/get')).map(call => call.path), ['/api/worldinfo/patch']);
    }
    assert.deepEqual(cache, []);
});

function installCharacterHost() {
    const character = {
        avatar: 'fixture.png',
        data: {
            alternate_greetings: ['old', 'other'],
            character_book: { entries: [{ id: 1, content: 'old' }, { id: 2, content: 'other' }] },
        },
    };
    initAppContext({ getSillyTavernContext: () => ({ characters: [character] }) });
    return character;
}

const greeting = {
    kind: 'character-alternate-greeting', locator: { alternateGreetingIndex: 0 },
    originalText: 'old', reviewedText: 'new',
};

test('character merge checks all entries of each array it replaces', async () => {
    for (const change of [greeting, { ...greeting, kind: 'embedded-world-book-entry', locator: { entryId: 1 } }]) {
        const live = installCharacterHost();
        const latest = structuredClone(live);
        if (change === greeting) latest.data.alternate_greetings[1] = 'later edit';
        else latest.data.character_book.entries[1].content = 'later edit';
        const fetchImpl = fakeFetch([live, latest]);
        await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [change]), /应用期间被修改/);
        assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/characters/get', '/api/characters/get']);
    }
});

test('character merge ignores unrelated changes and verifies the updated field before syncing', async () => {
    const live = installCharacterHost();
    const latest = { ...live, chat_size: 10 };
    const verified = structuredClone(latest);
    verified.data.alternate_greetings[0] = 'new';
    const fetchImpl = fakeFetch([live, latest, {}, verified]);
    await applyCharacterUnit(fetchImpl, context, live.avatar, [greeting]);
    assert.equal(fetchImpl.calls[2].path, '/api/characters/merge-attributes');
    assert.deepEqual(fetchImpl.calls[2].body.data, { alternate_greetings: ['new', 'other'] });
    assert.deepEqual(live.data, verified.data);
});

test('character merge preserves a newer live array after the server accepts the update', async () => {
    const live = installCharacterHost();
    const verified = structuredClone(live);
    verified.data.alternate_greetings[0] = 'new';
    const fetchImpl = fakeFetch([live, live, () => {
        live.data.alternate_greetings[1] = 'later edit';
        return {};
    }, verified]);
    await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [greeting]), /已写入.*未同步/);
    assert.deepEqual(live.data.alternate_greetings, ['old', 'later edit']);
});

test('a pending local edit blocks the merge but an unloaded shallow character does not', async () => {
    const live = installCharacterHost();
    const stored = structuredClone(live);
    live.data.alternate_greetings[1] = 'unsaved';
    const conflict = fakeFetch([stored, stored]);
    await assert.rejects(applyCharacterUnit(conflict, context, live.avatar, [greeting]), /应用期间被修改/);
    assert.ok(conflict.calls.every(call => call.path === '/api/characters/get'));

    live.shallow = true;
    live.data = { name: 'fixture' };
    const verified = structuredClone(stored);
    verified.data.alternate_greetings[0] = 'new';
    await applyCharacterUnit(fakeFetch([stored, stored, {}, verified]), context, live.avatar, [greeting]);
    assert.deepEqual(live.data.alternate_greetings, ['new', 'other']);
    assert.equal(live.data.name, 'fixture');
});

test('an unverified character write is flagged for review without changing the live card', async () => {
    const live = installCharacterHost();
    const fetchImpl = fakeFetch([live, live, {}, live]);
    await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [greeting]), /已被接受.*校验/);
    assert.equal(live.data.alternate_greetings[0], 'old');
});

test('SillyTavern merges selected character fields and resolves embedded entries by unique id', async () => {
    const live = installCharacterHost();
    Object.assign(live.data, { description: 'before', personality: 'quiet', untouched: 'keep' });
    const verified = structuredClone(live);
    Object.assign(verified.data, { description: 'after', personality: 'bold' });
    verified.data.character_book.entries[1].content = 'updated';
    const fetchImpl = fakeFetch([live, live, {}, verified]);
    await applyCharacterUnit(fetchImpl, context, live.avatar, [
        { kind: 'character-description', locator: { field: 'data.description' }, originalText: 'before', reviewedText: 'after' },
        { kind: 'character-personality', locator: { field: 'data.personality' }, originalText: 'quiet', reviewedText: 'bold' },
        { kind: 'embedded-world-book-entry', locator: { entryId: 2, entryIndex: 0 }, originalText: 'other', reviewedText: 'updated' },
    ]);
    assert.deepEqual(fetchImpl.calls[2], { path: '/api/characters/merge-attributes', body: {
        avatar: live.avatar,
        data: { description: 'after', personality: 'bold', character_book: verified.data.character_book },
    } });
    assert.deepEqual(live.data, verified.data);
});

test('Luker patches character scalars and array slots by stable identity under one set of conditions', async t => {
    useLuker(t);
    const live = installCharacterHost();
    Object.assign(live.data, { description: 'before', personality: 'quiet', first_mes: 'first' });
    const original = structuredClone(live);
    const verified = structuredClone(live);
    Object.assign(verified.data, {
        description: 'after', personality: 'bold', first_mes: 'new first', alternate_greetings: ['new', 'next'],
    });
    Object.assign(verified, { description: 'after', personality: 'bold', first_mes: 'new first' });
    verified.data.character_book.entries[1].content = 'entry';
    const fetchImpl = fakeFetch([original, original, { ok: true }, verified]);
    await applyCharacterUnit(fetchImpl, context, live.avatar, [
        { kind: 'character-description', locator: { field: 'data.description' }, originalText: 'before', reviewedText: 'after' },
        { kind: 'character-personality', locator: { field: 'data.personality' }, originalText: 'quiet', reviewedText: 'bold' },
        { kind: 'character-first-message', locator: { field: 'data.first_mes' }, originalText: 'first', reviewedText: 'new first' },
        greeting, { ...greeting, locator: { alternateGreetingIndex: 1 }, originalText: 'other', reviewedText: 'next' },
        { kind: 'embedded-world-book-entry', locator: { entryId: 2, entryIndex: 0 }, originalText: 'other', reviewedText: 'entry' },
    ]);
    assert.deepEqual(fetchImpl.calls.map(call => call.path), [
        '/api/characters/get', '/api/characters/get', '/api/characters/patch', '/api/characters/get',
    ]);
    const { avatar_url, operations } = fetchImpl.calls[2].body;
    assert.equal(avatar_url, live.avatar);
    const expected = [
        ['/data/description', 'before'], ['/data/personality', 'quiet'], ['/data/first_mes', 'first'],
        ['/data/alternate_greetings', original.data.alternate_greetings],
        ['/data/character_book/entries', original.data.character_book.entries],
    ];
    for (const [path, value] of expected) {
        const checks = operations.filter(op => op.op === 'test' && op.path === path);
        assert.deepEqual(checks, [{ op: 'test', path, value }]);
        assert.ok(operations.indexOf(checks[0]) < operations.findIndex(op => op.op === 'replace' && op.path.startsWith(path)));
    }
    assert.deepEqual(operations.filter(op => op.op !== 'test'), [
        { op: 'replace', path: '/data/description', value: 'after' },
        { op: 'replace', path: '/data/personality', value: 'bold' },
        { op: 'replace', path: '/data/first_mes', value: 'new first' },
        { op: 'replace', path: '/data/alternate_greetings/0', value: 'new' },
        { op: 'replace', path: '/data/alternate_greetings/1', value: 'next' },
        { op: 'replace', path: '/data/character_book/entries/1/content', value: 'entry' },
    ]);
    assert.deepEqual(live, verified);
});

test('Luker rejects ambiguous embedded entry IDs and mismatched scalar locators before a patch', async t => {
    useLuker(t);
    const live = installCharacterHost();
    live.data.character_book.entries[1].id = 1;
    live.data.description = 'old';
    for (const change of [
        { ...greeting, kind: 'embedded-world-book-entry', locator: { entryId: 1 } },
        { ...greeting, kind: 'character-description', locator: { field: 'data.first_mes' } },
    ]) {
        const fetchImpl = fakeFetch([live]);
        await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [change]), /冻结后已变更/);
        assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/characters/get']);
    }
});

test('Luker never falls back to character merge after a missing resource, conflict or uncertain receipt', async t => {
    useLuker(t);
    for (const status of [404, 409, 500, 200]) {
        const live = installCharacterHost();
        const fetchImpl = fakeFetch([live, live, new Response('privateMarker', { status })]);
        await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [greeting]), error => {
            assert.doesNotMatch(error.message, /privateMarker/);
            return status === 200 ? error instanceof DeepCleanPartialWriteError : error.message.includes(String(status));
        });
        assert.equal(fetchImpl.calls.length, 3);
        assert.equal(fetchImpl.calls[2].path, '/api/characters/patch');
        assert.equal(live.data.alternate_greetings[0], 'old');
    }
});

test('Luker character patch verifies the result after a stop and keeps newer local edits', async t => {
    useLuker(t);
    const live = installCharacterHost();
    const verified = structuredClone(live);
    verified.data.alternate_greetings[0] = 'new';
    let stopped = false;
    const fetchImpl = fakeFetch([live, live, () => {
        stopped = true;
        live.data.alternate_greetings[1] = 'local';
        return { ok: true };
    }, verified]);
    await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [greeting], () => stopped), DeepCleanPartialWriteError);
    assert.equal(fetchImpl.calls[2].path, '/api/characters/patch');
    assert.equal(fetchImpl.calls[3].path, '/api/characters/get');
    assert.deepEqual(live.data.alternate_greetings, ['old', 'local']);
});

function personaSettings(secondDescription = 'old other') {
    return {
        settings: JSON.stringify({
            user_avatar: 'p1',
            power_user: {
                persona_descriptions: {
                    p1: { description: 'old p1' },
                    p2: { description: secondDescription },
                },
            },
        }),
    };
}

const personaChange = {
    locator: { personaKey: 'p1' },
    originalText: 'old p1',
    reviewedText: 'new p1',
};

function installPersonaHost() {
    const powerUserSettings = {
        persona_descriptions: {
            p1: { description: 'old p1' },
            p2: { description: 'old other' },
        },
    };
    const host = { powerUserSettings };
    initAppContext({
        getSillyTavernContext: () => host,
        getCurrentPersonaIdentity: () => 'p1',
    });
    return host;
}

test('persona write rejects settings changed after the first read', async () => {
    installPersonaHost();
    const fetchImpl = fakeFetch([personaSettings(), personaSettings('concurrent edit')]);
    await assert.rejects(
        () => applyPersonaUnit(fetchImpl, context, [personaChange]),
        /changed during|changed after Freeze|冻结后已变更|冻结期间已变更/i,
    );
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), ['/api/settings/get', '/api/settings/get']);
});

test('persona write merges the target field after an unchanged re-read', async () => {
    const host = installPersonaHost();
    const fetchImpl = fakeFetch([personaSettings(), personaSettings(), { result: 'ok' }]);
    await applyPersonaUnit(fetchImpl, context, [personaChange]);
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), [
        '/api/settings/get',
        '/api/settings/get',
        '/api/settings/save',
    ]);
    assert.equal(fetchImpl.calls[2].body.power_user.persona_descriptions.p1.description, 'new p1');
    assert.equal(host.powerUserSettings.persona_descriptions.p1.description, 'new p1');
});

test('Luker conditions persona writes on avatar, descriptor and active description without sending other settings', async t => {
    useLuker(t);
    const { powerUserSettings: live } = installPersonaHost();
    const settings = JSON.parse(personaSettings().settings);
    settings.power_user.persona_description = 'old p1';
    settings.power_user.persona_descriptions['a/b~'] = { description: 'other' };
    live.persona_descriptions['a/b~'] = { description: 'other' };
    const original = { settings: JSON.stringify(settings) };
    const fetchImpl = fakeFetch([original, original, { result: 'ok', applied: 7 }]);
    await applyPersonaUnit(fetchImpl, context, [personaChange, {
        locator: { personaKey: 'a/b~' }, originalText: 'other', reviewedText: 'updated',
    }]);
    assert.deepEqual(fetchImpl.calls[2], { path: '/api/settings/patch', body: { operations: [
        { op: 'test', path: '/user_avatar', value: 'p1' },
        { op: 'test', path: '/power_user/persona_descriptions/p1/description', value: 'old p1' },
        { op: 'replace', path: '/power_user/persona_descriptions/p1/description', value: 'new p1' },
        { op: 'test', path: '/power_user/persona_description', value: 'old p1' },
        { op: 'replace', path: '/power_user/persona_description', value: 'new p1' },
        { op: 'test', path: '/power_user/persona_descriptions/a~1b~0/description', value: 'other' },
        { op: 'replace', path: '/power_user/persona_descriptions/a~1b~0/description', value: 'updated' },
    ] } });
    assert.equal(live.persona_description, 'new p1');
    assert.equal(live.persona_descriptions['a/b~'].description, 'updated');
});

test('SillyTavern refuses to overwrite a divergent active description in otherwise stable stored settings', async () => {
    const { powerUserSettings: live } = installPersonaHost();
    live.persona_description = 'old p1';
    const settings = JSON.parse(personaSettings().settings);
    settings.power_user.persona_description = 'newer persisted edit';
    const stored = { settings: JSON.stringify(settings) };
    const fetchImpl = fakeFetch([stored, stored, { result: 'ok' }]);
    await assert.rejects(applyPersonaUnit(fetchImpl, context, [personaChange]), { reason: 'conflict' });
    assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/settings/get']);
    assert.equal(live.persona_description, 'old p1');
    assert.equal(live.persona_descriptions.p1.description, 'old p1');
});

test('editing an inactive persona preserves a divergent active description', async () => {
    const { powerUserSettings: live } = installPersonaHost();
    live.persona_description = 'active draft';
    const settings = JSON.parse(personaSettings().settings);
    settings.power_user.persona_description = 'stored active';
    const stored = { settings: JSON.stringify(settings) };
    const fetchImpl = fakeFetch([stored, stored, { result: 'ok' }]);
    await applyPersonaUnit(fetchImpl, context, [{
        locator: { personaKey: 'p2' }, originalText: 'old other', reviewedText: 'edited other',
    }]);
    assert.equal(fetchImpl.calls.at(-1).body.power_user.persona_description, 'stored active');
    assert.equal(live.persona_description, 'active draft');
    assert.equal(live.persona_descriptions.p2.description, 'edited other');
});

test('an accepted persona save with a read-only local descriptor is a partial write', async () => {
    const { powerUserSettings: live } = installPersonaHost();
    Object.freeze(live.persona_descriptions.p1);
    const fetchImpl = fakeFetch([personaSettings(), personaSettings(), { result: 'ok' }]);
    await assert.rejects(applyPersonaUnit(fetchImpl, context, [personaChange]), DeepCleanPartialWriteError);
    assert.equal(fetchImpl.calls.length, 3);
    assert.equal(live.persona_descriptions.p1.description, 'old p1');
});

test('a verified character save with a read-only local mirror is a partial write', async () => {
    const live = installCharacterHost();
    const verified = structuredClone(live);
    verified.data.alternate_greetings[0] = 'new';
    Object.freeze(live.data);
    const fetchImpl = fakeFetch([live, live, {}, verified]);
    await assert.rejects(applyCharacterUnit(fetchImpl, context, live.avatar, [greeting]), DeepCleanPartialWriteError);
    assert.equal(fetchImpl.calls.length, 4);
    assert.equal(live.data.alternate_greetings[0], 'old');
});

test('Luker preserves a divergent active persona description before and during a patch', async t => {
    useLuker(t);
    const { powerUserSettings: live } = installPersonaHost();
    const settings = JSON.parse(personaSettings().settings);
    settings.power_user.persona_description = 'different';
    const original = { settings: JSON.stringify(settings) };
    const conflict = fakeFetch([original, original]);
    await assert.rejects(applyPersonaUnit(conflict, context, [personaChange]), /人设.*已变更/);
    assert.ok(conflict.calls.every(call => call.path.endsWith('/get')));
    const concurrent = fakeFetch([personaSettings(), personaSettings(), () => {
        live.persona_description = 'unsaved';
        return { result: 'ok', applied: 5 };
    }]);
    await assert.rejects(applyPersonaUnit(concurrent, context, [personaChange]), DeepCleanPartialWriteError);
    assert.equal(live.persona_description, 'unsaved');
    assert.equal(live.persona_descriptions.p1.description, 'old p1');
});

test('Luker tests even a missing active description and never retries a rejected or ambiguous settings patch', async t => {
    useLuker(t);
    for (const response of [new Response(null, { status: 409 }), new Response('invalid'), { result: 'ok', applied: 4 }]) {
        const { powerUserSettings: live } = installPersonaHost();
        const fetchImpl = fakeFetch([personaSettings(), personaSettings(), response]);
        await assert.rejects(applyPersonaUnit(fetchImpl, context, [personaChange]),
            response.status === 409 ? /409/ : DeepCleanPartialWriteError);
        assert.equal(fetchImpl.calls.length, 3);
        assert.equal(fetchImpl.calls[2].path, '/api/settings/patch');
        assert.deepEqual(fetchImpl.calls[2].body.operations.at(-2), { op: 'test', path: '/power_user/persona_description' });
        assert.equal(live.persona_descriptions.p1.description, 'old p1');
    }
});

test('persona save preserves concurrent edits to the active description and descriptor', async () => {
    for (const key of ['persona_description', 'description']) {
        const { powerUserSettings: live } = installPersonaHost();
        live.persona_description = 'old p1';
        const fetchImpl = fakeFetch([personaSettings(), personaSettings(), () => {
            if (key === 'description') live.persona_descriptions.p1.description = 'later edit';
            else live.persona_description = 'later edit';
            return { result: 'ok' };
        }]);
        await assert.rejects(applyPersonaUnit(fetchImpl, context, [personaChange]), /已写入.*未同步/);
        assert.equal(live.persona_description, key === 'description' ? 'old p1' : 'later edit');
        assert.equal(live.persona_descriptions.p1.description, key === 'description' ? 'later edit' : 'old p1');
    }
});

async function checkStoppedResourceWrites() {
    const character = installCharacterHost();
    const persona = installPersonaHost();
    const cache = [];
    initAppContext({
        getSillyTavernContext: () => ({ ...persona, characters: [character] }),
        getCurrentPersonaIdentity: () => 'p1',
        setWorldInfoCache: (...args) => cache.push(args),
    });
    for (const [resource, original, item] of [
        ['characters', character, { ...greeting, locator: { ...greeting.locator, characterKey: character.avatar } }],
        ['chats', chatBranch('old text'), chatChange],
        ['settings', personaSettings(), { ...personaChange, kind: 'persona-description' }],
        ['worldinfo', worldBook, bookItem],
    ]) {
        let stopped = false;
        const progress = [];
        const fetchImpl = fakeFetch([original, () => { stopped = true; return original; }]);
        const { unitResults } = await persistDeepCleanProposedBatch({
            contentItems: [item],
            programProposedResults: [{ itemIndex: 0, programCandidate: item.reviewedText }],
        }, [0], { context, fetchImpl, shouldStop: () => stopped, onProgress: p => progress.push(p) });
        assert.deepEqual(fetchImpl.calls.map(call => call.path), Array(2).fill(`/api/${resource}/get`));
        assert.deepEqual(unitResults, []);
        assert.deepEqual(progress, [{ completed: 0, total: 1 }]);
    }
    assert.deepEqual(cache, []);
    assert.equal(character.data.alternate_greetings[0], 'old');
    assert.equal(persona.powerUserSettings.persona_descriptions.p1.description, 'old p1');
}

test('stopping during each resource re-read skips the write without counting a failure', async t => {
    installRewriteHost(t, {});
    await checkStoppedResourceWrites();
});

test('stopping during each Luker re-read skips conditional writes without counting a failure', async t => {
    useLuker(t);
    await checkStoppedResourceWrites();
});
