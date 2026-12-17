import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMachinesApi } from "./machines.mjs";
import { launchLimits } from "./launch-limits.mjs";

function setup(limitsFile) {
    let at = 100000;
    const machines = {local:{workers:2, laneMax:{db:2}, budget:{db:{env:"JEST_MAX_WORKERS",total:8,max:8,per:2}}}};
    const api = createMachinesApi({machines, limitsFile, now:()=>at,
        localLoad:()=>({at,cpu:10,memTotalGB:32,memUsedGB:3,loadAvg:[0,0,0]})});
    const view = ()=>api.pub().machines[0].limits;
    const save = limits=>api.updateLimits({id:"local",previous:view(),limits});
    return {api,view,save,leases:launchLimits(machines,{}), advance:()=>at+=60000};
}
const small = {workers:1,lanes:{db:{runners:1,total:4,per:1,max:3}}};
test("live limits preserve high-index reservations and worker leases",()=>{
    const {api,save,leases,advance} = setup();
    assert.equal(api.slotReserve("a","db"),0);
    advance();
    assert.equal(api.slotReserve("b","db"),1);
    const job = {id:"b",lane:"db"};
    assert.equal(leases.reserve(job,false).JEST_MAX_WORKERS,"8");
    save(small);
    api.slotRelease("a");
    advance();
    assert.equal(api.slotReserve("c","db"),-1);
    assert.equal(leases.available("local","db"),0);
    leases.release("b");
    api.slotRelease("b");
    assert.equal(api.slotReserve("c","db"),0);
    assert.equal(leases.reserve({...job,id:"c"},false).JEST_MAX_WORKERS,"3");
    save({...small,workers:2,lanes:{db:{...small.lanes.db,runners:2}}});
    advance();
    assert.equal(api.slotReserve("d","db"),1);
    assert.equal(leases.reserve({...job,id:"d"},true).JEST_MAX_WORKERS,"1");
});
test("limits persist, reject stale or invalid edits and reset to project values",t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"limits-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,"limits.json");
    const {api,view,save}=setup(file);
    const previous=view();
    save(small);
    assert.throws(()=>api.updateLimits({id:"local",previous,reset:true}),/изменены/);
    assert.throws(()=>save({...small,workers:0}));
    assert.throws(()=>save({...small,lanes:{db:{...small.lanes.db,max:5}}}));
    const next=setup(file);
    assert.deepEqual(next.view(),{...small,changed:true});
    next.api.updateLimits({id:"local",previous:next.view(),reset:true});
    assert.deepEqual(setup(file).view(),previous);
});
