import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isIP } from "node:net";
import {
  SNAPSHOT_KEYS,
  assertComposeDatabaseMounts,
  assertExistingDatabaseVolume,
  assertLiveDatabaseMounts,
  compose,
  docker,
  extractEnvVar,
  normalizeSnapshotSettings,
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
import { containerSnapshot, planStackRecovery } from "./stack-recovery.mjs";
import { configurationHash } from "./release.mjs";
import {
  successfulHistory,
  cleanRetired,
  managedReleaseDirectory,
  assertRetentionHistory,
  retryPendingRetention,
} from "./history.mjs";
import { ensureReleaseImages, verifyLocalImages } from "./images.mjs";
import {
  JOURNAL_FILE,
  readJournal,
  reconcileJournal,
  removeJournalFile,
  usableMaintenanceId,
  writeJournal,
} from "./journal.mjs";

const DEFAULT_PROXY_SUBNET = "172.29.227.0/24";
const DEFAULT_PROXY_WEB_IP = "172.29.227.10";
const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "name",
  "networks",
  "services",
  "volumes",
  "x-logging",
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function keysWithin(object, allowed) {
  return (
    isPlainObject(object) &&
    Object.keys(object).every((key) => allowed.includes(key))
  );
}

function isEmptyNetworkAttachment(value) {
  return (
    value === null ||
    value === undefined ||
    (isPlainObject(value) && Object.keys(value).length === 0)
  );
}

function networkNames(service) {
  return Object.keys(service?.networks || {}).sort();
}

export function isSegregatedTopology(config) {
  const names = Object.keys(config?.networks || {}).sort();
  if (JSON.stringify(names) !== JSON.stringify(["internal", "proxy"]))
    return false;
  const projectName = config?.name;
  const internalNet = config.networks.internal;
  const proxyNet = config.networks.proxy;
  if (
    !keysWithin(internalNet, ["name", "driver", "internal", "ipam"]) ||
    (internalNet.name !== undefined &&
      internalNet.name !== `${projectName}_internal`) ||
    internalNet.internal !== true ||
    (internalNet.driver && internalNet.driver !== "bridge") ||
    !isEmptyNetworkAttachment(internalNet.ipam)
  ) {
    return false;
  }
  const ipamConfig = proxyNet?.ipam?.config;
  if (
    !keysWithin(proxyNet, ["name", "driver", "ipam"]) ||
    (proxyNet.name !== undefined && proxyNet.name !== `${projectName}_proxy`) ||
    proxyNet.driver !== "bridge" ||
    !keysWithin(proxyNet.ipam, ["driver", "config"]) ||
    (proxyNet.ipam.driver && proxyNet.ipam.driver !== "default") ||
    !Array.isArray(ipamConfig) ||
    ipamConfig.length !== 1 ||
    !keysWithin(ipamConfig[0], ["subnet"]) ||
    !ipamConfig[0].subnet
  ) {
    return false;
  }
  const webProxy = config.services?.web?.networks?.proxy;
  return (
    JSON.stringify(networkNames(config.services?.db)) ===
      JSON.stringify(["internal"]) &&
    isEmptyNetworkAttachment(config.services?.db?.networks?.internal) &&
    JSON.stringify(networkNames(config.services?.api)) ===
      JSON.stringify(["internal", "proxy"]) &&
    isEmptyNetworkAttachment(config.services?.api?.networks?.internal) &&
    isEmptyNetworkAttachment(config.services?.api?.networks?.proxy) &&
    JSON.stringify(networkNames(config.services?.web)) ===
      JSON.stringify(["proxy"]) &&
    keysWithin(webProxy, ["ipv4_address"]) &&
    isIP(String(webProxy?.ipv4_address || "")) === 4
  );
}

function isDefaultTopology(config) {
  const names = Object.keys(config?.networks || {}).sort();
  const projectName = config?.name;
  const defNet = config?.networks?.default;
  return (
    JSON.stringify(names) === JSON.stringify(["default"]) &&
    keysWithin(defNet, ["name", "driver", "ipam"]) &&
    (defNet?.name === undefined || defNet.name === `${projectName}_default`) &&
    (!defNet?.driver || defNet.driver === "bridge") &&
    isEmptyNetworkAttachment(defNet?.ipam) &&
    ["db", "api", "web"].every(
      (service) =>
        JSON.stringify(networkNames(config.services?.[service])) ===
          JSON.stringify(["default"]) &&
        isEmptyNetworkAttachment(config.services?.[service]?.networks?.default),
    )
  );
}

function normalizeVolumeEntry(volume) {
  if (
    isPlainObject(volume) &&
    volume.type === "bind" &&
    volume.target === "/etc/nginx/conf.d/default.conf" &&
    volume.read_only === true &&
    typeof volume.source === "string" &&
    /(?:^|[\\/])deploy[\\/]nginx[\\/]https\.conf$/.test(volume.source)
  ) {
    return { ...volume, source: "<release>/deploy/nginx/https.conf" };
  }
  if (
    typeof volume === "string" &&
    /^[^:]+[\\/]deploy[\\/]nginx[\\/]https\.conf:\/etc\/nginx\/conf\.d\/default\.conf:ro$/.test(
      volume,
    )
  ) {
    return "<release>/deploy/nginx/https.conf:/etc/nginx/conf.d/default.conf:ro";
  }
  return volume;
}

function normalizeService(
  service,
  {
    allowImage = false,
    stripSnapshotEnv = false,
    allowHttpsTlsMount = false,
  } = {},
) {
  const copy = { ...(service || {}) };
  delete copy.networks;
  if (allowImage) {
    delete copy.image;
    if (copy.build && typeof copy.build === "object") {
      copy.build = { ...copy.build };
      delete copy.build.context;
    }
  }
  if (allowHttpsTlsMount && Array.isArray(copy.volumes)) {
    copy.volumes = copy.volumes.map(normalizeVolumeEntry);
  }
  if (
    stripSnapshotEnv &&
    copy.environment &&
    typeof copy.environment === "object"
  ) {
    const env = { ...normalizeEnvironment(copy.environment) };
    for (const key of SNAPSHOT_KEYS) delete env[key];
    copy.environment = env;
  }
  return copy;
}

/**
 * Allows only identical structure or declared `default` <-> `proxy`/`internal`
 * topology switches, SNAPSHOT_KEYS environment changes on `api`, and verified
 * `api`/`web` image reference updates.
 */
export function assertAllowedTopologyTransition(
  previousConfig,
  candidateConfig,
) {
  for (const config of [previousConfig, candidateConfig]) {
    if (
      !isPlainObject(config) ||
      Object.keys(config).some((key) => !ALLOWED_TOP_LEVEL_KEYS.has(key))
    ) {
      throw new Error(
        "Unsupported top-level Compose configuration; maintenance aborted",
      );
    }
  }
  if (previousConfig.name !== candidateConfig.name)
    throw new Error("Compose project name changed; maintenance aborted");
  if (
    JSON.stringify(previousConfig["x-logging"]) !==
    JSON.stringify(candidateConfig["x-logging"])
  )
    throw new Error(
      "Compose logging anchor configuration changed; maintenance aborted",
    );
  if (
    JSON.stringify(previousConfig.volumes) !==
    JSON.stringify(candidateConfig.volumes)
  )
    throw new Error("Database volumes changed; maintenance aborted");
  resolveDatabaseVolume(previousConfig);
  resolveDatabaseVolume(candidateConfig);
  const prevServices = Object.keys(previousConfig.services || {}).sort();
  const nextServices = Object.keys(candidateConfig.services || {}).sort();
  if (
    JSON.stringify(prevServices) !== JSON.stringify(["api", "db", "web"]) ||
    JSON.stringify(nextServices) !== JSON.stringify(["api", "db", "web"])
  ) {
    throw new Error("Compose service set changed; maintenance aborted");
  }
  if (
    JSON.stringify(normalizeService(previousConfig.services.db)) !==
    JSON.stringify(normalizeService(candidateConfig.services.db))
  ) {
    throw new Error(
      "Database service configuration changed; maintenance aborted",
    );
  }
  if (
    JSON.stringify(
      normalizeService(previousConfig.services.api, {
        allowImage: true,
        stripSnapshotEnv: true,
      }),
    ) !==
    JSON.stringify(
      normalizeService(candidateConfig.services.api, {
        allowImage: true,
        stripSnapshotEnv: true,
      }),
    )
  ) {
    throw new Error(
      "API service structural configuration changed outside allowed snapshot keys",
    );
  }
  if (
    JSON.stringify(
      normalizeService(previousConfig.services.web, {
        allowImage: true,
        allowHttpsTlsMount: true,
      }),
    ) !==
    JSON.stringify(
      normalizeService(candidateConfig.services.web, {
        allowImage: true,
        allowHttpsTlsMount: true,
      }),
    )
  ) {
    throw new Error(
      "Web service structural configuration changed outside allowed network/image",
    );
  }

  const prevSegregated = isSegregatedTopology(previousConfig);
  const nextSegregated = isSegregatedTopology(candidateConfig);
  const prevDefault = isDefaultTopology(previousConfig);
  const nextDefault = isDefaultTopology(candidateConfig);

  if (!(
    (prevDefault && nextSegregated) ||
    (prevSegregated && nextSegregated) ||
    (prevSegregated && nextDefault) ||
    (prevDefault && nextDefault)
  )) {
    throw new Error(
      "Unsupported structural change outside declared proxy/internal topology transition",
    );
  }
  return {
    topologyChanged:
      JSON.stringify(previousConfig.networks) !==
        JSON.stringify(candidateConfig.networks) ||
      JSON.stringify(networkNames(previousConfig.services.db)) !==
        JSON.stringify(networkNames(candidateConfig.services.db)) ||
      JSON.stringify(networkNames(previousConfig.services.api)) !==
        JSON.stringify(networkNames(candidateConfig.services.api)) ||
      JSON.stringify(previousConfig.services.web.networks) !==
        JSON.stringify(candidateConfig.services.web.networks),
    prevSegregated,
    nextSegregated,
  };
}

function ipv4ToInt(address) {
  return address
    .split(".")
    .reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
}

function ipv4CidrRange(cidr) {
  const [address, prefixRaw, ...extra] = String(cidr || "").split("/");
  if (extra.length || isIP(address) !== 4 || !/^\d+$/.test(prefixRaw || ""))
    throw new Error(`Invalid IPv4 subnet CIDR: ${cidr}`);
  const prefix = Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32)
    throw new Error(`Invalid IPv4 subnet prefix: ${cidr}`);
  const ipInt = ipv4ToInt(address);
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const start = (ipInt & mask) >>> 0;
  const end = (start | (~mask >>> 0)) >>> 0;
  return { start, end, prefix };
}

