#!/usr/bin/env node
// 多语言词典校验与构建：以 locales/*.json 为唯一数据源，同步生成：
//   1. Tampermonkey.js 中嵌入的 LOCALE_META / LOCALES
//   2. chrome-extension/_locales/<chromeLocale>/messages.json
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const BASE_LOCALE = 'en';
export const LOCALES_START_MARKER = '// @build:locales-start';
export const LOCALES_END_MARKER = '// @build:locales-end';

const VALID_PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const CHROME_KEY_PATTERN = /^[a-zA-Z0-9_]+$/;
const CHROME_LOCALE_PATTERN = /^[a-z]{2,3}(?:_[A-Za-z0-9]+)?$/;
const PLACEHOLDER_PATTERN = /\{(\w+)\}/g;
const LOCALE_ORDER = ['en', 'zh-CN', 'de'];

function extractPlaceholders(text) {
    const names = [];
    const seen = new Set();
    for (const match of String(text).matchAll(PLACEHOLDER_PATTERN)) {
        const name = match[1];
        if (!seen.has(name)) {
            seen.add(name);
            names.push(name);
        }
    }
    return names;
}

function sameSet(a, b) {
    if (a.length !== b.length) return false;
    const setB = new Set(b);
    return a.every(item => setB.has(item));
}

function requiredPluralCategories(locale) {
    try {
        return new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    } catch (_) {
        return ['other'];
    }
}

function compareLocaleCodes(a, b) {
    const idxA = LOCALE_ORDER.indexOf(a);
    const idxB = LOCALE_ORDER.indexOf(b);
    if (idxA !== -1 || idxB !== -1) {
        if (idxA === -1) return 1;
        if (idxB === -1) return -1;
        return idxA - idxB;
    }
    return a.localeCompare(b);
}

function safeJson(value) {
    return JSON.stringify(value)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

export function loadLocales(localesDir) {
    const files = readdirSync(localesDir)
        .filter(name => name.endsWith('.json'))
        .sort((a, b) => compareLocaleCodes(a.slice(0, -5), b.slice(0, -5)));

    const locales = new Map();
    for (const file of files) {
        const code = file.slice(0, -5);
        const fullPath = path.join(localesDir, file);
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
        } catch (error) {
            throw new Error(`无法解析语言文件 locales/${file}: ${error.message}`);
        }
        locales.set(code, parsed);
    }

    const errors = validateLocales(locales);
    if (errors.length > 0) {
        throw new Error(`语言文件校验失败：\n${errors.map(e => `  - ${e}`).join('\n')}`);
    }
    return locales;
}

