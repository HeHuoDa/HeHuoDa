import { spawnSync } from "node:child_process";
import { resolve, isAbsolute, posix } from "node:path";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { readManifest } from "./manifest.mjs";

export const SNAPSHOT_KEYS = [
  "ADMIN_ALLOWED_ORIGINS",
  "H5_ALLOWED_ORIGINS",
  "API_TRUSTED_PROXY_CIDRS",
  "PROXY_SUBNET",
  "PROXY_WEB_IP",
  "INGESTION_ENABLED",
];

export function normalizeSnapshotSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const normalized = {};
  for (const key of SNAPSHOT_KEYS) {
    // Older releases still render this key from their shared environment file.
    if (key === "INGESTION_ENABLED" && raw[key] === undefined) continue;
    normalized[key] = raw[key] === undefined ? "" : String(raw[key]);
  }
  return normalized;
}

export function validateAllowedOrigins(raw, label, httpsOnly = true) {
  if (!raw) return [];
  return [
    ...new Set(
      String(raw)
        .split(",")
        .map((value) => {
          const origin = value.trim();
          const url = new URL(origin);
          if (
            url.hostname.includes("*") ||
            url.origin !== origin ||
            !["http:", "https:"].includes(url.protocol) ||
            (httpsOnly && url.protocol !== "https:")
          ) {
            throw new Error(
              `${label} must be exact origins without paths or wildcards${httpsOnly ? " (HTTPS only)" : ""}`,
            );
          }
          return origin;
        }),
    ),
  ];
}

export const root = resolve(import.meta.dirname, "..");
export const stateDirectory = resolve(
  process.env.DEPLOY_STATE_DIR || resolve(import.meta.dirname, "state"),
);
export const backupDirectory = resolve(
  process.env.DEPLOY_BACKUP_DIR || resolve(import.meta.dirname, "backups"),
);
export const envFile = resolve(
  process.env.DEPLOY_ENV_FILE || resolve(import.meta.dirname, ".env"),
);

export function releaseContext(tag, record) {
  if (
    record &&
    (!record.releaseDirectory || !isAbsolute(record.releaseDirectory))
  )
    throw new Error(
      "Previous release lacks an absolute configuration directory; adopt its verified release metadata before updating",
    );
  const releaseDirectory =
    record?.releaseDirectory || process.env.DEPLOY_RELEASE_DIR || root;
  const manifest = readManifest(releaseDirectory, tag);
  const images = manifest.images;
  if (
    record?.images &&
    (record.images.api !== images.api || record.images.web !== images.web)
  )
    throw new Error(
      "Recorded release digests differ from its retained manifest",
    );
  if (record?.delivery && record.delivery !== (manifest.delivery || "registry"))
    throw new Error("Recorded delivery type differs from retained manifest");
  if (
    manifest.delivery === "archive" &&
    record?.imageIds &&
    ["api", "web"].some(
      (component) =>
        record.imageIds[component] !== manifest.imageIds[component],
    )
  )
    throw new Error("Recorded image identities differ from retained manifest");
  const settings = normalizeSnapshotSettings(record?.settings);
  return {
    releaseDirectory,
    images,
    delivery: manifest.delivery || "registry",
    ...(manifest.delivery === "archive"
      ? { imageIds: manifest.imageIds, platform: manifest.platform }
      : record?.imageIds
        ? { imageIds: record.imageIds }
        : {}),
    configurationHash: record?.configurationHash,
    ...(settings ? { settings } : record ? { legacyConfiguration: true } : {}),
    tls: record?.tls ?? process.env.DEPLOY_TLS === "true",
    publicUrl: record?.publicUrl ?? process.env.DEPLOY_PUBLIC_URL ?? "",
  };
}

export function isMissingDatabaseVolume(result, volumeName) {
  return (
    result.status === 1 &&
    !result.error &&
    !result.signal &&
    !result.stdout?.trim() &&
    result.stderr?.replace(/\r?\n$/, "") ===
      `Error response from daemon: get ${volumeName}: no such volume`
  );
}

