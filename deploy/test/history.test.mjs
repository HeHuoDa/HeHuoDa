import assert from "node:assert/strict";
import { test } from "node:test";
import {
  successfulHistory,
  cleanRetired,
  managedReleaseDirectory,
  pathsOverlap,
  retryPendingRetention,
  RETENTION_PENDING_FILE,
} from "../history.mjs";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function retentionFixture(t) {
  const base = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-ret-review10-")),
  );
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const stateDir = join(base, "state");
  mkdirSync(stateDir);
  const projectName = "hehuoda-deploy";
  const pending = join(stateDir, RETENTION_PENDING_FILE);
  return {
    base,
    stateDir,
    pending,
    options: { stateDir, projectName },
    run: () => assert.fail("unexpected Docker invocation"),
    record(sha, ...parts) {
      const releaseDirectory = join(base, "releases", ...parts);
      mkdirSync(releaseDirectory, { recursive: true });
      return { sha, releaseDirectory };
    },
    enqueue(...records) {
      writeFileSync(
        pending,
        JSON.stringify(
          records.map((record) => ({
            ...record,
            deployRoot: base,
            project: projectName,
          })),
        ),
      );
    },
    queuedPaths() {
      return JSON.parse(readFileSync(pending, "utf8")).map(
        (entry) => entry.releaseDirectory,
      );
    },
  };
}

test("Review 10 C: dot-prefixed descendants are protected in fresh and pending cleanup", (t) => {
  const f = retentionFixture(t);
  const outer = f.record("old", "outer");
  const active = f.record("active", "outer", "..active");
  const options = { ...f.options, protectedRecords: [active] };
  cleanRetired(outer, [], f.run, f.base, options);
  assert.ok(existsSync(active.releaseDirectory));
  assert.deepEqual(f.queuedPaths(), [outer.releaseDirectory]);
  retryPendingRetention(f.stateDir, [], f.run, f.base, options);
  assert.ok(existsSync(active.releaseDirectory));
  assert.deepEqual(f.queuedPaths(), [outer.releaseDirectory]);
  assert.equal(
    managedReleaseDirectory(active.releaseDirectory, f.base),
    active.releaseDirectory,
  );
  const dotRun = f.record("dot", "..runs");
  assert.equal(
    managedReleaseDirectory(dotRun.releaseDirectory, f.base),
    dotRun.releaseDirectory,
  );

  // Sibling prefix (`a` vs `ab`) must not overlap, so `a` is deleted and `ab` is kept.
  const fSib = retentionFixture(t);
  const sibA = fSib.record("1".repeat(40), "a");
  const sibAB = fSib.record("2".repeat(40), "ab");
  cleanRetired(sibA, [sibAB], fSib.run, fSib.base, fSib.options);
  assert.equal(existsSync(sibA.releaseDirectory), false);
  assert.equal(existsSync(sibAB.releaseDirectory), true);

  // Trailing slash, `.` segment, double slash, and simulated Windows case-only difference overlap.
  assert.equal(
    pathsOverlap(
      join(f.base, "releases", "outer") + "/",
      join(f.base, "releases", ".", "outer"),
      "linux",
    ),
    true,
  );
  assert.equal(
    pathsOverlap("/opt/Releases/A", "/opt/releases/a", "win32"),
    true,
  );
  assert.equal(
    pathsOverlap("/opt/Releases/A", "/opt/releases/a", "linux"),
    false,
  );
});

