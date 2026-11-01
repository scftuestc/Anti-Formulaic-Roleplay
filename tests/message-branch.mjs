import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    clearMessageDisplayText,
    commitCurrentMessageText,
    getMessageSwipeIndex,
    setCurrentSwipeText,
    syncCurrentSwipeExtra,
} from '../src/chat/messageBranch.js';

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
