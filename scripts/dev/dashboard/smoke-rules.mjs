// smoke-rules.mjs — смоук стенда и прода (BL-0048): сравнение заголовков, а не догадки о конфиге nginx.
export const SMOKE_HEADERS = ["access-control-allow-origin", "access-control-allow-credentials", "x-frame-options", "content-security-policy"];

/**
 * Расхождения заголовков между стендом и продом по адресам.
 * @param {{stand:Object, prod:Object, headers?:string[]}} o — {url: {header: value}}
 * @returns {{diffs:Array<{url,header,stand,prod}>, same:boolean}}
 */
export function headerParity({ stand = {}, prod = {}, headers = SMOKE_HEADERS } = {}) {
    const diffs = [];
    for (const url of Object.keys(stand)) {
        const s = stand[url] || {}, p = prod[url] || {};
        for (const h of headers) {
            const a = (s[h] ?? "").trim(), b = (p[h] ?? "").trim();
            if (a !== b) diffs.push({ url, header: h, stand: a, prod: b });
        }
    }
    return { diffs, same: diffs.length === 0 };
}

/** Готовая карточка владельцу по расхождению. */
export function smokeCard(d) {
    return "стенд отвечает иначе: " + d.url + " " + d.header + " стенд=" + (d.stand || "—") + " прод=" + (d.prod || "—");
}
