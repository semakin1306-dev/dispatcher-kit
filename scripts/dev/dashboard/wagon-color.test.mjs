// wagon-color.test.mjs — цвет вагона по порядку в очереди поезда: первый зелёный, второй синий, и так по палитре.
// Один порядковый номер — один цвет во всех поездах, чтобы волну было видно по цвету.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WAGON_COLORS, wagonColor, wagonColorAt } from "./ui/wagon-color.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const src = (f) => readFileSync(path.join(DIR, f), "utf8");

const queue = (...waves) => waves.map((wave) => ({ wave }));

test("цвет — по порядку в очереди: первый зелёный, второй синий, третий фиолетовый", () => {
    const list = queue("WV-9001", "WV-9002", "WV-9003");
    assert.equal(wagonColor("WV-9001", list), "#16a34a");
    assert.equal(wagonColor("WV-9002", list), "#2563eb");
    assert.equal(wagonColor("WV-9003", list), "#9333ea");
    assert.notEqual(wagonColor("WV-9001", list), wagonColor("WV-9002", list));
    const seen = new Set(Array.from({ length: WAGON_COLORS.length }, (_, i) => wagonColorAt(i)));
    assert.equal(seen.size, WAGON_COLORS.length, "палитра не повторяется внутри круга");
    assert.equal(wagonColorAt(WAGON_COLORS.length), WAGON_COLORS[0], "после палитры — по кругу");
});

test("одна и та же волна в другой очереди красится по новому месту — иерархия, а не номер", () => {
    assert.equal(wagonColor("WV-9001", queue("WV-9002", "WV-9001")), WAGON_COLORS[1]);
    assert.equal(wagonColor("WV-9001", []), WAGON_COLORS[0], "нет очереди — первый цвет");
    assert.equal(wagonColor("", null), WAGON_COLORS[0], "без вагона не остаётся прозрачным");
});

test("вагон на станции берёт цвет из очереди поезда, а не цвет дерева", () => {
    const lines = src("ui/lines.js");
    assert.ok(lines.includes('style="--w:${wagonColor(tag, t.wagons)}"'), "капсула вагона красится по очереди");
    assert.doesNotMatch(lines, /class="wagchip[^"]*" style="--w:\$\{t\.color\}/, "цвет дерева у вагона не используется");
});

test("у вагона на станции нет сцен и анимаций: вагон просто стоит и переезжает", () => {
    const lines = src("ui/lines.js"), css = src("ui/dash.css");
    assert.doesNotMatch(lines, /cranefx|stationFx|craneSvg/, "кран и сцены станций убраны из разметки");
    assert.doesNotMatch(css, /cranefx|cranesvg|fxdot|fx-repair|@keyframes fx/, "сцены станций убраны из стилей");
    assert.doesNotMatch(css, /\.wagchip\.go/, "колёса вагона не крутятся");
    const line = (css.match(/\.st\.run::before\{[^}]*\}/) || [""])[0];
    assert.ok(line && !/animation/.test(line), "линия к текущей станции статична, без анимации шпал");
});
