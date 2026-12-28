import { dirname } from "node:path";

/**
 * PATH for tests that run scripts/*.sh with a fake kiro-cli. The scripts call `node`, so the directory of the
 * running node must be on PATH: on GitHub runners node lives in the tool cache, not in /usr/bin.
 * TEST_SYSTEM_PATH replaces the system dirs (used by `npm run test:ci-env` to hide a system-wide node).
 */
export const SYSTEM_DIRS = process.env.TEST_SYSTEM_PATH ?? "/usr/bin:/bin";
export const scriptPath = (...front: string[]) => [...front, dirname(process.execPath), SYSTEM_DIRS].join(":");
