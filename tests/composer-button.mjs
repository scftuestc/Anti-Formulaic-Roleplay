import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { withGlobals } from './helpers/globals.mjs';
import { readFileSync } from 'node:fs';
import {
    nativeComposerButtonBarId,
    nativeComposerButtonId,
    requestLatestMessageRewrite,
    syncComposerButton,
    updateComposerButtonSetting,
} from '../src/aiRewrite/composerButton.js';
import { installToastStub, makeHelper, makeLegacyScript } from './helpers/legacy-composer.mjs';
import { requestLegacyComposerButtonCleanup } from '../src/integrations/legacyMaintenance.js';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName, defaultSettings } from '../src/settings/defaults.js';
import { installAppContext, installFakeHost, installHostEvents, makeAssistantMessage, makeRewriteSettings } from './helpers/host.mjs';
import { installReply } from './helpers/finalization.mjs';
import { flushIncrementalChatSave } from '../src/chat/persistence.js';

beforeEach(installAppContext);

function makeElement(id = '') {
    return {
        id,
        children: [],
        parentElement: null,
        attributes: {},
        listeners: {},
        appendChild(child) { child.remove(); child.parentElement = this; this.children.push(child); return child; },
        insertBefore(child, reference) {
            child.remove();
            child.parentElement = this;
            const index = this.children.indexOf(reference);
            if (index < 0) this.children.push(child);
            else this.children.splice(index, 0, child);
            return child;
        },
        get firstChild() { return this.children[0] || null; },
        querySelectorAll(selector) {
            if (selector !== 'button') return [];
            return this.children.flatMap(child => [
                ...(child.type === 'button' ? [child] : []),
                ...child.querySelectorAll(selector),
            ]);
        },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); },
        click() {
            const event = { prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
            for (const listener of this.listeners.click || []) listener(event);
            return event;
        },
        remove() {
            if (!this.parentElement) return;
            const index = this.parentElement.children.indexOf(this);
            if (index >= 0) this.parentElement.children.splice(index, 1);
            this.parentElement = null;
        },
    };
}

function makeDocument() {
    const page = makeElement('html');
    const root = page.appendChild(makeElement('form_sheld'));
    const form = root.appendChild(makeElement('send_form'));
    form.appendChild(makeElement('nonQRFormItems'));
    const document = {
        documentElement: page,
        createElement: () => makeElement(),
        getElementById(id) {
            const find = (node) => {
                if (node.id === id) return node;
                for (const child of node.children) {
                    const match = find(child);
                    if (match) return match;
                }
                return null;
            };
            return find(page);
        },
        querySelectorAll(selector) {
            if (selector !== `#${nativeComposerButtonBarId}`) return [];
            const findBars = node => [
                ...(node.id === nativeComposerButtonBarId ? [node] : []),
                ...node.children.flatMap(findBars),
            ];
            return findBars(page);
        },
    };
    return { document, form, root };
}

test('Luker projects an idempotent native text button without inspecting TavernHelper', async () => {
    const fixture = makeDocument();
    await withGlobals({
        Luker: { getContext() {} },
        TavernHelper: { get updateScriptTreesWith() { throw new Error('Luker must not inspect TavernHelper'); } },
        document: fixture.document,
        MutationObserver: undefined,
    }, async () => {
        assert.equal(syncComposerButton(true), true);
        const first = fixture.document.getElementById(nativeComposerButtonId);
        assert.equal(first.type, 'button');
        assert.equal(first.textContent, 'AI 改写');
        assert.match(first.title, /最新一条助手消息/u);
        assert.equal(first.attributes['aria-label'], first.title);
        assert.match(first.className, /menu_button/u);
        assert.equal(fixture.form.children[0].id, nativeComposerButtonBarId);
        assert.equal(fixture.form.children[1].id, 'nonQRFormItems');
        syncComposerButton(true);
        const buttons = fixture.document.getElementById(nativeComposerButtonBarId).querySelectorAll('button');
        assert.equal(buttons.length, 1);
        assert.equal(fixture.document.getElementById(nativeComposerButtonId), first);
        syncComposerButton(false);
        assert.equal(fixture.document.getElementById(nativeComposerButtonBarId), null);
    });
});