test("Review 10 D: both cleanup entrances isolate root, queue path, read and write errors", (t) => {
  const f = retentionFixture(t);
  const retired = f.record("old", "retired");
  const kept = { ...f.record("new", "kept"), imageIds: { api: "shared" } };
  retired.imageIds = kept.imageIds;
  const warnings = [];
  t.mock.method(console, "warn", (line) => warnings.push(line));
  const missing = join(f.base, "missing");
  const checkWarning = (action, pattern) => {
    const start = warnings.length;
    assert.doesNotThrow(action);
    assert.ok(
      warnings
        .slice(start)
        .some((line) => line.includes("status=io-error") && pattern.test(line)),
      warnings.slice(start).join("\n"),
    );
  };
  checkWarning(
    () => retryPendingRetention({}, [], f.run, f.base, f.options),
    /ERR_INVALID_ARG_TYPE/,
  );
  const deniedRead = () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  checkWarning(
    () =>
      retryPendingRetention(f.stateDir, [], f.run, f.base, {
        ...f.options,
        readFileSync: deniedRead,
      }),
    /EACCES/,
  );
  checkWarning(
    () =>
      cleanRetired(retired, [kept], f.run, f.base, {
        ...f.options,
        readFileSync: deniedRead,
      }),
    /EACCES/,
  );
  checkWarning(
    () =>
      cleanRetired(retired, [kept], f.run, f.base, {
        ...f.options,
        realpathSync() {
          throw Object.assign(new Error("root access denied"), {
            code: "EACCES",
          });
        },
      }),
    /EACCES/,
  );

  f.enqueue(retired);
  const original = readFileSync(f.pending, "utf8");
  checkWarning(
    () => retryPendingRetention(f.stateDir, [], f.run, missing, f.options),
    /ENOENT/,
  );
  assert.doesNotThrow(() =>
    cleanRetired(retired, [], f.run, missing, f.options),
  );
  assert.ok(
    warnings.some((line) => line.includes("reason=missing-deploy-root")),
  );
  mkdirSync(f.pending + ".tmp");
  checkWarning(
    () => cleanRetired(retired, [kept], f.run, f.base, f.options),
    /EISDIR|EACCES|EPERM/,
  );
  assert.equal(readFileSync(f.pending, "utf8"), original);
  assert.ok(existsSync(retired.releaseDirectory));
});

test("Review 10 F: protected retired runs keep their queue entries until the shared resource is released", (t) => {
  const f = retentionFixture(t);
  const warnings = [];
  t.mock.method(console, "warn", (line) => warnings.push(line));
  const first = f.record("same", "same", "1-1");
  const kept = f.record("same", "same", "2-1");
  const third = f.record("other", "other");
  const independent = f.record("independent", "independent");
  const olderIdentity = { ...kept, sha: "different" };
  // Same-SHA sibling directory without shared imageIds still stays protected and queued.
  f.enqueue(first);
  retryPendingRetention(f.stateDir, [kept], f.run, f.base, f.options);
  assert.deepEqual(f.queuedPaths(), [first.releaseDirectory]);
  const queuedSameSha = JSON.parse(readFileSync(f.pending, "utf8"));
  assert.equal(queuedSameSha[0].protectedReason, "retained-resource-protected");
  assert.ok(
    warnings.some(
      (line) =>
        line.includes("reason=retained-resource-protected") &&
        line.includes("sha=same"),
    ),
  );
  first.imageIds = kept.imageIds = third.imageIds = { api: "shared" };
  f.enqueue(first, kept, independent, olderIdentity);
  retryPendingRetention(f.stateDir, [kept], f.run, f.base, f.options);
  assert.deepEqual(f.queuedPaths(), [
    first.releaseDirectory,
    kept.releaseDirectory,
  ]);
  f.enqueue(first);
  assert.equal(existsSync(independent.releaseDirectory), false);
  cleanRetired(third, [kept], f.run, f.base, f.options);
  assert.deepEqual(f.queuedPaths(), [
    first.releaseDirectory,
    third.releaseDirectory,
  ]);
  const queuedAfterClean = JSON.parse(readFileSync(f.pending, "utf8"));
  assert.equal(
    queuedAfterClean.find((e) => e.releaseDirectory === third.releaseDirectory)
      ?.protectedReason,
    "retained-resource-protected",
  );
  retryPendingRetention(f.stateDir, [], f.run, f.base, f.options);
  assert.equal(existsSync(f.pending), false);
  assert.equal(existsSync(first.releaseDirectory), false);
  assert.equal(existsSync(third.releaseDirectory), false);
  assert.ok(existsSync(kept.releaseDirectory));
});

