// Chrome 扩展 UI 与后台脚本共用的轻量 i18n 工具，基于标准 chrome.i18n API。
export function t(key, substitutions = []) {
    const args = Array.isArray(substitutions) ? substitutions.map(String) : [String(substitutions)];
    return chrome.i18n.getMessage(key, args) || key;
}

export function applyI18n(root = document) {
    if (root === document && typeof chrome?.i18n?.getUILanguage === 'function') {
        document.documentElement.lang = chrome.i18n.getUILanguage();
    }
    const titleKey = document.documentElement.dataset.i18nTitle;
    if (root === document && titleKey) {
        document.title = t(titleKey);
    }
    root.querySelectorAll('[data-i18n]').forEach(el => {
        el.textContent = t(el.dataset.i18n);
    });
    root.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
        el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
    });
}
