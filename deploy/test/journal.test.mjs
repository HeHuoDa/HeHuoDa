import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JOURNAL_FILE, reconcileJournal, writeJournal } from "../journal.mjs";

const oldSha = "1".repeat(40);
const nextSha = "2".repeat(40);
const oldHash = "a".repeat(64);
const nextHash = "b".repeat(64);

function fixture(t, { maintenanceId = randomUUID(), stateExtra = {} } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hehuoda-journal-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const statePath = join(directory, "current.json");
  const journalPath = join(directory, JOURNAL_FILE);
  writeFileSync(
    statePath,
    JSON.stringify({
      sha: nextSha,
      configurationHash: nextHash,
      previous: oldSha,
      ...(maintenanceId ? { maintenanceId } : {}),
      ...stateExtra,
    }),
  );
  return {
    directory,
    statePath,
    journalPath,
    maintenanceId,
    journal: () =>
      existsSync(journalPath)
        ? JSON.parse(readFileSync(journalPath, "utf8"))
        : null,
    state: () => JSON.parse(readFileSync(statePath, "utf8")),
  };
}

test("reconciliation reports no journal and leaves the state untouched", (t) => {
  const f = fixture(t);
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: false,
    pending: false,
  });
  assert.equal(existsSync(f.journalPath), false);
});

test("reconciliation clears a journal whose target and maintenance id both match current.json", (t) => {
  const f = fixture(t);
  writeJournal(f.journalPath, {
    maintenanceId: f.maintenanceId,
    phase: "stage1-verified",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
    stagesCompleted: ["topology-verified-login-closed"],
  });
  // A committed journal means every entry point (maintain/release/delivery) may proceed.
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: true,
    pending: false,
  });
  assert.equal(existsSync(f.journalPath), false);
});

test("reconciliation keeps the journal and stays pending for every uncommitted shape", (t) => {
  const f = fixture(t);
  const cases = [
    // Interrupted before the atomic state commit: the target is not current yet.
    {
      maintenanceId: f.maintenanceId,
      phase: "stage1-verified",
      priorSha: oldSha,
      priorHash: oldHash,
      targetSha: oldSha,
      targetHash: oldHash,
    },
    // Same SHA but a different effective configuration still has not been committed.
    {
      maintenanceId: f.maintenanceId,
      phase: "started",
      priorSha: oldSha,
      priorHash: oldHash,
      targetSha: nextSha,
      targetHash: "0".repeat(64),
    },
    // A journal written before target identity was recorded must fail closed.
    {
      maintenanceId: f.maintenanceId,
      phase: "started",
      priorSha: oldSha,
      priorHash: oldHash,
    },
    // Rollback onto the currently recorded SHA and fingerprint: target identity
    // matches, so only the maintenance id can tell "committed" from "not yet
    // committed". A different id must keep the journal, otherwise the interrupted
    // `rollback-started` log is deleted and its recovery credential is lost.
    {
      maintenanceId: randomUUID(),
      phase: "rollback-started",
      priorSha: oldSha,
      priorHash: oldHash,
      targetSha: nextSha,
      targetHash: nextHash,
    },
    // A journal without an id can never prove it belongs to the committed state.
    {
      phase: "rollback-started",
      priorSha: oldSha,
      priorHash: oldHash,
      targetSha: nextSha,
      targetHash: nextHash,
    },
    // Non-string ids are treated as missing (fail closed). Written with a raw
    // `writeFileSync` because `writeJournal` now refuses to produce such a log.
    {
      maintenanceId: 42,
      phase: "stage1-verified",
      priorSha: oldSha,
      priorHash: oldHash,
      targetSha: nextSha,
      targetHash: nextHash,
    },
  ];
  for (const payload of cases) {
    writeFileSync(f.journalPath, JSON.stringify(payload));
    assert.deepEqual(
      reconcileJournal(f.statePath, f.journalPath),
      { committed: false, pending: true },
      JSON.stringify(payload),
    );
    assert.equal(existsSync(f.journalPath), true);
  }
});