export function validateLocales(locales) {
    const errors = [];
    const base = locales.get(BASE_LOCALE);
    if (!base) {
        return [`缺少基准语言文件 locales/${BASE_LOCALE}.json`];
    }

    const chromeLocales = new Map();
    for (const [code, data] of locales) {
        const meta = data?._meta;
        if (!meta || typeof meta !== 'object') {
            errors.push(`${code}: 缺少 _meta 字段`);
        } else {
            if (typeof meta.name !== 'string' || !meta.name.trim()) {
                errors.push(`${code}: _meta.name 必须为非空字符串`);
            }
            if (typeof meta.short !== 'string' || !meta.short.trim()) {
                errors.push(`${code}: _meta.short 必须为非空字符串`);
            }
            if (typeof meta.chromeLocale !== 'string' || !CHROME_LOCALE_PATTERN.test(meta.chromeLocale)) {
                errors.push(`${code}: _meta.chromeLocale "${meta.chromeLocale}" 格式非法`);
            } else if (chromeLocales.has(meta.chromeLocale)) {
                errors.push(`${code}: _meta.chromeLocale "${meta.chromeLocale}" 与 ${chromeLocales.get(meta.chromeLocale)} 重复`);
            } else {
                chromeLocales.set(meta.chromeLocale, code);
            }
        }
        if (!data?.ui || typeof data.ui !== 'object' || Array.isArray(data.ui)) {
            errors.push(`${code}: 缺少 ui 词典对象`);
        }
        if (!data?.ext || typeof data.ext !== 'object' || Array.isArray(data.ext)) {
            errors.push(`${code}: 缺少 ext 词典对象`);
        }
    }
    if (errors.length > 0) return errors;

    const baseUiKeys = Object.keys(base.ui);
    const baseExtKeys = Object.keys(base.ext);

    // 校验基准语言格式
    const baseUiPlaceholders = new Map();
    for (const key of baseUiKeys) {
        const value = base.ui[key];
        if (typeof value === 'string') {
            if (!value.trim()) errors.push(`${BASE_LOCALE}.ui.${key}: 不能为空字符串`);
            baseUiPlaceholders.set(key, extractPlaceholders(value));
        } else if (value && typeof value === 'object' && !Array.isArray(value)) {
            const forms = Object.keys(value);
            if (!Object.prototype.hasOwnProperty.call(value, 'other')) {
                errors.push(`${BASE_LOCALE}.ui.${key}: 复数对象缺少 "other" 形式`);
            }
            for (const form of forms) {
                if (!VALID_PLURAL_FORMS.has(form)) {
                    errors.push(`${BASE_LOCALE}.ui.${key}: 非法复数键 "${form}"`);
                }
                if (typeof value[form] !== 'string' || !value[form].trim()) {
                    errors.push(`${BASE_LOCALE}.ui.${key}.${form}: 必须为非空字符串`);
                }
            }
            const refPlaceholders = extractPlaceholders(value.other || '');
            for (const form of forms) {
                const ph = extractPlaceholders(value[form]);
                if (!sameSet(ph, refPlaceholders)) {
                    errors.push(`${BASE_LOCALE}.ui.${key}.${form}: 占位符 [${ph.join(', ')}] 与 other [${refPlaceholders.join(', ')}] 不一致`);
                }
            }
            baseUiPlaceholders.set(key, refPlaceholders);
        } else {
            errors.push(`${BASE_LOCALE}.ui.${key}: 必须为字符串或复数对象`);
        }
    }

    const baseExtPlaceholders = new Map();
    for (const key of baseExtKeys) {
        if (!CHROME_KEY_PATTERN.test(key)) {
            errors.push(`${BASE_LOCALE}.ext.${key}: Chrome 扩展 key 只允许字母、数字和下划线`);
        }
        const value = base.ext[key];
        if (typeof value !== 'string' || !value.trim()) {
            errors.push(`${BASE_LOCALE}.ext.${key}: 必须为非空字符串`);
        } else {
            baseExtPlaceholders.set(key, extractPlaceholders(value));
        }
    }

    // 校验所有语言相对基准的完整性、类型、复数类别与占位符一致性
    for (const [code, data] of locales) {
        const pluralCats = requiredPluralCategories(code);
        const uiKeySet = new Set(Object.keys(data.ui));
        for (const key of baseUiKeys) {
            if (!uiKeySet.has(key)) {
                errors.push(`${code}.ui: 缺少 key "${key}"`);
                continue;
            }
            const baseVal = base.ui[key];
            const val = data.ui[key];
            const expectedPh = baseUiPlaceholders.get(key) || [];

            if (typeof baseVal === 'string') {
                if (typeof val !== 'string' || !val.trim()) {
                    errors.push(`${code}.ui.${key}: 必须为非空字符串`);
                } else {
                    const ph = extractPlaceholders(val);
                    if (!sameSet(ph, expectedPh)) {
                        errors.push(`${code}.ui.${key}: 占位符 [${ph.join(', ')}] 与基准 [${expectedPh.join(', ')}] 不一致`);
                    }
                }
            } else if (!val || typeof val !== 'object' || Array.isArray(val)) {
                errors.push(`${code}.ui.${key}: 基准为复数对象，目标也必须为复数对象`);
            } else {
                for (const form of Object.keys(val)) {
                    if (!VALID_PLURAL_FORMS.has(form)) {
                        errors.push(`${code}.ui.${key}: 非法复数键 "${form}"`);
                    }
                    if (typeof val[form] !== 'string' || !val[form].trim()) {
                        errors.push(`${code}.ui.${key}.${form}: 必须为非空字符串`);
                    } else {
                        const ph = extractPlaceholders(val[form]);
                        if (!sameSet(ph, expectedPh)) {
                            errors.push(`${code}.ui.${key}.${form}: 占位符 [${ph.join(', ')}] 与基准 [${expectedPh.join(', ')}] 不一致`);
                        }
                    }
                }
                for (const requiredCat of pluralCats) {
                    if (!Object.prototype.hasOwnProperty.call(val, requiredCat)) {
                        errors.push(`${code}.ui.${key}: 缺少该语言所需的复数形式 "${requiredCat}"`);
                    }
                }
            }
        }
        for (const key of uiKeySet) {
            if (!Object.prototype.hasOwnProperty.call(base.ui, key)) {
                errors.push(`${code}.ui: 存在基准中未定义的冗余 key "${key}"`);
            }
        }

        const extKeySet = new Set(Object.keys(data.ext));
        for (const key of baseExtKeys) {
            if (!extKeySet.has(key)) {
                errors.push(`${code}.ext: 缺少 key "${key}"`);
                continue;
            }
            const val = data.ext[key];
            if (typeof val !== 'string' || !val.trim()) {
                errors.push(`${code}.ext.${key}: 必须为非空字符串`);
            } else {
                const expectedPh = baseExtPlaceholders.get(key) || [];
                const ph = extractPlaceholders(val);
                if (!sameSet(ph, expectedPh)) {
                    errors.push(`${code}.ext.${key}: 占位符 [${ph.join(', ')}] 与基准 [${expectedPh.join(', ')}] 不一致`);
                }
            }
        }
        for (const key of extKeySet) {
            if (!Object.prototype.hasOwnProperty.call(base.ext, key)) {
                errors.push(`${code}.ext: 存在基准中未定义的冗余 key "${key}"`);
            }
        }
    }

    return errors;
}

