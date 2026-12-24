import { ROOT_DIR } from "../root";
import { cpSync, mkdirSync } from "node:fs";
import path from "node:path";

const ROOT = ROOT_DIR;
mkdirSync(path.join(ROOT, "dist"), { recursive: true });
cpSync(path.join(ROOT, "apps", "client", "dist"), path.join(ROOT, "dist", "public"), { recursive: true });
