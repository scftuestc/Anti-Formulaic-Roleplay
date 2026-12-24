/** Owns user-confirmed maintenance of legacy extension-owned TavernHelper scripts. */
import { confirmAction, showToast } from '../ui/notifications.js';
import { logger } from '../log.js';
import { waitForTavernHelperScriptApi } from './tavernHelper.js';
import { isRecord } from '../util/primitives.js';

const composerButtonScriptId = 'veridis-rewrite-composer-button';
const settingsInfo = '由 AI八股智能替换管理，请在插件的「设置」中启用或停用。';
const toolsInfo = '由 AI八股智能替换管理；请通过插件工具页设置启用或停用。';

function matchesManagedValue(value, expected) {
    if (Array.isArray(expected)) {
        if (!Array.isArray(value)) return false;
    } else if (isRecord(expected)) {
        if (!isRecord(value)) return false;
        // A plain record from a parent window has its own Object.prototype.
        const prototype = Object.getPrototypeOf(value);
        if (prototype && Object.getPrototypeOf(prototype) !== null) return false;
    } else {
        return value === expected;
    }
    const keys = Reflect.ownKeys(expected);
    return Reflect.ownKeys(value).length === keys.length
        && keys.every(key => Object.hasOwn(value, key) && matchesManagedValue(value[key], expected[key]));
}

function isLegacyComposerScript(script) {
    // Only the two known descriptions and boolean on/off switches may vary.
    if (script?.id !== composerButtonScriptId
        || (script.info !== toolsInfo && script.info !== settingsInfo)
        || typeof script.enabled !== 'boolean'
        || typeof script.button?.enabled !== 'boolean') return false;
    return matchesManagedValue(script, {
        type: 'script',
        id: composerButtonScriptId,
        enabled: script.enabled,
        name: '[AI八股智能替换] 手动 AI 改写按钮',
        info: script.info,
        content: `eventOn(getButtonEvent('AI 改写'), () => {
    eventEmit('veridis-rewrite:manual-ai-rewrite-latest');
});`,
        button: {
            enabled: script.button.enabled,
            buttons: [{ name: 'AI 改写', visible: true }],
        },
        data: {},
        export_with: { data: true, button: true },
    });
}

function stripLegacyScripts(entries) {
    if (!Array.isArray(entries)) throw new Error('无法识别酒馆助手脚本列表');
    let matched = 0;
    const next = [];
    for (const entry of entries) {
        if (isLegacyComposerScript(entry)) {
            matched++;
        } else if (entry?.type === 'folder') {
            const nested = stripLegacyScripts(entry.scripts);
            matched += nested.matched;
            next.push(nested.matched ? { ...entry, scripts: nested.trees } : entry);
        } else {
            next.push(entry);
        }
    }
    return { matched, trees: matched ? next : entries };
}

async function cleanupLegacyComposerButtonScript(helper) {
    const readCount = async () => stripLegacyScripts(await helper.getScriptTrees({ type: 'global' })).matched;
    if (await readCount() === 0) return { status: 'unchanged', removed: 0 };

    // The helper may have received edits since the first read. Only filter its live updater input.
    let attempted = null;
    let accepted = false;
    try {
        const result = await helper.updateScriptTreesWith(entries => {
            const { trees, matched } = stripLegacyScripts(entries);
            attempted = matched;
            return trees;
        }, { type: 'global' });
        accepted = result !== false;
    } catch {
        // A rejected write can still leave a partially modified library. Check it if the updater ran.
        logger.warn('酒馆助手更新全局脚本库失败');
    }
    if (attempted === null) return { status: 'failed', removed: 0 };

    let remaining;
    try {
        remaining = await readCount();
    } catch {
        return { status: 'unverified', removed: 0 };
    }
    if (remaining > 0 && remaining < attempted) {
        return { status: 'partial', removed: attempted - remaining, remaining };
    }
    if (!accepted || remaining > 0) return { status: 'failed', removed: 0 };
    return { status: attempted ? 'cleaned' : 'unchanged', removed: attempted };
}

export async function requestLegacyComposerButtonCleanup(confirm = confirmAction) {
    if (!await confirm('将检查酒馆助手的全局脚本库，删除本插件的旧「AI 改写」脚本，包括仅停用了脚本或按钮的副本。改过内容、名称或数据的脚本会保留。此操作无法撤销，不影响内置改写按钮。是否继续？')) {
        return { status: 'cancelled', removed: 0 };
    }
    const helper = await waitForTavernHelperScriptApi();
    if (!helper) {
        showToast('无法清理旧输入框脚本', '请在 SillyTavern 中启用或更新酒馆助手后重试。内置改写按钮不受影响。');
        return { status: 'unavailable', removed: 0 };
    }
    let result;
    try {
        result = await cleanupLegacyComposerButtonScript(helper);
    } catch {
        // Helper exceptions may include script content.
        logger.warn('读取酒馆助手全局脚本库失败');
        result = { status: 'failed', removed: 0 };
    }
    switch (result.status) {
        case 'cleaned':
            showToast('旧输入框脚本清理完成', `已清理 ${result.removed} 个旧脚本，内置改写按钮不受影响。`);
            break;
        case 'unchanged':
            showToast('未发现需要清理的旧输入框脚本', '已保留与旧版模板不匹配的脚本。');
            break;
        case 'partial':
            showToast('旧输入框脚本仅部分清理成功', `已清理 ${result.removed} 个，仍有 ${result.remaining} 个匹配的旧脚本。请重新检查。`);
            break;
        case 'unverified':
            showToast('无法确认清理结果', '更新后未能重新读取脚本库，请在酒馆助手中核对。');
            break;
        case 'failed':
            showToast('旧输入框脚本清理失败', '未能确认旧脚本已清除，请检查酒馆助手的全局脚本库。内置改写按钮不受影响。');
            break;
    }
    return result;
}
