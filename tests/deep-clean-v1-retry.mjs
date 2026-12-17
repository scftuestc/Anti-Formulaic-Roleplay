import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { initAppContext } from '../src/host/appContext.js';
import { applyBranchUnit } from '../src/deepClean/apply/chat.js';
import { persistDeepCleanProposedBatch } from '../src/deepClean/apply/index.js';
import { prepareLateShujukuV1Migration, readLateShujukuV1Cells } from '../src/shujuku/deepClean/v1.js';
import initSqlJs from '../vendor/sql.js/sql-wasm.mjs';
import { resetHostGlobals } from './helpers/host.mjs';

const settingsNamespace = 'shujuku_v120__userscript_settings_v1';
const profilePrefix = 'shujuku_v120_profile_v1';
const isolationKey = 'fixture-iso';
const sheetKey = 'sheet_1';
const chatId = 'fixture-chat';

const sheet = {
    uid: sheetKey,
    name: 'FixtureSheet',
    orderNo: 0,
    sourceData: { ddl: 'CREATE TABLE "fixture_sheet" ("row_id" INTEGER PRIMARY KEY, "name" TEXT);' },
    updateConfig: { skipFloors: -1 },
    exportConfig: {},
    content: [['row_id', 'name'], ['1', '旧名']],
};

const guide = {
    mate: { type: 'chatSheets', version: 2 },
    [sheetKey]: { ...structuredClone(sheet), content: [['row_id', 'name']] },
};

const change = {
    kind: 'shujuku-cell',
    storageProtocol: 'v1',
    locator: { isolationKey, sheetKey, rowId: '1', columnKey: 'name' },
    originalText: '旧名',
    reviewedText: '新名',
};

const ordinaryChange = {
    kind: 'assistant-swipe',
    locator: { messageIndex: 1, swipeIndex: 0, characterKey: 'fixture.png', chatId },
    originalText: 'reply',
    reviewedText: 'new reply',
};

const context = {
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    extensionSettings: {
        __userscripts: {
            [settingsNamespace]: {
                [`${profilePrefix}__${encodeURIComponent(isolationKey)}__settings`]: JSON.stringify({ skipUpdateFloors: 0 }),
            },
        },
    },
};

function v1Branch() {
    return [
        {
            chat_metadata: {
                integrity: 'fixture-integrity',
                TavernDB_ACU_InternalSheetGuide: {
                    tags: {
                        [isolationKey]: { templateScopeMode: 'chat_override', data: structuredClone(guide) },
                    },
                },
            },
        },
        {
            is_user: false,
            mes: 'reply',
            swipes: ['reply'],
            swipe_id: 0,
            TavernDB_ACU_IsolatedData: {
                [isolationKey]: {
                    _acu_storage_mode: 'checkpoint',
                    _acu_storage_version: 1,
                    independentData: { [sheetKey]: structuredClone(sheet) },
                },
            },
        },
    ];
}

async function migratedBranch() {
    const branch = v1Branch();
    await prepareLateShujukuV1Migration(branch, [change], { chatId, context });
    return branch;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.startsWith('file:')) {
        return new Response(await readFile(new URL(url)), { headers: { 'Content-Type': 'application/wasm' } });
    }
    return realFetch(input, init);
};

function fakeFetch(sequence) {
    const calls = [];
    let saved;
    const fetchImpl = async (path, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ path, body });
        if (sequence.length === 0) throw new Error(`unexpected fetch: ${path}`);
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

// Re-read the exact checkpoint sent by this migration, including its generated revision.
const readSaved = saved => saved;

function openV1Chat(t, luker) {
    resetHostGlobals();
    t.after(resetHostGlobals);
    const [header, ...chat] = v1Branch();
    const live = {
        ...context, groupId: null, characters: [{ avatar: 'fixture.png' }],
        characterId: 0, chatId, chat, chatMetadata: header.chat_metadata,
    };
    if (luker) globalThis.Luker = { getContext: () => live };
    initAppContext({ getSillyTavernContext: () => live });
    return live;
}

function persistV1Batch(fetchImpl, options = {}) {
    return persistDeepCleanProposedBatch({
        contentItems: [{ ...change, locator: { ...change.locator, characterKey: 'fixture.png', chatId } }],
        programProposedResults: [{ itemIndex: 0, programCandidate: change.reviewedText }],
    }, [0], { fetchImpl, context, ...options });
}

