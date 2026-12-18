import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { applyWorldBookUnit } from '../src/deepClean/apply/worldBook.js';
import { applyCharacterUnit } from '../src/deepClean/apply/character.js';
import { applyPersonaUnit } from '../src/deepClean/apply/persona.js';
import { applyBranchUnit } from '../src/deepClean/apply/chat.js';
import { DeepCleanPartialWriteError } from '../src/deepClean/apply/io.js';
import { persistDeepCleanProposedBatch } from '../src/deepClean/apply/index.js';
import { requestDeepCleanStop, runDeepCleanApply, runDeepCleanProgramProcessing } from '../src/deepClean/lifecycle.js';
import { clearDeepCleanDiagnostics, getDeepCleanDiagnosticSlots } from '../src/deepClean/diagnostics.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { scanDeepCleanContentItems } from '../src/deepClean/scan.js';
import { readDeepCleanContentItems } from '../src/deepClean/contentItems.js';
import { fakeFetch } from './helpers/deep-clean.mjs';
import { resetHostGlobals } from './helpers/host.mjs';

const context = { getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) };

const worldBook = {
    entries: {
        a: { content: 'old a' },
        b: { content: 'old b' },
    },
};

const worldBookChange = {
    locator: { entryKey: 'a' },
    originalText: 'old a',
    reviewedText: 'new a',
};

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

function useLuker(t) {
    globalThis.Luker = { getContext() {} };
    t.after(resetHostGlobals);
}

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
    assert.deepEqual(cache, [['fixture-book', saved]]);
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

function lukerChatContext(metadata) {
    const message = {
        is_user: false,
        mes: 'old text',
        swipes: ['old text'],
        swipe_id: 0,
    };
    return {
        groupId: null,
        characters: [{ avatar: 'fixture.png' }],
        characterId: 0,
        chatId: 'fixture-chat',
        chat: [message],
        chatMetadata: metadata,
    };
}

const chatChange = {
    kind: 'assistant-swipe',
    locator: {
        messageIndex: 1,
        swipeIndex: 0,
        characterKey: 'fixture.png',
        chatId: 'fixture-chat',
    },
    originalText: 'old text',
    reviewedText: 'new text',
};

function installLiveChat(t, luker = true) {
    if (luker) useLuker(t);
    else resetHostGlobals();
    const host = lukerChatContext({ integrity: 'fixture-integrity' });
    initAppContext({ getSillyTavernContext: () => host });
    return host;
}

for (const [name, edit] of [
    ['new text', host => { host.chat[0].mes = 'later edit'; }],
    ['new Swipe', host => { host.chat[0].swipes[0] = 'later edit'; }],
    ['Swipe selection', host => { host.chat[0].swipe_id = 0; host.chat[0].mes = 'old text'; }],
    ['message replacement', host => { host.chat[0] = structuredClone(host.chat[0]); }],
    ['a newer integrity', host => { host.chatMetadata.integrity = 'newer'; }],
]) {
    test(`live chat preserves ${name} during a successful save and reports the conflict`, async (t) => {
        const host = installLiveChat(t);
        Object.assign(host.chat[0], { swipes: ['old text', 'other'], swipe_id: 1, mes: 'other' });
        let expected;
        const fetchImpl = fakeFetch([() => {
            edit(host);
            expected = structuredClone(host);
            return { ok: true, integrity: 'saved' };
        }]);
        await assert.rejects(applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]), /已写入.*未同步/);
        assert.deepEqual(host, expected);
        assert.equal(fetchImpl.calls.length, 1);
    });
}