test("successful history retains three unique verified versions and promotes explicit rollback", () => {
  const record = (n) => ({
    sha: String(n).repeat(40),
    releaseDirectory: `/managed/releases/${n}`,
    images: { api: `api:${n}`, web: `web:${n}` },
  });
  const one = record(1),
    two = record(2),
    three = record(3),
    four = record(4);
  assert.deepEqual(successfulHistory(two, one), [two, one]);
  const previous = { ...three, history: [three, two, one] };
  assert.deepEqual(successfulHistory(four, previous), [four, three, two]);
  assert.deepEqual(successfulHistory(two, previous), [two, three, one]);
  assert.equal(previous.history.length, 3);

  const sha = "5".repeat(40);
  const closed = { sha, configurationHash: "a".repeat(64) };
  const opened = { sha, configurationHash: "b".repeat(64) };
  assert.deepEqual(successfulHistory(opened, closed), [opened, closed]);
});

test("retention removes only recorded canonical release directories and protects backups and unknown data", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hehuoda-retention-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const records = [1, 2, 3, 4].map((n) => {
    const directory = join(base, "releases", String(n));
    mkdirSync(directory, { recursive: true });
    return { sha: String(n).repeat(40), releaseDirectory: directory };
  });
  mkdirSync(join(base, "backups"));
  writeFileSync(join(base, "backups", "protected.dump"), "backup");
  mkdirSync(join(base, "releases", "unmanaged"));
  assert.throws(() => managedReleaseDirectory(join(base, "backups"), base));
  assert.throws(() => managedReleaseDirectory(join(base, "releases"), base));
  cleanRetired(
    { ...records[2], history: [records[2], records[1], records[0]] },
    [records[3], records[2], records[1]],
    () => {
      throw new Error("No docker removal expected");
    },
    base,
  );
  assert.equal(existsSync(records[0].releaseDirectory), false);
  assert.equal(existsSync(records[1].releaseDirectory), true);
  assert.equal(existsSync(join(base, "backups", "protected.dump")), true);
  assert.equal(existsSync(join(base, "releases", "unmanaged")), true);
});

test("successfulHistory drops null/malformed entries and handles non-array previous.history", () => {
  const current = { sha: "2".repeat(40), configurationHash: "b".repeat(64) };
  assert.deepEqual(
    successfulHistory(current, {
      sha: "1".repeat(40),
      history: [null, { sha: "" }, "bad", 42],
    }),
    [current, { sha: "1".repeat(40) }],
  );
  assert.deepEqual(
    successfulHistory(current, {
      sha: "1".repeat(40),
      history: { corrupt: true },
    }),
    [current, { sha: "1".repeat(40) }],
  );
});