export function docker(args, options = {}) {
  const {
    noDiagnosticsLog = false,
    allowMissingVolume = false,
    ...spawnOptions
  } = options;
  const result = spawnSync(process.env.DOCKER_BIN || "docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 600_000,
    ...spawnOptions,
  });
  if (
    allowMissingVolume &&
    args[0] === "volume" &&
    args[1] === "inspect" &&
    isMissingDatabaseVolume(result, args[2])
  ) {
    return null;
  }
  if (result.error || result.status !== 0) {
    if (noDiagnosticsLog) {
      throw new Error(`Docker operation failed (${args[0]})`);
    }
    // Do not print Docker arguments, environment values or captured stderr: they may contain secrets.
    const logs = resolve(stateDirectory, "logs");
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    const log = resolve(logs, `${Date.now()}-${randomUUID()}.log`);
    writeFileSync(
      log,
      result.stderr ||
        result.error?.message ||
        "Docker exited without diagnostics",
      { mode: 0o600 },
    );
    // Only fixed categories are exportable. Raw stderr can contain credentials or data.
    const categories = Object.entries({
      "connection-refused": /connection refused/i,
      "server-restarting": /shutting down|starting up|terminated abnormally/i,
      "out-of-memory": /out of memory|cannot allocate memory|oom/i,
      "permission-denied":
        /permission denied|authentication failed|unauthorized/i,
      "archive-invalid":
        /not a valid archive|unsupported version.*header|unexpected end of file/i,
      "sql-error": /pg_restore: error:|ERROR:|SQLSTATE/i,
      timeout: /timed out|timeout/i,
    })
      .filter(([, pattern]) => pattern.test(result.stderr || ""))
      .map(([name]) => name);
    writeFileSync(
      `${log}.json`,
      JSON.stringify({
        operation: [
          "compose",
          "exec",
          "run",
          "pull",
          "inspect",
          "build",
        ].includes(args[0])
          ? args[0]
          : "other",
        exitCode: result.status,
        categories: categories.length ? categories : ["unclassified"],
      }) + "\n",
      { mode: 0o600 },
    );
    throw new Error(
      `Docker operation failed (${args[0]}); diagnostics: ${log}`,
    );
  }
  return result.stdout?.trim() || "";
}

function activeTag() {
  if (process.env.IMAGE_TAG) return sha(process.env.IMAGE_TAG);
  const state = resolve(stateDirectory, "current.json");
  return existsSync(state)
    ? sha(JSON.parse(readFileSync(state, "utf8")).sha)
    : undefined;
}

export function compose(args, tag = activeTag(), options = {}) {
  let { release: context, ...runOptions } = options;
  const state = resolve(stateDirectory, "current.json");
  if (!context && existsSync(state)) {
    const record = JSON.parse(readFileSync(state, "utf8"));
    if (record.sha === tag) context = releaseContext(tag, record);
  }
  const directory = context?.releaseDirectory || root;
  const files = ["-f", resolve(directory, "compose.deploy.yaml")];
  if (context ? context.tls : process.env.DEPLOY_TLS === "true")
    files.push("-f", resolve(directory, "compose.tls.yaml"));
  const env = { ...process.env, ...(runOptions.env || {}) };
  if (context?.settings || context?.legacyConfiguration) {
    // Prevent ambient shell exports from mutating historical or snapshotted release configs.
    for (const key of SNAPSHOT_KEYS) delete env[key];
    if (context.settings) Object.assign(env, context.settings);
  }
  return docker(["compose", "--env-file", envFile, ...files, ...args], {
    ...runOptions,
    env: {
      ...env,
      ...(tag ? { IMAGE_TAG: tag } : {}),
      ...(context?.images
        ? { API_IMAGE: context.images.api, WEB_IMAGE: context.images.web }
        : {}),
    },
  });
}

export function sha(value) {
  if (!/^[a-f0-9]{40}$/.test(value || ""))
    throw new Error("Release requires a full lowercase commit SHA");
  return value;
}

export function waitFor(check, attempts = 40) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      if (check()) return;
    } catch {
      // A starting dependency may temporarily fail.
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  }
  throw new Error("Service did not become ready before the deadline");
}

