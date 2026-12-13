import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import {
    FakeChatGPT,
    loadExporter,
    makeConversation,
    waitFor,
    waitForResult
} from './helpers/harness.mjs';
import { LOCALES_DIR, ROOT } from '../scripts/build.mjs';
import { buildChromeMessages, loadLocales, validateLocales } from '../scripts/i18n.mjs';

async function loadChromeI18nModule() {
    const code = readFileSync(path.join(ROOT, 'chrome-extension/utils/i18n.js'), 'utf8');
    return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const LOCALE_STORAGE_KEY = 'chatgpt-exporter-locale-v1';

function extractUiKeysFromUserscript(source) {
    // 跳过内嵌词典区块本身，只扫描代码中的引用。
    const codeOnly = source.replace(/\/\/ @build:locales-start[\s\S]*?\/\/ @build:locales-end/, '');
    const keys = new Set();
    for (const match of codeOnly.matchAll(/\bt\(\s*'([^']+)'/g)) {
        keys.add(match[1]);
    }
    for (const match of codeOnly.matchAll(/\bactionKey\s*[:=]\s*'([^']+)'/g)) {
        keys.add(match[1]);
    }
    for (const match of codeOnly.matchAll(/['"](space\.(?:personal|project|team)Full|picker\.date(?:Created|Updated)Tooltip|summary\.stopped(?:With|No)Zip|summary\.(?:reportHint|noZipDetails))['"]/g)) {
        keys.add(match[1]);
    }
    return keys;
}

function extractExtKeysFromExtension() {
    const keys = new Set();
    const manifest = readFileSync(path.join(ROOT, 'chrome-extension/manifest.json'), 'utf8');
    for (const match of manifest.matchAll(/__MSG_([a-zA-Z0-9_]+)__/g)) {
        keys.add(match[1]);
    }
    for (const relPath of ['chrome-extension/pages/popup.html', 'chrome-extension/pages/options.html']) {
        const html = readFileSync(path.join(ROOT, relPath), 'utf8');
        for (const match of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
            keys.add(match[1]);
        }
    }
    for (const relPath of [
        'chrome-extension/pages/popup.js',
        'chrome-extension/pages/options.js',
        'chrome-extension/background.js'
    ]) {
        const js = readFileSync(path.join(ROOT, relPath), 'utf8');
        for (const match of js.matchAll(/\bt\(\s*'([^']+)'/g)) {
            keys.add(match[1]);
        }
        for (const match of js.matchAll(/['"](notify_(?:daily|weekly))['"]/g)) {
            keys.add(match[1]);
        }
    }
    return keys;
}

test('语言词典与代码中的 key 双向一致，无漏译也无死 key', () => {
    const locales = loadLocales(LOCALES_DIR);
    assert.ok(locales.has('en'));
    assert.ok(locales.has('zh-CN'));
    assert.ok(locales.has('de'));

    const base = locales.get('en');
    const source = readFileSync(path.join(ROOT, 'Tampermonkey.js'), 'utf8');
    const usedUiKeys = extractUiKeysFromUserscript(source);
    const definedUiKeys = new Set(Object.keys(base.ui));

    const missingUi = [...usedUiKeys].filter(k => !definedUiKeys.has(k));
    const unusedUi = [...definedUiKeys].filter(k => !usedUiKeys.has(k));
    assert.deepEqual(missingUi, [], `Tampermonkey.js 引用了未定义的 UI key: ${missingUi.join(', ')}`);
    assert.deepEqual(unusedUi, [], `locales/en.json 中存在未使用的 UI key: ${unusedUi.join(', ')}`);

    const usedExtKeys = extractExtKeysFromExtension();
    const definedExtKeys = new Set(Object.keys(base.ext));
    const missingExt = [...usedExtKeys].filter(k => !definedExtKeys.has(k));
    const unusedExt = [...definedExtKeys].filter(k => !usedExtKeys.has(k));
    assert.deepEqual(missingExt, [], `chrome-extension 引用了未定义的 ext key: ${missingExt.join(', ')}`);
    assert.deepEqual(unusedExt, [], `locales/en.json 中存在未使用的 ext key: ${unusedExt.join(', ')}`);
});

test('词典静态校验能捕获缺 key、占位符不一致和缺失复数形式', () => {
    const validEn = {
        _meta: { name: 'English', short: 'EN', chromeLocale: 'en' },
        ui: {
            greeting: 'Hello {name}',
            items: { one: '{count} item', other: '{count} items' }
        },
        ext: {
            notice: 'Version {latest} (current {current})'
        }
    };
    const brokenDe = {
        _meta: { name: 'Deutsch', short: 'DE', chromeLocale: 'de' },
        ui: {
            greeting: 'Hallo {user}',
            items: { other: '{count} Einträge' },
            orphan: 'extra'
        },
        ext: {
            notice: 'Version {latest}'
        }
    };
    const errors = validateLocales(new Map([['en', validEn], ['de', brokenDe]]));
    assert.ok(errors.some(msg => msg.includes('de.ui.greeting') && msg.includes('占位符')));
    assert.ok(errors.some(msg => msg.includes('de.ui.items') && msg.includes('"one"')));
    assert.ok(errors.some(msg => msg.includes('de.ui') && msg.includes('orphan')));
    assert.ok(errors.some(msg => msg.includes('de.ext.notice') && msg.includes('占位符')));
});

test('按 navigator.languages 优先级解析语言，并保留用户的区域日期格式', async () => {
    // fr-FR 不支持，顺位命中 de-AT -> de
    const deEnv = loadExporter({ languages: ['fr-FR', 'de-AT', 'en-US'] });
    deEnv.window.ChatGPTExporter.showDialog();
    assert.equal(deEnv.$('#gre-dialog-title').textContent, 'Chats exportieren');
    assert.equal(deEnv.$('#gre-lang-select').textContent, 'DE');
    deEnv.close();

    // zh-HK 回退至 zh-CN
    const zhEnv = loadExporter({ languages: ['zh-HK', 'en-US'] });
    zhEnv.window.ChatGPTExporter.showDialog();
    assert.equal(zhEnv.$('#gre-dialog-title').textContent, '导出对话');
    zhEnv.close();

    // 未支持的语言兜底回退至 en
    const jaEnv = loadExporter({ languages: ['ja-JP'] });
    jaEnv.window.ChatGPTExporter.showDialog();
    assert.equal(jaEnv.$('#gre-dialog-title').textContent, 'Export conversations');
    jaEnv.close();

    // en-GB 使用英文文案，但日期格式保留英式 DD/MM/YYYY 而非被强行覆盖成美式
    const fixedTime = Math.floor(new Date(2026, 2, 25, 10, 0, 0).getTime() / 1000); // 2026-03-25
    const api = new FakeChatGPT().addConversation(makeConversation('gb', { updateTime: fixedTime }));
    const gbEnv = loadExporter({ api, languages: ['en-GB'] });
    gbEnv.window.ChatGPTExporter.showDialog();
    gbEnv.click('#open-picker-btn');
    await waitFor(() => gbEnv.$$('#conv-list .gre-item').length === 1, { message: 'en-GB 对话加载' });
    assert.equal(gbEnv.$('#gre-picker-title').textContent, 'Select conversations');
    assert.equal(gbEnv.$('.gre-item-date').textContent, new Date(fixedTime * 1000).toLocaleDateString('en-GB'));
    gbEnv.close();
});

test('弹窗内切换语言会保留表单状态、同步悬浮球并持久化', () => {
    const env = loadExporter({ languages: ['en-US'] });
    env.window.ChatGPTExporter.showDialog();
    assert.equal(env.$('#gre-dialog-title').textContent, 'Export conversations');

    // 修改表单状态：切到 Team、勾选附件和增量、填入工作区 ID
    env.click('[data-space="team"]');
    env.click('#include-attachments');
    env.click('#incremental-export');
    const wsInput = env.$('#team-id-input');
    wsInput.value = 'ws-keep-123';
    wsInput.dispatchEvent(new env.window.Event('input'));

    // 切换到德语
    env.click('#gre-lang-select');
    env.click('#export-dialog .gre-menu [data-value="de"]');

    assert.equal(env.$('#gre-dialog-title').textContent, 'Chats exportieren');
    assert.equal(env.$('[data-space="team"]').getAttribute('aria-checked'), 'true');
    assert.equal(env.$('#include-attachments').getAttribute('aria-checked'), 'true');
    assert.equal(env.$('#incremental-export').getAttribute('aria-checked'), 'true');
    assert.equal(env.$('#team-id-input').value, 'ws-keep-123');
    assert.equal(env.window.localStorage.getItem(LOCALE_STORAGE_KEY), 'de');
    assert.match(env.$('#gpt-rescue-btn').getAttribute('aria-label'), /Chats exportieren/);

    // 模拟刷新页面后恢复持久化语言偏好
    const persisted = env.window.localStorage.getItem(LOCALE_STORAGE_KEY);
    env.close();

    const reloaded = loadExporter({
        languages: ['en-US'],
        storage: { [LOCALE_STORAGE_KEY]: persisted }
    });
    reloaded.window.ChatGPTExporter.showDialog();
    assert.equal(reloaded.$('#gre-dialog-title').textContent, 'Chats exportieren');

    // 切回自动（跟随浏览器）
    reloaded.click('#gre-lang-select');
    reloaded.click('#export-dialog .gre-menu [data-value="auto"]');
    assert.equal(reloaded.$('#gre-dialog-title').textContent, 'Export conversations');
    assert.equal(reloaded.window.localStorage.getItem(LOCALE_STORAGE_KEY), null);
    reloaded.close();
});

test('英文与德文的单复数渲染正确', async () => {
    for (const [locale, expected] of [
        ['en-US', {
            exportedOne: 'Exported 1 conversation.',
            exportedTwo: 'Exported 2 conversations.',
            pickerOne: '1 conversation',
            discardOne: 'Closing will discard 1 selected conversation. Close anyway?',
            historyOne: /^1 conversation recorded/
        }],
        ['de-DE', {
            exportedOne: '1 Chat exportiert.',
            exportedTwo: '2 Chats exportiert.',
            pickerOne: '1 Chat',
            discardOne: 'Beim Schließen geht 1 ausgewählter Chat verloren. Wirklich schließen?',
            historyOne: /^1 Chat erfasst/
        }]
    ]) {
        const api = new FakeChatGPT().addConversation(makeConversation('only', { updateTime: 1700000100 }));
        const env = loadExporter({ api, languages: [locale] });

        // 选择器单数 + 关闭确认单数
        env.window.ChatGPTExporter.showDialog();
        env.click('#open-picker-btn');
        await waitFor(() => env.$$('#conv-list .gre-item').length === 1, { message: `${locale} picker` });
        assert.equal(env.$('#conv-status').textContent, expected.pickerOne);
        env.$$('#conv-list .gre-item')[0].click();
        env.click('#gre-close-btn');
        assert.equal(env.confirms.at(-1), expected.discardOne);

        // 导出 1 个对话 -> 单数摘要 + 单数历史
        env.window.ChatGPTExporter.showDialog();
        env.click('#export-all-btn');
        const res1 = await waitForResult(env, 1);
        assert.equal(res1.message, expected.exportedOne);

        env.window.ChatGPTExporter.showDialog();
        env.click('#incremental-export');
        assert.match(env.$('#gre-history-text').textContent, expected.historyOne);
        env.click('#gre-close-btn');

        // 增加到 2 个对话 -> 复数摘要
        api.addConversation(makeConversation('second', { updateTime: 1700000200 }));
        env.window.ChatGPTExporter.showDialog();
        env.click('#export-all-btn');
        const res2 = await waitForResult(env, 2);
        assert.equal(res2.message, expected.exportedTwo);
        env.close();
    }
});

test('非中文界面下结构化进度与停止功能正常，且导出的 ZIP 与错误报告不受界面语言影响', async () => {
    const snapshots = {};
    for (const [locale, expectedUi] of [
        ['zh-CN', { progressTitle: '正在导出', stoppedTitle: '导出已停止', reasonPattern: /已取消导出/ }],
        ['en-US', { progressTitle: 'Exporting', stoppedTitle: 'Export stopped', reasonPattern: /Export cancelled/ }],
        ['de-DE', { progressTitle: 'Export läuft', stoppedTitle: 'Export gestoppt', reasonPattern: /Export abgebrochen/ }]
    ]) {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const api = new FakeChatGPT()
            .addConversation(makeConversation('c1', { updateTime: 1700000300 }))
            .addConversation(makeConversation('c2', { updateTime: 1700000200 }))
            .addConversation(makeConversation('c3', { updateTime: 1700000100 }))
            .route(/\/conversation\/c2$/, async () => { await gate; });

        const env = loadExporter({ api, languages: [locale] });
        env.window.ChatGPTExporter.showDialog();
        env.click('#export-all-btn');
        await waitFor(() => api.detailRequests().includes('c2'), { message: `${locale} c2` });

        const panel = env.$('#gre-task-panel');
        assert.equal(panel.querySelector('.gre-task-title').textContent, expectedUi.progressTitle);
        assert.equal(panel.querySelector('.gre-task-count').textContent, '2 / 3');
        assert.equal(panel.querySelector('.gre-progress-bar > span').style.width, '33%');
        assert.equal(env.$('#gpt-rescue-btn .gre-fab-badge').textContent, '33%');

        env.click('#gre-task-panel .gre-task-stop');
        release();

        const result = await waitForResult(env);
        assert.equal(result.title, expectedUi.stoppedTitle);
        assert.match(result.message, expectedUi.reasonPattern);

        const zip = await env.readZip();
        const md = await zip.text(zip.find(/\.md$/));
        const report = await zip.json('export-error-report.json');
        snapshots[locale] = {
            files: zip.files,
            md,
            stoppedReason: report.stopped_reason,
            succeeded: report.succeeded
        };
        env.close();
    }

    assert.equal(snapshots['de-DE'].stoppedReason, 'Export cancelled');
    assert.deepEqual(snapshots['de-DE'], snapshots['en-US']);
    assert.deepEqual(snapshots['zh-CN'], snapshots['en-US']);
});

test('Chrome 扩展 messages.json 生成正确，且 popup/options 页面与扩展脚本均可按语言渲染', async () => {
    const { applyI18n } = await loadChromeI18nModule();
    const locales = loadLocales(LOCALES_DIR);
    const chromeMessages = buildChromeMessages(locales);
    const deMessages = JSON.parse(chromeMessages.get('de'));
    assert.equal(deMessages.popup_update_available.placeholders.latest.content, '$1');
    assert.equal(deMessages.popup_update_available.placeholders.current.content, '$2');
    assert.match(deMessages.popup_update_available.message, /\$LATEST\$/);
    assert.match(deMessages.popup_update_available.message, /\$CURRENT\$/);

    const mockChrome = {
        i18n: {
            getUILanguage: () => 'de',
            getMessage: (key, subs = []) => {
                const entry = deMessages[key];
                if (!entry) return '';
                let msg = entry.message;
                if (entry.placeholders) {
                    for (const [name, spec] of Object.entries(entry.placeholders)) {
                        const idx = Number(spec.content.slice(1)) - 1;
                        msg = msg.replaceAll(`$${name.toUpperCase()}$`, subs[idx] ?? '');
                    }
                }
                return msg;
            }
        }
    };

    const prevChrome = globalThis.chrome;
    const prevDocument = globalThis.document;
    globalThis.chrome = mockChrome;
    try {
        const optionsHtml = readFileSync(path.join(ROOT, 'chrome-extension/pages/options.html'), 'utf8');
        const dom = new JSDOM(optionsHtml);
        globalThis.document = dom.window.document;
        applyI18n(dom.window.document);
        assert.equal(dom.window.document.documentElement.lang, 'de');
        assert.equal(dom.window.document.title, 'ChatGPT Exporter – Einstellungen');
        assert.equal(dom.window.document.querySelector('h1').textContent, 'Export- & Erinnerungseinstellungen');
        assert.equal(dom.window.document.querySelector('option[value="weekly"]').textContent, 'Wöchentlich');
        assert.equal(dom.window.document.querySelector('button[type="submit"]').textContent, 'Einstellungen speichern');

        const popupHtml = readFileSync(path.join(ROOT, 'chrome-extension/pages/popup.html'), 'utf8');
        const popupDom = new JSDOM(popupHtml);
        globalThis.document = popupDom.window.document;
        applyI18n(popupDom.window.document);
        assert.equal(popupDom.window.document.querySelector('#open-dialog-btn').textContent, 'Exportieren');
        assert.equal(popupDom.window.document.querySelector('#open-options-btn').textContent, 'Einstellungen');
    } finally {
        globalThis.chrome = prevChrome;
        globalThis.document = prevDocument;
    }

    // 扩展版注入脚本（exporter.user.js）同样包含多语言能力
    const extEnv = loadExporter({ extension: true, languages: ['de-DE'] });
    extEnv.window.ChatGPTExporter.showDialog();
    assert.equal(extEnv.$('#gre-dialog-title').textContent, 'Chats exportieren');
    extEnv.close();
});