function assertMigrationOnly(unit, live, receipt) {
    assert.equal(unit.status, 'failed');
    assert.equal(unit.partialWrite, true);
    assert.match(unit.error, /迁移已写入.*重新加载聊天.*不要重复迁移/);
    assert.equal(live.chatMetadata.integrity, receipt.integrity ?? 'fixture-integrity');
    assert.deepEqual(live.chat[0].TavernDB_ACU_IsolatedData[isolationKey].storageFrame.logEntries, []);
}

test('V2 constraint failure prevents the branch save including ordinary message changes', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const branch = await migratedBranch();
    const data = branch[1].TavernDB_ACU_IsolatedData[isolationKey].storageFrame.checkpoint.data[sheetKey];
    data.sourceData.ddl = 'CREATE TABLE fixture_sheet (row_id INTEGER PRIMARY KEY, name TEXT UNIQUE);';
    data.content.push(['2', change.reviewedText]);
    const fetchImpl = fakeFetch([branch, branch, { ok: true }]);
    await assert.rejects(applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [
        ordinaryChange, { ...change, storageProtocol: 'v2' },
    ]), /SQLite/);
    assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/get']);
});

test('V1 checks the proposed values against the Guide before persisting the migration', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const branch = v1Branch();
    const template = branch[0].chat_metadata.TavernDB_ACU_InternalSheetGuide.tags[isolationKey].data;
    template[sheetKey].sourceData.ddl = 'CREATE TABLE fixture_sheet (row_id INTEGER PRIMARY KEY, name TEXT UNIQUE);';
    branch[1].TavernDB_ACU_IsolatedData[isolationKey].independentData[sheetKey].content.push(['2', change.reviewedText]);
    const fetchImpl = fakeFetch([branch, branch, { ok: true }]);
    await assert.rejects(applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [change]), /SQLite/);
    assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/get']);
});

test('a V2 target cannot borrow the V1 checkpoint being prepared for the same isolation', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const branch = v1Branch();
    branch[1].TavernDB_ACU_IsolatedData[isolationKey].independentData[sheetKey].content.push(['2', change.originalText]);
    const fetchImpl = fakeFetch([branch, branch, { ok: true }]);
    const v2 = { ...change, storageProtocol: 'v2', locator: { ...change.locator, rowId: '2' } };
    await assert.rejects(applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [change, v2]), /V1|v2/);
    assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/get']);
});

test('V1 and V2 evidence must belong to separate isolations during migration and mutation', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const branch = v1Branch();
    const migrated = await migratedBranch();
    const slot = migrated[1].TavernDB_ACU_IsolatedData[isolationKey];
    const mixed = [...branch, migrated[1]];
    await assert.rejects(readLateShujukuV1Cells(mixed, { chatId, context }), /mixed V1\/V2/);

    branch[1].TavernDB_ACU_IsolatedData.other = slot;
    const fetchImpl = fakeFetch([branch, branch, { ok: true }, readSaved, readSaved, { ok: true }]);
    const v2 = { ...change, storageProtocol: 'v2', locator: { ...change.locator, isolationKey: 'other' } };
    await applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [change, v2]);
    const saves = fetchImpl.calls.filter(call => call.path === '/api/chats/save');
    assert.equal(saves.length, 2);
    for (const key of [isolationKey, 'other']) {
        assert.deepEqual(saves[0].body.chat[1].TavernDB_ACU_IsolatedData[key].storageFrame.logEntries, []);
        const { logEntries } = saves[1].body.chat[1].TavernDB_ACU_IsolatedData[key].storageFrame;
        assert.equal(logEntries.length, 1);
        assert.equal(logEntries[0].operations[0].cells[1], change.reviewedText);
    }
});

test('V1-only migration checks the whole branch even without ordinary text changes', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const edited = v1Branch();
    edited.push({ is_user: true, mes: 'appended' });
    const fetchImpl = fakeFetch([v1Branch(), edited]);
    await assert.rejects(applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [change]), /应用期间被修改/);
    assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/get', '/api/chats/get']);
});

