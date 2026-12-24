// Vertex Express has a projectless endpoint. Standard access uses a short-lived
// OAuth token and a project-scoped Chat Completions endpoint on both hosts.
import { isLukerHost } from '../integrations/luker.js';

export const vertexBaseUrl = 'https://aiplatform.googleapis.com';

export function vertexSettings(settings = {}) {
    const vertex = settings.providerId === 'vertexai';
    const express = vertex && settings.vertexAuth === 'express';
    return {
        vertexAuth: express ? 'express' : 'oauth',
        vertexProject: vertex && !express ? String(settings.vertexProject || '').trim() : '',
        vertexRegion: vertex && !express ? String(settings.vertexRegion || '').trim() || 'global' : 'global',
    };
}

export function invalidVertexCredential(key) {
    return /^[{\[]|\s/u.test(String(key || '').trim());
}

export function getVertexIssue(settings) {
    if (invalidVertexCredential(settings.apiKey)) return '请仅填写访问令牌或 Express API Key，不能使用服务账号 JSON。';
    const { vertexAuth, vertexProject, vertexRegion } = vertexSettings(settings);
    if (vertexAuth === 'express') return isLukerHost() ? '' : 'Vertex AI Express 仅支持 Luker，请改用项目模式。';
    if (!/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{1,20})$/u.test(vertexProject)) return '请填写有效的 Google Cloud 项目 ID 或项目编号。';
    if (!/^(?:global|[a-z]+-[a-z]+[1-9][0-9]?)$/u.test(vertexRegion)) return '请填写有效的 Vertex AI 区域，例如 global 或 us-central1。';
    return '';
}

export function vertexOrigin(settings) {
    const issue = getVertexIssue(settings);
    if (issue) throw new Error(issue);
    const { vertexRegion } = vertexSettings(settings);
    return vertexRegion === 'global' ? vertexBaseUrl : 'https://' + vertexRegion + '-aiplatform.googleapis.com';
}

export function vertexEndpoint(settings) {
    const origin = vertexOrigin(settings);
    const { vertexAuth, vertexProject, vertexRegion } = vertexSettings(settings);
    return vertexAuth === 'express' ? origin
        : origin + '/v1/projects/' + vertexProject + '/locations/' + vertexRegion + '/endpoints/openapi';
}
