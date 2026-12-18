import assert from 'node:assert/strict';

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
