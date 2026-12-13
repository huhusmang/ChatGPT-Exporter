#!/usr/bin/env node
// 根据 locales/*.json 与 Tampermonkey.js 同步构建：
//   1. Tampermonkey.js 中的内嵌词典区块（由 locales/*.json 生成）
//   2. chrome-extension/exporter.user.js
//   3. chrome-extension/_locales/<locale>/messages.json
// 用法：node scripts/build.mjs          重新生成
//       node scripts/build.mjs --check  只检查词典合法性与生成文件是否最新（CI 使用）
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildChromeMessages, loadLocales, syncLocalesIntoSource } from './i18n.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOCALES_DIR = path.join(ROOT, 'locales');
export const SOURCE_PATH = path.join(ROOT, 'Tampermonkey.js');
export const TARGET_PATH = path.join(ROOT, 'chrome-extension', 'exporter.user.js');
export const CHROME_LOCALES_DIR = path.join(ROOT, 'chrome-extension', '_locales');

const BANNER = '// 此文件由 scripts/build.mjs 根据 Tampermonkey.js 生成，请勿直接修改。\n\n';
const HEADER_END = '// ==/UserScript==';
const USERSCRIPT_ONLY = /^[ \t]*\/\/ @build:userscript-only-start\n[\s\S]*?^[ \t]*\/\/ @build:userscript-only-end\n/gm;
const LOCALE_MARKERS = /^[ \t]*\/\/ @build:locales-(?:start|end)\n/gm;

export function buildExtensionScript(source) {
    const headerEnd = source.indexOf(HEADER_END);
    if (headerEnd === -1) throw new Error(`Tampermonkey.js 中找不到 "${HEADER_END}"`);
    const body = source
        .slice(source.indexOf('\n', headerEnd) + 1)
        .replace(/^\s*\n/, '')
        .replace(USERSCRIPT_ONLY, '')
        .replace(LOCALE_MARKERS, '');
    if (body.includes('@build:')) {
        throw new Error('Tampermonkey.js 中的 @build 标记未成对出现');
    }
    return BANNER + body;
}

function readTextIfExists(filePath) {
    try { return readFileSync(filePath, 'utf8'); } catch (_) { return null; }
}

function main() {
    const checkOnly = process.argv.includes('--check');
    const locales = loadLocales(LOCALES_DIR);
    const currentSource = readFileSync(SOURCE_PATH, 'utf8');
    const expectedSource = syncLocalesIntoSource(currentSource, locales);
    const expectedExtensionScript = buildExtensionScript(expectedSource);
    const expectedChromeMessages = buildChromeMessages(locales);
    const relativeTarget = path.relative(ROOT, TARGET_PATH);

    if (checkOnly) {
        const problems = [];
        if (currentSource !== expectedSource) {
            problems.push('Tampermonkey.js 中的内嵌语言词典与 locales/*.json 不同步。');
        }
        if (readTextIfExists(TARGET_PATH) !== expectedExtensionScript) {
            problems.push(`${relativeTarget} 与 Tampermonkey.js 不同步。`);
        }
        const existingLocaleDirs = existsSync(CHROME_LOCALES_DIR)
            ? readdirSync(CHROME_LOCALES_DIR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
            : [];
        for (const dir of existingLocaleDirs) {
            if (!expectedChromeMessages.has(dir)) {
                problems.push(`chrome-extension/_locales/${dir} 为多余目录。`);
            }
        }
        for (const [chromeLocale, expectedContent] of expectedChromeMessages) {
            const msgPath = path.join(CHROME_LOCALES_DIR, chromeLocale, 'messages.json');
            if (readTextIfExists(msgPath) !== expectedContent) {
                problems.push(`${path.relative(ROOT, msgPath)} 与 locales/*.json 不同步。`);
            }
        }
        if (problems.length > 0) {
            console.error(problems.join('\n') + '\n请运行 npm run build。');
            process.exit(1);
        }
        console.log(`多语言词典校验通过（${[...locales.keys()].join(', ')}），所有构建产物已是最新。`);
        return;
    }

    if (currentSource !== expectedSource) {
        writeFileSync(SOURCE_PATH, expectedSource);
        console.log('已同步语言词典至 Tampermonkey.js');
    }
    writeFileSync(TARGET_PATH, expectedExtensionScript);
    console.log(`已生成 ${relativeTarget}`);

    mkdirSync(CHROME_LOCALES_DIR, { recursive: true });
    for (const entry of readdirSync(CHROME_LOCALES_DIR, { withFileTypes: true })) {
        if (entry.isDirectory() && !expectedChromeMessages.has(entry.name)) {
            rmSync(path.join(CHROME_LOCALES_DIR, entry.name), { recursive: true, force: true });
        }
    }
    for (const [chromeLocale, content] of expectedChromeMessages) {
        const dir = path.join(CHROME_LOCALES_DIR, chromeLocale);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'messages.json'), content);
        console.log(`已生成 chrome-extension/_locales/${chromeLocale}/messages.json`);
    }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