test('live and saved messages invalidate only the edited Swipe display override', async (t) => {
    const host = installLiveChat(t);
    const message = host.chat[0];
    message.extra = { display_text: 'cached', keep: true };
    message.swipes.push('other');
    message.swipe_info = [{ extra: { display_text: 'cached', anchor: 1 } }, { extra: { display_text: 'other' } }];
    const fetchImpl = fakeFetch([{ ok: true, integrity: 'saved' }]);
    await applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]);
    assert.equal(host.chatMetadata.integrity, 'saved');
    for (const item of [message, fetchImpl.calls[0].body.chat[1]]) {
        assert.equal(item.mes, 'new text');
        assert.equal(item.swipes[0], 'new text');
        assert.deepEqual(item.extra, { keep: true });
        assert.deepEqual(item.swipe_info, [{ extra: { anchor: 1 } }, { extra: { display_text: 'other' } }]);
    }
});

for (const active of [true, false]) {
    test(`editing an ${active ? 'active' : 'inactive'} object Swipe preserves its identity and unrelated metadata`, async t => {
        const host = installLiveChat(t);
        const message = host.chat[0];
        const swipe = { mes: 'old text', id: 42, extra: { display_text: 'cached', keep: true } };
        Object.assign(message, {
            swipes: [swipe, 'other'], swipe_id: active ? 0 : 1, mes: active ? 'old text' : 'other',
            extra: { display_text: 'current' },
            swipe_info: [{ extra: { display_text: 'cached', anchor: 1 } }, { extra: { display_text: 'other' } }],
        });
        const fetchImpl = fakeFetch([{ ok: true, integrity: 'saved' }]);
        await applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]);
        assert.equal(message.swipes[0], swipe);
        assert.deepEqual(swipe, { mes: 'new text', id: 42, extra: { keep: true } });
        assert.equal(message.mes, active ? 'new text' : 'other');
        assert.deepEqual(message.extra, active ? {} : { display_text: 'current' });
        assert.deepEqual(message.swipe_info, [{ extra: { anchor: 1 } }, { extra: { display_text: 'other' } }]);
        assert.deepEqual(fetchImpl.calls[0].body.chat[1], message);
        assert.equal(fetchImpl.calls[0].body.force, false);
        assert.equal(host.chatMetadata.integrity, 'saved');
    });
}

for (const hostName of ['Luker', 'SillyTavern']) {
    test(`${hostName} Deep Clean isolates same-named chats across owners on every read and save`, async t => {
        const live = installLiveChat(t, hostName === 'Luker');
        const chats = [
            { characterKey: 'fixture.png', chatId: 'fixture-chat' },
            { characterKey: 'other.png', chatId: 'fixture-chat' },
            { characterKey: 'other.png', chatId: 'another-chat' },
        ];
        const target = chatBranch('target');
        target[0].chat_metadata.integrity = 'target-revision';
        const receipt = hostName === 'Luker' ? { ok: true, integrity: 'saved' } : { ok: true };
        const stores = new Map([
            ['fixture.png/fixture-chat', fakeFetch([chatBranch('old text')], chats[0])],
            ['other.png/fixture-chat', fakeFetch([target, target, target, receipt], chats[1])],
            ['other.png/another-chat', fakeFetch([chatBranch('sibling')], chats[2])],
        ]);
        const fetchImpl = async (path, options) => {
            const { avatar_url, file_name } = JSON.parse(options.body);
            const store = stores.get(avatar_url + '/' + file_name);
            assert.ok(store, `unknown chat: ${avatar_url}/${file_name}`);
            return store(path, options);
        };
        const input = { characterKeys: [], chats, personaKeys: [], worldBookKeys: [] };
        const contentItems = await readDeepCleanContentItems(input, { context: { ...context, loadWorldInfo() {} }, fetchImpl });
        assert.deepEqual(contentItems.map(item => item.originalText), ['old text', 'target', 'sibling']);
        const { unitResults } = await persistDeepCleanProposedBatch({
            contentItems, programProposedResults: [{ itemIndex: 1, programCandidate: 'updated' }],
        }, [1], { context, fetchImpl });
        assert.deepEqual(unitResults.map(unit => unit.status), ['applied']);
        const { calls } = stores.get('other.png/fixture-chat');
        assert.deepEqual(calls.map(call => call.path), ['/api/chats/get', '/api/chats/get', '/api/chats/get', '/api/chats/save']);
        assert.deepEqual(calls[3].body.chat, [target[0], chatBranch('updated')[1]]);
        assert.deepEqual(stores.get('fixture.png/fixture-chat').calls.map(call => call.path), ['/api/chats/get']);
        assert.deepEqual(stores.get('other.png/another-chat').calls.map(call => call.path), ['/api/chats/get']);
        assert.equal(live.chat[0].mes, 'old text');
        assert.equal(live.chatMetadata.integrity, 'fixture-integrity');
    });
}