test("cleanRetired persists failed cleanup to retention-pending.json and retryPendingRetention clears it once resolved", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hehuoda-ret-pend-")));
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const oldSha = "1".repeat(40);
  const newSha = "2".repeat(40);
  const oldDir = join(base, "releases", oldSha);
  const newDir = join(base, "releases", newSha);
  mkdirSync(oldDir, { recursive: true });
  mkdirSync(newDir, { recursive: true });

  const oldRecord = {
    sha: oldSha,
    releaseDirectory: oldDir,
    delivery: "archive",
    images: { api: `api:${oldSha}`, web: `web:${oldSha}` },
    imageIds: {
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    },
  };
  const newRecord = { sha: newSha, releaseDirectory: newDir };

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  t.after(() => {
    console.warn = origWarn;
  });

  let blockRm = true;
  const docker = (args) => {
    if (args[0] === "image" && args[1] === "ls") return "sha256:present";
    if (args[0] === "image" && args[1] === "inspect") {
      return args.at(-1).startsWith("api:")
        ? oldRecord.imageIds.api
        : oldRecord.imageIds.web;
    }
    if (args[0] === "image" && args[1] === "rm") {
      if (blockRm) throw new Error("EACCES: cannot remove image");
      return "";
    }
    return "";
  };

  cleanRetired(oldRecord, [newRecord], docker, base, {
    stateDir,
    projectName: "hehuoda-deploy",
  });
  const pendingPath = join(stateDir, RETENTION_PENDING_FILE);
  assert.equal(existsSync(pendingPath), true);
  assert.equal(existsSync(oldDir), true);
  assert.ok(
    warnings.some(
      (line) =>
        line.includes("phase=retention status=cleanup-deferred") &&
        line.includes(oldDir),
    ),
  );

  blockRm = false;
  retryPendingRetention(stateDir, [newRecord], docker, base, {
    projectName: "hehuoda-deploy",
  });
  assert.equal(existsSync(pendingPath), false);
  assert.equal(existsSync(oldDir), false);
});

test("Major 5: retryPendingRetention protects in-flight candidate by sha, path, and images without deleting it", (t) => {
  const base = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-ret-inflight-")),
  );
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const shaCand = "1".repeat(40);
  const shaPathMatch = "2".repeat(40);
  const shaSharedImg = "3".repeat(40);
  const shaUnrelated = "4".repeat(40);
  const shaCur = "5".repeat(40);
  const candDir = join(base, "releases", shaCand);
  const sharedImgDir = join(base, "releases", shaSharedImg);
  const unrelatedDir = join(base, "releases", shaUnrelated);
  const curDir = join(base, "releases", shaCur);
  for (const d of [candDir, sharedImgDir, unrelatedDir, curDir])
    mkdirSync(d, { recursive: true });

  const sharedImage = `api:${shaCand}`;
  const sharedImageId = `sha256:${"a".repeat(64)}`;
  const pendingPath = join(stateDir, RETENTION_PENDING_FILE);
  writeFileSync(
    pendingPath,
    JSON.stringify([
      {
        sha: shaCand,
        releaseDirectory: candDir,
        deployRoot: base,
        project: "hehuoda-deploy",
        delivery: "archive",
        images: { api: sharedImage, web: `web:${shaCand}` },
        imageIds: { api: sharedImageId, web: `sha256:${"b".repeat(64)}` },
      },
      {
        sha: shaPathMatch,
        releaseDirectory: candDir,
        deployRoot: base,
        project: "hehuoda-deploy",
      },
      {
        sha: shaSharedImg,
        releaseDirectory: sharedImgDir,
        deployRoot: base,
        project: "hehuoda-deploy",
        delivery: "archive",
        images: { api: sharedImage, web: `web:${shaSharedImg}` },
        imageIds: { api: sharedImageId, web: `sha256:${"c".repeat(64)}` },
      },
      {
        sha: shaUnrelated,
        releaseDirectory: unrelatedDir,
        deployRoot: base,
        project: "hehuoda-deploy",
        delivery: "archive",
        images: { api: `api:${shaUnrelated}`, web: `web:${shaUnrelated}` },
        imageIds: {
          api: `sha256:${"d".repeat(64)}`,
          web: `sha256:${"e".repeat(64)}`,
        },
      },
    ]),
  );

  const removedImages = [];
  const docker = (args) => {
    if (args[0] === "image" && args[1] === "ls") return "sha256:present";
    if (args[0] === "image" && args[1] === "inspect") {
      if (args.at(-1) === sharedImage) return sharedImageId;
      if (args.at(-1) === `api:${shaUnrelated}`)
        return `sha256:${"d".repeat(64)}`;
      if (args.at(-1) === `web:${shaUnrelated}`)
        return `sha256:${"e".repeat(64)}`;
      return `sha256:${"c".repeat(64)}`;
    }
    if (args[0] === "image" && args[1] === "rm") {
      removedImages.push(args[2]);
      return "";
    }
    return "";
  };

  retryPendingRetention(
    stateDir,
    [{ sha: shaCur, releaseDirectory: curDir }],
    docker,
    base,
    {
      projectName: "hehuoda-deploy",
      protectedRecords: [
        {
          sha: shaCand,
          releaseDirectory: candDir,
          images: { api: sharedImage, web: `web:${shaCand}` },
          imageIds: { api: sharedImageId, web: `sha256:${"b".repeat(64)}` },
        },
      ],
    },
  );

  // Whole-record protection: candidate dir and shared-image record (both its dir and web image)
  // are untouched, while the truly unrelated retired dir and images are cleaned.
  assert.equal(existsSync(candDir), true);
  assert.equal(existsSync(sharedImgDir), true);
  assert.equal(existsSync(unrelatedDir), false);
  assert.deepEqual(removedImages, [
    `api:${shaUnrelated}`,
    `web:${shaUnrelated}`,
  ]);
  const remaining = JSON.parse(readFileSync(pendingPath, "utf8"));
  assert.equal(remaining.length, 3);
});

