import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, [
  "--test", "--test-name-pattern=private campus simulation|Chrome campus simulation", "test/api.test.js",
], { stdio: "inherit", env: { ...process.env, CAMPUS_BROWSER_TEST: "1" } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
