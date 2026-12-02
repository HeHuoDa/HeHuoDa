import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  androidMarker,
  captureBuildSource,
} from "../../../deploy/build-source.mjs";
import {
  androidBuildRecord,
  androidReleaseConfig,
  androidReleaseEnv,
  appVersion,
} from "./android-release-config.mjs";

const uni = resolve(import.meta.dirname, "..");
const root = resolve(uni, "../..");
const { values } = parseArgs({
  options: { sha: { type: "string" }, tag: { type: "string" } },
});
if (!values.sha)
  throw new Error(
    "Usage: pnpm --filter @hehuoda/uni release:android --sha <full SHA> [--tag <tag>]",
  );

const source = captureBuildSource(root, values);
androidReleaseConfig(
  Object.fromEntries(
    Object.keys(androidReleaseEnv)
      .filter((key) => key in process.env)
      .map((key) => [key, process.env[key]]),
  ),
);
const existingEnv = [".env", ".env.local", ".env.production"];
if (existingEnv.some((file) => existsSync(join(uni, file))))
  throw new Error(
    "Use a dedicated Android release worktree without other Vite env files",
  );
const envPath = join(uni, ".env.production.local");
const envText = Object.entries(androidReleaseEnv)
  .map(([key, value]) => `${key}=${value}\n`)
  .join("");
if (
  existsSync(envPath) &&
  readFileSync(envPath, "utf8").replaceAll("\r\n", "\n") !== envText
)
  throw new Error(
    "Existing .env.production.local differs from the Android release profile",
  );

const pnpmCli = process.env.npm_execpath;
if (!pnpmCli) throw new Error("Start this command with pnpm run");
const env = { ...process.env, ...androidReleaseEnv };
function pnpm(args, capture = false) {
  const result = spawnSync(process.execPath, [pnpmCli, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    timeout: 600_000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0)
    throw new Error(`Android release pnpm failed (${args.at(-1)})`, {
      cause: result.error,
    });
  return result.stdout?.trim();
}

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const artifacts = join(uni, ".artifacts");
const lock = join(artifacts, "android-build.lock");
const markerPath = join(uni, "src", androidMarker);
mkdirSync(artifacts, { recursive: true });
mkdirSync(lock);
let markerCreated = false;
try {
  const record = androidBuildRecord({
    schemaVersion: 1,
    platform: "android",
    ...source,
    ...appVersion(json(join(uni, "manifest.template.json"))),
    packageName: env.UNI_ANDROID_PACKAGE_NAME,
    apiBaseUrl: env.VITE_API_BASE_URL,
    apiTimeoutMs: Number(env.VITE_API_TIMEOUT_MS),
    buildId: randomUUID(),
    buildTime: new Date().toISOString(),
    nodeVersion: process.version,
    pnpmVersion: pnpm(["--version"], true),
    compilerVersion: json(join(uni, "package.json")).devDependencies[
      "@dcloudio/vite-plugin-uni"
    ],
  });
  pnpm(["install", "--frozen-lockfile"]);
  pnpm(["--filter", "@hehuoda/uni", "check:toolchain"]);
  if (!existsSync(envPath)) writeFileSync(envPath, envText, { flag: "wx" });
  const marker = JSON.stringify(record, null, 2) + "\n";
  writeFileSync(markerPath, marker);
  markerCreated = true;
  pnpm(["--filter", "@hehuoda/uni", "build:app"]);
  assert.equal(
    readFileSync(join(uni, "dist/build/app", androidMarker), "utf8"),
    marker,
  );
  assert.deepEqual(captureBuildSource(root, values), source);
  const recordPath = join(artifacts, `android-source-${record.buildId}.json`);
  writeFileSync(recordPath, marker, { flag: "wx" });
  console.log(`Android source record: ${recordPath}`);
} catch (error) {
  if (markerCreated) rmSync(markerPath);
  throw error;
} finally {
  rmdirSync(lock);
}