test("Major 6 & Minor 2: corrupt retention-pending.json fails open with warning, preserves malformed/unowned entries, and merges without overwriting context", (t) => {
  const base = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-ret-corrupt-")),
  );
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  t.after(() => {
    console.warn = origWarn;
  });

  const pendingPath = join(stateDir, RETENTION_PENDING_FILE);
  // 1. Corrupt JSON -> fail-open, file untouched, warning logged.
  writeFileSync(pendingPath, "{");
  retryPendingRetention(stateDir, [], () => "", base, {
    projectName: "hehuoda-deploy",
  });
  assert.equal(readFileSync(pendingPath, "utf8"), "{");
  assert.ok(
    warnings.some(
      (line) =>
        line.includes("status=corrupt-pending") && line.includes(pendingPath),
    ),
  );

  // 2. Entry-level malformed record & missing deployRoot/project ownership -> preserved, not silently dropped.
  warnings.length = 0;
  const shaMissingOwner = "5".repeat(40);
  const shaClean = "6".repeat(40);
  const missingOwnerDir = join(base, "releases", shaMissingOwner);
  const cleanDir = join(base, "releases", shaClean);
  mkdirSync(missingOwnerDir, { recursive: true });
  mkdirSync(cleanDir, { recursive: true });
  writeFileSync(
    pendingPath,
    JSON.stringify([
      { releaseDirectory: join(base, "releases", "bad-no-sha") },
      { sha: shaMissingOwner, releaseDirectory: missingOwnerDir },
      {
        sha: shaClean,
        releaseDirectory: cleanDir,
        deployRoot: base,
        project: "hehuoda-deploy",
      },
    ]),
  );
  retryPendingRetention(stateDir, [], () => "", base, {
    projectName: "hehuoda-deploy",
  });
  assert.equal(existsSync(missingOwnerDir), true);
  assert.equal(existsSync(cleanDir), false);
  const afterRetry = JSON.parse(readFileSync(pendingPath, "utf8"));
  assert.equal(afterRetry.length, 2);
  assert.ok(warnings.some((l) => l.includes("reason=malformed-entry")));
  assert.ok(warnings.some((l) => l.includes("reason=unknown-ownership")));

  // 3. Merging same directory with different projects preserves both, and same context preserves images + latest reason.
  rmSync(pendingPath, { force: true });
  const sharedDir = join(base, "releases", "shared");
  mkdirSync(sharedDir, { recursive: true });
  const shaA = "7".repeat(40);
  writeFileSync(
    pendingPath,
    JSON.stringify([
      {
        sha: shaA,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: "other-project",
        images: { api: "other/api:1" },
        lastError: "old-other",
      },
      {
        sha: shaA,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: "hehuoda-deploy",
        images: { api: `api:${shaA}` },
        lastError: "first-error",
      },
    ]),
  );
  const failingDocker = (args) => {
    if (args[0] === "image" && args[1] === "inspect")
      return `sha256:${"a".repeat(64)}`;
    if (args[0] === "image" && args[1] === "rm") throw new Error("still-busy");
    return "";
  };
  cleanRetired(
    {
      sha: shaA,
      releaseDirectory: sharedDir,
      delivery: "archive",
      images: { web: `web:${shaA}` },
      imageIds: { web: `sha256:${"a".repeat(64)}` },
    },
    [{ sha: "8".repeat(40), releaseDirectory: join(base, "releases", "8") }],
    failingDocker,
    base,
    { stateDir, projectName: "hehuoda-deploy" },
  );
  const merged = JSON.parse(readFileSync(pendingPath, "utf8"));
  assert.equal(merged.length, 2);
  const otherEntry = merged.find((e) => e.project === "other-project");
  const ownEntry = merged.find((e) => e.project === "hehuoda-deploy");
  assert.ok(otherEntry);
  assert.equal(ownEntry.images.api, `api:${shaA}`);
  assert.equal(ownEntry.images.web, `web:${shaA}`);
  assert.equal(ownEntry.lastError, "still-busy");
});

