import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindRuleEvents } from '../src/rules/events.js';
import { isModalOpen } from '../src/ui/modal.js';
import { getElement, installFixture } from './helpers/ui-flows.mjs';

function installBatchFixture(t) {
    const fixture = installFixture(t);
    const settings = fixture.settings;
    settings.rules = ['A', 'B', 'C'].map(name => ({ name, subRules: [] }));
    settings.presets = { Other: { rules: [], aiRewrite: { promptTemplate: 'Other instructions', temperature: 0.6 } } };
    const boxes = settings.rules.map((_, index) => ({ dataset: { index: String(index) }, checked: false }));
    document.querySelectorAll = selector => selector === '#blai-home-rule-grid .batch-item-checkbox' ? boxes : [];
    bindRuleEvents();
    const select = (...indexes) => {
        boxes.forEach((box, index) => { box.checked = !indexes.includes(index); });
        fixture.click('#blai-btn-select-invert');
    };
    return { ...fixture, settings, boxes, select };
}

test('clicking a mapping in batch mode selects its group without opening an editor', t => {
    const { click, change, boxes, saves } = installBatchFixture(t);
    $('#blai-purifier-popup')[0].classes.add('blai-is-batch-mode');
    const row = $('.blai-home-rule-item')[0];
    row.closest = selector => selector === '.blai-home-card' && {
        querySelector: child => child === '.batch-item-checkbox' && boxes[1],
    };
    boxes[1].click = () => {
        boxes[1].checked = !boxes[1].checked;
        change('.batch-item-checkbox');
    };
    click('.blai-home-rule-item');
    assert.equal($('#blai-batch-count').text(), '已选 1 组');
    assert.equal(isModalOpen('#blai-rule-edit-modal'), false);
    assert.equal(isModalOpen('#blai-subrule-edit-modal'), false);
    click('#blai-batch-toggle');
    assert.equal($('#blai-batch-count').text(), '已选 0 组');
    assert.equal(boxes[1].checked, false);
    assert.equal(saves.length, 0);
});

test('batch count and actions follow manual selection, inversion and reversal', t => {
    const { click, boxes, change } = installBatchFixture(t);
    click('#blai-btn-select-all');
    assert.equal($('#blai-batch-count').text(), '已选 3 组');
    boxes[0].checked = false;
    change('.batch-item-checkbox');
    assert.equal($('#blai-batch-count').text(), '已选 2 组');
    click('#blai-rule-sort-toggle');
    assert.equal($('#blai-batch-count').text(), '已选 2 组');
    assert.equal($('#blai-btn-batch-delete').prop('disabled'), false);
    click('#blai-btn-select-all');
    click('#blai-btn-select-invert');
    assert.equal($('#blai-batch-count').text(), '已选 0 组');
    assert.equal($('#blai-btn-batch-delete').prop('disabled'), true);
    assert.equal($('#blai-btn-batch-transfer').prop('disabled'), true);
});

test('reversing groups keeps the selection for batch copy and move without replacing target settings', t => {
    const { select, click, settings, boxes, saves } = installBatchFixture(t);
    select(0, 1);
    click('#blai-rule-sort-toggle');
    assert.deepEqual(boxes.map(box => box.checked), [false, true, true]);
    for (const action of ['copy', 'move']) {
        click('#blai-btn-batch-transfer');
        assert.equal(isModalOpen('#blai-rule-transfer-modal'), true);
        $('#blai-transfer-target').val('Other');
        click('#blai-transfer-' + action);
        assert.equal(isModalOpen('#blai-rule-transfer-modal'), false);
        assert.equal(settings.presets.Other.aiRewrite.promptTemplate, 'Other instructions');
        assert.equal('temperature' in settings.presets.Other.aiRewrite, false);
    }
    assert.deepEqual(settings.rules.map(rule => rule.name), ['C']);
    assert.deepEqual(settings.presets.Other.rules.map(rule => rule.name), ['B', 'A', 'B', 'A']);
    assert.equal(saves.length, 3);
});

test('batch deletion confirms both single and multiple groups and ignores cancellation', async t => {
    const { select, click, settings, saves } = installBatchFixture(t);
    select(0, 2);
    const cancel = click('#blai-btn-batch-delete');
    getElement('blai-risk-confirm-cancel').click();
    await cancel;
    assert.equal(saves.length, 0);
    const multiple = click('#blai-btn-batch-delete');
    getElement('blai-risk-confirm-ok').click();
    await multiple;
    assert.deepEqual(settings.rules.map(rule => rule.name), ['B']);
    select(0);
    const single = click('#blai-btn-batch-delete');
    getElement('blai-risk-confirm-ok').click();
    await single;
    assert.deepEqual(settings.rules, []);
    assert.equal(saves.length, 2);
});

test('toggling selected groups waits for risk confirmation and ignores unselected groups', async t => {
    const { select, change, settings, saves } = installBatchFixture(t);
    $('#blai-purifier-popup')[0].classes.add('blai-is-batch-mode');
    settings.rules.forEach(rule => { rule.enabled = false; });
    Object.assign(settings.rules[2], { activationWarningEnabled: true, activationWarning: 'risk' });
    select(0, 2);
    const toggle = $('.blai-rule-toggle').data('index', 0);
    toggle.prop('checked', true);
    const cancelled = change('.blai-rule-toggle');
    getElement('blai-risk-confirm-cancel').click();
    await cancelled;
    assert.equal(toggle.prop('checked'), false);
    assert.equal(saves.length, 0);
    toggle.prop('checked', true);
    const accepted = change('.blai-rule-toggle');
    getElement('blai-risk-confirm-ok').click();
    await accepted;
    assert.deepEqual(saves[0].rules.map(rule => rule.enabled), [true, false, true]);
});
