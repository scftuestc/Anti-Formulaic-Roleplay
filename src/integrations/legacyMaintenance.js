/** Owns user-confirmed maintenance of legacy extension-owned TavernHelper scripts. */
import { confirmAction, showToast } from '../ui/notifications.js';
import { logger } from '../log.js';
import { cleanupLegacyComposerButtonScript } from '../aiRewrite/composerButton.js';

export async function requestLegacyComposerButtonCleanup(
    cleanup = null,
    confirm = confirmAction,
) {
    if (!await confirm('仅在从旧版本升级且仍安装酒馆助手时使用。将检查酒馆助手的全局脚本库，并仅删除本插件生成且内容完全匹配的旧“AI 改写”脚本；用户修改过的脚本和其他脚本不会删除。是否继续？')) {
        return { status: 'cancelled', removed: 0 };
    }
    try {
        const removed = cleanup ? await cleanup() : await cleanupLegacyComposerButtonScript();
        if (removed === null) {
            showToast('无法清理旧输入框脚本', '请先启用酒馆助手，并确认其脚本读取和更新接口可用。');
            return { status: 'unavailable', removed: 0 };
        }
        if (removed === 0) {
            showToast('未发现需要清理的旧输入框脚本', '用户修改过的脚本和其他扩展脚本不会删除。');
            return { status: 'unchanged', removed: 0 };
        }
        showToast('旧输入框脚本清理完成', `已删除 ${removed} 个本插件生成的旧脚本。`);
        return { status: 'cleaned', removed };
    } catch (error) {
        logger.warn('清理旧输入框 AI 改写按钮脚本失败', error);
        showToast('旧输入框脚本清理失败', '未确认全部清理完成；请查看运行日志。已删除的匹配脚本无法由本操作恢复，用户修改过的脚本不会主动删除。');
        return { status: 'failed', removed: 0 };
    }
}
