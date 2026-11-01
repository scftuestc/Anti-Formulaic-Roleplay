// Owns the single anonymous feedback POST and gateway response parsing.
import { feedbackEndpoint } from './config.js';

const allowedAttachmentTypes = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'application/pdf',
    'application/json',
    'text/plain',
    'text/markdown',
    'text/csv',
]);

export function validateFeedbackAttachments(attachments) {
    if (attachments.length > 5) throw new Error('Select at most 5 attachments.');
    for (const file of attachments) {
        if (file.size > 10 * 1024 * 1024) throw new Error(`Attachment exceeds 10 MiB: ${file.name}`);
        const type = String(file.type || '').toLowerCase();
        if (!allowedAttachmentTypes.has(type)) {
            throw new Error(`Attachment must be PNG, JPEG, GIF, WebP, PDF, JSON, Markdown, CSV, or plain text: ${file.name}`);
        }
    }
}

export async function submitFeedbackPayloadJson(payloadJson, attachments = [], fetchImpl = globalThis.fetch?.bind(globalThis)) {
    if (typeof fetchImpl !== 'function') throw new Error('Feedback submission is unavailable.');
    validateFeedbackAttachments(attachments);
    const body = new FormData();
    body.append('payload', payloadJson);
    for (const file of attachments) body.append('attachments', file, file.name);
    const response = await fetchImpl(feedbackEndpoint, {
        method: 'POST',
        body,
    });
    const responseBody = await response.json();
    if (!response.ok) {
        throw new Error(String(responseBody?.error || `Feedback submission failed (${response.status}).`));
    }
    if (responseBody?.feedbackId === undefined || responseBody?.feedbackId === null || responseBody?.feedbackId === '') {
        throw new Error('Feedback gateway returned no feedback ID.');
    }
    return { feedbackId: String(responseBody.feedbackId) };
}
