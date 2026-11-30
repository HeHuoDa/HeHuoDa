import {
  existsSync,
  readFileSync,
  statfsSync,
  accessSync,
  constants,
  mkdirSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "./archive.mjs";
import { managedReleaseDirectory, retryPendingRetention } from "./history.mjs";
import { JOURNAL_FILE, reconcileJournal } from "./journal.mjs";
import {
  rejectTagConflicts,
  verifyLocalImages,
  ensureReleaseImages,
} from "./images.mjs";
import {
  release,
  configurationHash,
  reconcileFirstAttempt,
} from "./release.mjs";
import {
  assertCleanInitialInstall,
  assertExistingDatabaseVolume,
  docker,
  FIRST_INSTALL_TAKEOVER_HINT,
  compose,
  releaseContext,
  releaseLock,
  resolveDatabaseVolume,
  sha,
  stateDirectory,
  envFile,
  validateDeploymentConfig,
  verifyApplication,
  verifyPublicApplication,
} from "./runtime.mjs";

export function hostPreflight(context, bytes, run = docker) {
  accessSync(envFile, constants.R_OK);
  accessSync(process.env.DEPLOY_ROOT, constants.W_OK);
  const info = JSON.parse(run(["info", "--format", "{{json .}}"]));
  const arch =
    { x86_64: "amd64", aarch64: "arm64" }[info.Architecture] ||
    info.Architecture;
  if (context.platform && `${info.OSType}/${arch}` !== context.platform)
    throw new Error("Host platform differs from archive platform");
  const version = run(["compose", "version", "--short"])
    .replace(/^v/, "")
    .split(".")
    .map(Number);
  if (
    !version.every(Number.isFinite) ||
    version[0] < 2 ||
    (version[0] === 2 &&
      (version[1] < 24 || (version[1] === 24 && version[2] < 4)))
  )
    throw new Error("Docker Compose 2.24.4 or later is required");
  const dockerRoot = info.DockerRootDir;
  if (!dockerRoot) throw new Error("Docker storage location unavailable");
  for (const directory of [context.releaseDirectory, dockerRoot]) {
    const disk = statfsSync(directory);
    if (disk.bavail * disk.bsize < Math.max(bytes * 4, 1024 ** 3))
      throw new Error("Insufficient deployment storage headroom");
  }
}

function currentState(directory = stateDirectory) {
  const file = join(directory, "current.json");
  if (!existsSync(file)) return undefined;
  const record = JSON.parse(readFileSync(file, "utf8"));
  if (typeof record?.sha !== "string") {
    throw new Error(`Invalid current.json. ${FIRST_INSTALL_TAKEOVER_HINT}`);
  }
  sha(record.sha);
  return record;
}

function runningSnapshot(context, tag, runCompose, runDocker) {
  return ["api", "web"].map((component) => {
    const container = runCompose(["ps", "-q", component], tag, {
      release: context,
    });
    if (!container) throw new Error("Recorded application is not running");
    const value = JSON.parse(
      runDocker(["inspect", "--format", "{{json .}}", container]),
    );
    if (!value.State.Running || value.State.Health?.Status !== "healthy")
      throw new Error("Recorded application is unhealthy");
    if (
      context.imageIds?.[component] &&
      value.Image !== context.imageIds[component]
    )
      throw new Error("Running application image differs from release state");
    if (value.Config.Image !== context.images[component])
      throw new Error(
        "Running application reference differs from release state",
      );
    return { component, container, image: value.Image, healthy: true };
  });
}

export async function deliver(
  action,
  input,
  targetDirectory,
  options = {},
  directory = stateDirectory,
  operations = {},
) {
  const {
    compose: runCompose = compose,
    docker: runDocker = docker,
    releaseContext: getReleaseContext = releaseContext,
    validateDeploymentConfig: validateConfig = validateDeploymentConfig,
    verifyApplication: verifyApp = verifyApplication,
    verifyPublicApplication: verifyPublic = verifyPublicApplication,
    verifyArchive: checkArchive = verifyArchive,
    hostPreflight: checkHost = hostPreflight,
    rejectTagConflicts: checkTagConflicts = rejectTagConflicts,
    verifyLocalImages: inspectLocal = verifyLocalImages,
    ensureReleaseImages: ensureImages = ensureReleaseImages,
    managedReleaseDirectory: checkReleaseDirectory = managedReleaseDirectory,
    release: applyRelease = release,
  } = operations;
  const tag = sha(input);
  if (!["prepare", "deploy", "rollback"].includes(action))
    throw new Error("Unsupported deployment action");
  if (
    action === "rollback" &&
    typeof targetDirectory === "string" &&
    targetDirectory &&
    !isAbsolute(targetDirectory)
  )
    throw new Error(`Invalid delivery argument near ${targetDirectory}`);
  const record = currentState(directory);
  let candidate;
  if (action === "rollback") {
    if (record?.history !== undefined && !Array.isArray(record.history)) {
      throw new Error(
        "Recorded successful release history is not a list of release records; inspect current.json before rollback",
      );
    }
    const target = [record, ...(record?.history || [])].find(
      (item) =>
        item?.sha === tag &&
        (!options.configurationHash ||
          item.configurationHash === options.configurationHash),
    );
    if (!target)
      throw new Error(
        "Requested rollback is not a retained successful release",
      );
    checkReleaseDirectory(target.releaseDirectory);
    candidate = getReleaseContext(tag, target);
  } else {
    checkReleaseDirectory(targetDirectory);
    process.env.DEPLOY_RELEASE_DIR = targetDirectory;
    candidate = getReleaseContext(tag);
  }
  if (action !== "rollback" && !candidate.settings && record?.settings) {
    candidate = { ...candidate, settings: record.settings };
  }
  if (
    action !== "prepare" &&
    candidate.delivery === "archive" &&
    process.env.DEPLOY_ARCHIVE_ACTIVATE !== "true"
  )
    throw new Error("Archive activation is disabled; use prepare first");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, "release.lock");
  let locked = false;
  let stateCommitted = false;
  let primaryError;
  const before = record && JSON.stringify(record);
  let snapshot;
  try {
    mkdirSync(lock);
    locked = true;
    // Held-lock reconciliation: only a journal whose target already matches
    // current.json is stale; everything else must still block delivery.
    if (
      reconcileJournal(
        join(directory, "current.json"),
        join(directory, JOURNAL_FILE),
      ).pending
    ) {
      throw new Error(
        "Pending maintenance journal (maintenance.json) exists; complete or roll back maintenance before regular release",
      );
    }
    if (JSON.stringify(currentState(directory)) !== before)
      throw new Error(
        "Release state changed before preparation acquired its lock",
      );
    validateConfig(tag, candidate);
    let targetConfig;
    if (action === "rollback") {
      targetConfig = JSON.parse(
        runCompose(["config", "--format", "json"], tag, {
          release: candidate,
        }),
      );
      if (
        !candidate.configurationHash ||
        candidate.configurationHash !== configurationHash(targetConfig)
      ) {
        throw new Error(
          "Rollback target configuration changed or lacks a fingerprint",
        );
      }
    }
    let prior;
    let priorConfig;
    if (record) {
      prior = getReleaseContext(sha(record.sha), record);
      validateConfig(record.sha, prior);
      priorConfig = JSON.parse(
        runCompose(["config", "--format", "json"], record.sha, {
          release: prior,
        }),
      );
      if (configurationHash(priorConfig) !== record.configurationHash)
        throw new Error("Recorded configuration has changed");
      // Check existing database volume before any image pull or archive import.
      assertExistingDatabaseVolume(
        resolveDatabaseVolume(priorConfig),
        priorConfig.name,
        runDocker,
      );
    }
    const projectConfig =
      priorConfig ||
      targetConfig ||
      JSON.parse(
        runCompose(["config", "--format", "json"], tag, {
          release: candidate,
        }),
      );
    if (!record) {
      const { recorded } = reconcileFirstAttempt(directory, tag, projectConfig);
      assertCleanInitialInstall({
        compose: runCompose,
        docker: runDocker,
        tag,
        candidate,
        candidateConfig: projectConfig,
        recordedRetry: Boolean(recorded),
      });
    } else {
      retryPendingRetention(
        directory,
        [record, ...(Array.isArray(record.history) ? record.history : [])],
        runDocker,
        process.env.DEPLOY_ROOT,
        {
          projectName: projectConfig?.name,
          protectedRecords: [
            {
              sha: tag,
              ...candidate,
              ...(targetConfig
                ? { configurationHash: configurationHash(targetConfig) }
                : {}),
            },
          ],
        },
      );
    }
    if (action === "rollback") {
      ensureImages(candidate, runDocker);
    }
    if (record) {
      prior.imageIds = ensureImages(prior, runDocker);
      snapshot = runningSnapshot(prior, record.sha, runCompose, runDocker);
      verifyApp(record.sha, prior);
      await verifyPublic(prior);
    }
    if (candidate.delivery === "archive") {
      if (action !== "rollback") {
        const manifest = await checkArchive(candidate.releaseDirectory, tag);
        checkHost(candidate, manifest.archive.bytes, runDocker);
        checkTagConflicts(candidate, runDocker);
        console.log("phase=import status=started");
        runDocker([
          "image",
          "load",
          "--input",
          join(candidate.releaseDirectory, manifest.archive.file),
        ]);
      }
      inspectLocal(candidate, runDocker);
    } else ensureImages(candidate, runDocker);
    if (record) {
      const prior = getReleaseContext(record.sha, record);
      if (
        JSON.stringify(
          runningSnapshot(prior, record.sha, runCompose, runDocker),
        ) !== JSON.stringify(snapshot)
      )
        throw new Error("Running application changed during preparation");
      verifyApp(record.sha, prior);
      await verifyPublic(prior);
      if (JSON.stringify(currentState(directory)) !== before)
        throw new Error("Successful history changed during preparation");
    }
    console.log("phase=prepare status=verified application_unchanged=true");
    if (action === "prepare") return;
    await applyRelease(tag, undefined, directory, {
      candidate,
      rollback: action === "rollback",
      expectedPriorJson: before ?? null,
      heldLock: lock,
    });
    stateCommitted = true;
  } catch (error) {
    if (!locked) {
      primaryError = new Error(
        "Another release owns the deployment lock; inspect it before retrying",
        { cause: error },
      );
      throw primaryError;
    }
    if (error?.stateCommitted) stateCommitted = true;
    primaryError = error;
    throw error;
  } finally {
    if (locked) releaseLock(lock, { stateCommitted, primaryError });
  }
}