test("Major 4: ancestor/descendant path overlap and imageId-only hits protect the entire record", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hehuoda-ret-m4-")));
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const outerSha = "1".repeat(40);
  const innerSha = "2".repeat(40);
  const imgOnlySha = "3".repeat(40);
  const candSha = "4".repeat(40);
  const outerDir = join(base, "releases", "outer");
  const innerDir = join(outerDir, "inner");
  const imgOnlyDir = join(base, "releases", imgOnlySha);
  mkdirSync(innerDir, { recursive: true });
  mkdirSync(imgOnlyDir, { recursive: true });
  writeFileSync(join(innerDir, "keep.txt"), "protected-child");
  writeFileSync(join(imgOnlyDir, "keep.txt"), "protected-by-image-id");

  const sharedId = `sha256:${"f".repeat(64)}`;
  const pendingPath = join(stateDir, RETENTION_PENDING_FILE);
  writeFileSync(
    pendingPath,
    JSON.stringify([
      {
        sha: outerSha,
        releaseDirectory: outerDir,
        deployRoot: base,
        project: "hehuoda-deploy",
      },
      {
        sha: imgOnlySha,
        releaseDirectory: imgOnlyDir,
        deployRoot: base,
        project: "hehuoda-deploy",
        delivery: "archive",
        images: { api: `old-api:${imgOnlySha}`, web: `old-web:${imgOnlySha}` },
        imageIds: { api: sharedId, web: `sha256:${"9".repeat(64)}` },
      },
    ]),
  );

  const dockerCalls = [];
  retryPendingRetention(
    stateDir,
    [],
    (args) => {
      dockerCalls.push(args);
      return "";
    },
    base,
    {
      projectName: "hehuoda-deploy",
      protectedRecords: [
        {
          sha: candSha,
          releaseDirectory: innerDir,
          images: { api: `cand-api:${candSha}`, web: `cand-web:${candSha}` },
          imageIds: { api: sharedId, web: `sha256:${"8".repeat(64)}` },
        },
      ],
    },
  );
  assert.equal(existsSync(outerDir), true);
  assert.equal(existsSync(join(innerDir, "keep.txt")), true);
  assert.equal(existsSync(join(imgOnlyDir, "keep.txt")), true);
  assert.deepEqual(dockerCalls, []);

  // Also test cleanRetired when outerDir is a parent of a retained record.
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  t.after(() => {
    console.warn = origWarn;
  });
  cleanRetired(
    { sha: outerSha, releaseDirectory: outerDir },
    [{ sha: innerSha, releaseDirectory: innerDir }],
    () => {
      throw new Error("no docker call");
    },
    base,
    { stateDir, projectName: "hehuoda-deploy" },
  );
  assert.equal(existsSync(join(innerDir, "keep.txt")), true);

  // When outerDir is pending and innerDir is in retained (not in-flight), outerDir is kept and warned.
  retryPendingRetention(
    stateDir,
    [{ sha: innerSha, releaseDirectory: innerDir }],
    () => "",
    base,
    { projectName: "hehuoda-deploy" },
  );
  assert.equal(existsSync(join(innerDir, "keep.txt")), true);
  assert.ok(
    warnings.some((w) => w.includes("reason=retained-resource-protected")),
  );
});

