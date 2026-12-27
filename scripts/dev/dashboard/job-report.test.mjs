import {test} from "node:test"
import assert from "node:assert/strict"
import {copiedReport,jobOutcome,reportExcerpt} from "./ui/job-report.js"
import {reviewCommand,reviewDisplay} from "./slot-history.mjs"

const review={id:"j1",task:"review",auto:true,tree:"a",status:"fail",code:0,requiresFlash:true}
const old="$ разовый агент (ревьюер модель, только чтение)"

test("ответ ревьюера с замечаниями отделён от ошибки процесса и отсутствия вердикта",()=>{
    for (const verdict of ["ВОПРОСЫ","ПРОТИВ"]) {
        const job={...review,review:{verdict}}
        assert.equal(jobOutcome(job),"ЗАМЕЧАНИЯ · "+verdict)
        assert.equal(jobOutcome({...job,code:1}),"СБОЙ РЕВЬЮ")
        assert.equal(jobOutcome({...job,status:"interrupted"}),"ПРЕРВАН")
    }
    assert.equal(jobOutcome(review),"БЕЗ ВЕРДИКТА")
    assert.equal(jobOutcome({...review,status:"ok",review:{verdict:"ЗА"}}),"ОДОБРЕНО · ЗА")
    const before=reviewDisplay({...review,reviewPreflight:true})
    assert.equal(jobOutcome({...review,...before}),"НЕ ЗАПУЩЕНО")
    assert.match(reviewCommand(before.label),/без вызова модели/)
    const both=reviewDisplay({...review,flashGate:{status:"green"},reviewInvoked:true})
    assert.match(reviewCommand(both.label),/Flash → Astra/)
})

test("выжимка исключает только строку назначения, сохраняет цитаты в замечаниях и весь вывод обычной команды",()=>{
    const answer="── ревьюер F · тест ──\r\nВЕРДИКТ: ВОПРОСЫ\r\n"+old
    const raw=old+"\r\n  (в /tmp/slot)\r\n"+answer
    const excerpt=reportExcerpt(review,raw)
    assert.ok(excerpt.endsWith(answer))
    assert.equal(excerpt.indexOf(old),excerpt.lastIndexOf(old))
    const lint={...review,task:"lint",by:"страница",auto:false,label:"Линт",code:1,cmd:"lint"}
    assert.equal(reportExcerpt(lint,raw),raw)
    const {text,count}=copiedReport(lint,{key:"a",tag:"Т1",branch:"dev/a"},raw,"10 с")
    assert.match(text,/Прогон со страницы j1: Линт/)
    assert.match(text,/Итог: УПАЛ, 10 с/)
    assert.match(text,/Команда: lint/)
    assert.equal(count,5)
    assert.doesNotMatch(copiedReport({...lint,auto:true},null,raw,"").text,/от владельца|со страницы/)
})
