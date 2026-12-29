import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installFakeHost } from './helpers/host.mjs';
import {
    clearMessageDisplayText,
    commitCurrentMessageText,
    getMessageSwipeIndex,
    setCurrentSwipeText,
    syncCurrentSwipeExtra,
} from '../src/chat/messageBranch.js';

test('Shujuku zero-layer physical history stays immutable, including the archived prefix after exit', t => {
    const carrier = { is_user: false, mes: 'seed', _acu_zero_layer_v1: { schemaVersion: 1, enabled: true, activationMessageCount: 2 } };
    const reply = { is_user: false, mes: 'old', swipes: ['old'], swipe_id: 0 };
    const chat = [carrier, reply];
    installFakeHost({ t, chat });
    for (const enabled of [true, false]) {
        carrier._acu_zero_layer_v1.enabled = enabled;
        assert.equal(commitCurrentMessageText(carrier, 'edit').ok, false);
        assert.equal(setCurrentSwipeText(reply, 'edit'), false);
    }
    carrier._acu_zero_layer_v1.exitManifest = { phase: 'committed' };
    chat.push({ is_user: false, mes: 'later' });
    assert.equal(commitCurrentMessageText(reply, 'edit').ok, false);
    assert.equal(commitCurrentMessageText(chat[2], 'new').ok, true);
    assert.equal(carrier.mes, 'seed');
    assert.deepEqual(reply.swipes, ['old']);
});

test('message branch helpers reject non-record message values', () => {
    assert.equal(getMessageSwipeIndex([]), -1);
    assert.equal(getMessageSwipeIndex(null), -1);
    assert.equal(setCurrentSwipeText([], 'text'), false);
    assert.equal(syncCurrentSwipeExtra([]), false);
    assert.equal(clearMessageDisplayText([]), false);
    assert.deepEqual(commitCurrentMessageText([], 'text'), {
        ok: false,
        changed: false,
        reason: 'message-text-missing',
        branchKey: 'main',
    });
});

test('message branch helpers keep string and object swipe behavior', () => {
    const message = {
        mes: 'old',
        swipes: ['old'],
        swipe_id: 0,
        swipe_info: [{ extra: {} }],
        extra: { display_text: 'old' },
    };
    assert.equal(getMessageSwipeIndex(message), 0);
    assert.equal(setCurrentSwipeText(message, 'new'), true);
    assert.equal(message.mes, 'old');
    assert.equal(message.swipes[0], 'new');
    assert.equal(syncCurrentSwipeExtra(message), true);
    assert.deepEqual(message.swipe_info[0].extra, { display_text: 'old' });
    assert.equal(clearMessageDisplayText(message), true);
    assert.equal(Object.hasOwn(message.extra, 'display_text'), false);

    const objectSwipe = { mes: 'old', swipes: [{ mes: 'old' }], swipe_id: 0 };
    assert.equal(getMessageSwipeIndex(objectSwipe), 0);
    assert.equal(setCurrentSwipeText(objectSwipe, 'new'), true);
    assert.equal(objectSwipe.swipes[0].mes, 'new');
});

test('only repairing a stale swipe preserves the current display and synchronizes its mirror', () => {
    const message = {
        mes: 'current', extra: { display_text: 'translated' },
        swipe_id: 0, swipes: [{ mes: 'old', extra: { display_text: 'old', keep: 1 } }],
        swipe_info: [{ extra: { display_text: 'old', keep: 2 } }],
    };
    const before = structuredClone(message);
    assert.equal(commitCurrentMessageText(message, 'new', 'swipe:1').ok, false);
    assert.deepEqual(message, before);
    assert.equal(commitCurrentMessageText(message, 'current', 'swipe:0').changed, true);
    assert.deepEqual(message.extra, { display_text: 'translated' });
    assert.deepEqual(message.swipes[0], { mes: 'current', extra: { keep: 1 } });
    assert.deepEqual(message.swipe_info[0].extra, { display_text: 'translated', keep: 2 });
});

test('swipe extra sync mirrors only display_text and preserves branch fields', () => {
    const message = {
        mes: 'body',
        swipes: ['body'],
        swipe_id: 0,
        swipe_info: [{
            extra: {
                display_text: '旧显示',
                qianqianjie: { anchors: [{ id: 'anchor-1', protected: true }] },
                recallReceipt: 'kept',
            },
        }],
        extra: { display_text: '新显示', unrelated: true },
    };
    assert.equal(syncCurrentSwipeExtra(message), true);
    assert.deepEqual(message.swipe_info[0].extra, {
        display_text: '新显示',
        qianqianjie: { anchors: [{ id: 'anchor-1', protected: true }] },
        recallReceipt: 'kept',
    });
    assert.equal(Object.hasOwn(message.swipe_info[0].extra, 'unrelated'), false);

    assert.equal(clearMessageDisplayText(message), true);
    assert.equal(syncCurrentSwipeExtra(message), true);
    assert.deepEqual(message.swipe_info[0].extra, {
        qianqianjie: { anchors: [{ id: 'anchor-1', protected: true }] },
        recallReceipt: 'kept',
    });
});

test('swipe extra sync does not create or replace a non-record branch extra', () => {
    const missing = {
        mes: 'body',
        swipes: ['body'],
        swipe_id: 0,
        swipe_info: [{}],
        extra: { display_text: '显示' },
    };
    assert.equal(syncCurrentSwipeExtra(missing), false);
    assert.equal(Object.hasOwn(missing.swipe_info[0], 'extra'), false);

    const scalar = {
        mes: 'body',
        swipes: ['body'],
        swipe_id: 0,
        swipe_info: [{ extra: 'keep' }],
        extra: { display_text: '显示' },
    };
    assert.equal(syncCurrentSwipeExtra(scalar), false);
    assert.equal(scalar.swipe_info[0].extra, 'keep');

    const withoutMessageExtra = {
        mes: 'body',
        swipes: ['body'],
        swipe_id: 0,
        swipe_info: [{ extra: { display_text: '旧显示', keep: 1 } }],
        extra: null,
    };
    assert.equal(syncCurrentSwipeExtra(withoutMessageExtra), true);
    assert.deepEqual(withoutMessageExtra.swipe_info[0].extra, { keep: 1 });
});
