import assert from 'node:assert/strict';
import { initAppContext } from '../../src/host/appContext.js';
import { resetHostGlobals } from './host.mjs';

export const writeContext = { getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) };

export const worldBook = {
    entries: {
        a: { content: 'old a' },
        b: { content: 'old b' },
    },
};

export const worldBookChange = {
    locator: { entryKey: 'a' },
    originalText: 'old a',
    reviewedText: 'new a',
};

export const bookItem = {
    ...worldBookChange, kind: 'external-world-book-entry',
    locator: { ...worldBookChange.locator, worldBookKey: 'fixture-book' },
};

export const chatChange = {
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

export function chatBranch(text) {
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

export function useLuker(t) {
    globalThis.Luker = { getContext() {} };
    t.after(resetHostGlobals);
}

export function installLiveChat(t, luker = true) {
    if (luker) useLuker(t);
    else resetHostGlobals();
    const [header, message] = chatBranch('old text');
    const host = {
        groupId: null,
        characters: [{ avatar: 'fixture.png' }],
        characterId: 0,
        chatId: 'fixture-chat',
        chat: [message],
        chatMetadata: header.chat_metadata,
    };
    initAppContext({ getSillyTavernContext: () => host });
    return host;
}

// Script responses for one chat, including reads of a checkpoint created by a V1 migration.
export function fakeFetch(sequence, { characterKey = 'fixture.png', chatId = 'fixture-chat' } = {}) {
    const calls = [];
    let saved;
    const fetchImpl = async (path, options) => {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ path, body });
        assert.equal(options.method, 'POST');
        if (path.startsWith('/api/chats/')) {
            assert.equal(body.avatar_url, characterKey);
            assert.equal(body.file_name, chatId);
            if (path === '/api/chats/save') assert.equal(body.force, false);
            else assert.equal(path, '/api/chats/get');
        }
        if (!sequence.length) throw new Error(`unexpected fetch: ${path}`);
        const next = sequence.shift();
        const value = typeof next === 'function' ? next(saved) : next;
        if (value instanceof Response) return value;
        if (path === '/api/chats/save' && value.ok) {
            saved = structuredClone(body.chat);
            if (value.integrity) saved[0].chat_metadata.integrity = value.integrity;
        }
        return { ok: true, status: 200, json: async () => structuredClone(value) };
    };
    fetchImpl.calls = calls;
    return fetchImpl;
}