test("writeJournal refuses a maintenance id that could never reconcile", (t) => {
  const f = fixture(t);
  const base = {
    phase: "started",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
  };
  // A numeric id (e.g. 7) or an empty string would land in current.json and make
  // reconciliation permanently pending, so the journal must never be written.
  for (const maintenanceId of [7, "", null, undefined, { id: "x" }, ["x"]]) {
    assert.throws(
      () => writeJournal(f.journalPath, { ...base, maintenanceId }),
      /non-empty string maintenanceId/,
      JSON.stringify(maintenanceId),
    );
    assert.equal(existsSync(f.journalPath), false);
  }
});

test("a legacy current.json without maintenanceId stays pending while the journal is retained", (t) => {
  const f = fixture(t, { maintenanceId: undefined });
  writeJournal(f.journalPath, {
    maintenanceId: randomUUID(),
    phase: "rollback-started",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
  });
  // Conservative: no id on the committed record cannot prove this journal is stale,
  // so rollback keeps its recovery credential instead of being blocked or wiped.
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: false,
    pending: true,
  });
  assert.equal(existsSync(f.journalPath), true);

  // A non-string id on the state side is equally untrustworthy.
  writeFileSync(
    f.statePath,
    JSON.stringify({
      sha: nextSha,
      configurationHash: nextHash,
      maintenanceId: { nested: true },
    }),
  );
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: false,
    pending: true,
  });
  assert.equal(existsSync(f.journalPath), true);
});

test("corrupt or unreadable state blocks regular entry points instead of clearing the journal", (t) => {
  const f = fixture(t);
  writeJournal(f.journalPath, {
    maintenanceId: f.maintenanceId,
    phase: "stage1-verified",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
  });
  writeFileSync(f.statePath, "{not json");
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: false,
    pending: true,
  });
  assert.equal(existsSync(f.journalPath), true);

  // A corrupt journal is also pending: only a human-verified rollback may recover it.
  rmSync(f.statePath, { force: true });
  writeFileSync(f.journalPath, "{not json");
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: false,
    pending: true,
  });
  assert.equal(existsSync(f.journalPath), true);
});

test("written journals are private, atomic and carry the reconciliation targets", (t) => {
  const f = fixture(t);
  writeJournal(f.journalPath, {
    maintenanceId: f.maintenanceId,
    phase: "started",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
  });
  const journal = f.journal();
  assert.equal(journal.phase, "started");
  assert.equal(journal.maintenanceId, f.maintenanceId);
  assert.equal(journal.targetSha, nextSha);
  assert.equal(journal.targetHash, nextHash);
  assert.equal(typeof journal.updatedAt, "string");
  assert.equal(existsSync(`${f.journalPath}.tmp`), false);
  // 0o600 is applied by re-creating the temp file instead of reusing a leftover.
  if (process.platform !== "win32")
    assert.equal(statSync(f.journalPath).mode & 0o777, 0o600);
});

test("a permission-widened leftover temp file is recreated at 0o600 instead of reused", (t) => {
  const f = fixture(t);
  // A crash can leave a temp file behind; reusing it would inherit its old mode.
  writeFileSync(`${f.journalPath}.tmp`, "stale", { mode: 0o644 });
  writeJournal(f.journalPath, {
    maintenanceId: f.maintenanceId,
    phase: "started",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
  });
  assert.equal(existsSync(`${f.journalPath}.tmp`), false);
  assert.equal(f.journal().phase, "started");
  if (process.platform !== "win32")
    assert.equal(statSync(f.journalPath).mode & 0o777, 0o600);
});

test("a failed atomic rename leaves the previous journal intact and reconcilable", (t) => {
  const f = fixture(t);
  const original = {
    maintenanceId: f.maintenanceId,
    phase: "stage1-verified",
    priorSha: oldSha,
    priorHash: oldHash,
    targetSha: nextSha,
    targetHash: nextHash,
  };
  writeJournal(f.journalPath, original);
  assert.throws(
    () =>
      writeJournal(
        f.journalPath,
        { ...original, phase: "rollback-started" },
        {
          renameSync() {
            throw new Error("injected rename failure");
          },
        },
      ),
    /injected rename failure/,
  );
  // The rename is the commit point: until it succeeds the old journal must survive
  // and still reconcile as committed for the already committed state.
  assert.equal(f.journal().phase, "stage1-verified");
  assert.deepEqual(reconcileJournal(f.statePath, f.journalPath), {
    committed: true,
    pending: false,
  });
});
