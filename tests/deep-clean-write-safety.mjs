import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { applyWorldBookUnit } from '../src/deepClean/apply/worldBook.js';
import { applyPersonaUnit } from '../src/deepClean/apply/persona.js';
import { applyBranchUnit } from '../src/deepClean/apply/chat.js';
import { resetHostGlobals } from './helpers/host.mjs';

const context = { getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) };

function fakeFetch(sequence) {
    const calls = [];
    const fetchImpl = async (path, options = {}) => {
        calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
        if (sequence.length === 0) throw new Error(`unexpected fetch: ${path}`);
        const next = sequence.shift();
        return { ok: true, status: 200, json: async () => structuredClone(next) };
    };
    fetchImpl.calls = calls;
    return fetchImpl;
}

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
            return [chatReads <= 2 ? structuredClone(original) : structuredClone(edited)];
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
