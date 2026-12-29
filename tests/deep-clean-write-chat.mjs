import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initAppContext } from '../src/host/appContext.js';
import { applyBranchUnit } from '../src/deepClean/apply/chat.js';
import { persistDeepCleanProposedBatch } from '../src/deepClean/apply/index.js';
import { readDeepCleanContentItems } from '../src/deepClean/contentItems.js';
import { chatBranch, chatChange, fakeFetch, installChatHost, installLiveChat, writeContext as context } from './helpers/deep-clean.mjs';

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

test('Deep Clean reads and saves null main branches and object Swipes together without manufacturing slots', async t => {
    installChatHost(t, { characters: [] });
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

for (const [name, breakSync] of [
    ['read-only metadata', host => Object.freeze(host.chatMetadata)],
    ['ignored version assignment', host => Object.defineProperty(host.chatMetadata, 'integrity', {
        get: () => 'fixture-integrity', set() {}, enumerable: true,
    })],
    ['read-only Swipe', host => Object.freeze(host.chat[0].swipes)],
    ['missing character context', host => { delete host.characters; }],
]) {
    test(`a confirmed save followed by ${name} reports a partial write without another request`, async t => {
        const host = installLiveChat(t);
        const fetchImpl = fakeFetch([() => {
            breakSync(host);
            return { ok: true, integrity: 'saved' };
        }]);
        const { unitResults: [unit] } = await persistDeepCleanProposedBatch({
            contentItems: [chatChange],
            programProposedResults: [{ itemIndex: 0, programCandidate: chatChange.reviewedText }],
        }, [0], { context: host, fetchImpl });
        assert.equal(unit.status, 'failed');
        assert.equal(unit.partialWrite, true);
        assert.equal(unit.failureReason, 'verification_failed');
        assert.equal(fetchImpl.calls.length, 1);
        assert.equal(fetchImpl.calls[0].body.chat[1].mes, 'new text');
    });
}

test('SillyTavern can confirm a live save without returning a new integrity', async t => {
    const host = installLiveChat(t, false);
    Object.freeze(host.chatMetadata);
    const fetchImpl = fakeFetch([{ ok: true }]);
    await applyBranchUnit(fetchImpl, host, 'fixture.png', 'fixture-chat', [chatChange]);
    assert.equal(host.chatMetadata.integrity, 'fixture-integrity');
    assert.equal(host.chat[0].mes, 'new text');
    assert.equal(fetchImpl.calls.length, 1);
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
    const next = structuredClone(host);
    next.chatMetadata.integrity = 'another';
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

test('chat write rejects a branch changed after the initial read', async t => {
    installChatHost(t);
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

test('chat write saves after an unchanged re-read', async t => {
    installChatHost(t);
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

test('a full chat save rejects non-target changes even with the same integrity', async t => {
    installChatHost(t);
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

test('live chat write rejects a message edited during apply', async t => {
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
    installChatHost(t, liveContext);
    const fetchImpl = fakeFetch([]);
    await assert.rejects(
        () => applyBranchUnit(fetchImpl, liveContext, 'fixture.png', 'fixture-chat', [chatChange]),
        /应用期间被修改|save cancelled/i,
    );
    assert.equal(fetchImpl.calls.length, 0);
});

test('Luker chat writes explain how to restore a missing integrity value', async t => {
    const chatContext = installLiveChat(t);
    delete chatContext.chatMetadata.integrity;
    const fetchImpl = fakeFetch([{ ok: true, integrity: 'new-integrity' }]);
    await assert.rejects(
        () => applyBranchUnit(fetchImpl, chatContext, 'fixture.png', 'fixture-chat', [chatChange]),
        /版本标识.*保存一次.*重新扫描/u,
    );
    assert.equal(fetchImpl.calls.length, 0);
});