for (const [stopAt, saves] of [
    ['migration re-read', 0], ['migration receipt', 1], ['mutation re-read', 1],
    ['mutation failure', 2], ['retry re-read', 2],
]) {
    test(`V1 stop at ${stopAt} prevents further writes and identifies an applied migration`, async () => {
        resetHostGlobals();
        initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
        let stopped = false;
        const step = (stage, value) => saved => {
            if (stage === stopAt) stopped = true;
            return value ?? saved;
        };
        const fetchImpl = fakeFetch([
            v1Branch(), step('migration re-read', v1Branch()),
            step('migration receipt', { ok: true, integrity: 'migration-integrity' }),
            readSaved, step('mutation re-read'), step('mutation failure', { ok: false }),
            readSaved, step('retry re-read'), { ok: true, integrity: 'mutation-integrity' },
        ]);
        const { unitResults } = await persistV1Batch(fetchImpl, { shouldStop: () => stopped });
        assert.equal(fetchImpl.calls.filter(call => call.path === '/api/chats/save').length, saves);
        assert.equal(unitResults.length, saves ? 1 : 0);
        if (saves) {
            assert.equal(unitResults[0].status, 'failed');
            assert.equal(unitResults[0].partialWrite, true);
            assert.match(unitResults[0].error, /迁移已写入.*不要重复迁移/);
        }
    });
}

for (const [host, status] of [['Luker', 409], ['SillyTavern', 400]]) {
    test(`V1 accepts ${host} generation dates round-tripped through JSON without replacing live dates`, async t => {
        const live = openV1Chat(t, host === 'Luker');
        const finished = new Date('2026-01-01T00:00:00Z');
        live.chat[0].gen_finished = finished;
        const fetchImpl = fakeFetch([
            host === 'Luker' ? { ok: true, integrity: 'migration' } : { ok: true },
            readSaved, readSaved,
            host === 'Luker' ? { ok: true, integrity: 'updated' } : { ok: true },
        ]);
        const { unitResults: [unit] } = await persistV1Batch(fetchImpl, { context: live });
        assert.equal(unit.status, 'applied');
        assert.equal(fetchImpl.calls[3].body.chat[1].gen_finished, finished.toJSON());
        assert.equal(live.chat[0].gen_finished, finished);
    });

    test(`V1 mutation stops on a ${host} integrity rejection without reloading or retrying`, async t => {
        const live = openV1Chat(t, host === 'Luker');
        const receipt = host === 'Luker' ? { ok: true, integrity: 'migration' } : { ok: true };
        const fetchImpl = fakeFetch([
            receipt, readSaved, readSaved, Response.json({ error: 'integrity' }, { status }),
            readSaved, readSaved, { ok: true, integrity: 'unexpected' },
        ]);
        const { unitResults: [unit] } = await persistV1Batch(fetchImpl, { context: live });
        assertMigrationOnly(unit, live, receipt);
        assert.equal(unit.failureReason, `http_${status}`);
        assert.equal(fetchImpl.calls.length, 4);
    });
}

for (const [name, luker, edit] of [
    ['an external append', true, saved => {
        saved.push({ is_user: true, mes: 'appended' });
        saved[0].chat_metadata.integrity = 'external';
    }],
    ['a newer Luker version alone', true, saved => { saved[0].chat_metadata.integrity = 'external'; }],
    ['a changed Swipe without a new version', false, saved => { saved[1].swipes.push('other'); }],
]) {
    test(`V1 rejects ${name} before adopting the first post-migration read`, async t => {
        const live = openV1Chat(t, luker);
        const receipt = luker ? { ok: true, integrity: 'migration' } : { ok: true };
        const fetchImpl = fakeFetch([
            receipt, saved => { edit(saved); return saved; }, readSaved, { ok: true, integrity: 'unexpected' },
        ]);
        const { unitResults: [unit] } = await persistV1Batch(fetchImpl, { context: live });
        assertMigrationOnly(unit, live, receipt);
        assert.deepEqual(fetchImpl.calls.map(call => call.path), ['/api/chats/save', '/api/chats/get']);
    });
}

test('V1 retry refuses a changed stored branch even if its integrity did not rotate', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const fetchImpl = fakeFetch([
        v1Branch(), v1Branch(), { ok: true }, readSaved, readSaved, new Response(null, { status: 503 }),
        saved => { saved[0].chat_metadata.other = true; return saved; }, readSaved, { ok: true },
    ]);
    const { unitResults: [unit] } = await persistV1Batch(fetchImpl);
    assert.equal(unit.status, 'failed');
    assert.equal(unit.partialWrite, true);
    assert.equal(fetchImpl.calls.length, 7);
    assert.equal(fetchImpl.calls.filter(call => call.path === '/api/chats/save').length, 2);
});