test('Deep Clean reads and saves null main branches and object Swipes together without manufacturing slots', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ characters: [] }) });
    const branch = [
        { chat_metadata: {} },
        { is_user: false, mes: 'main', swipes: null, extra: { display_text: 'cached' } },
        { is_user: false, mes: 'active', swipe_id: 1, swipes: ['other', { mes: 'active', keep: 1 }] },
    ];
    const fetchImpl = fakeFetch([branch, branch, branch, { ok: true }]);
    const input = {
        characterKeys: [], chats: [{ characterKey: 'fixture.png', chatId: 'fixture-chat' }], personaKeys: [], worldBookKeys: [],
    };
    const reader = { ...context, loadWorldInfo() {} };
    const malformed = [
        branch[0], { is_user: false, mes: 'pending', swipe_id: 0, swipes: [null] },
        { is_user: false, mes: 'invalid', swipes: {} },
    ];
    assert.deepEqual(await readDeepCleanContentItems(input, { context: reader, fetchImpl: fakeFetch([malformed]) }), []);
    const contentItems = await readDeepCleanContentItems(input, { context: reader, fetchImpl });
    assert.deepEqual(contentItems.map(item => [item.originalText, item.aiEligible]), [
        ['main', true], ['other', false], ['active', true],
    ]);
    const { unitResults: [unit] } = await persistDeepCleanProposedBatch({
        contentItems, programProposedResults: [{ itemIndex: 0, programCandidate: 'A' }, { itemIndex: 2, programCandidate: 'B' }],
    }, [0, 2], { context, fetchImpl });
    assert.equal(unit.status, 'applied');
    assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/get', '/api/chats/get', '/api/chats/get', '/api/chats/save']);
    assert.deepEqual(fetchImpl.calls[3].body.chat, [
        branch[0], { ...branch[1], mes: 'A', extra: {} },
        { ...branch[2], mes: 'B', swipes: ['other', { mes: 'B', keep: 1 }] },
    ]);
});

test('stale or unmaterialized object Swipe targets and newly allocated main branches cannot be overwritten', async t => {
    const host = installLiveChat(t);
    const message = host.chat[0];
    const fetchImpl = fakeFetch([]);
    for (const slot of [null, {}, { mes: 1 }, { mes: 'edited' }, { mes: 'old text' }]) {
        message.swipes = [slot];
        message.mes = slot?.mes === 'old text' ? 'pending edit' : 'old text';
        await assert.rejects(applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]), /Swipe/);
    }
    message.mes = 'old text';
    const main = { ...chatChange, locator: { ...chatChange.locator, swipeIndex: undefined, branch: 'main' } };
    await assert.rejects(applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [main]), /主分支/);
    assert.equal(fetchImpl.calls.length, 0);
});

test('a live edit not yet mirrored into the active Swipe prevents saving', async (t) => {
    const host = installLiveChat(t);
    host.chat[0].mes = 'pending edit';
    const fetchImpl = fakeFetch([{ ok: true, integrity: 'saved' }]);
    await assert.rejects(applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]), /冻结后已变更/);
    assert.equal(fetchImpl.calls.length, 0);
});

test('an incomplete Luker receipt cannot advance the live chat or trigger a second write', async (t) => {
    const host = installLiveChat(t);
    const before = structuredClone(host);
    const fetchImpl = fakeFetch([{ ok: true }]);
    await assert.rejects(applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]), /已写入.*版本标识/);
    assert.deepEqual(host, before);
    assert.equal(fetchImpl.calls.length, 1);
});

