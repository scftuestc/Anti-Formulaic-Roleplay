import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { loadDeepCleanResourceInventory } from '../src/deepClean/inventory.js';
import {
    cancelDeepCleanInitialSelection, freezeDeepCleanInput,
    setDeepCleanFinalSelection, setDeepCleanResourceChecked,
} from '../src/deepClean/selection.js';
import { deepCleanRuntimeState } from '../src/deepClean/state.js';
import { deferred } from './helpers/async.mjs';
import { installAppContext, installFakeHost } from './helpers/host.mjs';

beforeEach(installAppContext);

function beginSelection(t, inventory) {
    installFakeHost({ settings: { presets: { p: {} } } });
    deepCleanRuntimeState.deepCleanPhase = 'initial-selection';
    deepCleanRuntimeState.deepCleanSelection = { inventory, presetName: 'p', characterKeys: [], chatKeys: [], personaKeys: [], worldBookKeys: [] };
    t.after(cancelDeepCleanInitialSelection);
}

test('a single selection checks only the indexed key and rejects stale rows and runs', t => {
    let reads = 0;
    const chats = Array.from({ length: 5000 }, (_, i) => ({ get key() { reads++; return String(i); } }));
    beginSelection(t, { chats });
    const selection = setDeepCleanResourceChecked('chat', 4000, '4000', true);
    assert.equal(reads, 1);
    assert.deepEqual(selection.chatKeys, ['4000']);
    assert.equal(setDeepCleanResourceChecked('chat', 4001, '4000', false), null);
    assert.deepEqual(selection.chatKeys, ['4000']);
    cancelDeepCleanInitialSelection();
    assert.equal(setDeepCleanResourceChecked('chat', 4000, '4000', false), null);
    assert.deepEqual(selection.chatKeys, ['4000']);
});

test('bulk selection and freeze read the chat directory linearly and keep the first match in user order', t => {
    let reads = 0;
    const keys = Array.from({ length: 200 }, (_, i) => String(i));
    const chats = keys.map(chatId => ({ get key() { reads++; return chatId; }, characterKey: 'a', chatId }));
    chats.push({ key: '0', characterKey: 'other', chatId: 'duplicate' });
    beginSelection(t, { characters: [], chats, personas: [], worldBooks: [] });
    const selection = setDeepCleanFinalSelection('chat', keys);
    assert.deepEqual(selection.chatKeys, keys);
    reads = 0;
    const reversed = keys.reverse();
    setDeepCleanFinalSelection('chat', [null, ...reversed, '0', 'missing', 1]);
    assert.deepEqual(selection.chatKeys, reversed);
    assert.ok(reads <= chats.length * 2, `validation read ${reads} keys`);
    reads = 0;
    const input = freezeDeepCleanInput(selection);
    assert.deepEqual(input.chats, reversed.map(chatId => ({ characterKey: 'a', chatId })));
    assert.ok(reads <= chats.length * 2, `freeze read ${reads} keys`);
    chats.pop();
    chats.shift();
    assert.throws(() => freezeDeepCleanInput(selection), /Chat no longer exists: 0/);
});

test('selecting characters leaves independent resource lists untouched', t => {
    beginSelection(t, {
        characters: [{ characterKey: 'a' }, { characterKey: 'b' }],
        chats: [{ key: 'a1', characterKey: 'a' }], personas: [], worldBooks: [],
    });
    const selection = setDeepCleanFinalSelection('character', ['b', 'a', 'a', 'bad']);
    assert.deepEqual(selection.characterKeys, ['b', 'a']);
    assert.deepEqual(selection.chatKeys, []);
    setDeepCleanFinalSelection('chat', ['a1']);
    setDeepCleanFinalSelection('character', []);
    assert.deepEqual(selection.chatKeys, ['a1']);
});

function inventoryOptions(context, personas, chats) {
    const { host } = installFakeHost({ context: { getWorldInfoNames: () => [], ...context } });
    return {
        context: host,
        fetchImpl: async (path, options) => {
            assert.equal(options.method, 'POST');
            if (path === '/api/avatars/get') return { ok: true, json: async () => personas };
            assert.equal(path, '/api/characters/chats');
            const { avatar_url, metadata, simple } = JSON.parse(options.body);
            assert.equal(metadata, true);
            assert.notEqual(simple, true);
            return { ok: true, json: async () => chats(avatar_url, options.signal) };
        },
    };
}

