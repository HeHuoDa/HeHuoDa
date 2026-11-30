import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import {
  join,
  resolve,
  relative,
  isAbsolute,
  sep,
  posix,
  win32,
} from "node:path";
import { writeAtomicJson } from "./journal.mjs";

export const RETENTION_PENDING_FILE = "retention-pending.json";

export function isUsableHistoryRecord(record) {
  return (
    Boolean(record) &&
    typeof record === "object" &&
    !Array.isArray(record) &&
    typeof record.sha === "string" &&
    record.sha.length > 0
  );
}

/**
 * Retention iterates recorded success releases. A malformed entry (null, or a record
 * without a usable SHA) can only throw after the state commit, so validate it before
 * any state change instead of swallowing the damage later.
 */
export function assertRetentionHistory(
  history,
  label = "Successful release history",
) {
  if (!Array.isArray(history))
    throw new Error(
      `${label} is not a list of release records; refusing to change release state before retention`,
    );
  for (const record of history) {
    if (!isUsableHistoryRecord(record))
      throw new Error(
        `${label} contains an entry without a usable SHA; refusing to change release state before retention`,
      );
  }
}

export function successfulHistory(candidate, previous) {
  assertRetentionHistory([candidate], "Candidate release record");
  if (previous?.history !== undefined && !Array.isArray(previous.history)) {
    console.warn(
      `phase=retention status=ignored-non-array-history type=${typeof previous.history}`,
    );
  }
  const priorHistory = Array.isArray(previous?.history) ? previous.history : [];
  const rawRecords = [
    candidate,
    ...(previous ? [previous, ...priorHistory] : []),
  ];
  const invalidRecords = rawRecords.filter((r) => !isUsableHistoryRecord(r));
  if (invalidRecords.length > 0) {
    const details = invalidRecords
      .map((r) => {
        const hasSha = Boolean(
          r &&
          typeof r === "object" &&
          !Array.isArray(r) &&
          typeof r.sha === "string" &&
          r.sha.length > 0,
        );
        const hasHash = Boolean(
          r &&
          typeof r === "object" &&
          !Array.isArray(r) &&
          typeof r.configurationHash === "string" &&
          r.configurationHash.length > 0,
        );
        return `sha=${hasSha ? "present" : "missing"},hash=${hasHash ? "present" : "missing"}`;
      })
      .join(";");
    console.warn(
      `phase=retention status=dropped-invalid-history count=${invalidRecords.length} details=${details}`,
    );
  }
  const records = rawRecords.filter(isUsableHistoryRecord);
  const unique = new Map();
  for (const value of records) {
    const record = { ...value };
    delete record.history;
    delete record.previous;
    const key = `${record.sha}:${record.configurationHash || ""}`;
    if (!unique.has(key)) unique.set(key, record);
  }
  const retained = [...unique.values()].slice(0, 3);
  assertRetentionHistory(retained, "Retained release history");
  return retained;
}

function normalizeComparePath(value, platform = process.platform) {
  return platform === "win32" ? value.toLowerCase() : value;
}

// Only explicitly recorded, canonical children of this project's releases tree.
export function managedReleaseDirectory(
  directory,
  base = process.env.DEPLOY_ROOT,
) {
  if (!base || !isAbsolute(directory))
    throw new Error("Unmanaged release directory");
  const releases = realpathSync(resolve(base, "releases"));
  const actual = realpathSync(directory);
  const child = relative(releases, actual);
  if (
    !child ||
    !isWithin(child) ||
    normalizeComparePath(resolve(directory)) !== normalizeComparePath(actual)
  )
    throw new Error("Unmanaged release directory");
  return actual;
}

function formatErrorReason(error) {
  const code = error?.code ? String(error.code) : "";
  const message = error?.message ? String(error.message) : "unknown";
  return code && !message.includes(code) ? `${code}: ${message}` : message;
}

