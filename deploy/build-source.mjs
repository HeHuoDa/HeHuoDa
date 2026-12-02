import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const commitPattern = /^[a-f0-9]{40}$/;
export const digestPattern = /^[a-f0-9]{64}$/;
export const androidMarker = "static/hehuoda-android-build.json";
const gitTagPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

export function lockDigest(root) {
  // A Windows checkout and Docker's Linux checkout must describe the same lock.
  return createHash("sha256")
    .update(
      readFileSync(join(root, "pnpm-lock.yaml"), "utf8").replaceAll(
        "\r\n",
        "\n",
      ),
    )
    .digest("hex");
}

export function validateBuildSource({ gitSha, gitTag, lockSha256 }) {
  if (typeof gitSha !== "string" || !commitPattern.test(gitSha))
    throw new Error("Release build requires a full lowercase Git SHA");
  if (
    gitTag !== null &&
    (typeof gitTag !== "string" || !gitTagPattern.test(gitTag))
  )
    throw new Error("Invalid release Git tag");
  if (typeof lockSha256 !== "string" || !digestPattern.test(lockSha256))
    throw new Error("Invalid lockfile SHA-256");
  return { gitSha, gitTag, lockSha256 };
}

export function captureBuildSource(root, { sha, tag } = {}) {
  function git(args) {
    const result = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    });
    if (result.error || result.status !== 0)
      throw new Error(`Release Git check failed (${args[0]})`);
    return result.stdout.trim();
  }

  const head = git(["rev-parse", "--verify", "HEAD^{commit}"]);
  const source = validateBuildSource({
    gitSha: sha ?? head,
    gitTag: tag ?? null,
    lockSha256: lockDigest(root),
  });
  if (source.gitSha !== head) throw new Error("Release SHA differs from HEAD");
  if (
    source.gitTag &&
    git(["rev-parse", "--verify", `refs/tags/${source.gitTag}^{commit}`]) !==
      head
  )
    throw new Error("Release Git tag differs from HEAD");
  if (
    git([
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ])
  )
    throw new Error("Release build requires a clean Git worktree");
  const ignored = git([
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--",
    "apps/uni/src",
    "packages/api-types/src",
    "packages/client-domain/src",
  ]);
  const generated = [
    "apps/uni/src/manifest.json",
    `apps/uni/src/${androidMarker}`,
  ];
  if (ignored.split("\n").some((file) => file && !generated.includes(file)))
    throw new Error("Release build found ignored files in client sources");
  return source;
}

export function h5BuildInfo(source) {
  return { version: 1, ...validateBuildSource(source), apiBaseUrl: "/api/v1" };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [operation, directory] = process.argv.slice(2);
  if (operation !== "write-h5" || !directory)
    throw new Error("Usage: build-source.mjs write-h5 <output directory>");
  const info = h5BuildInfo({
    gitSha: process.env.RELEASE_GIT_SHA,
    gitTag: process.env.RELEASE_GIT_TAG || null,
    lockSha256: process.env.RELEASE_LOCK_SHA256,
  });
  if (info.lockSha256 !== lockDigest(process.cwd()))
    throw new Error("Container lockfile differs from release build input");
  writeFileSync(join(directory, "h5-build.json"), JSON.stringify(info) + "\n", {
    flag: "wx",
  });
}
