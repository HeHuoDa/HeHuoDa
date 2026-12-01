import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { androidMarker } from "../../../deploy/build-source.mjs";
import { androidBuildRecord, versionCode } from "./android-release-config.mjs";

const markerEntry =
  /^assets\/apps\/[A-Za-z0-9_-]+\/www\/static\/hehuoda-android-build\.json$/;
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function certificateDigest(value) {
  if (!/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(value ?? ""))
    throw new Error("Expected signing certificate SHA-256 is invalid");
  return value.replaceAll(":", "").toLowerCase();
}

function sdkTool({ sdk, name, args, cwd }) {
  const commands = {
    aapt2: [join(sdk, process.platform === "win32" ? "aapt2.exe" : "aapt2")],
    apksigner: ["java", "-jar", join(sdk, "lib", "apksigner.jar")],
    jar: ["jar"],
  };
  const [command, ...prefix] = commands[name];
  if (
    (name === "aapt2" && !existsSync(command)) ||
    (name === "apksigner" && !existsSync(prefix[1]))
  )
    throw new Error(`${name} is missing from Android SDK Build-Tools`);
  const result = spawnSync(command, [...prefix, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 45_000,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error?.code === "ENOENT")
    throw new Error(`${name} requires the Android SDK or JDK tool on PATH`);
  if (result.error?.code === "ETIMEDOUT") throw new Error(`${name} timed out`);
  if (result.error || result.status !== 0)
    throw new Error(`${name} rejected the APK or failed to run`);
  return result.stdout;
}

export function verifySignedApk({
  apk,
  directory,
  source,
  certificate,
  sdk,
  runTool = sdkTool,
}) {
  const run = (name, args, cwd = directory) =>
    runTool({ sdk, name, args, cwd });
  const badging = run("aapt2", ["dump", "badging", apk]);
  const info =
    /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'(?:\s|$)/m.exec(
      badging,
    );
  if (
    !info ||
    info[1] !== source.packageName ||
    info[2] !== String(source.versionCode) ||
    info[3] !== source.versionName
  )
    throw new Error(
      "APK package or version differs from the build source record",
    );

  const signing = run("apksigner", [
    "verify",
    "--print-certs",
    "--verbose",
    apk,
  ]);
  const signers = [
    ...signing.matchAll(
      /^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})\s*$/gim,
    ),
  ];
  if (signers.length !== 1 || signers[0][1].toLowerCase() !== certificate)
    throw new Error(
      "APK signing certificate differs from the approved fingerprint",
    );
  if (!/^Verified using v(?:2|3(?:\.1)?) scheme .*: true\s*$/m.test(signing))
    throw new Error(
      "APK requires a verified v2 or v3 signature to bind the packaged source record",
    );

  const entries = run("jar", ["tf", apk])
    .split(/\r?\n/)
    .filter((path) => markerEntry.test(path));
  if (entries.length !== 1)
    throw new Error(`APK requires exactly one packaged ${androidMarker}`);
  const extraction = mkdtempSync(join(directory, ".marker-"));
  try {
    run("jar", ["xf", apk, entries[0]], extraction);
    const markerPath = join(extraction, entries[0]);
    if (statSync(markerPath).size > 8192)
      throw new Error("APK build marker exceeds its size limit");
    assert.deepEqual(
      readJson(markerPath),
      source,
      "APK build marker differs from the build source record",
    );
  } finally {
    rmSync(extraction, { recursive: true, force: true });
  }
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
}

export async function archiveAndroidRelease({
  apk,
  record,
  certificateSha256,
  previousVersionCode,
  output,
  sdk,
  runTool,
}) {
  const source = androidBuildRecord(record);
  const certificate = certificateDigest(certificateSha256);
  const previous = versionCode(previousVersionCode);
  const apkName = `hehuoda-${source.versionName}-${source.versionCode}-${source.buildTime.replace(/[-:.]/g, "")}-${source.gitSha.slice(0, 12)}.apk`;
  const archiveName = `android-${source.versionCode}`;
  const target = join(output, archiveName);
  mkdirSync(output, { recursive: true });
  const lock = join(output, ".archive-lock");
  mkdirSync(lock);
  let staging;
  try {
    staging = mkdtempSync(join(output, ".pending-"));
    const copiedApk = join(staging, apkName);
    copyFileSync(apk, copiedApk);
    verifySignedApk({
      apk: copiedApk,
      directory: staging,
      source,
      certificate,
      sdk,
      runTool,
    });
    const digest = await sha256(copiedApk);
    const bytes = statSync(copiedApk).size;
    const manifest = {
      ...source,
      certificateSha256: certificate,
      apk: { file: apkName, sha256: digest, bytes },
    };
    const checksum = `${digest}  ${apkName}\n`;
    const changes = "changes.md";
    if (existsSync(target)) {
      assert.deepEqual(
        readJson(join(target, "release.json")),
        manifest,
        "Existing Android release differs from the requested archive",
      );
      assert.equal(
        readFileSync(join(target, `${apkName}.sha256`), "utf8"),
        checksum,
        "Existing checksum differs",
      );
      assert.equal(
        statSync(join(target, apkName)).size,
        bytes,
        "Existing APK size differs",
      );
      assert.equal(
        await sha256(join(target, apkName)),
        digest,
        "Existing APK checksum differs",
      );
      assert.ok(
        statSync(join(target, changes)).isFile(),
        "Existing change list is missing",
      );
      return target;
    }
    const newer = readdirSync(output).some((name) => {
      const match = /^android-([1-9][0-9]*)$/.exec(name);
      return match && Number(match[1]) >= source.versionCode;
    });
    if (source.versionCode <= previous || newer)
      throw new Error(
        "Android versionCode must increase beyond the published and archived versions",
      );

    writeFileSync(join(staging, `${apkName}.sha256`), checksum);
    writeFileSync(
      join(staging, "release.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    writeFileSync(
      join(staging, changes),
      [
        `# 禾伙搭 Android ${source.versionName}（${source.versionCode}）`,
        "",
        "## 版本变更",
        "",
        "- ",
        "",
        "## APK 独立复核",
        "",
        "- 复核人及日期",
        "- 使用的工具及版本",
        "- 独立复核的 APK SHA-256 及与发布清单的比对结果",
        "- 对应的 H5 归档、Web 镜像 ID 及双端 Git SHA、Tag、锁文件摘要比对结果",
        "",
      ].join("\n"),
    );
    renameSync(staging, target);
    staging = undefined;
    return target;
  } finally {
    try {
      if (staging) rmSync(staging, { recursive: true, force: true });
    } finally {
      rmdirSync(lock);
    }
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const options = {
    apk: { type: "string" },
    source: { type: "string" },
    "certificate-sha256": { type: "string" },
    "previous-version-code": { type: "string" },
    out: { type: "string" },
    "build-tools": { type: "string" },
  };
  try {
    const { values } = parseArgs({ options });
    if (Object.keys(options).some((key) => !values[key]))
      throw new Error(
        "Required: --apk --source --certificate-sha256 --previous-version-code --out --build-tools",
      );
    const target = await archiveAndroidRelease({
      apk: resolve(values.apk),
      record: readJson(values.source),
      certificateSha256: values["certificate-sha256"],
      previousVersionCode: values["previous-version-code"],
      output: resolve(values.out),
      sdk: resolve(values["build-tools"]),
    });
    console.log(`Verified Android release: ${target}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
