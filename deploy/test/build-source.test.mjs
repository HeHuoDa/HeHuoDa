import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  androidMarker,
  captureBuildSource,
  h5BuildInfo,
  lockDigest,
} from "../build-source.mjs";

test("release input requires the exact clean commit and resolves annotated tags", (t) => {
  const root = mkdtempSync(join(tmpdir(), "hehuoda-build-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "tag.gpgSign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git("init", "-q");
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(join(root, ".gitignore"), "*.json\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  git("tag", "old");
  git("commit", "--allow-empty", "-qm", "release");
  git("tag", "-am", "release", "v1");
  const sha = git("rev-parse", "HEAD");
  const source = captureBuildSource(root, { sha, tag: "v1" });
  assert.deepEqual(h5BuildInfo(source), {
    version: 1,
    gitSha: sha,
    gitTag: "v1",
    lockSha256: lockDigest(root),
    apiBaseUrl: "/api/v1",
  });
  assert.throws(
    () => captureBuildSource(root, { sha: sha.slice(0, 12) }),
    /full lowercase/,
  );
  assert.throws(
    () => captureBuildSource(root, { sha: git("rev-parse", "old") }),
    /SHA differs/,
  );
  assert.throws(() => captureBuildSource(root, { tag: "old" }), /tag differs/);
  mkdirSync(join(root, "apps/uni/src/static"), { recursive: true });
  writeFileSync(join(root, "apps/uni/src", androidMarker), "{}");
  assert.deepEqual(captureBuildSource(root, { sha, tag: "v1" }), source);
  writeFileSync(join(root, "apps/uni/src/static/untracked.json"), "{}");
  assert.throws(() => captureBuildSource(root), /ignored files/);
  writeFileSync(join(root, "other.txt"), "untracked");
  assert.throws(() => captureBuildSource(root), /clean Git worktree/);
});

test("the lockfile SHA-256 is stable across Windows and Linux checkout line endings", (t) => {
  const root = mkdtempSync(join(tmpdir(), "hehuoda-lockfile-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lock = join(root, "pnpm-lock.yaml");
  writeFileSync(lock, "first\r\nsecond\r\n");
  const windows = lockDigest(root);
  writeFileSync(lock, "first\nsecond\n");
  assert.equal(lockDigest(root), windows);
  writeFileSync(lock, "first\nchanged\n");
  assert.notEqual(lockDigest(root), windows);
});