test("Major 5: retention-pending.json write-back failure and read IO errors fail open with io-error and preserve existing file", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hehuoda-ret-m5-")));
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  t.after(() => {
    console.warn = origWarn;
  });

  // 1. Valid JSON [null] + retention-pending.json.tmp is a directory -> write-back fails open with io-error, original file preserved.
  const pendingPath = join(stateDir, RETENTION_PENDING_FILE);
  writeFileSync(pendingPath, "[null]");
  mkdirSync(`${pendingPath}.tmp`, { recursive: true });
  retryPendingRetention(stateDir, [], () => "", base, {
    projectName: "hehuoda-deploy",
  });
  assert.equal(readFileSync(pendingPath, "utf8"), "[null]");
  assert.ok(
    warnings.some(
      (line) =>
        line.includes("status=io-error") &&
        line.includes(pendingPath) &&
        line.includes("reason="),
    ),
  );
  rmSync(`${pendingPath}.tmp`, { recursive: true, force: true });

  // 2. Read EACCES error -> fails open with status=io-error (not corrupt-pending) and original EACCES reason.
  warnings.length = 0;
  writeFileSync(pendingPath, "[]");
  retryPendingRetention(stateDir, [], () => "", base, {
    projectName: "hehuoda-deploy",
    readFileSync() {
      throw Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      });
    },
  });
  assert.equal(
    warnings.some((line) => line.includes("status=corrupt-pending")),
    false,
  );
  assert.ok(
    warnings.some(
      (line) =>
        line.includes("status=io-error") &&
        line.includes("EACCES") &&
        line.includes("permission denied"),
    ),
  );

  // 3. Real filesystem directory at pendingPath -> EISDIR read failure also fails open with status=io-error.
  warnings.length = 0;
  rmSync(pendingPath, { force: true });
  mkdirSync(pendingPath, { recursive: true });
  retryPendingRetention(stateDir, [], () => "", base, {
    projectName: "hehuoda-deploy",
  });
  assert.ok(
    warnings.some(
      (line) => line.includes("status=io-error") && line.includes("EISDIR"),
    ),
  );
});