export function parseDeliveryArgs(argv) {
  const [action, tagArg, ...tail] = argv;
  let targetDirectory;
  let rest = tail;
  if (tail.length > 0 && !tail[0].startsWith("--")) {
    const positional = tail[0];
    const isHash = /^[a-f0-9]{64}$/.test(positional);
    if (action === "rollback" && !isHash && !isAbsolute(positional)) {
      // Rollback takes no positional directory; only the legacy archive
      // integration call site ("" or an absolute path) stays compatible.
      if (positional !== "")
        throw new Error(`Invalid delivery argument near ${positional}`);
    }
    if (!(action === "rollback" && isHash)) {
      targetDirectory = positional;
      rest = tail.slice(1);
    }
  }
  let configurationHash;
  if (rest.length > 0) {
    if (rest[0] === "--config-hash") {
      if (rest.length !== 2 || !/^[a-f0-9]{64}$/.test(rest[1] || "")) {
        throw new Error("Invalid --config-hash value");
      }
      configurationHash = rest[1];
    } else if (rest.length === 1 && /^[a-f0-9]{64}$/.test(rest[0])) {
      configurationHash = rest[0];
    } else {
      throw new Error(`Invalid delivery argument near ${rest[0]}`);
    }
  }
  return { action, tagArg, targetDirectory, configurationHash };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { action, tagArg, targetDirectory, configurationHash } =
      parseDeliveryArgs(process.argv.slice(2));
    await deliver(action, tagArg, targetDirectory, {
      configurationHash,
    });
  } catch (error) {
    const status = error.message.startsWith("ROLLBACK FAILED")
      ? "rollback-failed"
      : error.message.startsWith("Archive activation")
        ? "activation-disabled"
        : "failed";
    console.error(
      `phase=delivery status=${status}; inspect protected host diagnostics`,
    );
    process.exitCode = 1;
  }
}