test('inventory preserves first occurrences, host order and live chat identity across repeated keys', async () => {
    const calls = [];
    const options = inventoryOptions({
        characters: [
            { avatar: 'b.png', name: 'B', data: { extensions: { world: 'primary' }, character_book: {} } },
            { avatar: 'a.png' }, { avatar: 'b.png', name: 'ignored' }, {},
        ],
        characterId: 0, chatId: 'same', chatMetadata: { persona: 'live', world_info: 'live-book' },
        getWorldInfoNames: () => ['extra', 'primary', 'extra', '', 'live-book'],
        powerUserSettings: {
            personas: { linked: 'Linked' },
            persona_descriptions: {
                linked: { connections: [
                    { type: 'character', id: 'a.png' }, { type: 'character', id: 'b.png' },
                    { type: 'character', id: 'a.png' },
                ] },
                live: { connections: [{ type: 'group', id: 'a.png' }] },
            },
        },
    }, ['linked', 'live', 'linked', 'current', ''], key => {
        calls.push(key);
        return [
            { file_id: 'same', file_name: 'ignored', chat_metadata: { persona: 'linked', world_info: 'primary' } },
            { file_name: 'same.jsonl', chat_metadata: { persona: 'live', world_info: 'live-book' } },
            { file_name: key === 'a.png' ? 'third.jsonl' : 'other.JSONL', chat_metadata: { persona: 'missing', world_info: 'missing' } }, {},
        ];
    });
    const result = await loadDeepCleanResourceInventory(options);
    const b = 'b.png\0same';
    const a = 'a.png\0same';
    assert.deepEqual(calls, ['b.png', 'a.png']);
    assert.deepEqual(result.current, { groupChat: false, characterKey: 'b.png', chatKey: b });
    assert.deepEqual(result.characters, [
        { characterKey: 'b.png', displayLabel: 'B', hasEmbeddedWorldBook: true },
        { characterKey: 'a.png', displayLabel: 'a.png', hasEmbeddedWorldBook: false },
    ]);
    assert.deepEqual(result.chats.map(chat => chat.key), [b, 'b.png\0other', a, 'a.png\0third']);
    assert.deepEqual(result.personas, [
        { personaKey: 'linked', displayLabel: 'Linked' },
        { personaKey: 'live', displayLabel: 'live' },
        { personaKey: 'current', displayLabel: 'current' },
    ]);
    assert.deepEqual(result.worldBooks.map(book => book.worldBookKey), ['extra', 'primary', 'live-book']);
});

test('inventory skips unused persona connections even with many characters and chats', async () => {
    let reads = 0;
    const characters = Array.from({ length: 40 }, (_, index) => ({ avatar: index + '.png' }));
    const connection = { type: 'character', get id() { reads++; return '39.png'; } };
    const result = await loadDeepCleanResourceInventory(inventoryOptions({
        characters, characterId: 0, chatId: 'unsaved',
        powerUserSettings: { persona_descriptions: { p: { connections: [connection] } } },
    }, ['p'], () => Array.from({ length: 50 }, (_, index) => ({ file_id: String(index) }))));
    assert.equal(result.personas[0].personaKey, 'p');
    assert.equal(result.chats.length, 2001);
    assert.equal(result.chats.at(-1).key, '0.png\0unsaved');
    assert.equal(reads, 0);
});

function pendingCatalog() {
    const characters = Array.from({ length: 7 }, (_, i) => ({ avatar: i + '.png' }));
    const pending = [];
    const options = inventoryOptions({ characters }, ['p'], (key, signal) => {
        const task = deferred();
        pending.push({ key, signal, resolve: task.resolve });
        signal?.addEventListener('abort', () => task.reject(signal.reason), { once: true });
        return task.promise;
    });
    return { characters, pending, options };
}

test('chat directories load in bounded groups and merge in host order even after out-of-order replies', async () => {
    const { characters, pending, options } = pendingCatalog();
    const inventory = loadDeepCleanResourceInventory(options);
    for (let start = 0; start < characters.length; start += 3) {
        await settle();
        assert.equal(pending.length, Math.min(start + 3, characters.length));
        for (const task of pending.slice(start).reverse()) {
            task.resolve([{ file_id: 'one', chat_metadata: { persona: 'p' } }, { file_id: 'two' }]);
        }
    }
    const result = await inventory;
    const keys = characters.map(item => item.avatar);
    assert.deepEqual(result.chats.map(item => item.key), keys.flatMap(key => [key + '\0one', key + '\0two']));
    assert.equal(result.personas[0].personaKey, 'p');
});

test('a failed chat directory aborts its peers, keeps the original error and never starts the next group', async () => {
    const { pending, options } = pendingCatalog();
    const inventory = loadDeepCleanResourceInventory(options);
    await settle();
    assert.equal(pending.length, 3);
    pending[1].resolve({ unexpected: true });
    await assert.rejects(inventory, /1\.png/);
    assert.equal(pending.length, 3);
    assert.ok(pending.every(task => task.signal.aborted));
});

test('cancelling an inventory aborts every active directory without loading more characters', async () => {
    const { pending, options } = pendingCatalog();
    const controller = new AbortController();
    const inventory = loadDeepCleanResourceInventory({ ...options, signal: controller.signal });
    await settle();
    controller.abort();
    await assert.rejects(inventory, { name: 'AbortError' });
    assert.equal(pending.length, 3);
    assert.ok(pending.every(task => task.signal.aborted));
});
