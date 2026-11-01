// Owns Persona-description persistence through SillyTavern settings and post-save live Persona synchronization.

import { getDeepCleanHostOwnershipSnapshot, getSillyTavernContextSnapshot } from '../../host/context.js';
import { cloneJson, isRecord, postJson, stableStringify } from './io.js';

export async function applyPersonaUnit(fetchImpl, context, changes) {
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
    if (stableStringify(latestSettings) !== initialSettingsFingerprint) {
        throw new Error('Deep Clean 人设设置在冻结期间已变更');
    }

    const saved = await postJson(
        fetchImpl,
        context,
        '/api/settings/save',
        settings,
        'Deep Clean 人设设置保存失败',
    );
    if (saved?.result !== 'ok') throw new Error('Deep Clean 人设设置保存未确认');

    const currentPersonaIdentity = getDeepCleanHostOwnershipSnapshot().currentPersonaIdentity;
    for (const change of changes) {
        const personaKey = change.locator.personaKey;
        const liveDescriptor = livePowerUser.persona_descriptions[personaKey];
        if (isRecord(liveDescriptor)) liveDescriptor.description = change.reviewedText;
        else livePowerUser.persona_descriptions[personaKey] = cloneJson(descriptions[personaKey]);
        if (currentPersonaIdentity === personaKey) livePowerUser.persona_description = change.reviewedText;
    }
}
