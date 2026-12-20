// Уровень определяется по фактической правке. В план и заголовок волны за понижением риска не заглядываем.
import { reviewRisky } from "./review-plan-rules.mjs";

const critical = /(?:^|[/_.-])(?:migrations?|billing|payments?|payouts?|wallet|refunds?|secrets?|credentials?|deploy|production|infra|\.github\/workflows)(?:[/_.-]|$)/i;
const privatePath = /\.(?:sql|pem|p12)$|(?:^|\/)\.env(?:\.|$)/i;
const destructive = /\b(?:drop\s+(?:table|database|column)|truncate\s+table|delete\s+from|deleteMany|dropTable|removeColumn)\b/i;
const shared = /(?:^|\/)(?:packages\/|package\.json$|(?:pnpm-lock\.yaml|yarn\.lock|package-lock\.json|go\.mod|Cargo\.lock)$|Dockerfile\b|\.gitlab-ci\.yml$|\.github\/)/i;
const access = /(?:^|\/)(?:auth|permissions?|roles?|session|oauth|rbac|acl|security)(?:[./_-]|$)/i;
const doc = /^(?:docs\/(?:[^/]+\/)*[^/]+\.md|(?:readme|changelog|contributing|license)(?:\.[\w-]+)?\.md)$/i;
const style = /\.(?:css|scss|less|sass)$/i;

export function changeRisk(files, patch, { readOnly = false, unknown = false } = {}) {
    const result = (level, reason, kind = "code") => ({
        level, reason, kind, elevated: level === "high" || level === "critical",
    });
    if (readOnly) return result("read", "разведка без изменений", "read");
    if (!files.length && !patch && !unknown) return result("none", "нет изменений", "empty");
    const opaque = unknown || !patch || /^Binary files |^GIT binary patch|^(?:(?:new|deleted) file|old|new) mode (?:100755|120000|160000)/m.test(patch);
    // В документации встречаются примеры SQL и названия прав. Файлы выката и секретов всегда проверяем отдельно.
    const sensitivePath = files.some(f => critical.test(f) || privatePath.test(f));
    if (!opaque && !sensitivePath && files.length && files.every(f => doc.test(f)))
        return result("low", "только документация", "docs");
    const edits = String(patch || "").split("\n").filter(l => /^[+-](?![+-]{2} )/.test(l)).join("\n");
    if (sensitivePath || destructive.test(edits) || /\b(?:payment|payout|refund|billing|wallet|private_key|money)\w*/i.test(edits))
        return result("critical", "деньги, данные, секреты или инфраструктура");
    if (opaque)
        return result("high", "неполный дифф, двоичный файл или изменение режима файла");
    if (files.some(f => shared.test(f) || access.test(f)) || reviewRisky(files.join("\n") + "\n" + edits))
        return result("high", "доступ, общий код или зависимости");
    if (files.length && files.every(f => style.test(f))) return result("low", "только стили", "style");
    return result("normal", "изменение кода или тестов");
}

export const riskLabel = r => "Риск " + ({read:"отсутствует",none:"не определён",low:"низкий",normal:"обычный",high:"высокий",critical:"критический"})[r.level] + " · " + r.reason;

export async function releaseRisk(git, dir, range = "main..staging") {
    const args = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv"];
    const [names, patch] = await Promise.all([git(dir,[...args,"--name-only","-z",range],60000,true),
        git(dir,[...args,"-U0",range],60000,true)]);
    return changeRisk((names.out || "").split("\0").filter(Boolean),patch.out,{unknown:!names.ok || !patch.ok});
}

export function fullRunGate(risk, summary, sha, configured) {
    if (!configured) return null;
    const current = !!sha && summary?.sha === sha;
    const failed = current && (summary.fail > 0 || summary.outcome === "failed" || summary.status === "fail");
    const passed = current && !failed && summary.passed === true && (!summary.outcome || summary.outcome === "passed") &&
        (!summary.status || summary.status === "done") && !summary.skipped && !summary.notrun && !summary.running && !summary.paused;
    const pending = current && (summary.status === "running" || summary.running > 0 || !!summary.paused);
    return {ok: passed ? true : failed || pending || risk.elevated ? false : null,
        detail: passed ? "полный прогон подтверждён" : !current ? "нет полного прогона на текущем staging" :
            "полный прогон — " + (summary.outcome || summary.status || "нет результата")};
}
