import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
    bindComposerButtonAiRewriteEvent,
    cleanupLegacyComposerButtonScript,
    composerButtonScriptId,
    nativeComposerButtonBarId,
    nativeComposerButtonId,
    requestLatestMessageRewrite,
    syncComposerButton,
    syncNativeComposerButton,
    updateComposerButtonSetting,
} from '../src/aiRewrite/composerButton.js';
import { getAiConfigIssue } from '../src/aiRewrite/task.js';
import { initAppContext } from '../src/host/appContext.js';
import { extensionName, defaultSettings } from '../src/settings/defaults.js';
import { installFakeHost, installHostEvents, makeAssistantMessage } from './helpers/host.mjs';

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
    const root = makeElement('form_sheld');
    const form = root.appendChild(makeElement('send_form'));
    form.appendChild(makeElement('nonQRFormItems'));
    const document = {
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
            return find(root);
        },
        querySelectorAll(selector) {
            if (selector !== `#${nativeComposerButtonBarId}`) return [];
            const bar = this.getElementById(nativeComposerButtonBarId);
            return bar ? [bar] : [];
        },
    };
    return { document, form, root };
}

function withGlobals(values, run) {
    const previous = new Map();
    for (const [key, value] of Object.entries(values)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
    }
    return Promise.resolve().then(run).finally(() => {
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) delete globalThis[key];
            else Object.defineProperty(globalThis, key, descriptor);
        }
    });
}

function makeHelper(trees) {
    const updates = [];
    return {
        updates,
        getScriptTrees() { return trees; },
        updateScriptTreesWith(updater, options) {
            const next = updater(trees);
            updates.push({ next, options });
            trees = next;
            return next;
        },
    };
}