export function verifyApplication(tag, context) {
  const run = (args) => compose(args, tag, { release: context });
  run([
    "exec",
    "-T",
    "api",
    "node",
    "--input-type=module",
    "-e",
    `
    for (const path of ['/health/ready', '/colleges', '/competitions']) {
      const r = await fetch('http://127.0.0.1:3001/api/v1' + path);
      if (!r.ok || !(r.headers.get('content-type') || '').includes('application/json')) process.exit(1);
      const value = await r.json();
      if (path === '/health/ready' && value.status !== 'ready') process.exit(1);
      if (path === '/colleges' && !Array.isArray(value)) process.exit(1);
      if (path === '/competitions' && !Array.isArray(value.items)) process.exit(1);
    }
  `,
  ]);
  run(["exec", "-T", "web", "nginx", "-t"]);
  run([
    "exec",
    "-T",
    "web",
    "wget",
    "-q",
    "--spider",
    "http://127.0.0.1/_health",
  ]);
  if (!(context ? context.tls : process.env.DEPLOY_TLS === "true")) {
    run([
      "exec",
      "-T",
      "web",
      "wget",
      "-q",
      "-O",
      "/dev/null",
      "http://127.0.0.1/api/v1/health/ready",
    ]);
  }
}

const NAMED_VOLUME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const POSTGRES_ROOT = "/var/lib/postgresql";
const LEGACY_PGDATA = POSTGRES_ROOT + "/data";
const OFFICIAL_POSTGRES =
  /^(?:(?:docker\.io\/)?library\/|docker\.io\/)?postgres(?=[:@]|$)/;

export function parsePostgresMajorVersion(image) {
  if (typeof image !== "string" || !image.trim()) return null;
  const withoutDigest = image.trim().split("@")[0];
  const lastSegment = withoutDigest.slice(withoutDigest.lastIndexOf("/") + 1);
  const colonIdx = lastSegment.indexOf(":");
  if (colonIdx < 0) return null;
  const tag = lastSegment.slice(colonIdx + 1);
  const match = /^(\d+)(?:[.-]|$)/.exec(tag);
  return match ? Number(match[1]) : null;
}

export function extractEnvVar(env, name) {
  if (Array.isArray(env)) {
    const prefix = `${name}=`;
    let found;
    for (const entry of env) {
      if (typeof entry === "string" && entry.startsWith(prefix)) {
        found = entry.slice(prefix.length);
      }
    }
    return found;
  }
  if (env && typeof env === "object") {
    return typeof env[name] === "string" ? env[name] : undefined;
  }
  return undefined;
}

export function isValidNamedVolume(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 255 &&
    NAMED_VOLUME_RE.test(name)
  );
}

function postgresPath(path) {
  if (
    typeof path !== "string" ||
    !posix.isAbsolute(path) ||
    path.includes("\0")
  )
    return "";
  return posix.normalize(path).replace(/\/$/, "") || "/";
}

function coversPath(target, path) {
  return (
    target === path || path.startsWith(target === "/" ? target : target + "/")
  );
}

export function effectivePgdata({ configEnv, liveEnv, image } = {}) {
  const rawConfig = extractEnvVar(configEnv, "PGDATA");
  if (rawConfig !== undefined) {
    const norm = postgresPath(rawConfig);
    return norm || null;
  }
  const rawLive = extractEnvVar(liveEnv, "PGDATA");
  if (rawLive !== undefined) {
    const norm = postgresPath(rawLive);
    return norm || null;
  }
  const major = parsePostgresMajorVersion(image);
  const official = OFFICIAL_POSTGRES.test(image || "");
  if (!official || major === null || major < 1) return null;
  return major >= 18 ? POSTGRES_ROOT + "/" + major + "/docker" : LEGACY_PGDATA;
}

