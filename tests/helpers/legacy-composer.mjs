// Synthetic global script library shared by native-button and maintenance tests.
import { installGlobals } from './globals.mjs';

export function makeHelper(trees) {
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

// Historical script as stored by TavernHelper, independent of the cleanup template.
export function makeLegacyScript() {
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

export function installToastStub(t) {
    const messages = [];
    const chain = {
        attr: () => 'auto', remove() {}, find() { return this; }, detach() { return this; },
        addClass() { return this; }, append() {}, text(value) { messages.push(String(value)); return this; },
        on() {}, removeClass() {},
    };
    t.after(installGlobals({ $: () => chain, window: { setTimeout() {}, clearTimeout() {} } }));
    return messages;
}
