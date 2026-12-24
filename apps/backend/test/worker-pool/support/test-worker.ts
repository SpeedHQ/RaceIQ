import { parentPort } from "node:worker_threads";
import { serveWorkerJobs } from "../../../src/worker-pool/serve";
import { testJobs } from "./test-jobs";

serveWorkerJobs({ port: parentPort!, jobs: testJobs, ready: Promise.resolve(), prepareLap: () => Promise.resolve() });