function databaseDataMount(mounts, db, label, live = false) {
  const major = parsePostgresMajorVersion(db.image);
  const official = OFFICIAL_POSTGRES.test(db.image || "");
  const expectedConfigPgdata = effectivePgdata({
    configEnv: db.env,
    image: db.image,
  });
  const pgdata = effectivePgdata({
    configEnv: db.env,
    liveEnv: live ? db.liveEnv : undefined,
    image: db.image,
  });
  if (!pgdata || !expectedConfigPgdata) {
    throw new Error(
      label +
        ": PGDATA must be an absolute path or a known official image default",
    );
  }
  if (live) {
    const runningPgdata = extractEnvVar(db.liveEnv, "PGDATA");
    if (postgresPath(runningPgdata) !== expectedConfigPgdata) {
      throw new Error(
        label +
          ": live PGDATA (" +
          (runningPgdata ?? "<unset>") +
          ") differs from release PGDATA (" +
          expectedConfigPgdata +
          ")",
      );
    }
  }
  const overlapping = mounts.filter(({ target }) => {
    const path = postgresPath(target);
    return path && (coversPath(path, pgdata) || coversPath(pgdata, path));
  });
  if (overlapping.length === 0) {
    throw new Error(
      label + ": no PostgreSQL data mount covers PGDATA " + pgdata,
    );
  }
  if (overlapping.length > 1) {
    throw new Error(
      label + ": multiple PostgreSQL data mounts intersect PGDATA " + pgdata,
    );
  }
  const mount = overlapping[0];
  const target = postgresPath(mount.target);
  const validDirect = target === LEGACY_PGDATA && !(official && major >= 18);
  const validParent =
    target === POSTGRES_ROOT &&
    major >= 17 &&
    pgdata !== target &&
    (major >= 18 || !coversPath(LEGACY_PGDATA, pgdata));
  if (!(validDirect || validParent) || !coversPath(target, pgdata)) {
    throw new Error(
      label +
        ": mount target " +
        mount.target +
        " requires matching PostgreSQL version and PGDATA (" +
        pgdata +
        ")",
    );
  }
  return mount;
}

function observedMountsFromInspect(mounts, liveTmpfs) {
  const observed = mounts.map((entry) => ({
    target: entry?.Destination,
    type: entry?.Type,
    source: entry?.Name,
    hostSource: entry?.Source,
  }));
  for (const target of Object.keys(liveTmpfs ?? {})) {
    if (
      !observed.some(
        (entry) =>
          entry.type === "tmpfs" &&
          postgresPath(entry.target) === postgresPath(target),
      )
    )
      observed.push({ target, type: "tmpfs" });
  }
  return observed;
}

function inspectSingleContainer(runDocker, containerId, label) {
  const inspected = JSON.parse(runDocker(["inspect", containerId]));
  const info = Array.isArray(inspected)
    ? inspected.length === 1
      ? inspected[0]
      : null
    : inspected;
  if (
    !info ||
    typeof info !== "object" ||
    Array.isArray(info) ||
    !Array.isArray(info.Mounts)
  ) {
    throw new Error(
      `${label} inspect returned an invalid or ambiguous payload`,
    );
  }
  return info;
}

function assertNoInheritedDbConfig(config) {
  const db = config?.services?.db;
  if (
    Array.isArray(db?.volumes_from)
      ? db.volumes_from.length > 0
      : Boolean(db?.volumes_from)
  ) {
    throw new Error("db service must not inherit volumes via volumes_from");
  }
  if (db?.extends) {
    throw new Error("db service must not inherit configuration via extends");
  }
}

export function assertLiveDatabaseMounts(
  mounts,
  expectedVolume,
  label = "Running db container",
  dbContext = {},
) {
  const mountLabel = label + " does not mount expected database volume";
  if (!Array.isArray(mounts)) throw new Error(mountLabel + ": missing Mounts");
  assertNoVolumeSubpaths(
    (dbContext.liveMountOptions ?? []).map(
      (entry) => entry?.VolumeOptions?.Subpath,
    ),
    label,
  );
  const observed = observedMountsFromInspect(mounts, dbContext.liveTmpfs);
  const mount = databaseDataMount(observed, dbContext, mountLabel, true);
  if (mount.type !== "volume" || mount.source !== expectedVolume) {
    throw new Error(mountLabel);
  }
}

export function assertComposeDatabaseMounts({
  compose: runCompose = compose,
  docker: runDocker = docker,
  tag,
  context,
  dbConfig,
  expectedVolume,
  label = "Activated db container",
  required = true,
} = {}) {
  const containerId = runCompose(["ps", "--all", "-q", "db"], tag, {
    release: context,
  }).trim();
  if (!containerId) {
    if (required) {
      throw new Error(`${label} was not found after compose up`);
    }
    return null;
  }
  const dbInfo = inspectSingleContainer(runDocker, containerId, label);
  assertLiveDatabaseMounts(dbInfo.Mounts, expectedVolume, label, {
    image: dbConfig?.image,
    env: dbConfig?.environment,
    liveEnv: dbInfo.Config?.Env,
    liveTmpfs: dbInfo.HostConfig?.Tmpfs,
    liveMountOptions: dbInfo.HostConfig?.Mounts,
  });
  return dbInfo;
}

