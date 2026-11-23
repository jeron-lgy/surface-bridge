const SurfaceLocale = (() => {
    function t(key, values) {
        if (typeof i18next !== "undefined" && i18next.exists(key)) return i18next.t(key, {...values, interpolation:{escapeValue:false}});
        // Node tests run outside Eagle. Use the original Chinese copy in that environment.
        const language = typeof eagle === "undefined" || /^zh[-_]CN/i.test(eagle.app.locale) ? "zh_CN" : "en";
        const catalog = require("./_locales/" + language + ".json");
        const template = key.split(".").reduce((node, part) => node?.[part], catalog) ?? key;
        return template.replace(/{{(\w+)}}/g, (match, name) => values?.[name] ?? match);
    }
    function apply(doc) {
        doc.documentElement.lang = String(eagle.app.locale || "en").replace("_", "-");
        for (const node of doc.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
        for (const node of doc.querySelectorAll("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder);
    }
    function visibility(detail) {
        const slot = /^已切到 (.+) 的新材质槽$/s.exec(detail);
        if (slot) return t("plugin.materialSlot", {object:slot[1]});
        if (detail === "已保存在材质列表，可在材质下拉框选择") return t("plugin.materialList");
        return detail;
    }
    return {t, apply, visibility};
})();
if (typeof module !== "undefined") module.exports = SurfaceLocale;
