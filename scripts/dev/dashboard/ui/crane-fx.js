// crane-fx.js — кран у вагона: у каждой станции своя сцена движения (стрела метёт, крюк опускается, штамп бьёт),
// и всё это живёт только пока идёт процесс. Один requestAnimationFrame на страницу двигает все видимые краны.

/** Сцена станции: возвращает {hook, jib} — смещение крюка (px) и поворот стрелы (градусы) в момент t. */
export const SCENE_MOTION = {
    repair: (t) => ({ hook: Math.abs(Math.sin(t * 2)) * 10, jib: Math.sin(t * 1.4) * 3 }),
    scan: (t) => ({ hook: 0, jib: Math.sin(t * 1.1) * 12 }),
    flask: (t) => ({ hook: 4 + Math.sin(t * 3) * 3, jib: 0 }),
    eye: (t) => ({ hook: 0, jib: Math.sin(t * 0.9) * 8 }),
    loop: (t) => ({ hook: 2, jib: (t * 90) % 360 }),
    box: (t) => ({ hook: Math.abs(Math.sin(t * 3)) * 8, jib: 0 }),
    drop: (t) => ({ hook: (t * 40) % 14, jib: 0 }),
    screen: (t) => ({ hook: Math.floor(t * 3) % 2 ? 2 : 0, jib: 0 }),
    stamp: (t) => ({ hook: Math.sin(t * 4) > 0.7 ? 9 : 0, jib: 0 }),
    rocket: (t) => ({ hook: 1, jib: Math.sin(t * 8) * 2 }),
    globe: (t) => ({ hook: 0, jib: Math.sin(t * 0.6) * 14 }),
    map: (t) => ({ hook: Math.floor(t * 2) % 3 === 0 ? 3 : 0, jib: 0 }),
};

/** Движение по классу сцены; неизвестная станция — спокойный крюк. */
export const motionFor = (cls) => SCENE_MOTION[cls] || (() => ({ hook: 0, jib: 0 }));

/** Поднять анимацию кранов: `--hook`, `--jib` на элементе, у спокойных — нули. */
export function mountCraneFx(doc = globalThis.document) {
    if (!doc || typeof doc.querySelectorAll !== "function") return { stop() {}, count: () => 0 };
    let raf = 0;
    const reduce = globalThis.matchMedia && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tick = (now = performance.now()) => {
        for (const el of doc.querySelectorAll(".cranefx")) {
            const go = el.classList.contains("go") && !reduce;
            const m = go ? motionFor(el.dataset.fx)(now / 1000) : { hook: 0, jib: 0 };
            el.style.setProperty("--hook", m.hook.toFixed(2));
            el.style.setProperty("--jib", m.jib.toFixed(2));
        }
        raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return {
        stop() {
            cancelAnimationFrame(raf);
        },
        count: () => doc.querySelectorAll(".cranefx.go").length,
    };
}