export const FIRST_INSTALL_TAKEOVER_HINT =
  "请人工核对 exact SHA 与数据库卷，按 docs/deployment.md 的显式接管流程建立发布记录";

export function assertCleanInitialInstall({
  compose: runCompose = compose,
  docker: runDocker = docker,
  tag,
  candidate,
  candidateConfig,
  recordedRetry = false,
}) {
  const expectedVolume = resolveDatabaseVolume(candidateConfig);
  const found = {};
  for (const service of ["api", "web", "db"]) {
    found[service] = runCompose(["ps", "--all", "-q", service], tag, {
      release: candidate,
    }).trim();
  }
  if (found.db) {
    const dbInfo = inspectSingleContainer(
      runDocker,
      found.db,
      "Existing db container",
    );
    const observed = observedMountsFromInspect(
      dbInfo.Mounts,
      dbInfo.HostConfig?.Tmpfs,
    );
    const mount = databaseDataMount(
      observed,
      {
        image: candidateConfig?.services?.db?.image,
        env: candidateConfig?.services?.db?.environment,
      },
      "Existing db container",
      false,
    );
    const actualVolume =
      mount.type === "volume" && mount.source
        ? mount.source
        : `${mount.type || "unknown"}:${mount.hostSource || "<unnamed>"}`;
    if (mount.type !== "volume" || actualVolume !== expectedVolume) {
      throw new Error(
        `检测到先前部署痕迹但无发布状态：现有 db 容器实际挂载卷 ${actualVolume} 与候选配置卷 ${expectedVolume} 不一致。${FIRST_INSTALL_TAKEOVER_HINT}`,
      );
    }
    if (recordedRetry || dbInfo.Config?.Env !== undefined) {
      assertLiveDatabaseMounts(
        dbInfo.Mounts,
        expectedVolume,
        "Existing db container",
        {
          image: candidateConfig?.services?.db?.image,
          env: candidateConfig?.services?.db?.environment,
          liveEnv: dbInfo.Config?.Env ?? [],
          liveTmpfs: dbInfo.HostConfig?.Tmpfs,
          liveMountOptions: dbInfo.HostConfig?.Mounts,
        },
      );
    }
  }
  const volume = inspectDatabaseVolume(expectedVolume, runDocker);
  if (volume.exists) {
    assertDatabaseVolumeOwner(volume, expectedVolume, candidateConfig.name);
  }
  if (
    (found.api || found.web || found.db) &&
    (!recordedRetry || !volume.exists)
  ) {
    throw new Error(
      `检测到先前部署痕迹但无发布状态。${FIRST_INSTALL_TAKEOVER_HINT}`,
    );
  }
  return volume.exists;
}

/**
 * Resolves the managed named volume for the `db` service from a rendered Compose
 * JSON model. Requires an explicit PostgreSQL data mount target and refuses
 * bind mounts, anonymous volumes, external volumes, or undeclared top-level volumes.
 */