test('switching chats while saving does not apply the receipt to the old or new live context', async (t) => {
    const host = installLiveChat(t);
    const next = lukerChatContext({ integrity: 'another' });
    next.chatId = 'other';
    const fetchImpl = fakeFetch([() => {
        initAppContext({ getSillyTavernContext: () => next });
        return { ok: true, integrity: 'saved' };
    }]);
    await applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]);
    assert.equal(host.chatMetadata.integrity, 'fixture-integrity');
    assert.equal(next.chatMetadata.integrity, 'another');
    assert.equal(next.chat[0].mes, 'old text');
});

async function setupDirectApply(t, items = [chatChange]) {
    const host = installLiveChat(t);
    const sub = { enabled: true, mode: 'text', rewriteMode: 'program', targets: ['old'], replacements: ['new'] };
    const input = {
        processingMode: 'program', programApplyPolicy: 'direct', characterKeys: [], chats: [],
        preset: { rules: [{ enabled: true, subRules: [sub] }] },
    };
    const contentItems = items.map(item => ({ ...item, programEligible: true }));
    const scanResult = await scanDeepCleanContentItems(input, contentItems);
    deepCleanRuntimeState.deepCleanSelection = {
        run: { input, contentItems, scanResult }, nextAffectedItemCursor: 0, aiBatchSummaries: [], applyResults: [],
        diagnosticStartedAt: Date.now(),
    };
    deepCleanRuntimeState.deepCleanPhase = 'scan-result';
    t.after(() => {
        deepCleanRuntimeState.deepCleanSelection = null;
        deepCleanRuntimeState.deepCleanPhase = null;
    });
    return host;
}

test('replacing the run after preparation blocks direct apply and further progress', async (t) => {
    const host = await setupDirectApply(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
    const next = {};
    const stages = [];
    const result = await runDeepCleanProgramProcessing({
        onProgress({ stage }) {
            stages.push(stage);
            if (stage === 'proposed-ready') {
                deepCleanRuntimeState.deepCleanSelection = next;
                deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
            }
        },
    });
    assert.equal(result, null);
    assert.deepEqual(stages, ['program-processing', 'proposed-ready']);
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(host.chat[0].mes, 'old text');
    assert.equal(deepCleanRuntimeState.deepCleanSelection, next);
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'initial-selection');
});

function installDiagnosticStorage(t, descriptor) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
        else delete globalThis.localStorage;
    });
}

const bookItem = {
    ...worldBookChange, kind: 'external-world-book-entry',
    locator: { ...worldBookChange.locator, worldBookKey: 'fixture-book' },
};

function prepareReview(lifecycle) {
    lifecycle.run.input.programApplyPolicy = 'review';
    deepCleanRuntimeState.deepCleanPhase = 'review';
    const { contentItems } = lifecycle.run;
    lifecycle.currentReviewSession = {
        processedRun: lifecycle.run,
        reviewItemIndexes: contentItems.map((_, index) => index),
        reviewItems: contentItems.map((item, itemIndex) => ({
            itemIndex, blocks: [{ type: 'equal', runs: [{ text: item.reviewedText }] }],
        })),
    };
}