test('native button rewrites the latest assistant once, ignoring later user messages and empty chats', async () => {
    const fixture = makeDocument();
    const settings = structuredClone(defaultSettings);
    settings.logLevel = 0;
    const requested = [];
    initAppContext({
        chat: [{ is_user: false, mes: 'first' }, { is_user: false, mes: 'second' }, { is_user: true, mes: 'latest' }],
        extension_settings: { [extensionName]: settings },
        saveSettingsDebounced() {},
    });
    await withGlobals({ Luker: { getContext() {} }, document: fixture.document, MutationObserver: undefined }, () => {
        syncComposerButton(true, index => requested.push(index));
        const click = fixture.document.getElementById(nativeComposerButtonId).click();
        assert.equal(click.prevented, true);
        assert.equal(click.stopped, true);
        assert.deepEqual(requested, [1]);
        initAppContext({ chat: [{ is_user: true, mes: 'only user' }] });
        fixture.document.getElementById(nativeComposerButtonId).click();
        assert.deepEqual(requested, [1]);
    });
});

test('manual rewrite skips system notices and sends nothing without an assistant reply', () => {
    const notices = [
        { is_user: false, is_system: true, mes: 'notice' },
        { role: 'system', mes: 'notice' },
    ];
    const requested = [];
    const request = index => requested.push(index);
    installFakeHost({ chat: [makeAssistantMessage('answer'), ...notices] });
    requestLatestMessageRewrite(request);
    assert.deepEqual(requested, [0]);
    installFakeHost({ chat: notices });
    assert.equal(requestLatestMessageRewrite(request), false);
    assert.deepEqual(requested, [0]);
});

test('composer toggle saves once and controls native visibility', async () => {
    const fixture = makeDocument();
    const settings = structuredClone(defaultSettings);
    let saves = 0;
    initAppContext({ extension_settings: { [extensionName]: settings }, saveSettingsDebounced() { saves++; } });
    await withGlobals({ Luker: { getContext() {} }, document: fixture.document, MutationObserver: undefined }, async () => {
        updateComposerButtonSetting(true);
        assert.equal(settings.showComposerAiRewriteButton, true);
        assert.equal(saves, 1);
        assert.ok(fixture.document.getElementById(nativeComposerButtonId));
        updateComposerButtonSetting(false);
        assert.equal(settings.showComposerAiRewriteButton, false);
        assert.equal(saves, 2);
        assert.equal(fixture.document.getElementById(nativeComposerButtonBarId), null);
    });
});

test('Luker button sync and legacy cleanup never read the local or parent helper', async t => {
    installToastStub(t);
    const fixture = makeDocument();
    let reads = 0;
    const readHelper = () => { reads++; return undefined; };
    await withGlobals({
        Luker: { getContext() {} },
        get TavernHelper() { return readHelper(); },
        parent: { get TavernHelper() { return readHelper(); } },
        document: fixture.document,
        MutationObserver: undefined,
    }, async () => {
        assert.equal(syncComposerButton(true), true);
        assert.ok(fixture.document.getElementById(nativeComposerButtonId));
        assert.equal((await requestLegacyComposerButtonCleanup(() => true)).status, 'unavailable');
        assert.equal(reads, 0);
    });
});