test('Luker retries a transient failure on the same migration and publishes only the confirmed version', async t => {
    const live = openV1Chat(t, true);
    const fetchImpl = fakeFetch([
        { ok: true, integrity: 'migration' }, readSaved, readSaved, new Response(null, { status: 503 }),
        readSaved, readSaved, { ok: true, integrity: 'updated' },
    ]);
    const { unitResults: [unit] } = await persistV1Batch(fetchImpl, { context: live });
    assert.equal(unit.status, 'applied');
    const saves = fetchImpl.calls.filter(call => call.path === '/api/chats/save');
    assert.deepEqual(saves.map(call => call.body.chat[0].chat_metadata.integrity), ['fixture-integrity', 'migration', 'migration']);
    assert.ok(saves.every(call => call.body.force === false));
    assert.equal(live.chatMetadata.integrity, 'updated');
    assert.deepEqual(live.chat, saves[2].body.chat.slice(1));
});

test('V1 mutation save retries once after the mutation write fails', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const fetchImpl = fakeFetch([
        v1Branch(),
        v1Branch(),
        { ok: true, integrity: 'migration-integrity' },
        readSaved,
        readSaved,
        { ok: false },
        readSaved,
        readSaved,
        { ok: true, integrity: 'mutation-integrity' },
    ]);
    await applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [change]);
    const firstFrame = fetchImpl.calls[2].body.chat[1].TavernDB_ACU_IsolatedData[isolationKey].storageFrame;
    assert.equal(firstFrame.checkpoint.data[sheetKey].content[1][1], change.originalText);
    assert.deepEqual(firstFrame.logEntries, []);
    assert.deepEqual(fetchImpl.calls.map((call) => call.path), [
        '/api/chats/get',
        '/api/chats/get',
        '/api/chats/save',
        '/api/chats/get',
        '/api/chats/get',
        '/api/chats/save',
        '/api/chats/get',
        '/api/chats/get',
        '/api/chats/save',
    ]);
});

test('V1 mutation retry rejects an edit in the live chat', async t => {
    const liveContext = openV1Chat(t, true);
    const fetchImpl = fakeFetch([
        { ok: true, integrity: 'migration-integrity' },
        readSaved,
        readSaved,
        () => {
            liveContext.chat[0].mes = '用户编辑';
            return { ok: false };
        },
        readSaved,
        readSaved,
    ]);
    await assert.rejects(
        () => applyBranchUnit(fetchImpl, liveContext, 'fixture.png', chatId, [change, ordinaryChange]),
        /应用期间被修改|save cancelled/i,
    );
    assert.equal(fetchImpl.calls.filter((call) => call.path === '/api/chats/save').length, 2);
});

test('V1 mutation save reports an applied migration when the retry also fails', async () => {
    resetHostGlobals();
    initAppContext({ getSillyTavernContext: () => ({ groupId: null, characters: [] }) });
    const fetchImpl = fakeFetch([
        v1Branch(),
        v1Branch(),
        { ok: true, integrity: 'migration-integrity' },
        readSaved,
        readSaved,
        { ok: false },
        readSaved,
        readSaved,
        { ok: false },
    ]);
    await assert.rejects(
        () => applyBranchUnit(fetchImpl, context, 'fixture.png', chatId, [change]),
        /迁移已写入|migration was already applied/i,
    );
    assert.equal(fetchImpl.calls.filter((call) => call.path === '/api/chats/save').length, 3);
});

test('Late-V1 projects once per reconstruction and rechecks edited cells before migration', async t => {
    const branch = v1Branch();
    const options = { chatId, context };
    const original = await readLateShujukuV1Cells(branch, options);
    assert.deepEqual(original, [{ ...change.locator, originalText: change.originalText }]);
    const SQL = await initSqlJs();
    const close = t.mock.method(SQL.Database.prototype, 'close');
    const snapshot = branch[1].TavernDB_ACU_IsolatedData[isolationKey].independentData[sheetKey];
    snapshot.content[1][1] = 'edited';
    const before = structuredClone(branch);
    assert.deepEqual(await readLateShujukuV1Cells(branch, options), [{ ...change.locator, originalText: 'edited' }]);
    assert.equal(close.mock.callCount(), 1);
    await assert.rejects(prepareLateShujukuV1Migration(branch, [change], options), /changed after Freeze/);
    assert.equal(close.mock.callCount(), 2);
    assert.deepEqual(branch, before);
});