for (const mode of ['direct', 'review']) {
    for (const receipt of ['saved', 'rejected', 'conflict']) {
        test(`${mode} stop waits for the ${receipt} receipt and skips the next resource`, async t => {
            const host = await setupDirectApply(t, [chatChange, bookItem]);
            const lifecycle = deepCleanRuntimeState.deepCleanSelection;
            if (mode === 'review') prepareReview(lifecycle);
            let stored;
            installDiagnosticStorage(t, { value: { getItem: () => stored, setItem: (_, value) => { stored = value; } } });
            let stopPhase;
            let lateProgress = 0;
            const fetch = fakeFetch([() => {
                stopPhase = requestDeepCleanStop();
                if (receipt === 'conflict') host.chat[0].mes = 'later edit';
                return { ok: receipt !== 'rejected', integrity: 'saved' };
            }]);
            t.mock.method(globalThis, 'fetch', fetch);
            const apply = mode === 'review' ? runDeepCleanApply : runDeepCleanProgramProcessing;
            const result = await apply({ onProgress() { if (stopPhase) lateProgress++; } });
            assert.equal(stopPhase, 'stopping');
            assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
            assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
            assert.deepEqual(fetch.calls.map(call => call.path), ['/api/chats/save']);
            assert.equal(lateProgress, 0);
            assert.equal(result.stopped, true);
            assert.equal(result.summary.appliedItemCount, receipt === 'saved' ? 1 : 0);
            assert.equal(result.summary.failedItemCount, receipt === 'saved' ? 0 : 1);
            assert.equal(result.summary.retainedOriginalItemCount, undefined);
            assert.equal(lifecycle.applyResults.length, 1);
            assert.equal(lifecycle.applyResults[0].reviewSession, undefined);
            assert.deepEqual(lifecycle.aiBatchSummaries, []);
            const [unit] = result.unitResults;
            assert.equal(unit.status, receipt === 'saved' ? 'applied' : 'failed');
            assert.equal(!!unit.partialWrite, receipt === 'conflict');
            assert.equal(host.chat[0].mes, receipt === 'saved' ? 'new text' : receipt === 'conflict' ? 'later edit' : 'old text');
            assert.equal(host.chatMetadata.integrity, receipt === 'saved' ? 'saved' : 'fixture-integrity');
            if (receipt === 'saved') assert.equal(stored, undefined);
            else {
                const { latestFailure, previousFailure } = getDeepCleanDiagnosticSlots();
                assert.equal(previousFailure, null);
                assert.equal(latestFailure.failureCode, 'stopped_with_failures');
                assert.equal(latestFailure.summary.failedItemCount, 1);
                assert.equal(latestFailure.summary.partialWriteUnitCount, receipt === 'conflict' ? 1 : 0);
                assert.deepEqual(latestFailure.summary.writeFailureCounts, receipt === 'conflict'
                    ? { verification_failed: 1 } : { unconfirmed: 1 });
                assert.doesNotMatch(stored, /fixture-chat|later edit|未同步/);
            }
        });
    }

    test(`${mode} replaced during a pending stop cannot publish after the next run also stops`, async t => {
        const host = await setupDirectApply(t);
        const lifecycle = deepCleanRuntimeState.deepCleanSelection;
        if (mode === 'review') prepareReview(lifecycle);
        const next = { applyResults: [] };
        let writes = 0;
        const screens = [];
        installDiagnosticStorage(t, { value: { getItem: () => null, setItem: () => { writes++; } } });
        t.mock.method(globalThis, 'fetch', fakeFetch([() => {
            requestDeepCleanStop(() => screens.push('old'));
            deepCleanRuntimeState.deepCleanSelection = next;
            deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
            requestDeepCleanStop(() => screens.push('new'));
            host.chat[0].mes = 'later edit';
            return { ok: true, integrity: 'saved' };
        }]));
        const result = mode === 'review' ? await runDeepCleanApply() : await runDeepCleanProgramProcessing();
        assert.equal(result, null);
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'stopped');
        assert.deepEqual(screens, ['new']);
        assert.deepEqual(next.applyResults, []);
        assert.equal(writes, 0);
        assert.equal(host.chat[0].mes, 'later edit');
        assert.equal(lifecycle.applyResults[0].unitResults[0].partialWrite, true);
    });
}

