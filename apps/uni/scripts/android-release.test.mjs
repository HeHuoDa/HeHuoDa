import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { archiveAndroidRelease } from "./archive-android-release.mjs";
import { androidReleaseConfig } from "./android-release-config.mjs";

const certificate = "c".repeat(64);
const source = {
  schemaVersion: 1,
  platform: "android",
  gitSha: "a".repeat(40),
  gitTag: null,
  lockSha256: "b".repeat(64),
  versionName: "0.0.4",
  versionCode: 5,
  packageName: "hehuoda.app",
  apiBaseUrl: "https://hehuoda.xyz/api/v1",
  apiTimeoutMs: 5000,
  buildId: "6827eaf4-2a82-4bd4-b1f7-6f4055b01be0",
  buildTime: "2026-12-01T07:00:00.000Z",
  nodeVersion: "v24.15.0",
  pnpmVersion: "10.30.3",
  compilerVersion: "3.0.0-5020620260917001",
};
const marker = "assets/apps/__UNI__ABC/www/static/hehuoda-android-build.json";

function fixture(t, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "hehuoda-apk-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const apk = join(root, "signed.apk");
  writeFileSync(apk, "abc");
  return {
    apk,
    output: join(root, "releases"),
    sdk: join(root, "missing-sdk"),
    record: source,
    certificateSha256: certificate,
    previousVersionCode: 4,
    runTool({ name, args, cwd }) {
      switch (name) {
        case "aapt2":
          return `package: name='${changes.packageName ?? source.packageName}' versionCode='${changes.versionCode ?? source.versionCode}' versionName='${source.versionName}'\n`;
        case "apksigner":
          return `Verified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate SHA-256 digest: ${changes.certificate ?? certificate}\n`;
        case "jar":
          if (args[0] === "tf") return changes.list ?? marker;
          mkdirSync(dirname(join(cwd, marker)), { recursive: true });
          writeFileSync(
            join(cwd, marker),
            JSON.stringify(changes.marker ?? source),
          );
          return "";
        default:
          assert.fail(`unexpected tool ${name}`);
      }
    },
  };
}

test("production Android refuses a different API base", () => {
  assert.throws(
    () => androidReleaseConfig({ VITE_API_BASE_URL: "/api/v1" }),
    /VITE_API_BASE_URL/,
  );
  assert.throws(
    () =>
      androidReleaseConfig({
        VITE_API_BASE_URL: "https://api.example.com/api/v1",
      }),
    /production package, API and timeout/,
  );
});

test("archive hashes the verified copy and allows exact reuse while rejecting a damaged archive", async (t) => {
  const options = fixture(t);
  const target = await archiveAndroidRelease(options);
  assert.equal(target, join(options.output, "android-5"));
  const manifest = JSON.parse(readFileSync(join(target, "release.json")));
  assert.equal(manifest.gitSha, source.gitSha);
  assert.equal(manifest.certificateSha256, certificate);
  assert.equal(
    manifest.apk.file,
    "hehuoda-0.0.4-5-20261201T070000000Z-aaaaaaaaaaaa.apk",
  );
  assert.equal(
    manifest.apk.sha256,
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(manifest.apk.bytes, 3);
  const changes = join(target, "changes.md");
  writeFileSync(changes, "Independent APK review");
  assert.equal(await archiveAndroidRelease(options), target);
  assert.equal(readFileSync(changes, "utf8"), "Independent APK review");
  writeFileSync(options.apk, "xyz");
  await assert.rejects(
    archiveAndroidRelease(options),
    /Existing Android release differs/,
  );
  writeFileSync(options.apk, "abc");
  writeFileSync(join(target, manifest.apk.file), "xyz");
  await assert.rejects(
    archiveAndroidRelease(options),
    /Existing APK checksum differs/,
  );
  assert.deepEqual(readdirSync(options.output), ["android-5"]);
});

test("archive rejects the wrong identity, old builds, missing tools and non-increasing codes", async (t) => {
  const cases = [
    [{ certificate: "a".repeat(64) }, {}, /certificate differs/],
    [{ packageName: "app.other" }, {}, /package or version/],
    [{ versionCode: 6 }, {}, /package or version/],
    [
      { list: "assets/apps/__UNI__ABC/www/manifest.json" },
      {},
      /requires exactly one/,
    ],
    [
      { marker: { ...source, gitSha: "d".repeat(40) } },
      {},
      /build marker differs/,
    ],
    [{}, { runTool: undefined }, /aapt2 is missing/],
    [
      {},
      {
        runTool: () => {
          throw new Error("aapt2 timed out");
        },
      },
      /timed out/,
    ],
    [{}, { previousVersionCode: 5 }, /versionCode must increase/],
  ];
  for (const [changes, overrides, error] of cases) {
    const options = { ...fixture(t, changes), ...overrides };
    await assert.rejects(archiveAndroidRelease(options), error);
    assert.deepEqual(readdirSync(options.output), []);
  }
  const options = fixture(t);
  mkdirSync(join(options.output, "android-6"), { recursive: true });
  await assert.rejects(
    archiveAndroidRelease(options),
    /versionCode must increase/,
  );
  assert.deepEqual(readdirSync(options.output), ["android-6"]);
});