export function renderUserscriptLocalesBlock(locales) {
    const metaObj = {};
    const localeLines = [];
    for (const [code, data] of locales) {
        metaObj[code] = {
            name: data._meta.name,
            short: data._meta.short
        };
        localeLines.push(`        ${JSON.stringify(code)}: ${safeJson(data.ui)}`);
    }
    return [
        `    const LOCALE_META = ${safeJson(metaObj)};`,
        '    const LOCALES = {',
        localeLines.join(',\n'),
        '    };'
    ].join('\n');
}

export function syncLocalesIntoSource(source, locales) {
    const pattern = /^([ \t]*\/\/ @build:locales-start\n)[\s\S]*?(^[ \t]*\/\/ @build:locales-end\n)/m;
    if (!pattern.test(source)) {
        throw new Error(`Tampermonkey.js 中找不到成对的 "${LOCALES_START_MARKER}" 与 "${LOCALES_END_MARKER}"`);
    }
    const block = renderUserscriptLocalesBlock(locales);
    return source.replace(pattern, (_, start, end) => `${start}${block}\n${end}`);
}

export function buildChromeMessages(locales) {
    const base = locales.get(BASE_LOCALE);
    const placeholderOrderByKey = new Map();
    for (const [key, value] of Object.entries(base.ext)) {
        placeholderOrderByKey.set(key, extractPlaceholders(value));
    }

    const outputs = new Map();
    for (const [, data] of locales) {
        const chromeLocale = data._meta.chromeLocale;
        const messages = {};
        for (const [key, template] of Object.entries(data.ext)) {
            const orderedNames = placeholderOrderByKey.get(key) || [];
            if (orderedNames.length === 0) {
                messages[key] = { message: template };
                continue;
            }
            const placeholders = {};
            orderedNames.forEach((name, index) => {
                placeholders[name.toLowerCase()] = { content: `$${index + 1}` };
            });
            const message = template.replace(PLACEHOLDER_PATTERN, (_, name) => `$${name.toUpperCase()}$`);
            messages[key] = { message, placeholders };
        }
        outputs.set(chromeLocale, JSON.stringify(messages, null, 2) + '\n');
    }
    return outputs;
}