test('review stop settles the issued save without waiting for the next AI batch', async t => {
    await setupDirectApply(t);
    const lifecycle = deepCleanRuntimeState.deepCleanSelection;
    prepareReview(lifecycle);
    lifecycle.run.input.processingMode = 'program-ai';
    lifecycle.aiBatchSummaries.push({
        requestCount: 1, partialRequestCount: 0, failedRequestCount: 1, failedItemIndexes: [0], oversizedItemIndexes: [],
    });
    lifecycle.lookahead = { promise: new Promise(() => {}) };
    const controller = new AbortController();
    deepCleanRuntimeState.deepCleanAiController = controller;
    t.after(() => { deepCleanRuntimeState.deepCleanAiController = null; });
    let stored;
    installDiagnosticStorage(t, { value: { getItem: () => stored, setItem: (_, value) => { stored = value; } } });
    t.mock.method(globalThis, 'fetch', fakeFetch([() => {
        requestDeepCleanStop();
        return { ok: true, integrity: 'saved' };
    }]));
    const { summary } = await runDeepCleanApply();
    assert.equal(controller.signal.aborted, true);
    assert.equal(summary.appliedItemCount, 1);
    assert.equal(summary.aiFailedItemCount, 1);
    assert.equal(summary.aiFailedOriginalItemCount, undefined);
    const { latestFailure } = getDeepCleanDiagnosticSlots();
    assert.equal(latestFailure.terminalStage, 'stopped');
    assert.equal(latestFailure.summary.failedAiRequestCount, 1);
});

test('stopping during the second world book read retains the earlier chat receipt only', async t => {
    const host = await setupDirectApply(t, [chatChange, bookItem]);
    const cache = [];
    initAppContext({ getSillyTavernContext: () => host, setWorldInfoCache: (...args) => cache.push(args) });
    const fetch = fakeFetch([{ ok: true, integrity: 'saved' }, worldBook, () => {
        requestDeepCleanStop();
        return worldBook;
    }]);
    t.mock.method(globalThis, 'fetch', fetch);
    const result = await runDeepCleanProgramProcessing();
    assert.deepEqual(fetch.calls.map(call => call.path), ['/api/chats/save', '/api/worldinfo/get', '/api/worldinfo/get']);
    assert.deepEqual(cache, []);
    assert.equal(result.stopped, true);
    assert.equal(result.summary.appliedItemCount, 1);
    assert.equal(result.summary.failedItemCount, 0);
    assert.equal(result.unitResults.length, 1);
});

test('a denied diagnostic clear reports failure', () => {
    const storage = { removeItem() { throw new Error('access denied'); } };
    assert.equal(clearDeepCleanDiagnostics(storage), false);
});

for (const failure of ['access denied', 'quota exceeded']) {
    test(`diagnostic storage ${failure} preserves the direct apply receipt and original error`, async t => {
        const host = await setupDirectApply(t);
        const unavailable = () => { throw new Error(failure); };
        installDiagnosticStorage(t, failure === 'access denied'
            ? { get: unavailable }
            : { value: { getItem: () => null, setItem: unavailable } });
        const fetch = fakeFetch([{ ok: true, integrity: 'saved' }, { ok: false }]);
        t.mock.method(globalThis, 'fetch', fetch);

        const result = await runDeepCleanProgramProcessing();
        assert.equal(result.summary.appliedItemCount, 1);
        assert.equal(host.chatMetadata.integrity, 'saved');
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'complete');
        assert.equal(getDeepCleanDiagnosticSlots().lastSuccess, null);
        if (failure === 'access denied') assert.equal(clearDeepCleanDiagnostics(), false);

        await setupDirectApply(t);
        await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed for every unit/);
        assert.equal(deepCleanRuntimeState.deepCleanPhase, 'error');
        assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
        assert.equal(fetch.calls.length, 2);
    });
}