test("Major 6: numeric project ownership does not merge with string project, unknown-ownership images stay untouched, and merge picks latest failedAt", (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hehuoda-ret-m6-")));
  const stateDir = join(base, "state");
  mkdirSync(stateDir, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const sharedSha = "7".repeat(40);
  const sharedDir = join(base, "releases", "shared-num");
  mkdirSync(sharedDir, { recursive: true });
  const pendingPath = join(stateDir, RETENTION_PENDING_FILE);
  writeFileSync(
    pendingPath,
    JSON.stringify([
      {
        sha: sharedSha,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: 1,
        delivery: "archive",
        images: { api: `unknown-api:${sharedSha}` },
        imageIds: { api: `sha256:${"a".repeat(64)}` },
        lastError: "numeric-project",
      },
      {
        sha: sharedSha,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: "1",
        delivery: "archive",
        images: { web: `known-web:${sharedSha}` },
        imageIds: { web: `sha256:${"b".repeat(64)}` },
        lastError: "newer-error",
        failedAt: "2026-11-30T12:00:00.000Z",
      },
      {
        sha: sharedSha,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: "1",
        delivery: "archive",
        images: { api: `known-api:${sharedSha}` },
        imageIds: { api: `sha256:${"c".repeat(64)}` },
        lastError: "older-error",
        failedAt: "2026-11-30T10:00:00.000Z",
      },
    ]),
  );

  // Trigger cleanRetired merge for string project "1" while failing image rm.
  cleanRetired(
    {
      sha: sharedSha,
      releaseDirectory: sharedDir,
      delivery: "archive",
      images: { web: `known-web:${sharedSha}` },
      imageIds: { web: `sha256:${"b".repeat(64)}` },
    },
    [{ sha: "8".repeat(40), releaseDirectory: join(base, "releases", "8") }],
    (args) => {
      if (args[0] === "image" && args[1] === "inspect")
        return `sha256:${"b".repeat(64)}`;
      if (args[0] === "image" && args[1] === "rm") throw new Error("busy");
      return "";
    },
    base,
    { stateDir, projectName: "1" },
  );

  const afterClean = JSON.parse(readFileSync(pendingPath, "utf8"));
  const numEntry = afterClean.find((e) => typeof e.project === "number");
  const strEntry = afterClean.find((e) => e.project === "1");
  assert.ok(numEntry, "numeric project entry must stay separate");
  assert.equal(numEntry.project, 1);
  assert.equal(numEntry.images.api, `unknown-api:${sharedSha}`);
  assert.ok(strEntry);
  assert.equal(strEntry.images.api, `known-api:${sharedSha}`);
  assert.equal(strEntry.images.web, `known-web:${sharedSha}`);
  assert.notEqual(strEntry.images.api, `unknown-api:${sharedSha}`);

  // Also test failedAt precedence when existing has newer timestamp than incoming.
  writeFileSync(
    pendingPath,
    JSON.stringify([
      {
        sha: sharedSha,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: "1",
        lastError: "newer-existing-error",
        failedAt: "2099-01-01T00:00:00.000Z",
      },
      {
        sha: sharedSha,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: "1",
        lastError: "older-dup-error",
        failedAt: "2020-01-01T00:00:00.000Z",
      },
    ]),
  );
  cleanRetired(
    {
      sha: sharedSha,
      releaseDirectory: sharedDir,
      delivery: "archive",
      images: { web: `known-web:${sharedSha}` },
      imageIds: { web: `sha256:${"b".repeat(64)}` },
    },
    [{ sha: "8".repeat(40), releaseDirectory: join(base, "releases", "8") }],
    (args) => {
      if (args[0] === "image" && args[1] === "inspect")
        return `sha256:${"b".repeat(64)}`;
      if (args[0] === "image" && args[1] === "rm") throw new Error("busy");
      return "";
    },
    base,
    { stateDir, projectName: "1" },
  );
  const tsCheck = JSON.parse(readFileSync(pendingPath, "utf8"));
  assert.equal(tsCheck[0].lastError, "newer-existing-error");
  assert.equal(tsCheck[0].failedAt, "2099-01-01T00:00:00.000Z");

  // Retry as project "1": unknown-ownership numeric entry and its image are NEVER deleted.
  const removed = [];
  writeFileSync(
    pendingPath,
    JSON.stringify([
      {
        sha: sharedSha,
        releaseDirectory: sharedDir,
        deployRoot: base,
        project: 1,
        delivery: "archive",
        images: { api: `unknown-api:${sharedSha}` },
        imageIds: { api: `sha256:${"a".repeat(64)}` },
      },
    ]),
  );
  retryPendingRetention(
    stateDir,
    [],
    (args) => {
      if (args[0] === "image" && args[1] === "rm") removed.push(args[2]);
      return "";
    },
    base,
    { projectName: "1" },
  );
  assert.deepEqual(removed, []);
  assert.equal(existsSync(sharedDir), true);
  assert.equal(JSON.parse(readFileSync(pendingPath, "utf8")).length, 1);
});