export function cidrsOverlap(left, right) {
  const a = ipv4CidrRange(left);
  const b = ipv4CidrRange(right);
  return a.start <= b.end && b.start <= a.end;
}

export function assertIpInsideSubnet(ip, subnet) {
  if (isIP(ip) !== 4) throw new Error(`Invalid IPv4 proxy address: ${ip}`);
  const { start, end, prefix } = ipv4CidrRange(subnet);
  const val = ipv4ToInt(ip);
  if (prefix >= 31 || val <= start || val >= end) {
    throw new Error(
      `Pinned proxy IP ${ip} must be a usable host address inside ${subnet}`,
    );
  }
}

export function defaultHostRoutes(
  runSpawn = spawnSync,
  platform = process.platform,
) {
  if (platform !== "linux") return [];
  const res = runSpawn("ip", ["-4", "route", "show"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `Failed to inspect Linux host routes: ${res.error?.message || res.stderr?.trim() || res.status}`,
    );
  }
  const routes = [];
  for (const line of (res.stdout || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const dst = parts[0] === "default" ? "0.0.0.0/0" : parts[0];
    if (!dst || dst === "0.0.0.0/0") continue;
    const normalized = dst.includes("/") ? dst : `${dst}/32`;
    if (isIP(normalized.split("/")[0]) !== 4) continue;
    const devIdx = parts.indexOf("dev");
    const dev = devIdx >= 0 ? parts[devIdx + 1] : "";
    routes.push({ cidr: normalized, dev });
  }
  return routes;
}

export function assertNoSubnetConflict(
  proxySubnet,
  proxyWebIp,
  projectName,
  runDocker,
  getHostRoutes = defaultHostRoutes,
) {
  if (!proxySubnet) return;
  if (proxyWebIp) assertIpInsideSubnet(proxyWebIp, proxySubnet);
  const rawNames = runDocker(["network", "ls", "--format", "{{.Name}}"]);
  const names = rawNames
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let ownProxyBridge = "";
  for (const name of names) {
    const inspected = JSON.parse(
      runDocker(["network", "inspect", name, "--format", "{{json .}}"]),
    );
    const owner = inspected?.Labels?.["com.docker.compose.project"];
    const logical = inspected?.Labels?.["com.docker.compose.network"];
    if (owner === projectName && logical === "proxy") {
      if (inspected?.Id) ownProxyBridge = `br-${inspected.Id.slice(0, 12)}`;
      continue;
    }
    for (const entry of inspected?.IPAM?.Config || []) {
      if (entry?.Subnet && isIP(entry.Subnet.split("/")[0]) === 4) {
        if (cidrsOverlap(proxySubnet, entry.Subnet)) {
          throw new Error(
            `Proxy subnet ${proxySubnet} conflicts with existing Docker network ${name} (${entry.Subnet})`,
          );
        }
      }
    }
  }
  for (const route of getHostRoutes() || []) {
    if (ownProxyBridge && route.dev === ownProxyBridge) continue;
    if (cidrsOverlap(proxySubnet, route.cidr)) {
      throw new Error(
        `Proxy subnet ${proxySubnet} conflicts with host route ${route.cidr}${route.dev ? ` on ${route.dev}` : ""}`,
      );
    }
  }
}

export function inspectLiveStack(
  projectName,
  runDocker,
  runCompose,
  priorConfig,
  tag,
  context,
) {
  const result = {
    topology: "unknown",
    hasDb: false,
    dbRunning: false,
    apiRunning: false,
    webRunning: false,
    webProxyIp: "",
    dbNetworks: [],
    apiNetworks: [],
    webNetworks: [],
    imageIds: {},
    containers: { db: null, api: null, web: null },
  };
  const services = {};
  for (const service of ["db", "api", "web"]) {
    const id = runCompose(["ps", "--all", "-q", service], tag, {
      release: context,
    }).trim();
    if (!id) {
      result.containers[service] = null;
      continue;
    }
    const raw = runDocker(["inspect", id]);
    const inspected = JSON.parse(raw);
    const infos = Array.isArray(inspected) ? inspected : [inspected];
    const info =
      infos.length === 1 && isPlainObject(infos[0]) ? infos[0] : null;
    if (!info) {
      throw new Error(`Unable to inspect ${service} container`);
    }
    services[service] = info;
    result.imageIds[service] = info.Image;
    const running = Boolean(info.State?.Running);
    if (service === "db") {
      result.hasDb = true;
      result.dbRunning = running;
    } else if (service === "api") {
      result.apiRunning = running;
    } else if (service === "web") {
      result.webRunning = running;
      result.webProxyIp =
        info.NetworkSettings?.Networks?.[`${projectName}_proxy`]?.IPAddress ||
        "";
    }
    const nets = Object.keys(info.NetworkSettings?.Networks || {}).sort();
    if (service === "db") result.dbNetworks = nets;
    if (service === "api") result.apiNetworks = nets;
    if (service === "web") result.webNetworks = nets;
    result.containers[service] = containerSnapshot(info, id, running, nets);
  }
  if (services.db && priorConfig) {
    const expectedDbImage = priorConfig.services?.db?.image;
    if (expectedDbImage && services.db.Config?.Image !== expectedDbImage) {
      throw new Error("Running db container image differs from release config");
    }
    const expectedVolume = resolveDatabaseVolume(priorConfig);
    assertLiveDatabaseMounts(
      services.db.Mounts,
      expectedVolume,
      "Running db container",
      {
        image: expectedDbImage,
        env: priorConfig.services?.db?.environment,
        liveEnv: services.db.Config?.Env,
        liveTmpfs: services.db.HostConfig?.Tmpfs,
        liveMountOptions: services.db.HostConfig?.Mounts,
      },
    );
  }
  const seg = [`${projectName}_internal`, `${projectName}_proxy`];
  const def = [`${projectName}_default`];
  if (
    services.db &&
    services.api &&
    services.web &&
    JSON.stringify(result.dbNetworks) === JSON.stringify([seg[0]]) &&
    JSON.stringify(result.apiNetworks) === JSON.stringify(seg) &&
    JSON.stringify(result.webNetworks) === JSON.stringify([seg[1]])
  ) {
    result.topology = "segregated";
  } else if (
    services.db &&
    services.api &&
    services.web &&
    JSON.stringify(result.dbNetworks) === JSON.stringify(def) &&
    JSON.stringify(result.apiNetworks) === JSON.stringify(def) &&
    JSON.stringify(result.webNetworks) === JSON.stringify(def)
  ) {
    result.topology = "default";
  } else if (services.db || services.api || services.web) {
    result.topology = "mixed";
  }
  return result;
}

function verifySegregatedIsolation(tag, context, runCompose, runDocker) {
  const dbContainer = runCompose(["ps", "-q", "db"], tag, {
    release: context,
  }).trim();
  if (!dbContainer)
    throw new Error("Database container not running for isolation check");
  const dbInfoRaw = runDocker(["inspect", dbContainer]);
  const dbInfo = JSON.parse(dbInfoRaw);
  const dbObj = Array.isArray(dbInfo) ? dbInfo[0] : dbInfo;
  const dbIp = Object.values(dbObj?.NetworkSettings?.Networks || {})
    .map((entry) => entry?.IPAddress)
    .find((ip) => isIP(ip) === 4);
  if (!dbIp)
    throw new Error("Database IPv4 address unavailable for isolation probe");

  // Probe the db container's actual internal IPv4 directly so DNS failure cannot mask reachability.
  const probe = runCompose(
    [
      "exec",
      "-T",
      "web",
      "sh",
      "-ec",
      `command -v nc >/dev/null || exit 127; if nc -z -w 2 ${dbIp} 5432 >/dev/null 2>&1; then echo REACHABLE; else echo ISOLATED; fi`,
    ],
    tag,
    { release: context },
  );
  if (probe.trim() !== "ISOLATED") {
    throw new Error(
      "Network isolation check failed: web reached db IP or probe failed",
    );
  }
  // Confirm api reaches db:5432 over internal and retains proxy DNS/default gateway.
  const apiCheck = runCompose(
    [
      "exec",
      "-T",
      "api",
      "node",
      "--input-type=module",
      "-e",
      `
      import { createConnection } from 'node:net';
      import { lookup } from 'node:dns/promises';
      const resolved = await lookup('db');
      if (resolved.address !== ${JSON.stringify(dbIp)}) process.exit(1);
      await new Promise((resolve, reject) => {
        const s = createConnection({ host: 'db', port: 5432, timeout: 3000 }, () => { s.end(); resolve(); });
        s.on('error', reject);
        s.on('timeout', () => { s.destroy(); reject(new Error('timeout')); });
      });
      `,
    ],
    tag,
    { release: context },
  );
  void apiCheck;
}

function buildTargetSettings(options, prior, priorConfig) {
  const priorEnv =
    normalizeEnvironment(priorConfig?.services?.api?.environment) || {};
  const priorWebIp = priorConfig?.services?.web?.networks?.proxy?.ipv4_address;
  const priorSubnet = priorConfig?.networks?.proxy?.ipam?.config?.[0]?.subnet;
  const proxySubnet =
    options.proxySubnet ??
    prior?.settings?.PROXY_SUBNET ??
    priorSubnet ??
    DEFAULT_PROXY_SUBNET;
  const proxyWebIp =
    options.proxyWebIp ??
    prior?.settings?.PROXY_WEB_IP ??
    priorWebIp ??
    DEFAULT_PROXY_WEB_IP;
  const trustedProxy =
    options.trustedProxy ??
    prior?.settings?.API_TRUSTED_PROXY_CIDRS ??
    (priorEnv.API_TRUSTED_PROXY_CIDRS || `${proxyWebIp}/32`);
  const adminOrigins =
    options.adminOrigins !== undefined
      ? options.adminOrigins
      : (prior?.settings?.ADMIN_ALLOWED_ORIGINS ??
        priorEnv.ADMIN_ALLOWED_ORIGINS ??
        "");
  const h5Origins =
    options.h5Origins !== undefined
      ? options.h5Origins
      : (prior?.settings?.H5_ALLOWED_ORIGINS ??
        priorEnv.H5_ALLOWED_ORIGINS ??
        "");
  return normalizeSnapshotSettings({
    PROXY_SUBNET: proxySubnet,
    PROXY_WEB_IP: proxyWebIp,
    API_TRUSTED_PROXY_CIDRS: trustedProxy,
    ADMIN_ALLOWED_ORIGINS: adminOrigins,
    H5_ALLOWED_ORIGINS: h5Origins,
    INGESTION_ENABLED:
      options.ingestionEnabled ?? prior?.settings?.INGESTION_ENABLED,
  });
}

function listProjectNetworks(projectName, runDocker) {
  const raw = runDocker([
    "network",
    "ls",
    "--filter",
    `label=com.docker.compose.project=${projectName}`,
    "--format",
    "{{.Name}}",
  ]);
  return [
    ...new Set(
      String(raw || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ].sort();
}

function areAddedNetworksUnused(projectName, addedNetworks, runDocker) {
  for (const fullName of addedNetworks) {
    try {
      const inspected = JSON.parse(
        runDocker(["network", "inspect", fullName, "--format", "{{json .}}"]),
      );
      const owner = inspected?.Labels?.["com.docker.compose.project"];
      const endpoints = Object.keys(inspected?.Containers || {}).length;
      if (owner !== projectName || endpoints > 0) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function captureProjectNetworks(live, projectName, runDocker) {
  if (Array.isArray(live?.projectNetworks)) {
    return [...live.projectNetworks].sort();
  }
  try {
    return listProjectNetworks(projectName, runDocker);
  } catch {
    return null;
  }
}

function removeUnusedProjectNetworks(projectName, runDocker, targetConfig) {
  const targetNames = new Set(Object.keys(targetConfig.networks || {}));
  for (const suffix of ["proxy", "internal", "default"]) {
    if (targetNames.has(suffix)) continue;
    const fullName = `${projectName}_${suffix}`;
    try {
      const inspected = JSON.parse(
        runDocker(["network", "inspect", fullName, "--format", "{{json .}}"]),
      );
      const owner = inspected?.Labels?.["com.docker.compose.project"];
      const logical = inspected?.Labels?.["com.docker.compose.network"];
      const endpoints = Object.keys(inspected?.Containers || {}).length;
      if (owner === projectName && logical === suffix && endpoints === 0) {
        runDocker(["network", "rm", fullName]);
      }
    } catch {
      // Only remove verified empty project-owned networks; never prune globally.
    }
  }
}

function archiveFlags(context) {
  return context.delivery === "archive"
    ? ["--pull", "never", "--no-build"]
    : [];
}

// Injectable seam for the journal cleanup that follows the atomic state commit, so
// tests can prove a failed cleanup never triggers the old-stack automatic rollback.
// The implementation is shared with `journal.mjs` so the two cannot drift.
export { removeJournalFile };

/**
 * `current.json` and the journal must agree on one maintenance id. A non-string or
 * empty id can never reconcile, so apply/rollback always accept only usable values
 * and fall back to a fresh uuid.
 */
function rollbackMaintenanceId(journal) {
  return usableMaintenanceId(journal?.maintenanceId);
}

function loadCandidateContext(tag, options, releaseContextFn, priorRecord) {
  if (options.candidate) return options.candidate;
  if (options.releaseDirectory) {
    if (!options.skipManagedDirCheck)
      managedReleaseDirectory(options.releaseDirectory);
    process.env.DEPLOY_RELEASE_DIR = options.releaseDirectory;
    return releaseContextFn(tag);
  }
  if (priorRecord?.sha === tag) return releaseContextFn(tag, priorRecord);
  return releaseContextFn(tag);
}

function parseOrigins(raw) {
  return [
    ...new Set(
      String(raw || "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

function orderedValue(value) {
  if (Array.isArray(value)) return value.map(orderedValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, orderedValue(value[key])]),
    );
  }
  return value;
}

function normalizeDbVolumes(volumes) {
  if (!Array.isArray(volumes)) return volumes;
  return volumes.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return entry;
    }
    const normalized = {
      ...entry,
      ...(entry.type === undefined && entry.source && entry.target
        ? { type: "volume" }
        : {}),
    };
    return orderedValue(normalized);
  });
}

const STAGE1_ORIGIN_SENTINEL = "__STAGE1_ADMIN_ALLOWED_ORIGINS__";

function normalizeEnvironment(env) {
  if (env === undefined || isPlainObject(env)) return env;
  if (
    !Array.isArray(env) ||
    env.some(
      (entry) => typeof entry !== "string" || !entry || entry.startsWith("="),
    )
  ) {
    throw new Error("Stage 1 requires a valid rendered api/web environment");
  }
  return Object.fromEntries(
    env.map((entry) => {
      const separator = entry.indexOf("=");
      return separator < 0
        ? [entry, null]
        : [entry.slice(0, separator), entry.slice(separator + 1)];
    }),
  );
}

function maskAdminOriginForStage1(service, otherService) {
  if (!isPlainObject(service)) return service;
  const env = normalizeEnvironment(service.environment);
  if (!env && otherService?.environment === undefined) return service;
  return {
    ...service,
    environment: { ...env, ADMIN_ALLOWED_ORIGINS: STAGE1_ORIGIN_SENTINEL },
  };
}

function normalizeStage1ConfigForComparison(config, otherConfig) {
  if (!isPlainObject(config)) return config;
  const services = isPlainObject(config.services) ? { ...config.services } : {};
  const otherServices = isPlainObject(otherConfig?.services)
    ? otherConfig.services
    : {};
  if (isPlainObject(services.db)) {
    services.db = {
      ...services.db,
      volumes: normalizeDbVolumes(services.db.volumes),
      ...(services.db.environment !== undefined
        ? { environment: normalizeEnvironment(services.db.environment) }
        : {}),
    };
  }
  for (const name of ["api", "web"]) {
    if (Object.hasOwn(services, name)) {
      services[name] = maskAdminOriginForStage1(
        services[name],
        otherServices[name],
      );
    }
  }
  return { ...config, services };
}

function findConfigDiffPath(left, right, prefix = "config") {
  if (left === right) return null;
  if (
    typeof left !== typeof right ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return prefix;
  }
  if (Array.isArray(left)) {
    if (left.length !== right.length) return `${prefix}.length`;
    for (let i = 0; i < left.length; i += 1) {
      const diff = findConfigDiffPath(left[i], right[i], `${prefix}[${i}]`);
      if (diff) return diff;
    }
    return null;
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const keys = [
      ...new Set([...Object.keys(left), ...Object.keys(right)]),
    ].sort();
    for (const key of keys) {
      const nextPath = prefix === "config" ? key : `${prefix}.${key}`;
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) {
        return nextPath;
      }
      const diff = findConfigDiffPath(left[key], right[key], nextPath);
      if (diff) return diff;
    }
    return null;
  }
  return prefix;
}

function assertStage1DatabaseConsistency(stage1Config, targetConfig) {
  for (const service of ["api", "web"]) {
    const env = normalizeEnvironment(
      stage1Config?.services?.[service]?.environment,
    );
    const origin = extractEnvVar(env, "ADMIN_ALLOWED_ORIGINS");
    if (
      parseOrigins(origin).length !== 0 ||
      (Object.hasOwn(env ?? {}, "ADMIN_ALLOWED_ORIGINS") &&
        origin === undefined)
    ) {
      throw new Error(
        "Stage 1 renders ADMIN_ALLOWED_ORIGINS; refusing to start containers without a closed admin Origin gate",
      );
    }
  }
  const normalizedStage1 = normalizeStage1ConfigForComparison(
    stage1Config,
    targetConfig,
  );
  const normalizedTarget = normalizeStage1ConfigForComparison(
    targetConfig,
    stage1Config,
  );
  const diffPath = findConfigDiffPath(
    orderedValue(normalizedStage1),
    orderedValue(normalizedTarget),
  );
  if (diffPath) {
    throw new Error(
      `Stage 1 rendering differs from target configuration outside allowed ADMIN_ALLOWED_ORIGINS (diff at ${diffPath}); refusing to start containers`,
    );
  }
}

function assertSegregatedAdminOrigin(transition, settings, config) {
  const apiEnv = normalizeEnvironment(config?.services?.api?.environment);
  const effectiveOrigin =
    settings?.ADMIN_ALLOWED_ORIGINS || apiEnv?.ADMIN_ALLOWED_ORIGINS || "";
  if (effectiveOrigin && !transition?.nextSegregated) {
    throw new Error(
      "ADMIN_ALLOWED_ORIGINS cannot be enabled on unsegregated default topology",
    );
  }
}

function renderedProxySettings(config, settings) {
  return {
    subnet:
      config?.networks?.proxy?.ipam?.config?.[0]?.subnet ||
      settings?.PROXY_SUBNET,
    webIp:
      config?.services?.web?.networks?.proxy?.ipv4_address ||
      settings?.PROXY_WEB_IP,
  };
}

function verifyLiveTargetConsistency(targetConfig, transition, live) {
  const targetTopo = transition.nextSegregated ? "segregated" : "default";
  if (live.topology !== targetTopo) {
    throw new Error(
      `Live stack topology (${live.topology}) does not match target (${targetTopo})`,
    );
  }
  if (transition.nextSegregated) {
    const expectedWebIp =
      targetConfig?.services?.web?.networks?.proxy?.ipv4_address;
    if (live.webProxyIp !== expectedWebIp) {
      throw new Error(
        `Live web proxy IP (${live.webProxyIp || "none"}) does not match target (${expectedWebIp})`,
      );
    }
  }
}

function verifyRunningImages(candidate, live) {
  const requireIds =
    candidate.delivery === "archive" || Boolean(candidate.imageIds);
  if (!requireIds) return;
  for (const component of ["api", "web"]) {
    const expected = candidate.imageIds?.[component];
    const actual = live.imageIds?.[component];
    if (!expected || !actual) {
      throw new Error(`Missing ${component} image ID verification`);
    }
    if (actual !== expected) {
      throw new Error(`Running ${component} image ID does not match candidate`);
    }
  }
}

async function probeOriginStatus(baseUrl, origin) {
  let lastError;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const response = await fetch(
        new URL("/api/v1/admin/auth/login", baseUrl),
        {
          method: "OPTIONS",
          headers: {
            origin,
            "access-control-request-method": "POST",
            connection: "close",
          },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (response.status === 502 && attempt < 5) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      return response.status;
    } catch (error) {
      lastError = error;
      if (attempt < 5) await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastError;
}

export async function defaultVerifyOriginGate(
  context,
  baseUrl = context?.publicUrl,
  runCompose,
  tag,
  options = {},
) {
  let targetUrl = baseUrl;
  if (!targetUrl && runCompose && !context?.tls) {
    try {
      const mapped = String(
        runCompose(["port", "web", "80"], tag, { release: context }) || "",
      )
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (mapped) {
        const normalized = mapped
          .replace(/^0\.0\.0\.0:/, "127.0.0.1:")
          .replace(/^\[::\]:/, "127.0.0.1:");
        targetUrl = `http://${normalized}`;
      }
    } catch {
      // Fall through to missing-URL error below.
    }
  }
  if (!targetUrl) {
    throw new Error(
      "Cannot verify admin Origin gate without publicUrl or mapped web port",
    );
  }
  const renderedApiEnv = normalizeEnvironment(
    options.renderedConfig?.services?.api?.environment,
  );
  const allowedOrigins = parseOrigins(
    renderedApiEnv?.ADMIN_ALLOWED_ORIGINS ??
      context?.settings?.ADMIN_ALLOWED_ORIGINS,
  );
  for (const origin of allowedOrigins) {
    const status = await probeOriginStatus(targetUrl, origin);
    if (status !== 204)
      throw new Error(`Admin allowed origin check failed (${status})`);
  }
  const rejectedOrigins = [
    ...new Set([
      "https://disallowed-origin-probe.invalid",
      ...parseOrigins(options.disallowedOrigins?.join(",")).filter(
        (origin) => !allowedOrigins.includes(origin),
      ),
    ]),
  ];
  for (const origin of rejectedOrigins) {
    const rejected = await probeOriginStatus(targetUrl, origin);
    if (rejected !== 403)
      throw new Error(`Admin disallowed origin was not rejected (${rejected})`);
  }
}

export async function maintain(
  action,
  options = {},
  operations = {
    compose,
    docker,
    backup,
    validateDeploymentConfig,
    verifyApplication,
    verifyPublicApplication,
    releaseContext,
    ensureReleaseImages,
    verifyLocalImages,
    assertNoSubnetConflict,
    verifySegregatedIsolation,
    inspectLiveStack,
    verifyOriginGate: defaultVerifyOriginGate,
  },
  directory = stateDirectory,
) {
  if (!["preflight", "apply", "rollback"].includes(action))
    throw new Error("Unsupported maintenance action");

  const {
    compose: runCompose = compose,
    docker: runDocker = docker,
    backup: runBackup = backup,
    validateDeploymentConfig: validateConfig = validateDeploymentConfig,
    verifyApplication: verifyApp = verifyApplication,
    verifyPublicApplication: verifyPublic = verifyPublicApplication,
    releaseContext: getReleaseContext = releaseContext,
    ensureReleaseImages: ensureImages,
    verifyLocalImages: inspectLocalOnly = verifyLocalImages,
    assertNoSubnetConflict: checkSubnets = assertNoSubnetConflict,
    verifySegregatedIsolation: checkIsolation = verifySegregatedIsolation,
    inspectLiveStack: inspectLive = inspectLiveStack,
    verifyOriginGate = defaultVerifyOriginGate,
    removeJournal: removeJournal = removeJournalFile,
    cleanRetired: cleanRetiredFn = cleanRetired,
  } = operations;

  const statePath = join(directory, "current.json");
  const journalPath = join(directory, JOURNAL_FILE);
  if (!existsSync(statePath))
    throw new Error("Existing deployment state is required before maintenance");

  // Three distinct post-commit failures must stay distinguishable, and none of them
  // may look like "the maintenance itself failed": `current.json` is already new.
  const cleanupLabel = (journalError, retentionError) => {
    const labels = [];
    if (journalError && retentionError)
      labels.push(
        `journal cleanup failed (${journalError.message}) and retired release cleanup failed (${retentionError.message})`,
      );
    else if (journalError)
      labels.push(`journal cleanup failed (${journalError.message})`);
    else if (retentionError)
      labels.push(`retired release cleanup failed (${retentionError.message})`);
    return labels.join("; ");
  };
  /**
   * Runs both post-commit cleanups. A failure here never rolls back containers and
   * never hides the successful state commit: the leftover journal reconciles on the
   * next lock holder because state and journal share the maintenance id.
   */
  const cleanupAfterCommit = (target, clean) => {
    let journalError;
    let retentionError;
    try {
      removeJournal(target, { phase: "state commit plus journal cleanup" });
    } catch (error) {
      journalError = error;
    }
    try {
      clean();
    } catch (error) {
      retentionError = error;
    }
    if (journalError || retentionError) {
      const error = new Error(cleanupLabel(journalError, retentionError), {
        cause: journalError || retentionError,
      });
      error.journalCleanupError = journalError;
      error.retentionCleanupError = retentionError;
      throw error;
    }
  };

  const readPrior = ({ noDiagnosticsLog = false } = {}) => {
    const composeFn =
      noDiagnosticsLog && runCompose === compose
        ? (args, t, opts = {}) =>
            runCompose(args, t, { noDiagnosticsLog: true, ...opts })
        : runCompose;
    const validateFn =
      noDiagnosticsLog && validateConfig === validateDeploymentConfig
        ? (t, ctx) => validateConfig(t, ctx, { noDiagnosticsLog: true })
        : validateConfig;
    const priorRecord = JSON.parse(readFileSync(statePath, "utf8"));
    // `cleanRetired` walks the recorded release plus its history right after the
    // commit; a malformed entry there (null, missing SHA) would then throw only after
    // `current.json` advanced. Fail before any container change on the forward path.
    // Rollback deliberately skips this gate: a damaged history must not block
    // recovery, and its cleanup is reported as a distinct post-commit failure.
    if (action === "apply") {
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
    const previous = sha(priorRecord.sha);
    const prior = getReleaseContext(previous, priorRecord);
    validateFn(previous, prior);
    const priorConfig = JSON.parse(
      composeFn(["config", "--format", "json"], previous, { release: prior }),
    );
    if (prior.configurationHash !== configurationHash(priorConfig))
      throw new Error(
        "Previous effective configuration changed or lacks a fingerprint; inspect host state before maintenance",
      );
    return { priorRecord, previous, prior, priorConfig };
  };

  if (action === "preflight") {
    const readOnlyDocker =
      runDocker === docker
        ? (args, opts = {}) =>
            runDocker(args, { noDiagnosticsLog: true, ...opts })
        : runDocker;
    const readOnlyCompose =
      runCompose === compose
        ? (args, t, opts = {}) =>
            runCompose(args, t, { noDiagnosticsLog: true, ...opts })
        : runCompose;
    const readOnlyValidate =
      validateConfig === validateDeploymentConfig
        ? (t, ctx) => validateConfig(t, ctx, { noDiagnosticsLog: true })
        : validateConfig;

    const tag = sha(options.sha);
    const { priorRecord, prior, priorConfig } = readPrior({
      noDiagnosticsLog: true,
    });
    const baseCandidate = loadCandidateContext(
      tag,
      options,
      getReleaseContext,
      priorRecord,
    );
    const settings = buildTargetSettings(options, prior, priorConfig);
    const candidate = { ...baseCandidate, settings };
    readOnlyValidate(tag, candidate);
    const candidateConfig = JSON.parse(
      readOnlyCompose(["config", "--format", "json"], tag, {
        release: candidate,
      }),
    );
    // Read-only preflight must never trigger registry pulls or write diagnostics logs.
    if (candidate.delivery === "archive" && inspectLocalOnly) {
      inspectLocalOnly(candidate, readOnlyDocker);
    } else if (candidate.images) {
      for (const component of ["api", "web"]) {
        readOnlyDocker(["image", "inspect", candidate.images[component]]);
      }
    }
    const transition = assertAllowedTopologyTransition(
      priorConfig,
      candidateConfig,
    );
    assertSegregatedAdminOrigin(transition, settings, candidateConfig);
    if (transition.nextSegregated) {
      const { subnet, webIp } = renderedProxySettings(
        candidateConfig,
        settings,
      );
      checkSubnets(subnet, webIp, candidateConfig.name, readOnlyDocker);
    }
    return {
      action: "preflight",
      ok: true,
      priorSha: priorRecord.sha,
      candidateSha: tag,
      priorHash: prior.configurationHash,
      candidateHash: configurationHash(candidateConfig),
      topologyChanged: transition.topologyChanged,
      prevSegregated: transition.prevSegregated,
      nextSegregated: transition.nextSegregated,
      pendingJournal: readJournal(journalPath),
      settings,
    };
  }

  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = join(directory, "release.lock");
  let locked = false;
  let changed = false;
  // Set only after `current.json` has been atomically renamed into place. Once set,
  // the maintenance is committed: a later failure (e.g. journal cleanup) must never
  // roll the stack back to the previous release.
  let stateCommitted = false;
  let primaryError;
  let priorContext;
  let previousSha;
  let priorConfigSnapshot;
  let beforeLive;
  let beforeProjectNetworks = null;
  let hadPendingJournal = false;
  try {
    mkdirSync(lock);
    locked = true;

    const { priorRecord, previous, prior, priorConfig } = readPrior();
    previousSha = previous;
    priorContext = prior;
    priorConfigSnapshot = priorConfig;

    // Held-lock reconciliation: a journal whose target matches current.json means
    // the state commit succeeded and only the log cleanup was interrupted.
    const reconciliation = reconcileJournal(statePath, journalPath);
    if (reconciliation.pending && action === "apply")
      throw new Error(
        "Previous maintenance did not finish cleanly (maintenance.json present); inspect host state and run rollback first",
      );

    const convergeStack = (
      tag,
      context,
      config,
      { moveDb, deployWeb, onChange },
    ) => {
      const dbVolume = resolveDatabaseVolume(config);
      const dbProjectName = config.name;
      const flags = archiveFlags(context);
      if (moveDb) {
        // Every database rebuild goes through this branch, so re-verify the
        // resolved managed named volume immediately before `up db` (TOCTOU guard
        // paired with the pre-backup gate).
        assertExistingDatabaseVolume(dbVolume, dbProjectName, runDocker);
        onChange?.();
        runCompose(
          [
            "up",
            ...flags,
            "-d",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "120",
            "db",
          ],
          tag,
          { release: context },
        );
        assertComposeDatabaseMounts({
          compose: runCompose,
          docker: runDocker,
          tag,
          context,
          dbConfig: config.services.db,
          expectedVolume: dbVolume,
          label: "Activated db container",
          required: true,
        });
      }
      const services = deployWeb ? ["api", "web"] : ["api"];
      onChange?.();
      runCompose(
        [
          "up",
          ...flags,
          "-d",
          // `api` depends on `db: service_healthy`, so without --no-deps even an
          // api-only or api+web update implicitly starts db and bypasses the
          // volume gate. db is only ever started by the explicit branch above.
          "--no-deps",
          "--force-recreate",
          ...(moveDb || deployWeb ? ["--remove-orphans"] : []),
          "--wait",
          "--wait-timeout",
          "180",
          ...services,
        ],
        tag,
        { release: context },
      );
      if (!deployWeb) {
        runCompose(["exec", "-T", "web", "nginx", "-s", "reload"], tag, {
          release: context,
        });
      }
      if (moveDb) {
        removeUnusedProjectNetworks(config.name, runDocker, config);
      }
    };

    if (action === "rollback") {
      // Read the recovery credential first. A pending journal records the exact
      // interrupted prior release (SHA + fingerprint), so the default target must be
      // that pair, never a heuristic pick: the same SHA can carry two configuration
      // fingerprints and the wrong one would be committed as a recovery that never
      // existed on the host.
      const journal = readJournal(journalPath);
      hadPendingJournal = Boolean(journal);
      if (
        journal &&
        (journal.priorSha !== previous ||
          journal.priorHash !== prior.configurationHash)
      ) {
        throw new Error(
          "Maintenance journal does not match current release state; inspect host state before rollback",
        );
      }
      const tag = sha(journal ? journal.priorSha : options.sha);
      if (journal && options.sha !== undefined && tag !== sha(options.sha)) {
        throw new Error(
          "Requested rollback SHA contradicts the pending maintenance journal; omit --sha to recover exactly from the journal, or inspect host state first",
        );
      }
      if (
        journal &&
        options.configurationHash !== undefined &&
        options.configurationHash !== journal.priorHash
      ) {
        throw new Error(
          "Requested rollback configuration hash contradicts the pending maintenance journal; omit --config-hash to recover exactly from the journal, or inspect host state first",
        );
      }
      let target;
      if (journal) {
        // A pending journal commits rollback to the verified prior release directly,
        // without expanding `priorRecord.history` (which may be damaged/non-array).
        target =
          priorRecord.sha === tag &&
          priorRecord.configurationHash === journal.priorHash
            ? priorRecord
            : undefined;
      } else {
        if (
          priorRecord.history !== undefined &&
          !Array.isArray(priorRecord.history)
        ) {
          throw new Error(
            "Recorded successful release history is not a list of release records; inspect current.json before rollback without a journal",
          );
        }
        const candidates = [priorRecord, ...(priorRecord.history || [])].filter(
          (item) => item?.sha === tag,
        );
        const uniqueCandidates = [];
        const seenHashes = new Set();
        for (const item of candidates) {
          const hashKey = item.configurationHash || "";
          if (!seenHashes.has(hashKey)) {
            seenHashes.add(hashKey);
            uniqueCandidates.push(item);
          }
        }
        if (options.configurationHash) {
          target = uniqueCandidates.find(
            (item) => item.configurationHash === options.configurationHash,
          );
        } else if (uniqueCandidates.length > 1) {
          throw new Error(
            `Multiple configurations exist for SHA ${tag}; pass --config-hash to select one explicitly: ${uniqueCandidates.map((item) => item.configurationHash || "<missing>").join(", ")}`,
          );
        } else {
          target = uniqueCandidates[0];
        }
      }
      if (!target)
        throw new Error(
          journal
            ? "Maintenance journal prior release is not a retained successful release; inspect host state before recovery"
            : "Requested rollback is not a retained successful release",
        );
      if (!options.skipManagedDirCheck && target.releaseDirectory)
        managedReleaseDirectory(target.releaseDirectory);
      const candidate = getReleaseContext(tag, target);
      validateConfig(tag, candidate);
      const targetConfig = JSON.parse(
        runCompose(["config", "--format", "json"], tag, { release: candidate }),
      );
      if (
        !candidate.configurationHash ||
        candidate.configurationHash !== configurationHash(targetConfig)
      )
        throw new Error(
          "Rollback target configuration changed or lacks a fingerprint",
        );
      const transition = assertAllowedTopologyTransition(
        priorConfig,
        targetConfig,
      );
      assertSegregatedAdminOrigin(transition, candidate.settings, targetConfig);
      retryPendingRetention(
        directory,
        [
          priorRecord,
          ...(Array.isArray(priorRecord.history) ? priorRecord.history : []),
        ],
        runDocker,
        process.env.DEPLOY_ROOT,
        {
          projectName: targetConfig.name,
          protectedRecords: [
            {
              sha: tag,
              ...candidate,
              configurationHash: configurationHash(targetConfig),
            },
          ],
        },
      );
      if (ensureImages) {
        prior.imageIds = ensureImages(prior, runDocker);
        candidate.imageIds = ensureImages(candidate, runDocker);
      }
      if (transition.nextSegregated) {
        const { subnet, webIp } = renderedProxySettings(
          targetConfig,
          candidate.settings,
        );
        checkSubnets(subnet, webIp, targetConfig.name, runDocker);
      }
      let live = inspectLive(
        priorConfig.name,
        runDocker,
        runCompose,
        priorConfig,
        previous,
        prior,
      );
      beforeLive = live;
      beforeProjectNetworks = captureProjectNetworks(
        live,
        priorConfig.name,
        runDocker,
      );
      const targetTopo = isSegregatedTopology(targetConfig)
        ? "segregated"
        : "default";
      const actualTopoChanged =
        transition.topologyChanged ||
        (live.topology !== "unknown" && live.topology !== targetTopo);
      // Every rollback takeover mints its own id. Reusing the interrupted journal's
      // id would make a `rollback-started` log written before the commit look
      // committed whenever the rollback target equals the current state, delete the
      // only recovery credential, and lose the interrupted state. The old id is kept
      // for traceability only and must never take part in reconciliation.
      const maintenanceId = randomUUID();
      const takenOverFromId = journal
        ? rollbackMaintenanceId(journal)
        : undefined;
      const priorAllowedOrigins = parseOrigins(
        normalizeEnvironment(priorConfig?.services?.api?.environment)
          ?.ADMIN_ALLOWED_ORIGINS ?? prior?.settings?.ADMIN_ALLOWED_ORIGINS,
      );
      const dbAlive = live.hasDb !== false && live.dbRunning !== false;
      const targetDbVolume = resolveDatabaseVolume(targetConfig);

      if (!dbAlive) {
        if (!journal) {
          throw new Error(
            "Database container is not running and no maintenance journal exists; inspect host state before rollback",
          );
        }
        assertExistingDatabaseVolume(
          targetDbVolume,
          targetConfig.name,
          runDocker,
        );
        changed = true;
        runCompose(
          [
            "up",
            ...archiveFlags(candidate),
            "-d",
            "--force-recreate",
            "--wait",
            "--wait-timeout",
            "120",
            "db",
          ],
          tag,
          { release: candidate },
        );
        live = inspectLive(
          targetConfig.name,
          runDocker,
          runCompose,
          targetConfig,
          tag,
          candidate,
        );
        if (live.hasDb === false || live.dbRunning === false) {
          throw new Error(
            "Database container failed to recover before rollback backup",
          );
        }
        runBackup(tag, candidate);
        writeJournal(journalPath, {
          maintenanceId,
          ...(takenOverFromId ? { takenOverFromId } : {}),
          phase: "rollback-started",
          interruptedPhase: journal.phase,
          priorSha: previous,
          priorHash: prior.configurationHash,
          targetSha: tag,
          targetHash: candidate.configurationHash,
          liveTopology: live.topology,
          targetTopology: targetTopo,
        });
        convergeStack(tag, candidate, targetConfig, {
          moveDb: false,
          deployWeb: true,
          onChange: () => {
            changed = true;
          },
        });
        removeUnusedProjectNetworks(targetConfig.name, runDocker, targetConfig);
      } else {
        if (actualTopoChanged) {
          // Pre-backup gate: refuse missing/foreign volumes before running the
          // isolated backup restore container (`docker run`).
          assertExistingDatabaseVolume(
            targetDbVolume,
            targetConfig.name,
            runDocker,
          );
        }
        runBackup(tag, candidate);
        writeJournal(journalPath, {
          maintenanceId,
          ...(takenOverFromId ? { takenOverFromId } : {}),
          phase: "rollback-started",
          ...(journal ? { interruptedPhase: journal.phase } : {}),
          priorSha: previous,
          priorHash: prior.configurationHash,
          targetSha: tag,
          targetHash: candidate.configurationHash,
          liveTopology: live.topology,
          targetTopology: targetTopo,
        });
        convergeStack(tag, candidate, targetConfig, {
          moveDb: actualTopoChanged,
          deployWeb: true,
          onChange: () => {
            changed = true;
          },
        });
      }
      verifyApp(tag, candidate);
      await verifyPublic(candidate);
      const postLive = inspectLive(
        targetConfig.name,
        runDocker,
        runCompose,
        targetConfig,
        tag,
        candidate,
      );
      verifyLiveTargetConsistency(targetConfig, transition, postLive);
      verifyRunningImages(candidate, postLive);
      if (transition.nextSegregated) {
        checkIsolation(tag, candidate, runCompose, runDocker);
      }
      await verifyOriginGate(candidate, candidate.publicUrl, runCompose, tag, {
        renderedConfig: targetConfig,
        disallowedOrigins: priorAllowedOrigins,
      });
      const cleanCandidate = { ...candidate };
      delete cleanCandidate.legacyConfiguration;
      const current = {
        sha: tag,
        ...cleanCandidate,
        maintenanceId,
        configurationHash: configurationHash(targetConfig),
        previous,
        deployedAt: new Date().toISOString(),
      };
      const history = successfulHistory(current, { ...priorRecord, ...prior });
      assertRetentionHistory(history, "Retained release history");
      writeFileSync(
        `${statePath}.tmp`,
        JSON.stringify({ ...current, history }) + "\n",
        { mode: 0o600 },
      );
      renameSync(`${statePath}.tmp`, statePath);
      stateCommitted = true;
      cleanupAfterCommit(journalPath, () =>
        cleanRetiredFn(priorRecord, history, runDocker, undefined, {
          stateDir: directory,
          projectName: targetConfig.name,
        }),
      );
      return {
        action: "rollback",
        ok: true,
        sha: tag,
        configurationHash: current.configurationHash,
        topologyChanged: actualTopoChanged || !dbAlive,
      };
    }

    // action === "apply"
    const tag = sha(options.sha);
    const shaChanged = previous !== tag;
    const baseCandidate = loadCandidateContext(
      tag,
      options,
      getReleaseContext,
      priorRecord,
    );
    const targetSettings = buildTargetSettings(options, prior, priorConfig);
    const targetCandidate = { ...baseCandidate, settings: targetSettings };
    validateConfig(tag, targetCandidate);
    const targetConfig = JSON.parse(
      runCompose(["config", "--format", "json"], tag, {
        release: targetCandidate,
      }),
    );
    const transition = assertAllowedTopologyTransition(
      priorConfig,
      targetConfig,
    );
    assertSegregatedAdminOrigin(transition, targetSettings, targetConfig);
    const priorAllowedOrigins = parseOrigins(
      normalizeEnvironment(priorConfig?.services?.api?.environment)
        ?.ADMIN_ALLOWED_ORIGINS ?? prior?.settings?.ADMIN_ALLOWED_ORIGINS,
    );
    if (transition.nextSegregated) {
      const { subnet, webIp } = renderedProxySettings(
        targetConfig,
        targetSettings,
      );
      checkSubnets(subnet, webIp, targetConfig.name, runDocker);
    }
    retryPendingRetention(
      directory,
      [
        priorRecord,
        ...(Array.isArray(priorRecord.history) ? priorRecord.history : []),
      ],
      runDocker,
      process.env.DEPLOY_ROOT,
      {
        projectName: targetConfig.name,
        protectedRecords: [
          {
            sha: tag,
            ...targetCandidate,
            configurationHash: configurationHash(targetConfig),
          },
        ],
      },
    );
    if (ensureImages) {
      prior.imageIds = ensureImages(prior, runDocker);
      targetCandidate.imageIds = ensureImages(targetCandidate, runDocker);
    }
    const live = inspectLive(
      priorConfig.name,
      runDocker,
      runCompose,
      priorConfig,
      previous,
      prior,
    );
    beforeLive = live;
    beforeProjectNetworks = captureProjectNetworks(
      live,
      priorConfig.name,
      runDocker,
    );
    if (live.hasDb === false || live.dbRunning === false) {
      throw new Error(
        "Database container is not running; inspect host state before maintenance",
      );
    }
    verifyApp(previous, prior);
    await verifyPublic(prior);

    const stagesCompleted = [];
    const targetTopo = transition.nextSegregated ? "segregated" : "default";
    const actualMoveDb =
      transition.topologyChanged ||
      (live.topology !== "unknown" && live.topology !== targetTopo);
    const needsStage1 =
      shaChanged || actualMoveDb || !targetSettings.ADMIN_ALLOWED_ORIGINS;

    // Stage 1 rendering is checked before runBackup: backup verification starts an
    // isolated restore container, so a refused Stage 1 render must happen before
    // any container change at all, not merely before the stack is started.
    let stage1Candidate;
    let stage1Config;
    if (needsStage1) {
      const stage1Settings = { ...targetSettings, ADMIN_ALLOWED_ORIGINS: "" };
      stage1Candidate = { ...targetCandidate, settings: stage1Settings };
      validateConfig(tag, stage1Candidate);
      stage1Config = JSON.parse(
        runCompose(["config", "--format", "json"], tag, {
          release: stage1Candidate,
        }),
      );
      assertStage1DatabaseConsistency(stage1Config, targetConfig);
    }

    const stage1DbConfig = needsStage1 ? stage1Config : targetConfig;
    const stage1DbVolume = resolveDatabaseVolume(stage1DbConfig);
    if (actualMoveDb) {
      // Pre-backup gate: refuse missing/foreign volumes before running the
      // isolated backup restore container (`docker run`).
      assertExistingDatabaseVolume(
        stage1DbVolume,
        stage1DbConfig.name,
        runDocker,
      );
    }

    runBackup(tag, targetCandidate);

    const maintenanceId = randomUUID();

    writeJournal(journalPath, {
      maintenanceId,
      phase: "started",
      priorSha: previous,
      priorHash: prior.configurationHash,
      targetSha: tag,
      targetHash: configurationHash(targetConfig),
      liveTopology: live.topology,
      targetTopology: targetTopo,
      stagesCompleted,
    });

    if (needsStage1) {
      convergeStack(tag, stage1Candidate, stage1Config, {
        moveDb: actualMoveDb,
        deployWeb: shaChanged || actualMoveDb,
        onChange: () => {
          changed = true;
        },
      });
      verifyApp(tag, stage1Candidate);
      await verifyPublic(stage1Candidate);
      const stage1Live = inspectLive(
        stage1Config.name,
        runDocker,
        runCompose,
        stage1Config,
        tag,
        stage1Candidate,
      );
      verifyLiveTargetConsistency(stage1Config, transition, stage1Live);
      verifyRunningImages(stage1Candidate, stage1Live);
      if (transition.nextSegregated) {
        checkIsolation(tag, stage1Candidate, runCompose, runDocker);
      }
      await verifyOriginGate(
        stage1Candidate,
        stage1Candidate.publicUrl,
        runCompose,
        tag,
        {
          renderedConfig: stage1Config,
          disallowedOrigins: priorAllowedOrigins,
        },
      );
      stagesCompleted.push("topology-verified-login-closed");
      writeJournal(journalPath, {
        maintenanceId,
        phase: "stage1-verified",
        priorSha: previous,
        priorHash: prior.configurationHash,
        targetSha: tag,
        targetHash: configurationHash(targetConfig),
        stagesCompleted,
      });
    } else if (transition.nextSegregated) {
      // Same-SHA on already-segregated stack: confirm live isolation & running images before opening origins.
      verifyLiveTargetConsistency(targetConfig, transition, live);
      verifyRunningImages(targetCandidate, live);
      checkIsolation(previous, prior, runCompose, runDocker);
    }

    if (targetSettings.ADMIN_ALLOWED_ORIGINS) {
      convergeStack(tag, targetCandidate, targetConfig, {
        moveDb: false,
        deployWeb: false,
        onChange: () => {
          changed = true;
        },
      });
      verifyApp(tag, targetCandidate);
      await verifyPublic(targetCandidate);
      const stage2Live = inspectLive(
        targetConfig.name,
        runDocker,
        runCompose,
        targetConfig,
        tag,
        targetCandidate,
      );
      verifyLiveTargetConsistency(targetConfig, transition, stage2Live);
      verifyRunningImages(targetCandidate, stage2Live);
      if (transition.nextSegregated) {
        checkIsolation(tag, targetCandidate, runCompose, runDocker);
      }
      await verifyOriginGate(
        targetCandidate,
        targetCandidate.publicUrl,
        runCompose,
        tag,
        {
          renderedConfig: targetConfig,
          disallowedOrigins: priorAllowedOrigins,
        },
      );
      stagesCompleted.push("admin-origins-enabled");
    }

    const cleanCandidate = { ...targetCandidate };
    delete cleanCandidate.legacyConfiguration;
    const current = {
      sha: tag,
      ...cleanCandidate,
      maintenanceId,
      settings: targetSettings,
      configurationHash: configurationHash(targetConfig),
      previous,
      deployedAt: new Date().toISOString(),
    };
    const history = successfulHistory(current, { ...priorRecord, ...prior });
    assertRetentionHistory(history, "Retained release history");
    writeFileSync(
      `${statePath}.tmp`,
      JSON.stringify({ ...current, history }) + "\n",
      { mode: 0o600 },
    );
    renameSync(`${statePath}.tmp`, statePath);
    stateCommitted = true;
    cleanupAfterCommit(journalPath, () =>
      cleanRetiredFn(priorRecord, history, runDocker, undefined, {
        stateDir: directory,
        projectName: targetConfig.name,
      }),
    );
    return {
      action: "apply",
      ok: true,
      sha: tag,
      configurationHash: current.configurationHash,
      settings: targetSettings,
      stagesCompleted,
    };
  } catch (error) {
    if (!locked) {
      primaryError = new Error(
        "Another release owns the deployment lock; inspect it before retrying",
        { cause: error },
      );
      throw primaryError;
    }
    if (stateCommitted) {
      // `current.json` is already the new state, so the old stack must not be
      // restarted. The leftover journal carries the same maintenance id as the
      // committed state, so the next lock holder reconciles it automatically.
      primaryError = new Error(
        `Maintenance state was committed (current.json already records the new release), but post-commit cleanup failed: ${error.message}`,
        { cause: error },
      );
      throw primaryError;
    }
    if (changed && previousSha && priorContext && priorConfigSnapshot) {
      let afterLive;
      try {
        afterLive = inspectLive(
          priorConfigSnapshot.name,
          runDocker,
          runCompose,
          priorConfigSnapshot,
          previousSha,
          priorContext,
        );
      } catch {
        // Inspect failure during rollback means live state cannot be verified;
        // proceed with conservative rollback.
        afterLive = null;
      }
      let unchanged;
      try {
        const priorSegregated = isSegregatedTopology(priorConfigSnapshot);
        const priorTransition = { nextSegregated: priorSegregated };
        let { moveDbBack, restoreServices } = planStackRecovery(
          priorConfigSnapshot,
          priorSegregated,
          beforeLive,
          afterLive,
        );
        unchanged = !moveDbBack && restoreServices.length === 0;
        if (unchanged && beforeProjectNetworks !== null) {
          const afterProjectNetworks = captureProjectNetworks(
            afterLive,
            priorConfigSnapshot.name,
            runDocker,
          );
          if (afterProjectNetworks === null) {
            unchanged = false;
            moveDbBack = true;
            restoreServices = ["api", "web"];
          } else {
            const beforeSet = new Set(beforeProjectNetworks);
            const afterSet = new Set(afterProjectNetworks);
            const removed = beforeProjectNetworks.filter(
              (name) => !afterSet.has(name),
            );
            const added = afterProjectNetworks.filter(
              (name) => !beforeSet.has(name),
            );
            if (
              removed.length > 0 ||
              (added.length > 0 &&
                !areAddedNetworksUnused(
                  priorConfigSnapshot.name,
                  added,
                  runDocker,
                ))
            ) {
              unchanged = false;
              moveDbBack = true;
              restoreServices = ["api", "web"];
            }
          }
        }
        const flags = archiveFlags(priorContext);
        if (moveDbBack) {
          // Never rebuild an empty volume: the original named volume must still exist.
          const priorDbVolume = resolveDatabaseVolume(priorConfigSnapshot);
          assertExistingDatabaseVolume(
            priorDbVolume,
            priorConfigSnapshot.name,
            runDocker,
          );
          runCompose(
            [
              "up",
              ...flags,
              "-d",
              "--force-recreate",
              "--wait",
              "--wait-timeout",
              "120",
              "db",
            ],
            previousSha,
            { release: priorContext },
          );
          assertComposeDatabaseMounts({
            compose: runCompose,
            docker: runDocker,
            tag: previousSha,
            context: priorContext,
            dbConfig: priorConfigSnapshot.services.db,
            expectedVolume: priorDbVolume,
            label: "Activated db container",
            required: true,
          });
        }
        if (!unchanged) {
          runCompose(
            [
              "up",
              ...flags,
              "-d",
              // db is only started by the explicit moveDbBack branch above, which
              // asserts the original named volume still exists; --no-deps keeps this
              // api/web restore from implicitly starting db and bypassing that gate.
              "--no-deps",
              "--force-recreate",
              ...(moveDbBack || restoreServices.includes("web")
                ? ["--remove-orphans"]
                : []),
              "--wait",
              "--wait-timeout",
              "180",
              ...restoreServices,
            ],
            previousSha,
            { release: priorContext },
          );
          if (!restoreServices.includes("web")) {
            runCompose(
              ["exec", "-T", "web", "nginx", "-s", "reload"],
              previousSha,
              {
                release: priorContext,
              },
            );
          }
        }
        removeUnusedProjectNetworks(
          priorConfigSnapshot.name,
          runDocker,
          priorConfigSnapshot,
        );
        const recovered = unchanged
          ? afterLive
          : inspectLive(
              priorConfigSnapshot.name,
              runDocker,
              runCompose,
              priorConfigSnapshot,
              previousSha,
              priorContext,
            );
        verifyLiveTargetConsistency(
          priorConfigSnapshot,
          priorTransition,
          recovered,
        );
        verifyRunningImages(priorContext, recovered);
        if (priorSegregated)
          checkIsolation(previousSha, priorContext, runCompose, runDocker);
        verifyApp(previousSha, priorContext);
        await verifyPublic(priorContext);
        await verifyOriginGate(
          priorContext,
          priorContext.publicUrl,
          runCompose,
          previousSha,
          { renderedConfig: priorConfigSnapshot },
        );
        if (!unchanged || !hadPendingJournal) {
          removeJournal(journalPath, {
            phase: unchanged ? "no-change rollback skip" : "automatic rollback",
          });
        }
      } catch (recoveryError) {
        primaryError = new Error(
          "ROLLBACK FAILED: retain database and backups; inspect containers manually. Maintenance state was not advanced. " +
            recoveryError.message,
          { cause: error },
        );
        throw primaryError;
      }
      if (unchanged) {
        primaryError = new Error(
          "Maintenance failed; release state was not advanced (未发生实际变更，请重试)",
          { cause: error },
        );
        throw primaryError;
      }
    }
    primaryError = new Error(
      "Maintenance failed; release state was not advanced",
      {
        cause: error,
      },
    );
    throw primaryError;
  } finally {
    if (locked) releaseLock(lock, { stateCommitted, primaryError });
  }
}

export function parseMaintainArgs(argv) {
  const [action, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i];
    const next = rest[i + 1];
    if (!flag?.startsWith("--") || next === undefined)
      throw new Error(`Invalid maintenance option near ${flag ?? "end"}`);
    i += 1;
    if (flag === "--sha") options.sha = next;
    else if (flag === "--config-hash") options.configurationHash = next;
    else if (flag === "--release-dir") options.releaseDirectory = next;
    else if (flag === "--proxy-subnet") options.proxySubnet = next;
    else if (flag === "--proxy-web-ip") options.proxyWebIp = next;
    else if (flag === "--trusted-proxy") options.trustedProxy = next;
    else if (flag === "--admin-origins") options.adminOrigins = next;
    else if (flag === "--h5-origins") options.h5Origins = next;
    else if (flag === "--ingestion-enabled") {
      if (next !== "true" && next !== "false")
        throw new Error("--ingestion-enabled must be true or false");
      options.ingestionEnabled = next;
    } else throw new Error(`Unknown maintenance option: ${flag}`);
  }
  return { action, options };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { action, options } = parseMaintainArgs(process.argv.slice(2));
    const report = await maintain(action, options);
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