test('direct apply reports a confirmed write with a live conflict even if every unit needs review', async (t) => {
    const host = await setupDirectApply(t);
    let stored;
    installDiagnosticStorage(t, { value: { getItem: () => stored, setItem: (_, value) => { stored = value; } } });
    t.mock.method(globalThis, 'fetch', fakeFetch([() => {
        host.chat[0].mes = 'later edit';
        return { ok: true, integrity: 'saved' };
    }]));
    await assert.rejects(runDeepCleanProgramProcessing(), /已写入.*未同步/);
    assert.equal(deepCleanRuntimeState.deepCleanPhase, 'error');
    assert.equal(deepCleanRuntimeState.deepCleanSelection, null);
    assert.equal(host.chat[0].mes, 'later edit');
    const { latestFailure } = getDeepCleanDiagnosticSlots();
    assert.equal(latestFailure.failureCode, 'direct_apply_all_failed');
    assert.equal(latestFailure.summary.failedItemCount, 1);
    assert.equal(latestFailure.summary.partialWriteUnitCount, 1);
    assert.deepEqual(latestFailure.summary.writeFailureCounts, { verification_failed: 1 });
    assert.doesNotMatch(stored, /fixture-chat|later edit|未同步/);
});

test('safe diagnostics count one failure per chat unit and distinguish conflicts, missing targets and HTTP failures', async t => {
    const second = { ...chatChange, locator: { ...chatChange.locator, messageIndex: 2 } };
    const host = await setupDirectApply(t, [chatChange, second]);
    let stored;
    installDiagnosticStorage(t, { value: { getItem: () => stored, setItem: (_, value) => { stored = value; } } });
    const fetch = fakeFetch([]);
    t.mock.method(globalThis, 'fetch', fetch);
    await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed/);
    const { summary } = getDeepCleanDiagnosticSlots().latestFailure;
    assert.equal(summary.failedItemCount, 2);
    assert.equal(summary.failedUnitCount, 1);
    assert.deepEqual(summary.writeFailureCounts, { target_missing: 1 });
    assert.equal(fetch.calls.length, 0);
    assert.equal(host.chat[0].mes, 'old text');

    for (const [reason, setup] of [
        ['missing_integrity', live => { delete live.chatMetadata.integrity; }],
        ['conflict', live => { live.chat[0].mes = 'private edit'; }],
        ['http_409', () => t.mock.method(globalThis, 'fetch', fakeFetch([new Response('private', { status: 409 })]))],
        ['write_error', () => t.mock.method(globalThis, 'fetch', async () => { throw new Error('private'); })],
    ]) {
        setup(await setupDirectApply(t));
        await assert.rejects(runDeepCleanProgramProcessing(), /direct apply failed/);
        assert.deepEqual(getDeepCleanDiagnosticSlots().latestFailure.summary.writeFailureCounts, { [reason]: 1 });
        assert.doesNotMatch(stored, /fixture-chat|private|fixture.png|old text/);
    }
});

test('a rejected Luker patch retains HTTP status in the failed unit', async t => {
    useLuker(t);
    initAppContext({ setWorldInfoCache() {} });
    const fetchImpl = fakeFetch([worldBook, worldBook, new Response('private', { status: 409 })]);
    const { unitResults: [unit] } = await persistDeepCleanProposedBatch({
        contentItems: [bookItem],
        programProposedResults: [{ itemIndex: 0, programCandidate: bookItem.reviewedText }],
    }, [0], { context, fetchImpl });
    assert.equal(unit.failureReason, 'http_409');
    assert.match(unit.error, /条件冲突/);
});

function chatBranch(text) {
    return [
        { chat_metadata: { integrity: 'fixture-integrity' } },
        {
            is_user: false,
            mes: text,
            swipes: [text],
            swipe_id: 0,
        },
    ];
}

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

test('stopping during each resource re-read skips the write without counting a failure', async () => {
    resetHostGlobals();
    await checkStoppedResourceWrites();
});

test('stopping during each Luker re-read skips conditional writes without counting a failure', async t => {
    useLuker(t);
    await checkStoppedResourceWrites();
});

test('chat write rejects a branch changed after the initial read', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const fetchImpl = fakeFetch([
        chatBranch('old text'),
        chatBranch('concurrent edit'),
    ]);
    await assert.rejects(
        () => applyBranchUnit(fetchImpl, context, 'fixture.png', 'fixture-chat', [chatChange]),
        /changed during Apply|应用期间被修改|save cancelled/i,
    );
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), [
        '/api/chats/get',
        '/api/chats/get',
    ]);
});

