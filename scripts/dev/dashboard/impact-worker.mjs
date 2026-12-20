import { parentPort, workerData } from "node:worker_threads";
import { regressPlan } from "./regress.mjs";

if (parentPort) parentPort.postMessage(regressPlan(workerData.files, workerData.dir, workerData.expand));