export function resolveDatabaseVolume(config) {
  const projectName = config?.name;
  if (typeof projectName !== "string" || !projectName) {
    throw new Error(
      "Cannot determine database volume: missing Compose project name",
    );
  }
  assertNoInheritedDbConfig(config);
  const dbVolumes = config?.services?.db?.volumes;
  if (!Array.isArray(dbVolumes) || dbVolumes.length === 0) {
    throw new Error(
      "Cannot determine database volume: db service declares no volumes",
    );
  }
  assertNoVolumeSubpaths(
    dbVolumes.map((mount) => mount?.volume?.subpath),
    "db service",
  );
  const db = config.services.db;
  const tmpfs = Array.isArray(db.tmpfs) ? db.tmpfs : [db.tmpfs];
  const entry = databaseDataMount(
    [
      ...dbVolumes.filter((mount) => mount && typeof mount === "object"),
      ...tmpfs
        .filter((mount) => typeof mount === "string")
        .map((mount) => ({
          type: "tmpfs",
          target: mount.split(":")[0],
        })),
    ],
    { image: db.image, env: db.environment },
    "Cannot determine database volume",
  );
  if (entry.type !== undefined && entry.type !== "volume") {
    throw new Error(
      "Cannot determine database volume: db mount must be a managed named volume, not a bind mount",
    );
  }
  if (typeof entry.source !== "string" || entry.source.length === 0) {
    throw new Error(
      "Cannot determine database volume: db mount cannot be an anonymous volume",
    );
  }
  const topVolumes = config?.volumes;
  if (
    !topVolumes ||
    typeof topVolumes !== "object" ||
    Array.isArray(topVolumes) ||
    !Object.hasOwn(topVolumes, entry.source)
  ) {
    throw new Error(
      `Cannot determine database volume: top-level volume "${entry.source}" is not declared`,
    );
  }
  const topVolume = topVolumes[entry.source];
  if (!topVolume || typeof topVolume !== "object" || Array.isArray(topVolume)) {
    throw new Error(
      `Cannot determine database volume: invalid top-level volume "${entry.source}"`,
    );
  }
  if (topVolume.external) {
    throw new Error(
      `Cannot determine database volume: "${entry.source}" cannot be an external volume`,
    );
  }
  assertDatabaseVolumeStorage(
    topVolume.driver === undefined ? "local" : topVolume.driver,
    topVolume.driver_opts === undefined ? null : topVolume.driver_opts,
    `Compose volume "${entry.source}"`,
  );
  const resolved =
    topVolume.name !== undefined
      ? topVolume.name
      : `${projectName}_${entry.source}`;
  if (!isValidNamedVolume(resolved)) {
    throw new Error(
      `Cannot determine database volume: invalid named volume "${String(resolved)}"`,
    );
  }
  return resolved;
}

function assertNoVolumeSubpaths(subpaths, label) {
  if (subpaths.some((subpath) => subpath != null && subpath !== "")) {
    throw new Error(`${label} must not use volume.subpath`);
  }
}

function assertDatabaseVolumeStorage(driver, options, label) {
  // The default local volume is the only storage layout managed by release.
  const noOptions =
    options === null ||
    (options &&
      typeof options === "object" &&
      !Array.isArray(options) &&
      Object.keys(options).length === 0);
  if (driver !== "local" || !noOptions) {
    throw new Error(
      `${label} requires a local database volume without driver options (Driver=${JSON.stringify(driver)}, Options=${JSON.stringify(options)})`,
    );
  }
}

export function inspectDatabaseVolume(volumeName, runDocker = docker) {
  if (!isValidNamedVolume(volumeName)) {
    throw new Error(
      "Cannot determine database volume; aborting to avoid creating an empty database",
    );
  }
  let inspected;
  try {
    const output = runDocker(
      ["volume", "inspect", volumeName, "--format", "{{json .}}"],
      { allowMissingVolume: true },
    );
    if (output === null) return { exists: false };
    inspected = JSON.parse(output);
    if (inspected?.Name !== volumeName) {
      throw new Error("Volume inspect did not return the requested volume");
    }
  } catch (error) {
    throw new Error(
      `Cannot inspect database volume ${volumeName}; volume existence is unknown. ${FIRST_INSTALL_TAKEOVER_HINT}`,
      { cause: error },
    );
  }
  assertDatabaseVolumeStorage(
    inspected.Driver,
    inspected.Options,
    `Database volume ${volumeName}. ${FIRST_INSTALL_TAKEOVER_HINT}.`,
  );
  return {
    exists: true,
    driver: inspected.Driver,
    options: inspected.Options,
    labels: inspected.Labels,
  };
}

function assertDatabaseVolumeOwner(volume, volumeName, projectName) {
  if (
    !projectName ||
    volume.labels?.["com.docker.compose.project"] !== projectName
  ) {
    throw new Error(
      `Database volume ${volumeName} is not owned by project ${projectName}. ${FIRST_INSTALL_TAKEOVER_HINT}`,
    );
  }
}

