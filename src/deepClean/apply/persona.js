// Owns Persona-description persistence through SillyTavern settings and post-save live Persona synchronization.

import { getDeepCleanHostOwnershipSnapshot, getSillyTavernContextSnapshot } from '../../host/context.js';
import { assertDeepCleanWriteAllowed, DeepCleanPartialWriteError, isRecord, postJson, stableStringify } from './io.js';

export async function applyPersonaUnit(fetchImpl, context, changes, shouldStop) {
    const response = await postJson(
        fetchImpl,
        context,
        '/api/settings/get',
        {},
        'Deep Clean 人设设置读取失败',
    );
    if (typeof response?.settings !== 'string') throw new Error('Deep Clean 人设设置响应缺少 settings JSON');
    let settings;
    try {
        settings = JSON.parse(response.settings);
    } catch {
        throw new Error('Deep Clean 人设设置 JSON 无效');
    }
    const powerUser = settings?.power_user;
    const descriptions = powerUser?.persona_descriptions;
    if (!isRecord(settings) || !isRecord(powerUser) || !isRecord(descriptions)) {
        throw new Error('Deep Clean 人设设置所属者无效');
    }
    const initialSettingsFingerprint = stableStringify(settings);
    const livePowerUser = getSillyTavernContextSnapshot()?.powerUserSettings;
    if (!isRecord(livePowerUser) || !isRecord(livePowerUser.persona_descriptions)) {
        throw new Error('Deep Clean 当前人设不可用');
    }
    const liveUnchanged = (activeKey) => getSillyTavernContextSnapshot()?.powerUserSettings === livePowerUser
        && changes.every(({ locator: { personaKey }, originalText }) => (
            livePowerUser.persona_descriptions?.[personaKey]?.description === originalText
            && (activeKey !== personaKey || livePowerUser.persona_description === undefined
                || livePowerUser.persona_description === originalText)
        ));

    for (const change of changes) {
        const personaKey = change.locator.personaKey;
        const descriptor = descriptions[personaKey];
        if (!isRecord(descriptor) || descriptor.description !== change.originalText) {
            throw new Error(`Deep Clean 人设描述在冻结后已变更: ${personaKey}`);
        }
        descriptor.description = change.reviewedText;
        if (settings.user_avatar === personaKey) powerUser.persona_description = change.reviewedText;
    }

    const latestResponse = await postJson(
        fetchImpl,
        context,
        '/api/settings/get',
        {},
        'Deep Clean 人设设置重新读取失败',
    );
    let latestSettings;
    try {
        latestSettings = JSON.parse(String(latestResponse?.settings || ''));
    } catch {
        throw new Error('Deep Clean 人设设置在冻结期间已变更');
    }
    if (stableStringify(latestSettings) !== initialSettingsFingerprint
        || !liveUnchanged(getDeepCleanHostOwnershipSnapshot().currentPersonaIdentity)) {
        throw new Error('Deep Clean 人设设置在冻结期间已变更');
    }

    assertDeepCleanWriteAllowed(shouldStop);
    const saved = await postJson(
        fetchImpl,
        context,
        '/api/settings/save',
        settings,
        'Deep Clean 人设设置保存失败',
    );
    if (saved?.result !== 'ok') throw new Error('Deep Clean 人设设置保存未确认');

    const currentPersonaIdentity = getDeepCleanHostOwnershipSnapshot().currentPersonaIdentity;
    if (!liveUnchanged(currentPersonaIdentity)) {
        throw new DeepCleanPartialWriteError('人设已写入，但实时内容已变化，未同步本地人设。请保留当前编辑并核对人设。');
    }
    for (const change of changes) {
        const personaKey = change.locator.personaKey;
        livePowerUser.persona_descriptions[personaKey].description = change.reviewedText;
        if (currentPersonaIdentity === personaKey) livePowerUser.persona_description = change.reviewedText;
    }
}
