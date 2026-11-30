import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  assertCleanInitialInstall,
  assertComposeDatabaseMounts,
  assertExistingDatabaseVolume,
  FIRST_INSTALL_TAKEOVER_HINT,
  compose,
  docker,
  isValidNamedVolume,
  releaseContext,
  releaseLock,
  resolveDatabaseVolume,
  sha,
  stateDirectory,
  validateDeploymentConfig,
  verifyApplication,
  verifyPublicApplication,
} from "./runtime.mjs";
import { backup } from "./backup.mjs";
import {
  successfulHistory,
  cleanRetired,
  assertRetentionHistory,
  retryPendingRetention,
} from "./history.mjs";
import { ensureReleaseImages } from "./images.mjs";
import { JOURNAL_FILE, reconcileJournal, writeAtomicJson } from "./journal.mjs";

const FIRST_ATTEMPT_FILE = "first-attempt.json";

export function configurationHash(config) {
  const ordered = (value) =>
    Array.isArray(value)
      ? value.map(ordered)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, ordered(value[key])]),
          )
        : value;
  return createHash("sha256")
    .update(JSON.stringify(ordered(config)))
    .digest("hex");
}

function assertFirstAttempt(attempt) {
  if (
    typeof attempt?.project !== "string" ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(attempt.project) ||
    !isValidNamedVolume(attempt.databaseVolume) ||
    typeof attempt.sha !== "string" ||
    !/^[a-f0-9]{40}$/.test(attempt.sha) ||
    typeof attempt.candidateFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(attempt.candidateFingerprint) ||
    typeof attempt.databaseFingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(attempt.databaseFingerprint) ||
    typeof attempt.startedAt !== "string" ||
    !Number.isFinite(Date.parse(attempt.startedAt))
  ) {
    throw new Error("Missing or invalid first-attempt fields");
  }
}

export function reconcileFirstAttempt(directory, tag, config) {
  const path = join(directory, FIRST_ATTEMPT_FILE);
  const candidate = {
    project: config.name,
    databaseVolume: resolveDatabaseVolume(config),
    sha: tag,
    candidateFingerprint: configurationHash(config),
    databaseFingerprint: configurationHash(config.services.db),
    startedAt: new Date().toISOString(),
  };
  assertFirstAttempt(candidate);
  let recorded;
  try {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return { recorded, candidate };
    if (!entry.isFile()) throw new Error("Expected a regular file");
    recorded = JSON.parse(readFileSync(path, "utf8"));
    assertFirstAttempt(recorded);
  } catch (error) {
    throw new Error(
      `Cannot trust ${FIRST_ATTEMPT_FILE}. ${FIRST_INSTALL_TAKEOVER_HINT}`,
      { cause: error },
    );
  }
  if (
    recorded.project !== candidate.project ||
    recorded.databaseVolume !== candidate.databaseVolume
  ) {
    throw new Error(
      `First deployment identity changed: recorded project=${recorded.project}, volume=${recorded.databaseVolume}; candidate project=${candidate.project}, volume=${candidate.databaseVolume}. ${FIRST_INSTALL_TAKEOVER_HINT}`,
    );
  }
  if (recorded.databaseFingerprint !== candidate.databaseFingerprint) {
    throw new Error(
      `First deployment database configuration changed: recorded ${recorded.databaseFingerprint}; candidate ${candidate.databaseFingerprint}. ${FIRST_INSTALL_TAKEOVER_HINT}`,
    );
  }
  return { recorded, candidate };
}

