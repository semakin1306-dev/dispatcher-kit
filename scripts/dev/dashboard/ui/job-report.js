// Общие подписи для копирования, окна прогона и сообщения агенту.
export function jobOutcome(j) {
    if (j.task==="review" && ["ok","fail"].includes(j.status)) {
        const vote=j.review?.verdict;
        if (j.code!=null && j.code!==0) return "СБОЙ РЕВЬЮ";
        if (vote==="ВОПРОСЫ" || vote==="ПРОТИВ") return "ЗАМЕЧАНИЯ · "+vote;
        if (vote==="ЗА" && j.status==="ok") return "ОДОБРЕНО · ЗА";
        return j.reviewStatus==="Не запущено" ? "НЕ ЗАПУЩЕНО" : "БЕЗ ВЕРДИКТА";
    }
    return ({ok:"ЗЕЛЁНЫЙ",fail:"УПАЛ",running:"ИДЁТ",cancelled:"ОТМЕНЁН",interrupted:"ПРЕРВАН",
        skipped:"ПРОПУЩЕН",queued:"В ОЧЕРЕДИ",waiting:"ОЖИДАЕТ"})[j.status] || j.status;
}

// В старых журналах первая команда называет модель по плану. Помечаем пропуск
// этой строки только в выжимке. Сам журнал и ответы ревьюеров остаются как есть.
export function reportExcerpt(j,text) {
    if (j.task!=="review") return text;
    const answer=text.search(/^(?:── ревьюер |ВЕРДИКТ:)/m);
    const end=answer<0 ? text.length : answer;
    return text.slice(0,end).replace(/^\$ разовый агент \(ревьюер(?:ы)?[^\r\n]*, только чтение\)\r?$/gm,
        "… (строка назначения ревьюера опущена)")+text.slice(end);
}

export function copiedReport(j,t,raw,duration) {
    const lines=reportExcerpt(j,raw).split(/\r?\n/).filter(l=>l.trim());
    const source=j.auto ? "Автопрогон диспетчерской" : j.by==="страница" ? "Прогон со страницы" : "Прогон";
    const details=[duration,j.peakMB && "пик памяти "+j.peakMB+" МБ"].filter(Boolean);
    const text=[
        source+(j.id ? " "+j.id : "")+": "+j.label+(j.input ? " — "+j.input : ""),
        "Слот: "+(t ? t.tag+" "+t.key+" · ветка "+t.branch : j.tree),
        "Итог: "+[jobOutcome(j),...details].join(", "),
        j.code!=null ? "Код выхода процесса: "+j.code : "",
        j.cmd ? "Команда: "+j.cmd : "",
        j.summary ? "Выжимка: "+j.summary : "",
        "--- последние строки лога ---",...lines.slice(-80)
    ].filter(Boolean).join("\n");
    return {text,count:lines.length};
}