export function assertExistingDatabaseVolume(
  volumeName,
  projectName,
  runDocker = docker,
) {
  const volume = inspectDatabaseVolume(volumeName, runDocker);
  if (!volume.exists) {
    throw new Error(
      `Expected database volume ${volumeName} does not exist; aborting recovery to avoid creating an empty database`,
    );
  }
  assertDatabaseVolumeOwner(volume, volumeName, projectName);
}

/**
 * Releases a directory-based deployment lock and reports unlock failures with
 * lock path, leftover entries, state commit status, and the original error chain.
 */
export function releaseLock(
  lockPath,
  { stateCommitted = false, primaryError } = {},
) {
  try {
    rmdirSync(lockPath);
  } catch (unlockError) {
    let entries = [];
    try {
      entries = readdirSync(lockPath);
    } catch {
      // Directory may be unreadable; report without entry names.
    }
    const commitStatus = stateCommitted
      ? "release state was committed (current.json already records the target release)"
      : "release state was NOT committed";
    const entryNote = entries.length
      ? `; remaining entries: ${entries.join(", ")}`
      : "";
    const detail = `Failed to remove lock directory ${lockPath} (${unlockError.code || unlockError.message})${entryNote}; ${commitStatus}`;
    if (primaryError) {
      const combined = new Error(
        `${primaryError.message}; additionally ${detail}`,
        {
          cause: primaryError,
        },
      );
      combined.unlockError = unlockError;
      throw combined;
    }
    throw new Error(detail, { cause: unlockError });
  }
}

export function validateDeploymentConfig(tag, context, options = {}) {
  const config = JSON.parse(
    compose(["config", "--format", "json"], tag, {
      release: context,
      ...(options.noDiagnosticsLog ? { noDiagnosticsLog: true } : {}),
    }),
  );
  assertNoInheritedDbConfig(config);
  if (
    config.volumes?.database?.name !== undefined &&
    !isValidNamedVolume(config.volumes.database.name)
  ) {
    throw new Error("Database volume name must be a valid Docker named volume");
  }
  resolveDatabaseVolume(config);
  const db = config.services.db.environment;
  if (
    context?.images &&
    (config.services.api.image !== context.images.api ||
      config.services.web.image !== context.images.web)
  )
    throw new Error(
      "Release configuration must use its verified API/Web digests",
    );
  const connection = new URL(config.services.api.environment.DATABASE_URL);
  if (
    connection.hostname !== "db" ||
    connection.port !== "5432" ||
    decodeURIComponent(connection.username) !== db.POSTGRES_USER ||
    decodeURIComponent(connection.password) !== db.POSTGRES_PASSWORD ||
    decodeURIComponent(connection.pathname.slice(1)) !== db.POSTGRES_DB
  ) {
    throw new Error(
      "DATABASE_URL must match POSTGRES_* and connect to db:5432",
    );
  }
  if (
    (context ? context.tls : process.env.DEPLOY_TLS === "true") &&
    !(context?.publicUrl ?? process.env.DEPLOY_PUBLIC_URL)?.startsWith(
      "https://",
    )
  ) {
    throw new Error(
      "TLS deployment requires DEPLOY_PUBLIC_URL=https://your-host",
    );
  }
  const httpsOnly = config.services.api.environment.NODE_ENV === "production";
  validateAllowedOrigins(
    config.services.api.environment.ADMIN_ALLOWED_ORIGINS,
    "ADMIN_ALLOWED_ORIGINS",
    httpsOnly,
  );
  validateAllowedOrigins(
    config.services.api.environment.H5_ALLOWED_ORIGINS,
    "H5_ALLOWED_ORIGINS",
    httpsOnly,
  );
  const ingestion = config.services.api.environment.INGESTION_ENABLED;
  if (ingestion !== undefined && !["true", "false"].includes(ingestion))
    throw new Error("INGESTION_ENABLED must be true or false");
  const trustedCidrs = config.services.api.environment.API_TRUSTED_PROXY_CIDRS;
  const webIp = config.services.web?.networks?.proxy?.ipv4_address;
  const hasProxyNetwork = Boolean(config.networks?.proxy);
  if ((webIp || hasProxyNetwork) && !trustedCidrs) {
    throw new Error(
      "Segregated proxy topology requires explicit API_TRUSTED_PROXY_CIDRS",
    );
  }
  if (trustedCidrs) {
    const peers = new BlockList();
    const entries = String(trustedCidrs)
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    if (!entries.length)
      throw new Error("API_TRUSTED_PROXY_CIDRS must list explicit host CIDRs");
    for (const entry of entries) {
      const [address, prefix, ...extra] = entry.split("/");
      const family = isIP(address ?? "");
      const bits = Number(prefix);
      const exactBits = family === 4 ? 32 : 128;
      if (
        extra.length ||
        !family ||
        prefix === undefined ||
        !/^\d+$/.test(prefix) ||
        bits !== exactBits
      ) {
        throw new Error(
          "API_TRUSTED_PROXY_CIDRS must pin single proxy addresses (/32 or /128)",
        );
      }
      peers.addAddress(address, family === 4 ? "ipv4" : "ipv6");
    }
    if (
      webIp &&
      (entries.length !== 1 ||
        entries[0] !== `${webIp}/32` ||
        !peers.check(webIp, "ipv4"))
    ) {
      throw new Error(
        "API_TRUSTED_PROXY_CIDRS must match the exact pinned web proxy IP (/32)",
      );
    }
  }
}

