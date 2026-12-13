import { normalizeSettings, calculateNextTrigger } from '../utils/schedule.js';
import { storage, tabs } from '../utils/chrome-helpers.js';
import { findNewerRelease } from '../utils/update-check.js';
import { applyI18n, t } from '../utils/i18n.js';

const EXPECTED_EXPORTER_VERSION = chrome.runtime.getManifest().version;

const nextRunEl = document.getElementById('next-run');
const reminderNoteEl = document.getElementById('reminder-note');
const openDialogBtn = document.getElementById('open-dialog-btn');
const openOptionsBtn = document.getElementById('open-options-btn');
const updateNoteEl = document.getElementById('update-note');

document.addEventListener('DOMContentLoaded', init);

async function init() {
    applyI18n();
    const { settings } = await storage.get('settings');
    const normalized = normalizeSettings(settings);
    renderSchedule(normalized);

    openDialogBtn.addEventListener('click', () => openDialog(normalized));
    openOptionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
    renderUpdateNote();
}

async function renderUpdateNote() {
    const release = await findNewerRelease(EXPECTED_EXPORTER_VERSION);
    if (!release) return;
    updateNoteEl.textContent = t('popup_update_available', [release.version, EXPECTED_EXPORTER_VERSION]);
    updateNoteEl.hidden = false;
    updateNoteEl.addEventListener('click', (event) => {
        event.preventDefault();
        chrome.tabs.create({ url: release.url });
    });
}

function renderSchedule(settings) {
    const nextTrigger = calculateNextTrigger(settings);
    if (!nextTrigger) {
        nextRunEl.textContent = t('popup_schedule_off');
    } else {
        const date = new Date(nextTrigger);
        nextRunEl.textContent = t('popup_next_reminder', [date.toLocaleString()]);
    }
    reminderNoteEl.textContent = t('popup_reminder_note');
}

async function openDialog() {
    const tab = await getActiveChatGPTTab();
    if (!tab) {
        chrome.tabs.create({ url: 'https://chatgpt.com/' });
        return;
    }
    const isNoReceiverError = (err) => {
        const message = err?.message || String(err || '');
        return message.includes('Receiving end does not exist') || message.includes('Could not establish connection');
    };
    try {
        const response = await tabs.sendMessage(tab.id, { type: 'OPEN_EXPORT_DIALOG' });
        if (response?.version === EXPECTED_EXPORTER_VERSION) return;
    } catch (error) {
        if (!isNoReceiverError(error)) {
            console.warn('[ChatGPT Exporter] Failed to reach content scripts, retrying after injection...', error);
        }
    }

    try {
        await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content/inject-exporter.js', 'content/auto-export.js']
        });
        await new Promise(resolve => setTimeout(resolve, 400));
        const response = await tabs.sendMessage(tab.id, { type: 'OPEN_EXPORT_DIALOG' });
        if (response?.version !== EXPECTED_EXPORTER_VERSION) {
            throw new Error(`Page is still running an older exporter (${response?.version || 'unknown'})`);
        }
    } catch (retryError) {
        alert(t('popup_connect_failed'));
        console.error('[ChatGPT Exporter] Retry failed:', retryError);
    }
}

async function getActiveChatGPTTab() {
    const [tab] = await tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || '';
    const isChatGPT = /^https:\/\/(.*\.)?chatgpt\.com/.test(url);
    const isOpenAI = /^https:\/\/(.*\.)?chat\.openai\.com/.test(url);

    if (tab && (isChatGPT || isOpenAI)) {
        return tab;
    }
    return null;
}
