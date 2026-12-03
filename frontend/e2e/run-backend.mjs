import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const dbPath = path.join(os.tmpdir(), "pragatishala-playwright-e2e.db");
function cleanupTempDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(`${dbPath}${suffix}`, { force: true });
    } catch {
      // Ignore transient file-lock errors during shutdown.
    }
  }
}

cleanupTempDb();

const backendDir = path.resolve(import.meta.dirname, "../../backend");
const databaseUrl = `sqlite+aiosqlite:///${dbPath.replaceAll("\\", "/")}`;

const child = spawn(
  "uv",
  ["run", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"],
  {
    cwd: backendDir,
    stdio: "inherit",
    env: {
      ...process.env,
      PRAGATISHALA_DATABASE_URL: databaseUrl,
      PRAGATISHALA_JWT_SECRET_KEY:
        process.env.PRAGATISHALA_JWT_SECRET_KEY ?? "playwright-e2e-signing-key-9f3k8m2v7x4q1z6p",
      PRAGATISHALA_AI_PROVIDER: "rule_based",
      PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE: "100",
      PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE: "100",
    },
  },
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

child.on("exit", (code) => {
  cleanupTempDb();
  process.exit(code ?? 0);
});
