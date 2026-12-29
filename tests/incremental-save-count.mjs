import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performGlobalChatMaintenance, performIncrementalCleanse } from '../src/chat/cleanse.js';
import { markProcessorsDirty } from '../src/rules/state.js';
import { applyProgramFallbackRewrites } from '../src/aiRewrite/apply.js';
import { flushIncrementalChatSave, resetIncrementalChatSaveState } from '../src/chat/persistence.js';
import { installDocumentStub, installFakeHost, makeAssistantMessage, makeSettings } from './helpers/host.mjs';

function oldMeta(text) {
    return {
        main: { originalMes: text, aiMes: null, programMes: text, reverted: false },
    };
}

function setupRetention(t, text, rules = []) {
    markProcessorsDirty();
    resetIncrementalChatSaveState();
    t.after(resetIncrementalChatSaveState);
    t.after(installDocumentStub());
    const chat = Array.from({ length: 4 }, (_, i) => makeAssistantMessage(`旧消息 ${i}`));
    chat[0].__blai_diff_branch_meta = oldMeta(chat[0].mes);
    const message = makeAssistantMessage(text);
    const index = chat.push(message) - 1;
    const settings = makeSettings({ diffTrackedMessageLimit: 3, rules });
    const snapshots = [];
    installFakeHost({
        t, chat, settings,
        saveChat: async () => { snapshots.push(structuredClone(chat)); },
    });
    async function assertSingleSave(expected) {
        await flushIncrementalChatSave();
        assert.equal(snapshots.length, 1);
        const [saved] = snapshots;
        assert.equal(saved[index].mes, expected);
        assert.equal(Object.hasOwn(saved[0].__blai_diff_branch_meta || {}, 'main'), false);
        return saved[index];
    }
    return { message, index, settings, assertSingleSave };
}

test('chat maintenance saves migrated and pruned metadata together and skips a second unchanged pass', async t => {
    const { message, assertSingleSave } = setupRetention(t, 'current');
    document.querySelectorAll = () => [];
    message.__blai_diff_branch_meta = {
        main: { originalMes: 'original', programMes: 'current', hasAiTrace: false, finalSource: 'program' },
    };
    performGlobalChatMaintenance();
    performGlobalChatMaintenance();
    const saved = await assertSingleSave('current');
    assert.deepEqual(saved.__blai_diff_branch_meta.main, {
        originalMes: 'original', aiMes: null, programMes: 'current', reverted: false,
    });
});

for (const kind of ['main', 'string', 'object']) {
    test('one Program save includes retention and invalidates only current display caches on ' + kind, async t => {
        const { message, index, assertSingleSave } = setupRetention(t, 'old', [{
            name: 'Fixture', enabled: true,
            subRules: [{ enabled: true, mode: 'text', rewriteMode: 'program', targets: ['old'], replacements: ['new'] }],
        }]);
        message.extra = { display_text: 'cached', keep: 1 };
        if (kind !== 'main') {
            message.swipe_id = 1;
            message.swipes = ['other', kind === 'string' ? 'old' : { mes: 'old', extra: { display_text: 'cached', keep: 2 } }];
            message.swipe_info = [{ extra: { display_text: 'other' } }, { extra: { display_text: 'cached', keep: 3 } }];
        }
        const result = performIncrementalCleanse(index);
        assert.equal(result.displayedContentChanged, true);
        const saved = await assertSingleSave('new');
        assert.deepEqual(saved.extra, { keep: 1 });
        if (kind !== 'main') {
            assert.deepEqual(saved.swipes, ['other', kind === 'string' ? 'new' : { mes: 'new', extra: { keep: 2 } }]);
            assert.deepEqual(saved.swipe_info, [{ extra: { display_text: 'other' } }, { extra: { keep: 3 } }]);
        }
    });
}

test('metadata-only Program changes preserve existing display overrides', async t => {
    const { message, index, assertSingleSave } = setupRetention(t, 'unchanged');
    message.extra.display_text = 'translated';
    message.swipe_id = 0;
    message.swipes = ['unchanged'];
    message.swipe_info = [{ extra: { display_text: 'translated' } }];
    assert.equal(performIncrementalCleanse(index).displayedContentChanged, false);
    const saved = await assertSingleSave('unchanged');
    assert.equal(saved.extra.display_text, 'translated');
    assert.equal(saved.swipe_info[0].extra.display_text, 'translated');
});

test('one AI apply queues one save including retention changes', async t => {
    const { message, index, settings, assertSingleSave } = setupRetention(t, '当前正文');
    message.extra = { display_text: 'cached', keep: 1 };
    message.__blai_diff_branch_meta = oldMeta(message.mes);
    const result = applyProgramFallbackRewrites({
        automatic: false,
        index,
        messageRef: message,
        branchKey: 'main',
        claimedMessageText: message.mes,
        claimedMeta: message.__blai_diff_branch_meta.main,
        originalText: '旧原文',
        items: [],
        aiSettings: {},
        programProcessors: [],
        settings,
    });
    assert.equal(result.committed, true);
    const saved = await assertSingleSave('旧原文');
    assert.deepEqual(saved.extra, { keep: 1 });
});
