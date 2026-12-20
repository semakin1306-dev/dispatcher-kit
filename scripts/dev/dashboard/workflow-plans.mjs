import fs from "node:fs";
import path from "node:path";
import { PROJECT } from "../slots.mjs";
import { waveChecks } from "./wave-manifest.mjs";
import { waveOf } from "./slot-move-rules.mjs";
import { workflowRows } from "./workflow-rules.mjs";

// Для CLI и пульта читаем те же назначения, что и станция. Это наличие проверок, не результат прогона.
export function workflowPlanRows(epic, tasks = PROJECT.tasks) {
    const dir = epic.orch?.path && !epic.repo && path.join(epic.orch.path, ".claude", "plans", "waves");
    let files = [];
    if (dir) {
        try { files = fs.readdirSync(dir, {withFileTypes:true}).filter(x => x.isFile()).map(x => x.name); }
        catch { /* У закрытого эпика папку могли убрать. Остаются данные реестра. */ }
    }
    function plan(s,w) {
        const item = w || s, presets = item.presets || [];
        const wave = w ? w.wave : "WV-" + waveOf(s);
        if (s.readOnly || !/^WV-\d{4}$/.test(wave)) return item;
        const names = files.filter(f => (f.startsWith(wave+"-") || f === wave+".md") && f.endsWith(".md"));
        if (!names.length) return item;
        if (names.length > 1) return {...item,planIssue:"несколько планов " + wave};
        try {
            const text = fs.readFileSync(path.join(dir,names[0]),"utf8");
            const list = waveChecks(text,wave,tasks,presets,w ? s.trainArea : s.area,item.after);
            return {...item,presets:list,fromPlan:list.length-presets.length};
        } catch { return {...item,planIssue:"проверьте манифест " + wave + " через presets --plan с --dry-run"}; }
    }
    const slots = (epic.slots || []).map(s => Array.isArray(s.wagons) ? {...s,wagons:s.wagons.map(w => plan(s,w))} : plan(s));
    return workflowRows({epic, slots, presets:Object.fromEntries(slots.map(s => [s.slot,s.presets || []])),hasOrch:!!epic.orch?.path});
}
