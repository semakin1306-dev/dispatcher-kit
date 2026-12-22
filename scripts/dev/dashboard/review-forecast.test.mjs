import test from "node:test";
import assert from "node:assert/strict";
import { reviewForecast } from "./review-forecast.mjs";

const input={context:24000,deltaChars:8000,cleanChars:14000,balance:{need:40000,fullNeed:106237,available:220000}};
test("короткая история сохраняется, длинная переключается до первого обращения",()=>{
    assert.deepEqual(reviewForecast(input),{reason:"resume",context:24000,clean:106237,resume:40000,available:220000,isolated:false});
    const cold=reviewForecast({...input,replan:true,context:160000,deltaChars:32364});
    assert.equal(cold.resume,180278);
    assert.equal(cold.reason,"cold");
    assert.ok(cold.isolated);
    assert.equal(reviewForecast({...input,context:undefined}).reason,"unknown");
    assert.equal(reviewForecast({...input,overrun:true}).reason,"overrun");
    assert.equal(reviewForecast({...input,replan:true}).resume,106237);
    const explicit=reviewForecast({...input,requestedClean:true});
    assert.ok(explicit.isolated);
    assert.equal(explicit.reason,"requested");
    assert.equal(reviewForecast({...input,context:130000,balance:{...input.balance,available:110000}}).reason,"budget");
});
