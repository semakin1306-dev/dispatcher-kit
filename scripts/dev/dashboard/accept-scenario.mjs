// Блок в плане волны — данные. Не запускаем команды из него и не пишем поверх существующей спеки.
export function scenarioSource(plan) {
    const raw = /^```accept-playwright\s*\n([\s\S]*?)^```\s*$/m.exec(plan)?.[1];
    if (!raw) return "";
    const rows = JSON.parse(raw), seen = new Set();
    if (!Array.isArray(rows) || !rows.length || rows.length > 40) throw Error("Нужны 1–40 сценариев");
    const q = JSON.stringify;
    const tests = rows.map(({ id, path, selector, text, visual, fill, ready }) => {
        if (!/^i\d{1,3}[a-z]?$/.test(id) || seen.has(id) || typeof path !== "string" ||
            !/^\/(?!\/)/.test(path) || /[\\\s]/.test(path) || !selector || typeof selector !== "string" || !text || typeof text !== "string" ||
            (visual !== undefined && !/^i\d{1,3}[a-z]?$/.test(visual))) throw Error("Проверьте сценарий " + id);
        seen.add(id);
        const title = "[" + id + "] " + (visual ? "[кадр " + visual + "] " : "") + text;
        const steps = [
            'test(' + q(title) + ', async ({ page }) => {',
            '  const stand = process.env.DISPATCHER_STAND_URL',
            '  if (!stand) throw Error("Не задан стенд")',
            '  await page.goto(new URL(' + q(path) + ', stand).href)',
        ];
        if (ready) {
            if (typeof ready !== "string") throw Error("Проверьте селектор готовности");
            steps.push('  await expect(page.locator(' + q(ready) + ')).toBeVisible({ timeout: 30000 })');
        }
        if (fill) {
            if (typeof fill.selector !== "string" || typeof fill.value !== "string") throw Error("Проверьте поле");
            steps.push('  await page.locator(' + q(fill.selector) + ').fill(' + q(fill.value) + ')',
                '  await page.locator(' + q(fill.selector) + ').blur()');
        }
        steps.push('  const target = page.locator(' + q(selector) + ')', '  await expect(target).toBeVisible()',
            '  await expect(target).toHaveText(' + q(text) + ')', '})');
        return steps.join("\n");
    });
    return ['import { test, expect } from "@playwright/test"', ...tests].join("\n\n");
}
