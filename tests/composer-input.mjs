// Owns send form protection, IME composition and selection preservation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowedChatInputElement } from '../src/dom/protection.js';
import { markProcessorsDirty } from '../src/rules/state.js';
import { makeElement, observeChatDom } from './helpers/chat-dom.mjs';

function observeComposer(t) {
    const { settings } = observeChatDom(t);
    settings.skipUserMessages = false;
    settings.scopeTags = [{ startTag: '<keep>' }];
    settings.rules = [{ subRules: [
        { targets: ['甲'], replacements: ['甲乙'] },
        { targets: ['缩短'], replacements: ['短'] },
    ] }];
    markProcessorsDirty();
    t.after(() => markProcessorsDirty());
    const form = document.body.appendChild(Object.assign(makeElement(), { id: 'send_form' }));
    const field = form.appendChild(Object.assign(makeElement(), {
        id: 'send_textarea', tagName: 'TEXTAREA',
        isConnected: true, value: '', selectionStart: 0, selectionEnd: 0, selectionDirection: 'none',
        setSelectionRange(start, end, direction) {
            this.selectionStart = start;
            this.selectionEnd = end;
            this.selectionDirection = direction;
        },
    }));
    const emit = (type, fields) => document.emit(type, field, fields);
    return { field, emit, settings };
}

test('composer waits for IME commit and handles a trailing input only once', t => {
    const { field, emit } = observeComposer(t);
    emit('compositionstart');
    Object.assign(field, { value: '甲', selectionStart: 1, selectionEnd: 1 });
    emit('input', { isComposing: true });
    assert.equal(field.value, '甲');
    emit('input');
    assert.equal(field.value, '甲');
    emit('compositionend');
    emit('input', { isComposing: false });
    t.mock.timers.tick(1);
    assert.equal(field.value, '甲乙');
    assert.equal(field.selectionStart, 2);
    assert.equal(field.selectionEnd, 2);
});

test('composer handles IME commit without a final input and ignores stale or protected drafts', t => {
    const { field, emit, settings } = observeComposer(t);
    function commit() {
        field.value = '';
        emit('compositionstart');
        Object.assign(field, { value: '缩短甲', selectionStart: 2, selectionEnd: 2 });
        emit('compositionend');
    }
    commit();
    t.mock.timers.tick(1);
    assert.equal(field.value, '短甲乙');
    assert.equal(field.selectionStart, 1);
    commit();
    field.value = '甲新稿';
    t.mock.timers.tick(1);
    assert.equal(field.value, '甲新稿');
    commit();
    emit('compositionstart');
    t.mock.timers.tick(1);
    assert.equal(field.value, '缩短甲');
    emit('blur');
    emit('input');
    assert.equal(field.value, '短甲乙');
    commit();
    field.isConnected = false;
    t.mock.timers.tick(1);
    assert.equal(field.value, '缩短甲');
    field.isConnected = true;
    commit();
    settings.skipUserMessages = true;
    t.mock.timers.tick(1);
    assert.equal(field.value, '缩短甲');
});

test('composer tracks both selection edges across protected text and respects isComposing alone', t => {
    const { field, emit } = observeComposer(t);
    const protectedText = '<keep>甲</keep>';
    const end = 1 + protectedText.length + 2;
    Object.assign(field, {
        value: '甲' + protectedText + '缩短甲',
        selectionStart: 1, selectionEnd: end, selectionDirection: 'backward',
    });
    emit('input', { isComposing: true });
    assert.equal(field.value, '甲' + protectedText + '缩短甲');
    emit('input');
    assert.equal(field.value, '甲乙' + protectedText + '短甲乙');
    assert.equal(field.selectionStart, 2);
    assert.equal(field.selectionEnd, end);
    assert.equal(field.selectionDirection, 'backward');
});

test('only the current send form accepts input, even with duplicate editor IDs and rebuilt controls', t => {
    const { field, settings } = observeComposer(t);
    const plugin = document.body.appendChild(Object.assign(makeElement(), { id: 'regex_editor_template' }));
    const duplicate = plugin.appendChild(Object.assign(makeElement(), {
        id: 'send_textarea', tagName: 'TEXTAREA', value: '甲',
    }));
    assert.equal(isAllowedChatInputElement(field), true);
    for (const node of [duplicate, makeElement('mes', { is_user: 'true' }), makeElement('mes_text')]) {
        assert.equal(isAllowedChatInputElement(node), false);
    }
    document.emit('input', duplicate);
    assert.equal(duplicate.value, '甲');
    settings.skipUserMessages = true;
    field.value = '甲';
    document.emit('input', field);
    assert.equal(field.value, '甲');
    settings.skipUserMessages = false;
    const form = field.parentElement;
    field.remove();
    const replacement = form.appendChild(Object.assign(makeElement(), {
        id: 'send_textarea', tagName: 'TEXTAREA', value: '甲', setSelectionRange() {},
    }));
    assert.equal(isAllowedChatInputElement(field), false);
    document.emit('input', replacement);
    assert.equal(replacement.value, '甲乙');
});