test('chat write saves after an unchanged re-read', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const fetchImpl = fakeFetch([
        chatBranch('old text'),
        chatBranch('old text'),
        { ok: true, integrity: 'new-integrity' },
    ]);
    await applyBranchUnit(fetchImpl, context, 'fixture.png', 'fixture-chat', [chatChange]);
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), [
        '/api/chats/get',
        '/api/chats/get',
        '/api/chats/save',
    ]);
    const savedMessage = fetchImpl.calls[2].body.chat[1];
    assert.equal(savedMessage.mes, 'new text');
    assert.equal(savedMessage.swipes[0], 'new text');
});

test('a full chat save rejects non-target changes even with the same integrity', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    for (const edit of [
        branch => branch.push({ is_user: true, mes: 'appended' }),
        branch => { branch[0].chat_metadata.other = true; },
        branch => branch[1].swipes.push('another'),
    ]) {
        const changed = chatBranch('old text');
        edit(changed);
        const fetchImpl = fakeFetch([chatBranch('old text'), changed, { ok: true }]);
        await assert.rejects(applyBranchUnit(fetchImpl, context, 'fixture.png', 'fixture-chat', [chatChange]), /应用期间被修改/);
        assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/get', '/api/chats/get']);
    }
});

test('an edited inactive Swipe keeps the active text and its display override', async (t) => {
    const host = installLiveChat(t);
    const message = host.chat[0];
    Object.assign(message, {
        swipes: ['old text', 'other'], swipe_id: 1, mes: 'other', extra: { display_text: 'other' },
        swipe_info: [{ extra: { display_text: 'cached' } }, { extra: { display_text: 'other' } }],
    });
    const fetchImpl = fakeFetch([{ ok: true, integrity: 'saved' }]);
    await applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]);
    assert.equal(message.mes, 'other');
    assert.equal(message.extra.display_text, 'other');
    assert.deepEqual(message.swipe_info, [{ extra: {} }, { extra: { display_text: 'other' } }]);
    assert.deepEqual(message, fetchImpl.calls[0].body.chat[1]);
});

test('live chat write rejects a message edited during apply', async () => {
    resetHostGlobals();
    const original = { is_user: false, mes: 'old text', swipes: ['old text'], swipe_id: 0 };
    const edited = { is_user: false, mes: 'concurrent edit', swipes: ['concurrent edit'], swipe_id: 0 };
    let chatReads = 0;
    const liveContext = {
        groupId: null,
        characters: [{ avatar: 'fixture.png' }],
        characterId: 0,
        chatId: 'fixture-chat',
        chatMetadata: { integrity: 'fixture-integrity' },
        get chat() {
            chatReads += 1;
            return [chatReads === 1 ? structuredClone(original) : structuredClone(edited)];
        },
    };
    initAppContext({ getSillyTavernContext: () => liveContext });
    const fetchImpl = fakeFetch([]);
    await assert.rejects(
        () => applyBranchUnit(fetchImpl, liveContext, 'fixture.png', 'fixture-chat', [chatChange]),
        /应用期间被修改|save cancelled/i,
    );
    assert.equal(fetchImpl.calls.length, 0);
});

test('Luker chat writes explain how to restore a missing integrity value', async () => {
    resetHostGlobals();
    globalThis.Luker = { getContext() {} };
    const chatContext = lukerChatContext({});
    initAppContext({ getSillyTavernContext: () => chatContext });
    const fetchImpl = fakeFetch([{ ok: true, integrity: 'new-integrity' }]);
    try {
        await assert.rejects(
            () => applyBranchUnit(fetchImpl, chatContext, 'fixture.png', 'fixture-chat', [chatChange]),
            /版本标识.*保存一次.*重新扫描/u,
        );
        assert.equal(fetchImpl.calls.length, 0);
    } finally {
        resetHostGlobals();
    }
});
