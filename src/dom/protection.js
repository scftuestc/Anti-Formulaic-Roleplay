import { extensionName } from '../settings/defaults.js';
import { getAppContext } from '../host/appContext.js';

// Both hosts mount the composer inside #send_form. Match its live node, not copies in editors.
export function isAllowedChatInputElement(element) {
    if (element?.id !== 'send_textarea' || element.tagName !== 'TEXTAREA') return false;
    if (getAppContext().extension_settings?.[extensionName]?.skipUserMessages === true) return false;
    return document.getElementById('send_form')?.querySelector('#send_textarea') === element;
}