test('native button waits for a late form, survives DOM replacement and releases observers on disable or unload', async t => {
    const { document, form, root } = makeDocument();
    const observers = new Set();
    class Observer {
        targets = new Map();
        constructor(callback) { this.callback = callback; }
        observe(node, options) { this.targets.set(node, options); observers.add(this); }
        disconnect() { this.targets.clear(); observers.delete(this); }
        takeRecords() { return []; }
    }
    function notify(target, removedNodes, addedNodes = []) {
        for (const observer of [...observers]) {
            for (let node = target; node; node = node.parentElement) {
                const options = observer.targets.get(node);
                if (!options?.childList || (node !== target && !options.subtree)) continue;
                observer.callback([{ type: 'childList', target, removedNodes, addedNodes }]);
                break;
            }
        }
    }
    installFakeHost({ chat: [makeAssistantMessage('reply')] });
    const requests = [];
    installHostEvents(t);
    const request = index => requests.push(index);
    await withGlobals({
        Luker: undefined, document, MutationObserver: Observer,
        addEventListener: window.addEventListener.bind(window),
        removeEventListener: window.removeEventListener.bind(window),
    }, () => {
        form.remove();
        syncComposerButton(true, request);
        assert.equal(observers.size, 1);
        root.appendChild(form);
        notify(root, [], [form]);
        assert.ok(document.getElementById(nativeComposerButtonId));
        const unrelated = form.appendChild(makeElement('external-button'));
        const bar = form.firstChild;
        const quickReplies = form.insertBefore(makeElement('qr--bar'), bar);
        notify(form, [], [quickReplies]);
        assert.equal(form.firstChild, quickReplies);
        assert.equal(document.getElementById(nativeComposerButtonBarId), bar);
        bar.remove();
        notify(form, [bar], [unrelated]);
        assert.equal(form.firstChild.id, nativeComposerButtonBarId);
        assert.equal(unrelated.parentElement, form);

        form.remove();
        const replacement = root.appendChild(makeElement('send_form'));
        const input = replacement.appendChild(makeElement('nonQRFormItems'));
        notify(root, [form], [replacement]);
        assert.equal(replacement.firstChild.id, nativeComposerButtonBarId);
        assert.equal(replacement.children[1], input);
        assert.equal(replacement.querySelectorAll('button').length, 1);
        const button = document.getElementById(nativeComposerButtonId);
        button.click();
        assert.deepEqual(requests, [0]);

        const parent = button.parentElement;
        button.remove();
        notify(parent, [button]);
        assert.equal(replacement.querySelectorAll('button').length, 1);
        assert.equal(replacement.children.length, 2);
        button.click();
        assert.deepEqual(requests, [0], 'detached button must not dispatch');
        document.getElementById(nativeComposerButtonId).click();
        assert.deepEqual(requests, [0, 0]);
        syncComposerButton(false);
        assert.equal(observers.size, 0);
        assert.equal(document.getElementById(nativeComposerButtonId), null);
        syncComposerButton(true, request);
        assert.equal(observers.size, 1);
        const clone = replacement.appendChild(makeElement(nativeComposerButtonBarId));
        clone.appendChild(makeElement(nativeComposerButtonId)).type = 'button';
        notify(replacement, [], [clone]);
        assert.equal(replacement.querySelectorAll('button').length, 1);
        document.getElementById(nativeComposerButtonId).click();
        assert.deepEqual(requests, [0, 0, 0]);
        root.remove();
        const wrapper = document.documentElement.appendChild(makeElement('form_sheld'));
        const freshForm = wrapper.appendChild(makeElement('send_form'));
        notify(document.documentElement, [root], [wrapper]);
        assert.equal(freshForm.querySelectorAll('button').length, 1);
        document.getElementById(nativeComposerButtonId).click();
        assert.deepEqual(requests, [0, 0, 0, 0]);
        window.dispatchEvent(new Event('pagehide'));
        assert.equal(observers.size, 0);
    });
});

test('explicit legacy cleanup handles failures without removing the native control', async t => {
    installToastStub(t);
    const fixture = makeDocument();
    const canonical = makeLegacyScript();
    for (const helper of [
        { updateScriptTreesWith() {}, getScriptTrees() { throw new Error('legacy read unavailable'); } },
        { getScriptTrees() { return [canonical]; }, updateScriptTreesWith() { throw new Error('legacy cleanup unavailable'); } },
    ]) {
        await withGlobals({ Luker: undefined, TavernHelper: helper, document: fixture.document, MutationObserver: undefined }, async () => {
            syncComposerButton(true);
            assert.equal((await requestLegacyComposerButtonCleanup(() => true)).status, 'failed');
            assert.ok(fixture.document.getElementById(nativeComposerButtonId));
        });
    }
});

test('SillyTavern startup and toggles never discover scripts, including disabled and customized copies', async () => {
    const disabled = { ...makeLegacyScript(), enabled: false };
    const custom = { ...makeLegacyScript(), content: '// user' };
    const helper = makeHelper([disabled, custom]);
    const { settings } = installFakeHost();
    const { document } = makeDocument();
    let reads = 0;
    await withGlobals({
        document, Luker: undefined,
        get TavernHelper() { reads++; return helper; },
        parent: { get TavernHelper() { reads++; return helper; } },
    }, async () => {
        await syncComposerButton(false);
        assert.equal(await updateComposerButtonSetting(true), true);
        const first = document.getElementById(nativeComposerButtonId);
        assert.ok(first);
        await syncComposerButton(settings.showComposerAiRewriteButton);
        assert.equal(document.getElementById(nativeComposerButtonId), first);
        assert.equal(await updateComposerButtonSetting(false), true);
        assert.equal(document.getElementById(nativeComposerButtonId), null);
        assert.equal(reads, 0);
        assert.deepEqual(helper.getScriptTrees(), [disabled, custom]);
        assert.equal(helper.updates.length, 0);
    });
});