export async function release(
  input,
  operations = {
    compose,
    docker,
    backup,
    validateDeploymentConfig,
    verifyApplication,
    verifyPublicApplication,
    releaseContext,
    ensureReleaseImages,
  },
  directory = stateDirectory,
  options = {},
) {
  const tag = sha(input);
  const {
    compose,
    docker,
    backup,
    validateDeploymentConfig,
    verifyApplication,
    verifyPublicApplication,
    releaseContext,
  } = operations;
  const cleanRetiredFn = operations.cleanRetired || cleanRetired;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, "release.lock");
  const ownsLock = options.heldLock === undefined;
  if (!ownsLock && (options.heldLock !== lock || !existsSync(lock))) {
    throw new Error("Held deployment lock is missing or invalid");
  }
  const state = join(directory, "current.json");
  const journal = join(directory, JOURNAL_FILE);
  const firstAttemptPath = join(directory, FIRST_ATTEMPT_FILE);
  let initialInstall;
  let firstAttemptStarted = false;
  let clearingFirstAttempt = false;
  let locked = false;
  let changed = false;
  // Set only after `current.json` was atomically renamed into place. Once set the
  // release is committed: a later failure (e.g. retired release cleanup) must never
  // restart the previous stack, because state already points at the new release.
  let stateCommitted = false;
  let primaryError;
  let previous;
  let candidate;
  let prior;
  let priorRecord;
  let previousConfig;
  try {
    if (ownsLock) {
      mkdirSync(lock);
    }
    locked = true;
    candidate = options.candidate || releaseContext(tag);
    const currentRaw = existsSync(state)
      ? JSON.parse(readFileSync(state, "utf8"))
      : undefined;
    if (currentRaw !== undefined) {
      if (typeof currentRaw?.sha !== "string") {
        throw new Error(`Invalid current.json. ${FIRST_INSTALL_TAKEOVER_HINT}`);
      }
      previous = sha(currentRaw.sha);
    }
    // Held-lock reconciliation: clear a journal whose target already matches
    // current.json (only log cleanup was interrupted); otherwise refuse to release.
    if (reconcileJournal(state, journal).pending) {
      throw new Error(
        "Pending maintenance journal (maintenance.json) exists; complete or roll back maintenance before regular release",
      );
    }
    if (currentRaw) {
      const record = currentRaw;
      priorRecord = record;
      prior = releaseContext(previous, record);
      validateDeploymentConfig(previous, prior);
      // Retention walks the recorded success history after the commit; a malformed
      // entry (null or a record without a usable SHA) must fail before any state
      // change, otherwise a successful release would report failure and could
      // restart the previous stack.
      if (
        priorRecord.history !== undefined &&
        !Array.isArray(priorRecord.history)
      ) {
        throw new Error(
          "Recorded successful release history is not a list of release records; refusing to change release state before retention",
        );
      }
      assertRetentionHistory(
        [priorRecord, ...(priorRecord.history || [])],
        "Recorded successful release history",
      );
    }
    if (
      options.expectedPriorJson !== undefined &&
      (currentRaw ? JSON.stringify(currentRaw) : null) !==
        options.expectedPriorJson
    ) {
      throw new Error(
        "Release state changed before activation acquired its lock",
      );
    }
    if (!options.rollback && !candidate.settings && prior?.settings) {
      candidate = { ...candidate, settings: prior.settings };
    }
    validateDeploymentConfig(tag, candidate);
    const candidateConfig = JSON.parse(
      compose(["config", "--format", "json"], tag, { release: candidate }),
    );
    if (
      options.rollback &&
      (!candidate.configurationHash ||
        candidate.configurationHash !== configurationHash(candidateConfig))
    ) {
      throw new Error(
        "Rollback target configuration changed or lacks a fingerprint; use a reviewed host maintenance plan",
      );
    }
    let volumeAlreadyExisted = false;
    let firstAttempt;
    if (!previous) {
      firstAttempt = reconcileFirstAttempt(directory, tag, candidateConfig);
      initialInstall = {
        compose,
        docker,
        tag,
        candidate,
        candidateConfig,
        recordedRetry: Boolean(firstAttempt.recorded),
      };
      volumeAlreadyExisted = assertCleanInitialInstall(initialInstall);
    } else {
      const existing = compose(["ps", "--all", "-q", "api"], tag, {
        release: candidate,
      });
      previousConfig = JSON.parse(
        compose(["config", "--format", "json"], previous, { release: prior }),
      );
      if (prior.configurationHash !== configurationHash(previousConfig))
        throw new Error(
          "Previous effective configuration changed or lacks a fingerprint; use a reviewed host maintenance plan",
        );
      if (
        previousConfig.name !== candidateConfig.name ||
        JSON.stringify(previousConfig.services.db) !==
          JSON.stringify(candidateConfig.services.db) ||
        JSON.stringify(previousConfig.volumes) !==
          JSON.stringify(candidateConfig.volumes) ||
        JSON.stringify(previousConfig.networks) !==
          JSON.stringify(candidateConfig.networks)
      )
        throw new Error(
          "Database or project configuration changed; use a separate reviewed maintenance plan",
        );
      const expected = previousConfig.services.api.image;
      if (
        existing &&
        docker(["inspect", "--format", "{{.Config.Image}}", existing]) !==
          expected
      )
        throw new Error("Running API does not match recorded release");
    }
    const protectedCandidate = {
      sha: tag,
      ...candidate,
      configurationHash: configurationHash(candidateConfig),
    };
    if (
      previous === tag &&
      (!options.rollback ||
        candidate.configurationHash === prior.configurationHash)
    ) {
      if (
        candidate.tls !== prior.tls ||
        candidate.publicUrl !== prior.publicUrl
      )
        throw new Error(
          "Same commit cannot silently change TLS or the check URL; use a reviewed configuration maintenance plan",
        );
      if (JSON.stringify(candidate.images) !== JSON.stringify(prior.images))
        throw new Error(
          "Same commit cannot replace its recorded image digests",
        );
      verifyApplication(tag, prior);
      await verifyPublicApplication(prior);
      retryPendingRetention(
        directory,
        [priorRecord, ...(priorRecord.history || [])],
        docker,
        process.env.DEPLOY_ROOT,
        {
          projectName: previousConfig?.name,
          protectedRecords: [protectedCandidate],
        },
      );
      console.log(`Already deployed and healthy: ${tag}`);
      return;
    }
    const expectedDbVolume = previous
      ? resolveDatabaseVolume(previousConfig)
      : resolveDatabaseVolume(candidateConfig);
    if (previous) {
      // Existing committed release: verify the original named database volume still
      // exists and belongs to this project before `pull` or `up db`.
      assertExistingDatabaseVolume(
        expectedDbVolume,
        previousConfig.name,
        docker,
      );
    } else {
      if (!firstAttempt.recorded)
        writeAtomicJson(firstAttemptPath, firstAttempt.candidate);
      firstAttemptStarted = true;
    }
    retryPendingRetention(
      directory,
      priorRecord ? [priorRecord, ...(priorRecord.history || [])] : [],
      docker,
      process.env.DEPLOY_ROOT,
      {
        projectName: candidateConfig?.name,
        protectedRecords: [protectedCandidate],
      },
    );
    if (operations.ensureReleaseImages) {
      if (prior) prior.imageIds = operations.ensureReleaseImages(prior, docker);
      candidate.imageIds = operations.ensureReleaseImages(candidate, docker);
    }
    if (candidate.delivery === "archive") {
      const dbImage = candidateConfig.services.db.image;
      if (!docker(["image", "ls", "--quiet", "--no-trunc", dbImage]))
        docker(["pull", dbImage]);
    } else compose(["pull", "api", "web", "db"], tag, { release: candidate });
    const local =
      candidate.delivery === "archive" ? ["--pull", "never", "--no-build"] : [];
    if (previous) {
      // Re-verify immediately before `up db` (and inspect any existing `db`
      // container's actual mount) with minimal operations in between. Not an
      // atomic lock against external Docker calls; release.lock only coordinates
      // this repository's entry points.
      assertExistingDatabaseVolume(
        expectedDbVolume,
        previousConfig.name,
        docker,
      );
      assertComposeDatabaseMounts({
        compose,
        docker,
        tag,
        context: candidate,
        dbConfig: previousConfig.services.db,
        expectedVolume: expectedDbVolume,
        label: "Existing db container",
        required: false,
      });
    } else {
      const stillExists = assertCleanInitialInstall(initialInstall);
      if (volumeAlreadyExisted && !stillExists) {
        throw new Error(
          `Database volume ${expectedDbVolume} disappeared before startup; refusing to create an empty database`,
        );
      }
      volumeAlreadyExisted = stillExists;
    }
    compose(
      ["up", ...local, "-d", "--wait", "--wait-timeout", "120", "db"],
      tag,
      {
        release: candidate,
      },
    );
    assertExistingDatabaseVolume(
      expectedDbVolume,
      candidateConfig.name,
      docker,
    );
    assertComposeDatabaseMounts({
      compose,
      docker,
      tag,
      context: candidate,
      dbConfig: candidateConfig.services.db,
      expectedVolume: expectedDbVolume,
      label: "Activated db container",
      required: true,
    });
    const populated = compose(
      [
        "exec",
        "-T",
        "db",
        "sh",
        "-ec",
        'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema=\u0027public\u0027"',
      ],
      tag,
      { release: candidate },
    );
    if (previous || volumeAlreadyExisted || Number(populated) > 0)
      console.log(`Verified pre-migration backup: ${backup(tag, candidate)}`);
    if (!options.rollback)
      compose(
        [
          "run",
          ...(candidate.delivery === "archive" ? ["--pull", "never"] : []),
          "--rm",
          "--no-deps",
          "api",
          "node",
          "dist-openapi/scripts/migrate.js",
        ],
        tag,
        { release: candidate },
      );
    changed = true;
    compose(
      [
        "up",
        ...local,
        "-d",
        "--no-deps",
        "--force-recreate",
        "--wait",
        "--wait-timeout",
        "180",
        "api",
        "web",
      ],
      tag,
      { release: candidate },
    );
    verifyApplication(tag, candidate);
    await verifyPublicApplication(candidate);
    const candidateState = { ...candidate };
    delete candidateState.legacyConfiguration;
    const current = {
      ...candidateState,
      sha: tag,
      configurationHash: configurationHash(candidateConfig),
      previous: previous || null,
      deployedAt: new Date().toISOString(),
    };
    const history = successfulHistory(
      current,
      priorRecord ? { ...priorRecord, ...prior } : undefined,
    );
    // Validate retention input before the commit so a malformed history cannot
    // turn a successful release into a post-commit failure.
    assertRetentionHistory(history);
    writeFileSync(
      `${state}.tmp`,
      JSON.stringify({ ...current, history }) + "\n",
      { mode: 0o600 },
    );
    renameSync(`${state}.tmp`, state);
    stateCommitted = true;
    clearingFirstAttempt = true;
    rmSync(firstAttemptPath, { force: true });
    clearingFirstAttempt = false;
    cleanRetiredFn(priorRecord, history, docker, undefined, {
      stateDir: directory,
      projectName: candidateConfig?.name,
    });
    console.log(`Deployed and verified: ${tag}`);
  } catch (error) {
    if (!locked) {
      primaryError = new Error(
        "Another release owns the deployment lock; inspect it before retrying",
        { cause: error },
      );
      throw primaryError;
    }
    if (stateCommitted) {
      // `current.json` is already the new release, so restarting the previous stack
      // would contradict the recorded state. Unhandled cleanup throws (e.g. failure
      // persisting retention-pending.json) require manual verification.
      const cleanup = clearingFirstAttempt
        ? `cleanup of ${FIRST_ATTEMPT_FILE} failed: ${error.message}. Inspect the state directory`
        : `retired release cleanup failed: ${error.message}. Inspect retention-pending.json and verify retired directories/images manually`;
      primaryError = new Error(
        `Release state was committed (current.json already records ${tag}), but ${cleanup}`,
        { cause: error },
      );
      primaryError.stateCommitted = true;
      throw primaryError;
    }
    console.error(error.message);
    if (changed && previous) {
      try {
        compose(
          [
            "up",
            ...(prior.delivery === "archive"
              ? ["--pull", "never", "--no-build"]
              : []),
            "-d",
            "--no-deps",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "180",
            "api",
            "web",
          ],
          previous,
          { release: prior },
        );
        verifyApplication(previous, prior);
        await verifyPublicApplication(prior);
        console.error(
          `Deployment failed; previous application restored: ${previous}. Database was not downgraded.`,
        );
      } catch {
        primaryError = new Error(
          "ROLLBACK FAILED: retain database and backups; inspect containers manually. Release state was not advanced.",
          { cause: error },
        );
        throw primaryError;
      }
    } else if (!previous) {
      let cleanupNote = "";
      if (firstAttemptStarted) {
        try {
          const residualVolume = assertCleanInitialInstall({
            ...initialInstall,
            recordedRetry: true,
          });
          if (!residualVolume) rmSync(firstAttemptPath, { force: true });
        } catch (cleanupError) {
          cleanupNote = ` Could not confirm a clean rollback or clear ${FIRST_ATTEMPT_FILE}: ${cleanupError.message}`;
        }
      }
      primaryError = new Error(
        `FIRST DEPLOYMENT FAILED: ${error.message}${cleanupNote}`,
        { cause: error },
      );
      throw primaryError;
    } else {
      console.error(
        "Deployment failed before application replacement. Verify the old application; database changes are never automatically reversed.",
      );
    }
    primaryError = new Error(
      "Deployment failed; release state was not advanced",
      {
        cause: error,
      },
    );
    throw primaryError;
  } finally {
    if (locked && ownsLock) releaseLock(lock, { stateCommitted, primaryError });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await release(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