// Historical script as stored by TavernHelper, independent of the current generator.
function makeLegacyScript() {
    return {
        id: 'veridis-rewrite-composer-button',
        name: '[AI八股智能替换] 手动 AI 改写按钮',
        enabled: true,
        type: 'script',
        content: "eventOn(getButtonEvent('AI 改写'), () => {\n    eventEmit('veridis-rewrite:manual-ai-rewrite-latest');\n});",
        info: '由 AI八股智能替换管理；请通过插件工具页设置启用或停用。',
        button: { enabled: true, buttons: [{ name: 'AI 改写', visible: true }] },
        export_with: { button: true, data: true },
        data: {},
    };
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
        syncNativeComposerButton();
        const buttons = fixture.document.getElementById(nativeComposerButtonBarId).children[0].children;
        assert.equal(buttons.length, 1);
        assert.equal(fixture.document.getElementById(nativeComposerButtonId), first);
        syncComposerButton(false, null);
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
    const listeners = new Map();
    initAppContext({ eventSource: { emit(name) { listeners.get(name)?.(); } } });
    await withGlobals({ Luker: { getContext() {} }, document: fixture.document, MutationObserver: undefined }, async () => {
        requestLatestMessageRewrite(index => { requested.push(index); });
        assert.deepEqual(requested, [1]);
        bindComposerButtonAiRewriteEvent({ on(name, handler) { listeners.set(name, handler); } }, index => { requested.push(index); });
        syncComposerButton(true, null);
        const click = fixture.document.getElementById(nativeComposerButtonId).click();
        assert.equal(click.prevented, true);
        assert.equal(click.stopped, true);
        assert.equal(requested.length, 2);
        initAppContext({ chat: [{ is_user: true, mes: 'only user' }] });
        fixture.document.getElementById(nativeComposerButtonId).click();
        assert.equal(listeners.get('veridis-rewrite:manual-ai-rewrite-latest')(), false);
        assert.equal(requested.length, 2);
    });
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

test('Luker button sync and legacy cleanup never read the local or parent helper', async () => {
    const fixture = makeDocument();
    let reads = 0;
    const readHelper = () => { reads++; return undefined; };
    await withGlobals({
        Luker: { getContext() {} },
        TavernHelper: undefined,
        parent: { get TavernHelper() { return readHelper(); } },
        document: fixture.document,
        MutationObserver: undefined,
    }, async () => {
        Object.defineProperty(globalThis, 'TavernHelper', { configurable: true, get: readHelper });
        assert.equal(syncComposerButton(true), true);
        assert.ok(fixture.document.getElementById(nativeComposerButtonId));
        assert.equal(await cleanupLegacyComposerButtonScript(), null);
        assert.equal(reads, 0);
    });
});

test('Luker restores one working button after local changes and complete send_form replacement', async t => {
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
    bindComposerButtonAiRewriteEvent(installHostEvents(t), index => requests.push(index));
    await withGlobals({
        Luker: { getContext() {} }, document, MutationObserver: Observer,
        addEventListener: window.addEventListener.bind(window),
    }, () => {
        syncComposerButton(true);
        const unrelated = form.appendChild(makeElement('external-button'));
        const bar = form.firstChild;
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
        window.dispatchEvent(new Event('pagehide'));
        assert.equal(observers.size, 0);
    });
});

test('explicit legacy cleanup removes only canonical managed scripts, including nested duplicates', async () => {
    const fixture = makeDocument();
    const canonical = makeLegacyScript();
    const customized = { ...canonical, info: 'user-owned modification' };
    const unrelated = { id: 'unrelated', type: 'script' };
    const trees = [canonical, customized, { type: 'folder', scripts: [structuredClone(canonical), unrelated] }];
    const helper = makeHelper(trees);
    await withGlobals({ Luker: { getContext() {} }, TavernHelper: helper, document: fixture.document, MutationObserver: undefined }, async () => {
        syncComposerButton(true, null);
        assert.equal(await cleanupLegacyComposerButtonScript(helper), 2);
    });
    assert.equal(helper.updates[0].options.type, 'global');
    assert.deepEqual(helper.getScriptTrees(), [customized, { type: 'folder', scripts: [unrelated] }]);
    assert.ok(fixture.document.getElementById(nativeComposerButtonId));
    await withGlobals({ Luker: { getContext() {} }, TavernHelper: helper, document: fixture.document, MutationObserver: undefined }, async () => {
        assert.equal(await cleanupLegacyComposerButtonScript(helper), 0);
    });
    assert.equal(helper.updates.length, 1);
    assert.equal(await cleanupLegacyComposerButtonScript({}), null);
});

for (const operation of ['cleanup', 'disable']) {
    test(`SillyTavern ${operation} preserves same-ID scripts with replaced fields or noncanonical data`, async () => {
        const canonical = makeLegacyScript();
        const replacedField = { ...canonical, custom: true };
        delete replacedField.data;
        const modified = [null, [], '', false, { custom: true }, new Map([['user', 1]])]
            .map(data => ({ ...canonical, data }));
        const customButton = makeLegacyScript();
        customButton.button.buttons[0].visible = false;
        modified.push(customButton);
        const folder = { type: 'folder', name: 'user', scripts: [canonical, ...modified] };
        const expected = structuredClone([replacedField, { ...folder, scripts: modified }]);
        const helper = makeHelper([canonical, replacedField, folder]);
        await withGlobals({ Luker: undefined, TavernHelper: helper }, async () => {
            if (operation === 'cleanup') assert.equal(await cleanupLegacyComposerButtonScript(), 2);
            else await syncComposerButton(false);
            assert.deepEqual(helper.getScriptTrees(), expected);
            assert.equal(await cleanupLegacyComposerButtonScript(), 0);
            assert.equal(helper.updates.length, 1);
        });
    });
}

test('explicit legacy cleanup rejects failures without removing the native control', async () => {
    const fixture = makeDocument();
    const canonical = makeLegacyScript();
    for (const helper of [
        { updateScriptTreesWith() {}, getScriptTrees() { throw new Error('legacy read unavailable'); } },
        { getScriptTrees() { return [canonical]; }, updateScriptTreesWith() { throw new Error('legacy cleanup unavailable'); } },
    ]) {
        await withGlobals({ Luker: { getContext() {} }, document: fixture.document, MutationObserver: undefined }, async () => {
            syncComposerButton(true, null);
            await assert.rejects(cleanupLegacyComposerButtonScript(helper), /legacy (?:read|cleanup) unavailable/u);
            assert.ok(fixture.document.getElementById(nativeComposerButtonId));
        });
    }
});

test('SillyTavern button sync awaits late helpers and preserves customized same-ID scripts', async () => {
    const fixture = makeDocument();
    await withGlobals({ Luker: undefined, TavernHelper: undefined, document: fixture.document }, async () => {
        const pending = syncComposerButton(true);
        await new Promise(resolve => setTimeout(resolve, 60));
        const canonical = makeLegacyScript();
        const customized = { ...canonical, content: '// user owned' };
        const folderCustomized = { ...canonical, info: 'user owned' };
        const helper = makeHelper([customized, { type: 'folder', scripts: [folderCustomized] }]);
        globalThis.TavernHelper = helper;
        await assert.rejects(pending, /用户自定义脚本/u);
        assert.equal(helper.updates.length, 0);
        await syncComposerButton(false, helper);
        assert.deepEqual(helper.updates[0].next[0], customized);
        assert.deepEqual(helper.updates[0].next[1].scripts, [folderCustomized]);
        assert.equal(helper.updates[0].next.length, 2);
    });
});

test('failed SillyTavern button toggles restore saved intent and do not report success', async () => {
    const fixture = makeDocument();
    const settings = structuredClone(defaultSettings);
    let saves = 0;
    const previous = { $: globalThis.$, window: globalThis.window };
    const timers = new Set();
    globalThis.$ = () => ({
        attr: () => 'auto', remove() {}, find() { return this; }, detach() { return this; },
        addClass() { return this; }, append() {}, text() { return this; }, on() {}, removeClass() {},
    });
    globalThis.window = {
        setTimeout(callback) { const timer = setTimeout(callback, 3600000); timer.unref(); timers.add(timer); return timer; },
        clearTimeout(timer) { clearTimeout(timer); timers.delete(timer); },
    };
    try {
        initAppContext({ extension_settings: { [extensionName]: settings }, saveSettingsDebounced() { saves++; } });
        await withGlobals({
            Luker: undefined,
            TavernHelper: { updateScriptTreesWith() { throw new Error('fixture script write failed'); } },
            document: fixture.document,
        }, async () => {
            assert.equal(await updateComposerButtonSetting(true), false);
            assert.equal(settings.showComposerAiRewriteButton, false);
            assert.equal(saves, 2);
            assert.equal(fixture.document.getElementById(nativeComposerButtonBarId), null);
        });
    } finally {
        for (const timer of timers) clearTimeout(timer);
        if (previous.$ === undefined) delete globalThis.$; else globalThis.$ = previous.$;
        if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    }
});


test('plain SillyTavern retains canonical helper scripts and does not insert native controls', async () => {
    const fixture = makeDocument();
    const helper = makeHelper([]);
    return withGlobals({ Luker: undefined, TavernHelper: helper, document: fixture.document }, async () => {
        await syncComposerButton(true, helper);
        assert.equal(helper.updates.length, 1);
        assert.equal(helper.updates[0].next[0].id, composerButtonScriptId);
        assert.equal(fixture.document.getElementById(nativeComposerButtonBarId), null);
        await syncComposerButton(false, helper);
        assert.deepEqual(helper.updates[1].next, []);
    });
});

test('disabling the SillyTavern button without script APIs is a successful no-op', async () => {
    await withGlobals({ Luker: undefined, TavernHelper: {}, document: makeDocument().document }, async () => {
        assert.equal(await syncComposerButton(false), true);
    });
});

test('Luker AI configuration does not inspect TavernHelper', async () => {
    await withGlobals({
        Luker: { getContext() {} },
        TavernHelper: { get generateRaw() { throw new Error('Luker must not inspect TavernHelper'); } },
    }, () => {
        assert.equal(getAiConfigIssue({ enabled: true, baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture-key', model: 'fixture-model' }), null);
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