function readPendingRetention(pendingPath, readFile = readFileSync) {
  let raw;
  try {
    raw = readFile(pendingPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const corruptError = new Error(
      `Corrupt pending retention state (${pendingPath}); inspect and clean retired releases manually`,
      { cause: error },
    );
    corruptError.kind = "corrupt";
    throw corruptError;
  }
  if (!Array.isArray(parsed)) {
    const corruptError = new Error(
      `Malformed pending retention state (${pendingPath}); inspect and clean retired releases manually`,
    );
    corruptError.kind = "corrupt";
    throw corruptError;
  }
  return parsed;
}

function writePendingRetention(pendingPath, entries) {
  if (entries.length === 0) rmSync(pendingPath, { force: true });
  else writeAtomicJson(pendingPath, entries);
}

function withRetentionCleanup(stateDir, base, cleanup) {
  let pendingPath;
  try {
    if (stateDir != null) pendingPath = join(stateDir, RETENTION_PENDING_FILE);
    cleanup(pendingPath);
  } catch (error) {
    const status = error?.kind === "corrupt" ? "corrupt-pending" : "io-error";
    console.warn(
      "phase=retention status=" +
        status +
        " path=" +
        (pendingPath ?? base ?? "<unknown>") +
        " action=preserved-for-manual-inspection reason=" +
        formatErrorReason(error),
    );
  }
}

function canonicalDirectory(directory) {
  if (typeof directory !== "string" || !directory) return "";
  try {
    return realpathSync(directory);
  } catch {
    return resolve(directory);
  }
}

function isWithin(relativePath, pathSep = sep, checkIsAbsolute = isAbsolute) {
  return (
    relativePath !== ".." &&
    !relativePath.startsWith(".." + pathSep) &&
    !checkIsAbsolute(relativePath)
  );
}

export function pathsOverlap(left, right, platform = process.platform) {
  if (!left || !right) return false;
  const p = platform === "win32" ? win32 : posix;
  const normLeft = normalizeComparePath(p.resolve(left), platform);
  const normRight = normalizeComparePath(p.resolve(right), platform);
  return (
    normLeft === normRight ||
    isWithin(p.relative(normLeft, normRight), p.sep, p.isAbsolute) ||
    isWithin(p.relative(normRight, normLeft), p.sep, p.isAbsolute)
  );
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isValidPendingEntry(entry) {
  return (
    isUsableHistoryRecord(entry) && isNonEmptyString(entry.releaseDirectory)
  );
}

function hasValidPendingOwnership(entry) {
  return (
    isNonEmptyString(entry?.deployRoot) && isNonEmptyString(entry?.project)
  );
}

function isMergeablePendingEntry(entry) {
  return isValidPendingEntry(entry) && hasValidPendingOwnership(entry);
}

function cleanSingleReleaseRecord(
  record,
  protectedRecords,
  run,
  base,
  { inspectExistingImages = false } = {},
) {
  const protectedImages = new Set(
    protectedRecords.flatMap((r) => Object.values(r.images || {})),
  );
  const protectedIds = new Set(
    protectedRecords.flatMap((r) => Object.values(r.imageIds || {})),
  );
  const targetCanonical = canonicalDirectory(record.releaseDirectory);
  for (const r of protectedRecords) {
    const protectedDir = canonicalDirectory(r?.releaseDirectory);
    if (pathsOverlap(targetCanonical, protectedDir)) {
      throw new Error(
        `Refusing to remove release directory ${record.releaseDirectory}; path overlaps protected release ${r.releaseDirectory}`,
      );
    }
  }
  if (record.delivery === "archive") {
    for (const component of ["api", "web"]) {
      const image = record.images?.[component];
      if (
        image &&
        !protectedImages.has(image) &&
        !protectedIds.has(record.imageIds?.[component]) &&
        image.endsWith(`:${record.sha}`)
      ) {
        if (inspectExistingImages) {
          const present = run(["image", "ls", "--quiet", "--no-trunc", image]);
          if (!present) continue;
        }
        const id = run(["image", "inspect", "--format", "{{.Id}}", image]);
        if (id !== record.imageIds?.[component])
          throw new Error("Retired image identity changed");
        run(["image", "rm", image]);
      }
    }
  }
  if (!inspectExistingImages || existsSync(record.releaseDirectory)) {
    const directory = managedReleaseDirectory(record.releaseDirectory, base);
    for (const r of protectedRecords) {
      const protectedDir = canonicalDirectory(r?.releaseDirectory);
      if (pathsOverlap(directory, protectedDir)) {
        throw new Error(
          `Refusing to remove release directory ${directory}; path overlaps protected release ${r.releaseDirectory}`,
        );
      }
    }
    rmSync(directory, { recursive: true });
  }
}

function collectProtectedSets(protectedRecords) {
  const protectedImages = new Set();
  const protectedIds = new Set();
  for (const r of protectedRecords) {
    if (!r || typeof r !== "object") continue;
    for (const image of Object.values(r.images || {})) {
      if (isNonEmptyString(image)) protectedImages.add(image);
    }
    for (const id of Object.values(r.imageIds || {})) {
      if (isNonEmptyString(id)) protectedIds.add(id);
    }
  }
  return { protectedImages, protectedIds };
}

function isProtectedRecord(record, protectedRecords) {
  const recordDir = canonicalDirectory(record?.releaseDirectory);
  const { protectedImages, protectedIds } =
    collectProtectedSets(protectedRecords);
  for (const image of Object.values(record?.images || {})) {
    if (isNonEmptyString(image) && protectedImages.has(image)) return true;
  }
  for (const id of Object.values(record?.imageIds || {})) {
    if (isNonEmptyString(id) && protectedIds.has(id)) return true;
  }
  return protectedRecords.some((r) => {
    if (!r || typeof r !== "object") return false;
    const shaMatches =
      typeof record?.sha === "string" &&
      record.sha.length > 0 &&
      r.sha === record.sha;
    if (shaMatches) {
      return true;
    }
    const rDir = canonicalDirectory(r.releaseDirectory);
    if (pathsOverlap(recordDir, rDir)) {
      return true;
    }
    if (
      (!r.sha || !record?.sha) &&
      typeof record?.configurationHash === "string" &&
      record.configurationHash.length > 0 &&
      r.configurationHash === record.configurationHash
    ) {
      return true;
    }
    return false;
  });
}

function isDirectlyRetainedRecord(record, retainedRecords) {
  if (!isNonEmptyString(record?.sha)) return false;
  const recordDir = canonicalDirectory(record?.releaseDirectory);
  if (!recordDir) return false;
  return retainedRecords.some((r) => {
    if (!r || typeof r !== "object" || r.sha !== record.sha) return false;
    const rDir = canonicalDirectory(r.releaseDirectory);
    return Boolean(rDir && relative(recordDir, rDir) === "");
  });
}

function normalizeProtectedRecords(records) {
  return Array.isArray(records)
    ? records.filter(
        (r) =>
          Boolean(r) &&
          typeof r === "object" &&
          !Array.isArray(r) &&
          (isUsableHistoryRecord(r) ||
            typeof r.releaseDirectory === "string" ||
            Boolean(r.images) ||
            Boolean(r.imageIds) ||
            typeof r.configurationHash === "string"),
      )
    : [];
}

function pendingMergeKey(entry) {
  if (!isMergeablePendingEntry(entry)) {
    throw new Error(
      "Pending retention entry requires non-empty string ownership fields",
    );
  }
  return JSON.stringify([
    entry.deployRoot,
    entry.project,
    entry.sha,
    entry.releaseDirectory,
  ]);
}

function parseTimestampMs(value) {
  if (typeof value !== "string" || !value) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

function mergePendingEntries(existing, incoming) {
  if (
    !isMergeablePendingEntry(existing) ||
    !isMergeablePendingEntry(incoming)
  ) {
    throw new Error(
      "Cannot merge pending retention entries with invalid ownership",
    );
  }
  if (
    existing.deployRoot !== incoming.deployRoot ||
    existing.project !== incoming.project ||
    existing.sha !== incoming.sha ||
    existing.releaseDirectory !== incoming.releaseDirectory
  ) {
    throw new Error(
      "Cannot merge pending retention entries with different ownership keys",
    );
  }
  const existingMs = parseTimestampMs(existing.failedAt);
  const incomingMs = parseTimestampMs(incoming.failedAt);
  let incomingIsNewer = true;
  if (Number.isFinite(existingMs) && Number.isFinite(incomingMs)) {
    incomingIsNewer = incomingMs >= existingMs;
  } else if (Number.isFinite(existingMs) && !Number.isFinite(incomingMs)) {
    incomingIsNewer = false;
  }
  const older = incomingIsNewer ? existing : incoming;
  const newer = incomingIsNewer ? incoming : existing;
  const merged = {
    ...older,
    ...newer,
    ...(existing.images || incoming.images
      ? { images: { ...(existing.images || {}), ...(incoming.images || {}) } }
      : {}),
    ...(existing.imageIds || incoming.imageIds
      ? {
          imageIds: {
            ...(existing.imageIds || {}),
            ...(incoming.imageIds || {}),
          },
        }
      : {}),
  };
  if (newer.lastError || older.lastError) {
    merged.lastError = newer.lastError || older.lastError;
  }
  if (newer.failedAt || older.failedAt) {
    merged.failedAt = newer.failedAt || older.failedAt;
  }
  return merged;
}

export function retryPendingRetention(
  stateDir,
  retained,
  run,
  base = process.env.DEPLOY_ROOT,
  options = {},
) {
  if (!stateDir) return;
  withRetentionCleanup(stateDir, base, (pendingPath) => {
    const pending = readPendingRetention(pendingPath, options.readFileSync);
    if (!pending) return;
    if (pending.length === 0) {
      writePendingRetention(pendingPath, []);
      return;
    }
    if (!base) {
      console.warn(
        `phase=retention status=cleanup-deferred reason=missing-deploy-root pending=${pendingPath}`,
      );
      return;
    }
    const resolvedBase = (options.realpathSync || realpathSync)(base);
    const safeRetained = Array.isArray(retained)
      ? retained.filter(isUsableHistoryRecord)
      : [];
    const safeInFlight = normalizeProtectedRecords(options.protectedRecords);
    const allProtected = [...safeRetained, ...safeInFlight];
    const remaining = [];
    for (const entry of pending) {
      if (!isValidPendingEntry(entry)) {
        remaining.push(entry);
        console.warn(
          `phase=retention status=cleanup-deferred reason=malformed-entry pending=${pendingPath}`,
        );
        continue;
      }
      if (!hasValidPendingOwnership(entry)) {
        remaining.push(entry);
        console.warn(
          `phase=retention status=cleanup-deferred path=${entry.releaseDirectory} reason=unknown-ownership`,
        );
        continue;
      }
      if (
        entry.deployRoot !== resolvedBase ||
        !options.projectName ||
        entry.project !== options.projectName
      ) {
        remaining.push(entry);
        console.warn(
          `phase=retention status=cleanup-deferred path=${entry.releaseDirectory} reason=project-mismatch`,
        );
        continue;
      }
      if (isDirectlyRetainedRecord(entry, safeRetained)) {
        continue;
      }
      if (isProtectedRecord(entry, safeRetained)) {
        const protectedReason = "retained-resource-protected";
        remaining.push({ ...entry, protectedReason });
        console.warn(
          `phase=retention status=cleanup-deferred path=${entry.releaseDirectory} sha=${entry.sha} reason=${protectedReason}`,
        );
        continue;
      }
      if (isProtectedRecord(entry, safeInFlight)) {
        const protectedReason = "in-flight-protected";
        remaining.push({ ...entry, protectedReason });
        console.warn(
          `phase=retention status=cleanup-deferred path=${entry.releaseDirectory} sha=${entry.sha} reason=${protectedReason}`,
        );
        continue;
      }
      try {
        cleanSingleReleaseRecord(entry, allProtected, run, base, {
          inspectExistingImages: true,
        });
      } catch (error) {
        const restEntry = { ...entry };
        delete restEntry.protectedReason;
        remaining.push({
          ...restEntry,
          lastError: formatErrorReason(error),
          failedAt: new Date().toISOString(),
        });
        console.warn(
          `phase=retention status=cleanup-deferred path=${entry.releaseDirectory} reason=${formatErrorReason(error)}`,
        );
      }
    }
    writePendingRetention(pendingPath, remaining);
  });
}

export function cleanRetired(
  previous,
  retained,
  run,
  base = process.env.DEPLOY_ROOT,
  options = {},
) {
  if (!base || !previous) return;
  withRetentionCleanup(options.stateDir, base, (pendingPath) => {
    const safeRetained = Array.isArray(retained)
      ? retained.filter(isUsableHistoryRecord)
      : [];
    const safeInFlight = normalizeProtectedRecords(options.protectedRecords);
    const allProtected = [...safeRetained, ...safeInFlight];
    const priorHistory = Array.isArray(previous.history)
      ? previous.history
      : [];
    const pendingEntries = [];
    let resolvedBase;
    try {
      resolvedBase = (options.realpathSync || realpathSync)(base);
    } catch (error) {
      if (error?.code === "ENOENT") {
        console.warn(
          `phase=retention status=cleanup-deferred path=${base} reason=missing-deploy-root`,
        );
        return;
      }
      throw error;
    }
    for (const record of [previous, ...priorHistory]) {
      if (!isUsableHistoryRecord(record)) continue;
      if (isDirectlyRetainedRecord(record, safeRetained)) continue;
      const protectedByRetained = isProtectedRecord(record, safeRetained);
      const protectedByInFlight =
        !protectedByRetained && isProtectedRecord(record, safeInFlight);
      if (protectedByRetained || protectedByInFlight) {
        if (
          isNonEmptyString(record.releaseDirectory) &&
          existsSync(record.releaseDirectory)
        ) {
          const protectedReason = protectedByRetained
            ? "retained-resource-protected"
            : "in-flight-protected";
          console.warn(
            `phase=retention status=cleanup-deferred path=${record.releaseDirectory} sha=${record.sha} reason=${protectedReason}`,
          );
          if (pendingPath) {
            pendingEntries.push({
              sha: record.sha,
              releaseDirectory: record.releaseDirectory,
              deployRoot: resolvedBase,
              ...(options.projectName ? { project: options.projectName } : {}),
              ...(record.delivery ? { delivery: record.delivery } : {}),
              ...(record.images ? { images: record.images } : {}),
              ...(record.imageIds ? { imageIds: record.imageIds } : {}),
              protectedReason,
              lastError: protectedReason,
              failedAt: new Date().toISOString(),
            });
          }
        }
        continue;
      }
      try {
        cleanSingleReleaseRecord(record, allProtected, run, base);
      } catch (error) {
        const reason = formatErrorReason(error);
        const imageList = Object.values(record.images || {})
          .filter(Boolean)
          .join(",");
        console.warn(
          `phase=retention status=cleanup-deferred path=${record.releaseDirectory || "<missing>"}${imageList ? ` images=${imageList}` : ""} reason=${reason}`,
        );
        if (pendingPath) {
          pendingEntries.push({
            sha: record.sha,
            releaseDirectory: record.releaseDirectory,
            deployRoot: resolvedBase,
            ...(options.projectName ? { project: options.projectName } : {}),
            ...(record.delivery ? { delivery: record.delivery } : {}),
            ...(record.images ? { images: record.images } : {}),
            ...(record.imageIds ? { imageIds: record.imageIds } : {}),
            lastError: reason,
            failedAt: new Date().toISOString(),
          });
        }
      }
    }
    if (pendingEntries.length > 0) {
      const existingList =
        readPendingRetention(pendingPath, options.readFileSync) ?? [];
      const preservedInvalid = [];
      const merged = new Map();
      for (const existing of existingList) {
        if (!isValidPendingEntry(existing)) {
          preservedInvalid.push(existing);
          console.warn(
            `phase=retention status=cleanup-deferred reason=malformed-entry pending=${pendingPath}`,
          );
          continue;
        }
        if (!hasValidPendingOwnership(existing)) {
          preservedInvalid.push(existing);
          console.warn(
            `phase=retention status=cleanup-deferred path=${existing.releaseDirectory} reason=unknown-ownership`,
          );
          continue;
        }
        const key = pendingMergeKey(existing);
        merged.set(
          key,
          merged.has(key)
            ? mergePendingEntries(merged.get(key), existing)
            : existing,
        );
      }
      for (const item of pendingEntries) {
        if (!isValidPendingEntry(item)) continue;
        if (!hasValidPendingOwnership(item)) {
          preservedInvalid.push(item);
          console.warn(
            `phase=retention status=cleanup-deferred path=${item.releaseDirectory} reason=unknown-ownership`,
          );
          continue;
        }
        const key = pendingMergeKey(item);
        merged.set(
          key,
          merged.has(key) ? mergePendingEntries(merged.get(key), item) : item,
        );
      }
      writePendingRetention(pendingPath, [
        ...preservedInvalid,
        ...merged.values(),
      ]);
    }
  });
}