test('native DOM failure keeps the previous setting without saving the failed change', async t => {
    const messages = installToastStub(t);
    const fixture = makeDocument();
    const { settings } = installFakeHost();
    let saves = 0;
    initAppContext({ saveSettingsDebounced() { saves++; } });
    await withGlobals({ Luker: undefined, TavernHelper: undefined, document: fixture.document }, () => {
        fixture.form.insertBefore = () => { throw new Error('fixture DOM failure'); };
        assert.equal(updateComposerButtonSetting(true), false);
        assert.equal(settings.showComposerAiRewriteButton, false);
        assert.equal(saves, 0);
        assert.equal(fixture.document.getElementById(nativeComposerButtonBarId), null);
        assert.ok(messages.some(message => /无法更新/u.test(message)));
    });
});

test('cleaning an enabled SillyTavern installation never recreates scripts across refresh or toggles', async t => {
    installToastStub(t);
    const { settings } = installFakeHost();
    settings.showComposerAiRewriteButton = true;
    const helper = makeHelper([{ ...makeLegacyScript(), enabled: false }]);
    const requested = [];
    const request = index => requested.push(index);
    initAppContext({ chat: [makeAssistantMessage('reply')] });
    await withGlobals({ Luker: undefined, TavernHelper: helper, document: makeDocument().document }, async () => {
        syncComposerButton(settings.showComposerAiRewriteButton, request);
        const button = document.getElementById(nativeComposerButtonId);
        assert.ok(button);
        assert.deepEqual(await requestLegacyComposerButtonCleanup(() => true), { status: 'cleaned', removed: 1 });
        assert.equal(document.getElementById(nativeComposerButtonId), button);
        assert.equal(settings.showComposerAiRewriteButton, true);
        button.click();
        globalThis.document = makeDocument().document;
        syncComposerButton(settings.showComposerAiRewriteButton, request);
        document.getElementById(nativeComposerButtonId).click();
        assert.deepEqual(requested, [0, 0]);
        await updateComposerButtonSetting(false);
        await updateComposerButtonSetting(true);
        assert.deepEqual(helper.getScriptTrees(), []);
        assert.equal(helper.updates.length, 1);
    });
});

test('SillyTavern can mount before helper readiness and the same button uses the live generation route once', async t => {
    const settings = makeRewriteSettings([{
        enabled: true, mode: 'text', rewriteMode: 'ai', targets: ['极其'],
        replacements: ['认真'], aiPromptTemplate: 'Rewrite the marked sentence.',
    }]);
    const reply = makeAssistantMessage('极其认真。');
    const user = { is_user: true, mes: '极其认真。' };
    const saves = [];
    const saveChat = async () => { saves.push(reply.mes); };
    installFakeHost({ settings, chat: [reply, user], saveChat });
    const errors = [];
    const { document } = makeDocument();
    await withGlobals({
        document, Luker: undefined, TavernHelper: undefined,
        toastr: { error(message) { errors.push(message); } },
    }, async () => {
        syncComposerButton(true);
        const button = document.getElementById(nativeComposerButtonId);
        button.click();
        assert.equal(errors.length, 1);
        assert.match(errors[0], /酒馆助手/u);
        const counter = installReply(t);
        let scriptReads = 0;
        Object.defineProperty(globalThis.TavernHelper, 'updateScriptTreesWith', { get() { scriptReads++; } });
        syncComposerButton(true);
        assert.equal(document.getElementById(nativeComposerButtonId), button);
        button.click();
        await settle();
        await flushIncrementalChatSave();
        assert.deepEqual(saves, ['认真']);
        assert.equal(reply.mes, '认真');
        assert.equal(counter.calls, 1);
        assert.equal(scriptReads, 0);
        assert.equal(errors.length, 1);
        assert.equal(user.mes, '极其认真。');
        syncComposerButton(false);
    });
});

test('composer styles reset native chrome and retain keyboard focus', () => {
    const css = readFileSync(new URL('../styles/ai.css', import.meta.url), 'utf8');
    const rule = css.match(/#blai-composer-ai-rewrite\s*\{(?<body>[^}]*)\}/u)?.groups.body || '';
    assert.match(rule, /appearance:\s*none/u);
    assert.match(rule, /color:\s*var\(--SmartThemeBodyColor\)/u);
    assert.match(css, /#blai-composer-ai-rewrite:focus-visible/u);
    assert.match(css, /#blai-composer-button-bar/u);
});