const sleepFor = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// One probe of a public path. Reasons are fixed strings so the log stays free
// of hosts, URLs and credentials.
async function probePublicPath(path, base, fetchImpl) {
  try {
    const response = await fetchImpl(new URL(path, base), {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      return {
        ok: false,
        reason: "status",
        code: String(response.status),
        message: "Public application check failed",
      };
    if (path === "/") {
      if (
        !(response.headers.get("content-type") || "").includes("text/html") ||
        !(await response.text()).includes("<html")
      )
        return {
          ok: false,
          reason: "not-html",
          message: "Public H5 entry is not HTML",
        };
      return { ok: true };
    }
    if (
      !(response.headers.get("content-type") || "").includes("application/json")
    )
      return {
        ok: false,
        reason: "non-json",
        message: "Public API returned non-JSON",
      };
    const value = await response.json();
    if (path.endsWith("/ready") && value.status !== "ready")
      return {
        ok: false,
        reason: "not-ready",
        message: "Public API is not ready",
      };
    if (path.endsWith("/colleges") && !Array.isArray(value))
      return {
        ok: false,
        deterministic: true,
        reason: "shape",
        message: "Public college query returned an invalid shape",
      };
    if (path.endsWith("/competitions") && !Array.isArray(value.items))
      return {
        ok: false,
        deterministic: true,
        reason: "shape",
        message: "Public competition query returned an invalid shape",
      };
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: error?.name === "TimeoutError" ? "timeout" : "unreachable",
      message: "Public application check failed",
    };
  }
}

// A recreated web container can be briefly unreachable on its published port,
// so a transient failure is retried and a deterministic shape mismatch is not.
async function checkPublicPath(path, base, fetchImpl, attempts, delayMs) {
  const failure = {
    reason: "unreachable",
    code: "",
    message: "Public application check failed",
  };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await probePublicPath(path, base, fetchImpl);
    if (result.ok || result.deterministic) return result;
    failure.reason = result.reason;
    failure.code = result.code || "";
    failure.message = result.message;
    if (attempt < attempts - 1) await sleepFor(delayMs);
  }
  return { ok: false, ...failure };
}

export async function verifyPublicApplication(
  context,
  { attempts = 20, delayMs = 1500, fetchImpl = fetch, log = console.log } = {},
) {
  const publicUrl = context?.publicUrl ?? process.env.DEPLOY_PUBLIC_URL;
  if (!publicUrl) return;
  const base = new URL(publicUrl);
  if (base.username || base.password || base.search || base.hash)
    throw new Error("Invalid public deployment URL");
  for (const path of [
    "/",
    "/api/v1/health/ready",
    "/api/v1/colleges",
    "/api/v1/competitions",
  ]) {
    const result = await checkPublicPath(
      path,
      base,
      fetchImpl,
      attempts,
      delayMs,
    );
    if (!result.ok) {
      log(
        `phase=public-check status=failed path=${path} reason=${result.reason}${result.code ? ` code=${result.code}` : ""}`,
      );
      throw new Error(result.message);
    }
    log(`phase=public-check status=verified path=${path}`);
  }
}
