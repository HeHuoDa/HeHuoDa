import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assertAllowedTopologyTransition,
  assertNoSubnetConflict,
  cidrsOverlap,
  defaultHostRoutes,
  defaultVerifyOriginGate,
  inspectLiveStack,
  maintain,
  parseMaintainArgs,
} from "../maintain.mjs";
import { configurationHash, release } from "../release.mjs";
import { deliver } from "../delivery.mjs";
import { reconcileJournal } from "../journal.mjs";
import {
  containerEndpointsChanged,
  containerReplaced,
  containerRestarted,
  planStackRecovery,
  stacksUnchanged,
} from "../stack-recovery.mjs";

const oldSha = "1".repeat(40);
const nextSha = "2".repeat(40);

test("Review 10 A: inspect-based recovery sees endpoint and health drift, while a healthy DB restart stays in place", async (t) => {
  const config = segregatedConfig(oldSha);
  const { name } = config;
  const ip = config.services.web.networks.proxy.ipv4_address;
  const snapshot = (changedService, changes = {}, state = {}) =>
    inspectLiveStack(
      name,
      ([, service]) =>
        JSON.stringify([
          {
            Id: service,
            Image: "sha256:" + service,
            Config: { Image: `hehuoda-local/${service}:${oldSha}` },
            State: {
              Running: true,
              StartedAt: "old",
              Health: { Status: "healthy" },
              ...(changedService === service ? state : {}),
            },
            NetworkSettings: {
              Networks: Object.fromEntries(
                Object.keys(config.services[service].networks).map(
                  (network) => [
                    name + "_" + network,
                    {
                      NetworkID: network,
                      EndpointID: service + "-" + network,
                      IPAddress: service === "web" ? ip : "172.29.227.11",
                      ...(changedService === service ? changes : {}),
                    },
                  ],
                ),
              ),
            },
          },
        ]),
      (args) => args.at(-1),
    );
  const before = snapshot();
  assert.equal(before.containers.web.imageId, "sha256:web");
  assert.equal(before.containers.web.image, `hehuoda-local/web:${oldSha}`);
  assert.equal(before.containers.web.health, "healthy");
  assert.equal(
    before.containers.web.endpoints[`${name}_proxy`].ip,
    "172.29.227.10",
  );
  const plan = (after) => planStackRecovery(config, true, before, after);
  const webOnly = { moveDbBack: false, restoreServices: ["web"] };
  assert.equal(
    stacksUnchanged(before, snapshot("web", { IPAddress: "172.29.227.20" })),
    false,
  );
  assert.equal(
    containerEndpointsChanged(
      before.containers.web,
      snapshot("web", { IPAddress: "172.29.227.20" }).containers.web,
    ),
    true,
  );
  assert.deepEqual(
    plan(snapshot("web", { IPAddress: "172.29.227.20" })),
    webOnly,
  );
  assert.deepEqual(plan(snapshot("api", { IPAddress: "172.29.227.20" })), {
    moveDbBack: false,
    restoreServices: ["api"],
  });
  assert.equal(
    stacksUnchanged(before, snapshot("web", { EndpointID: "new" })),
    false,
  );
  assert.deepEqual(plan(snapshot("web", { EndpointID: "new" })), webOnly);
  assert.deepEqual(plan(snapshot("web", { NetworkID: "new" })), webOnly);
  assert.equal(
    stacksUnchanged(
      before,
      snapshot("web", {}, { Health: { Status: "unhealthy" } }),
    ),
    false,
  );
  assert.deepEqual(
    plan(snapshot("web", {}, { Health: { Status: "unhealthy" } })),
    webOnly,
  );
  assert.deepEqual(plan(snapshot("web", {}, { Health: undefined })), webOnly);
  // starting -> healthy is not degraded and must not trigger rollback.
  const startingWeb = snapshot("web", {}, { Health: { Status: "starting" } });
  assert.equal(stacksUnchanged(startingWeb, before), true);
  // Pure container restart (StartedAt changed only) does not invalidate stacksUnchanged or trigger db rebuild.
  const dbRestarted = snapshot("db", {}, { StartedAt: "new" });
  const apiRestarted = snapshot("api", {}, { StartedAt: "new" });
  assert.equal(
    containerRestarted(before.containers.db, dbRestarted.containers.db),
    true,
  );
  assert.equal(
    containerReplaced(before.containers.db, dbRestarted.containers.db),
    false,
  );
  assert.equal(stacksUnchanged(before, dbRestarted), true);
  assert.equal(stacksUnchanged(before, apiRestarted), true);
  assert.deepEqual(plan(dbRestarted), {
    moveDbBack: false,
    restoreServices: [],
  });
  assert.equal(
    plan(snapshot("db", {}, { Health: { Status: "unhealthy" } })).moveDbBack,
    true,
  );
  assert.equal(plan(snapshot("db", { EndpointID: "new" })).moveDbBack, true);

  // Full maintain("apply") checks:
  // 1. API-only failure + healthy DB restart -> DB is NOT recreated; exact sequence: up api -> exec web nginx -s reload.
  const fApiRestartDb = fixture(t, { liveOverride: "segregated" });
  const segClosed = segregatedConfig(oldSha, { ADMIN_ALLOWED_ORIGINS: "" });
  writeFileSync(
    join(fApiRestartDb.directory, "current.json"),
    JSON.stringify({
      ...fApiRestartDb.state(),
      settings: {
        ADMIN_ALLOWED_ORIGINS: "",
        H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
        API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
        PROXY_SUBNET: "172.29.227.0/24",
        PROXY_WEB_IP: "172.29.227.10",
      },
      configurationHash: configurationHash(segClosed),
    }),
  );
  let dbStartedAt = "t0";
  let apiState = "old";
  fApiRestartDb.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: apiState === "broken" ? "mixed" : "segregated",
    hasDb: true,
    dbRunning: true,
    webProxyIp: "172.29.227.10",
    dbNetworks: ["hehuoda-deploy_internal"],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: {
      db: {
        id: "db-1",
        image: "postgres:17.10-bookworm",
        imageId: "sha256:db",
        startedAt: dbStartedAt,
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_internal"],
        endpoints: {
          "hehuoda-deploy_internal": { ip: "172.29.1.2", endpointId: "ep-db" },
        },
      },
      api: {
        id: apiState === "broken" ? "api-2" : "api-1",
        image: `hehuoda-local/api:${oldSha}`,
        imageId: "sha256:api",
        startedAt: "t0",
        running: apiState !== "broken",
        health: apiState === "broken" ? "unhealthy" : "healthy",
        networks:
          apiState === "broken"
            ? ["hehuoda-deploy_proxy"]
            : ["hehuoda-deploy_internal", "hehuoda-deploy_proxy"],
        endpoints:
          apiState === "broken"
            ? {
                "hehuoda-deploy_proxy": {
                  ip: "172.29.227.12",
                  endpointId: "ep-a2",
                },
              }
            : {
                "hehuoda-deploy_internal": {
                  ip: "172.29.1.3",
                  endpointId: "ep-ai",
                },
                "hehuoda-deploy_proxy": {
                  ip: "172.29.227.11",
                  endpointId: "ep-ap",
                },
              },
      },
      web: {
        id: "web-1",
        image: `hehuoda-local/web:${oldSha}`,
        imageId: "sha256:web",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_proxy"],
        endpoints: {
          "hehuoda-deploy_proxy": { ip: "172.29.227.10", endpointId: "ep-web" },
        },
      },
    },
  });
  const origComposeApiRestartDb = fApiRestartDb.operations.compose;
  fApiRestartDb.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && opts?.release?.settings?.ADMIN_ALLOWED_ORIGINS) {
      dbStartedAt = "t1-restarted";
      apiState = "broken";
      throw new Error("api failed during origin enable");
    }
    if (args[0] === "up" && tag === oldSha) apiState = "restored";
    return origComposeApiRestartDb(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: oldSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fApiRestartDb.operations,
      fApiRestartDb.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  const recoveryEvents = fApiRestartDb.events.filter(
    (e) => e.tag === oldSha && (e.command === "up" || e.command === "exec"),
  );
  assert.equal(recoveryEvents.length, 2);
  assert.equal(recoveryEvents[0].command, "up");
  assert.equal(recoveryEvents[0].args.includes("db"), false);
  assert.equal(recoveryEvents[0].args.includes("web"), false);
  assert.equal(recoveryEvents[0].args.at(-1), "api");
  assert.equal(recoveryEvents[1].command, "exec");
  assert.deepEqual(recoveryEvents[1].args, [
    "exec",
    "-T",
    "web",
    "nginx",
    "-s",
    "reload",
  ]);

  // 2. DB restarted and became unhealthy -> DB IS recreated.
  const fDbUnhealthy = fixture(t, { liveOverride: "segregated" });
  writeFileSync(
    join(fDbUnhealthy.directory, "current.json"),
    JSON.stringify({
      ...fDbUnhealthy.state(),
      settings: {
        ADMIN_ALLOWED_ORIGINS: "",
        H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
        API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
        PROXY_SUBNET: "172.29.227.0/24",
        PROXY_WEB_IP: "172.29.227.10",
      },
      configurationHash: configurationHash(segClosed),
    }),
  );
  let dbHealthy = true;
  let dbUnhealthyStarted = "t0";
  fDbUnhealthy.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: "segregated",
    hasDb: true,
    dbRunning: true,
    webProxyIp: "172.29.227.10",
    dbNetworks: ["hehuoda-deploy_internal"],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: {
      db: {
        id: "db-1",
        image: "postgres:17.10-bookworm",
        imageId: "sha256:db",
        startedAt: dbUnhealthyStarted,
        running: true,
        health: dbHealthy ? "healthy" : "unhealthy",
        networks: ["hehuoda-deploy_internal"],
        endpoints: {
          "hehuoda-deploy_internal": { ip: "172.29.1.2", endpointId: "ep-db" },
        },
      },
      api: {
        id: "api-1",
        image: `hehuoda-local/api:${oldSha}`,
        imageId: "sha256:api",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_internal", "hehuoda-deploy_proxy"],
        endpoints: {
          "hehuoda-deploy_internal": { ip: "172.29.1.3", endpointId: "ep-ai" },
          "hehuoda-deploy_proxy": { ip: "172.29.227.11", endpointId: "ep-ap" },
        },
      },
      web: {
        id: "web-1",
        image: `hehuoda-local/web:${oldSha}`,
        imageId: "sha256:web",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_proxy"],
        endpoints: {
          "hehuoda-deploy_proxy": { ip: "172.29.227.10", endpointId: "ep-web" },
        },
      },
    },
  });
  const origComposeDbUnhealthy = fDbUnhealthy.operations.compose;
  fDbUnhealthy.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && opts?.release?.settings?.ADMIN_ALLOWED_ORIGINS) {
      fDbUnhealthy.events.push({ command: "up", args, tag });
      dbUnhealthyStarted = "t1";
      dbHealthy = false;
      throw new Error("db became unhealthy");
    }
    if (args[0] === "up" && tag === oldSha && args.includes("db"))
      dbHealthy = true;
    return origComposeDbUnhealthy(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: oldSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fDbUnhealthy.operations,
      fDbUnhealthy.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  assert.ok(
    fDbUnhealthy.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
  );

  // 3. deployWeb=true partial failure (nextSha changes api+web while db stays on segregated) restores api+web without recreating db.
  const fDeployWebTrue = fixture(t, { liveOverride: "segregated" });
  writeFileSync(
    join(fDeployWebTrue.directory, "current.json"),
    JSON.stringify({
      ...fDeployWebTrue.state(),
      settings: {
        ADMIN_ALLOWED_ORIGINS: "",
        H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
        API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
        PROXY_SUBNET: "172.29.227.0/24",
        PROXY_WEB_IP: "172.29.227.10",
      },
      configurationHash: configurationHash(segClosed),
    }),
  );
  let webBroken = false;
  fDeployWebTrue.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: "segregated",
    hasDb: true,
    dbRunning: true,
    webProxyIp: "172.29.227.10",
    dbNetworks: ["hehuoda-deploy_internal"],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: {
      db: {
        id: "db-1",
        image: "postgres:17.10-bookworm",
        imageId: "sha256:db",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_internal"],
        endpoints: {
          "hehuoda-deploy_internal": { ip: "172.29.1.2", endpointId: "ep-db" },
        },
      },
      api: {
        id: webBroken ? "api-2" : "api-1",
        image: `hehuoda-local/api:${oldSha}`,
        imageId: "sha256:api",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_internal", "hehuoda-deploy_proxy"],
        endpoints: {
          "hehuoda-deploy_internal": { ip: "172.29.1.3", endpointId: "ep-ai" },
          "hehuoda-deploy_proxy": { ip: "172.29.227.11", endpointId: "ep-ap" },
        },
      },
      web: {
        id: webBroken ? "web-2" : "web-1",
        image: `hehuoda-local/web:${oldSha}`,
        imageId: "sha256:web",
        startedAt: "t0",
        running: !webBroken,
        health: webBroken ? "unhealthy" : "healthy",
        networks: ["hehuoda-deploy_proxy"],
        endpoints: {
          "hehuoda-deploy_proxy": { ip: "172.29.227.10", endpointId: "ep-web" },
        },
      },
    },
  });
  const origComposeDeployWeb = fDeployWebTrue.operations.compose;
  fDeployWebTrue.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && tag === nextSha) {
      fDeployWebTrue.events.push({ command: "up", args, tag });
      webBroken = true;
      throw new Error("web failed during deployWeb=true");
    }
    if (args[0] === "up" && tag === oldSha) webBroken = false;
    return origComposeDeployWeb(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fDeployWebTrue.operations,
      fDeployWebTrue.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  const webRollbackUps = fDeployWebTrue.events.filter(
    (e) => e.command === "up" && e.tag === oldSha,
  );
  assert.equal(webRollbackUps.length, 1);
  assert.equal(webRollbackUps[0].args.includes("db"), false);
  assert.ok(webRollbackUps[0].args.includes("api"));
  assert.ok(webRollbackUps[0].args.includes("web"));

  // 4. no-change branch cleans up unattached orphan project network before returning no-change error.
  const fOrphanNet = fixture(t);
  let orphanCreated = false;
  const removedNetworks = [];
  fOrphanNet.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: "default",
    hasDb: true,
    dbRunning: true,
    webProxyIp: "",
    dbNetworks: ["hehuoda-deploy_default"],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: {
      db: {
        id: "db-1",
        image: "postgres:17.10-bookworm",
        imageId: "sha256:db",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_default"],
        endpoints: {
          "hehuoda-deploy_default": { ip: "172.18.0.2", endpointId: "e1" },
        },
      },
      api: {
        id: "api-1",
        image: `hehuoda-local/api:${oldSha}`,
        imageId: "sha256:api",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_default"],
        endpoints: {
          "hehuoda-deploy_default": { ip: "172.18.0.3", endpointId: "e2" },
        },
      },
      web: {
        id: "web-1",
        image: `hehuoda-local/web:${oldSha}`,
        imageId: "sha256:web",
        startedAt: "t0",
        running: true,
        health: "healthy",
        networks: ["hehuoda-deploy_default"],
        endpoints: {
          "hehuoda-deploy_default": { ip: "172.18.0.4", endpointId: "e3" },
        },
      },
    },
  });
  const origDockerOrphan = fOrphanNet.operations.docker;
  fOrphanNet.operations.docker = (args) => {
    if (
      args[0] === "network" &&
      args[1] === "ls" &&
      args.includes("label=com.docker.compose.project=hehuoda-deploy")
    ) {
      return orphanCreated
        ? "hehuoda-deploy_default\nhehuoda-deploy_proxy"
        : "hehuoda-deploy_default";
    }
    if (
      args[0] === "network" &&
      args[1] === "inspect" &&
      args[2] === "hehuoda-deploy_internal"
    ) {
      throw new Error("no such network");
    }
    if (args[0] === "network" && args[1] === "rm") {
      removedNetworks.push(args[2]);
      return "";
    }
    return origDockerOrphan(args);
  };
  const origComposeOrphan = fOrphanNet.operations.compose;
  fOrphanNet.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && tag === nextSha) {
      orphanCreated = true;
      throw new Error("pull failed after creating proxy network");
    }
    return origComposeOrphan(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fOrphanNet.operations,
      fOrphanNet.directory,
    ),
    /未发生实际变更，请重试/,
  );
  assert.deepEqual(removedNetworks, ["hehuoda-deploy_proxy"]);
  assert.equal(
    fOrphanNet.events.some((e) => e.command === "up" && e.tag === oldSha),
    false,
  );
});

function legacyConfig(
  tag,
  dbImage = "postgres:17.10-bookworm",
  extraApiEnv = {},
) {
  return {
    name: "hehuoda-deploy",
    services: {
      db: {
        image: dbImage,
        environment: { POSTGRES_USER: "hehuoda" },
        volumes: [{ source: "database", target: "/var/lib/postgresql/data" }],
        networks: { default: null },
      },
      api: {
        image: `hehuoda-local/api:${tag}`,
        environment: {
          ADMIN_ALLOWED_ORIGINS: "",
          H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
          ...extraApiEnv,
        },
        networks: { default: null },
      },
      web: {
        image: `hehuoda-local/web:${tag}`,
        ports: [{ published: "8080", target: 80 }],
        networks: { default: null },
      },
    },
    networks: { default: {} },
    volumes: { database: {} },
  };
}

test("Review 10 E: Stage 1 compares environment lists and maps and refuses an open list Origin", async (t) => {
  for (const [name, stage1Env, listTarget, expectedError] of [
    ["Origin-only list drift passes", {}, true, null],
    [
      "mixed-shape unrelated value changes fail",
      { UNRELATED: "1" },
      false,
      /services\.api\.environment\.UNRELATED/,
    ],
    [
      "an open list Origin fails",
      { ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz" },
      false,
      /without a closed admin Origin gate/,
    ],
  ]) {
    await t.test(name, async (t) => {
      const f = fixture(t);
      const compose = f.operations.compose;
      f.operations.compose = (args, tag, options) => {
        const rendered = compose(args, tag, options);
        if (args[0] !== "config" || tag !== nextSha) return rendered;
        const config = JSON.parse(rendered);
        const api = config.services.api;
        const closed = options.release.settings.ADMIN_ALLOWED_ORIGINS === "";
        if (closed || listTarget) {
          api.environment = Object.entries({
            ...api.environment,
            ...(closed ? stage1Env : {}),
          }).map(([key, value]) => key + "=" + value);
        }
        return JSON.stringify(config);
      };
      const apply = maintain(
        "apply",
        {
          sha: nextSha,
          adminOrigins: "https://hehuoda.xyz",
          skipManagedDirCheck: true,
        },
        f.operations,
        f.directory,
      );
      if (expectedError) {
        await assert.rejects(apply, (error) =>
          expectedError.test(error.cause?.message ?? ""),
        );
        assert.equal(
          f.events.some(
            ({ command }) => command === "backup" || command === "up",
          ),
          false,
        );
      } else {
        assert.equal((await apply).ok, true);
      }
    });
  }
});

function segregatedConfig(
  tag,
  settings = {},
  dbImage = "postgres:17.10-bookworm",
) {
  return {
    name: "hehuoda-deploy",
    services: {
      db: {
        image: dbImage,
        environment: { POSTGRES_USER: "hehuoda" },
        volumes: [{ source: "database", target: "/var/lib/postgresql/data" }],
        networks: { internal: null },
      },
      api: {
        image: `hehuoda-local/api:${tag}`,
        environment: {
          ADMIN_ALLOWED_ORIGINS: settings.ADMIN_ALLOWED_ORIGINS ?? "",
          H5_ALLOWED_ORIGINS:
            settings.H5_ALLOWED_ORIGINS ?? "https://h5.hehuoda.xyz",
          API_TRUSTED_PROXY_CIDRS:
            settings.API_TRUSTED_PROXY_CIDRS ?? "172.29.227.10/32",
          INGESTION_ENABLED: settings.INGESTION_ENABLED ?? "false",
        },
        networks: { proxy: null, internal: null },
      },
      web: {
        image: `hehuoda-local/web:${tag}`,
        ports: [{ published: "8080", target: 80 }],
        networks: {
          proxy: { ipv4_address: settings.PROXY_WEB_IP ?? "172.29.227.10" },
        },
      },
    },
    networks: {
      proxy: {
        driver: "bridge",
        ipam: {
          config: [{ subnet: settings.PROXY_SUBNET ?? "172.29.227.0/24" }],
        },
      },
      internal: { driver: "bridge", internal: true },
    },
    volumes: { database: {} },
  };
}

function fixture(t, { failStage2 = false, liveOverride = undefined } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hehuoda-maintain-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const oldRecord = {
    sha: oldSha,
    releaseDirectory: join(directory, "releases", oldSha),
    images: {
      api: `hehuoda-local/api:${oldSha}`,
      web: `hehuoda-local/web:${oldSha}`,
    },
    delivery: "archive",
    configurationHash: configurationHash(legacyConfig(oldSha)),
    tls: true,
    publicUrl: "https://hehuoda.xyz",
  };
  writeFileSync(join(directory, "current.json"), JSON.stringify(oldRecord));

  const events = [];
  let currentLiveTopology = liveOverride ?? "default";
  let liveDbVolume = "hehuoda-deploy_database";
  const operations = {
    releaseContext(tag, record) {
      if (record) {
        return {
          ...record,
          ...(record.settings ? {} : { legacyConfiguration: true }),
        };
      }
      return {
        releaseDirectory: join(directory, "releases", tag),
        images: {
          api: `hehuoda-local/api:${tag}`,
          web: `hehuoda-local/web:${tag}`,
        },
        delivery: "archive",
        tls: true,
        publicUrl: "https://hehuoda.xyz",
      };
    },
    compose(args, tag, opts) {
      const ctx = opts?.release;
      if (args[0] === "config") {
        if (tag === oldSha && !ctx?.settings)
          return JSON.stringify(legacyConfig(oldSha));
        return JSON.stringify(segregatedConfig(tag, ctx?.settings));
      }
      if (args[0] === "ps" && args.at(-1) === "db") return "live-db";
      if (args[0] === "up" && args.includes("db")) {
        currentLiveTopology = ctx?.settings ? "segregated" : "default";
      }
      events.push({
        command: args[0],
        args,
        tag,
        adminOrigins: ctx?.settings?.ADMIN_ALLOWED_ORIGINS,
      });
      return "";
    },
    docker(args) {
      events.push({ command: "docker", args });
      if (args[0] === "network" && args[1] === "ls")
        return "hehuoda-deploy_default";
      if (args[0] === "network" && args[1] === "inspect") {
        const netName = args[2];
        const suffix = netName.split("_").pop();
        return JSON.stringify({
          Id: "abcdef1234567890",
          Labels: {
            "com.docker.compose.project": "hehuoda-deploy",
            "com.docker.compose.network": suffix,
          },
          Containers: {},
          IPAM: { Config: [{ Subnet: "172.18.0.0/16" }] },
        });
      }
      if (args[0] === "volume" && args[1] === "inspect") {
        liveDbVolume = args[2];
        return JSON.stringify({
          Name: args[2],
          Driver: "local",
          Options: null,
          Labels: { "com.docker.compose.project": "hehuoda-deploy" },
        });
      }
      if (args[0] === "inspect" && args.at(-1) === "live-db") {
        return JSON.stringify([
          {
            Name: "/live-db",
            Config: {
              Image: "postgres:17.10-bookworm",
              Env: ["PGDATA=/var/lib/postgresql/data"],
            },
            Mounts: [
              {
                Type: "volume",
                Name: liveDbVolume,
                Destination: "/var/lib/postgresql/data",
              },
            ],
          },
        ]);
      }
      if (args[0] === "image" && args[1] === "inspect") {
        const ref = args.at(-1);
        const component = ref.includes("/web:") ? "web" : "api";
        return JSON.stringify([
          {
            Id: `sha256:${(component === "api" ? "a" : "b").repeat(64)}`,
            Os: "linux",
            Architecture: "amd64",
          },
        ]);
      }
      return "";
    },
    backup(tag) {
      events.push({ command: "backup", tag });
      return "verified.dump";
    },
    validateDeploymentConfig() {},
    verifyLocalImages(ctx) {
      return {
        api: `sha256:${"a".repeat(64)}`,
        web: `sha256:${"b".repeat(64)}`,
        ...ctx.imageIds,
      };
    },
    ensureReleaseImages(ctx) {
      return {
        api: `sha256:${"a".repeat(64)}`,
        web: `sha256:${"b".repeat(64)}`,
        ...ctx.imageIds,
      };
    },
    inspectLiveStack(_project, _docker, _compose, _cfg, _tag, ctx) {
      return {
        topology: currentLiveTopology,
        hasDb: true,
        dbRunning: true,
        webProxyIp: currentLiveTopology === "segregated" ? "172.29.227.10" : "",
        imageIds: {
          api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
          web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
        },
      };
    },
    verifyApplication(tag, ctx) {
      events.push({
        command: "verifyApp",
        tag,
        adminOrigins: ctx?.settings?.ADMIN_ALLOWED_ORIGINS,
      });
      if (failStage2 && ctx?.settings?.ADMIN_ALLOWED_ORIGINS) {
        throw new Error("Stage 2 verification injected failure");
      }
    },
    async verifyPublicApplication(ctx) {
      events.push({
        command: "verifyPublic",
        adminOrigins: ctx?.settings?.ADMIN_ALLOWED_ORIGINS,
      });
    },
    assertNoSubnetConflict,
    verifySegregatedIsolation(tag) {
      events.push({ command: "verifyIsolation", tag });
    },
    async verifyOriginGate(ctx) {
      events.push({
        command: "verifyOriginGate",
        adminOrigins: ctx?.settings?.ADMIN_ALLOWED_ORIGINS,
      });
    },
  };

  return {
    directory,
    events,
    operations,
    setLiveTopology: (value) => {
      currentLiveTopology = value;
    },
    state: () =>
      JSON.parse(readFileSync(join(directory, "current.json"), "utf8")),
  };
}

test("parseMaintainArgs parses flags including --config-hash and rejects malformed arguments", () => {
  const hash = "a".repeat(64);
  const parsed = parseMaintainArgs([
    "rollback",
    "--sha",
    nextSha,
    "--config-hash",
    hash,
  ]);
  assert.equal(parsed.action, "rollback");
  assert.equal(parsed.options.sha, nextSha);
  assert.equal(parsed.options.configurationHash, hash);
  assert.throws(() => parseMaintainArgs(["apply", "--unknown", "x"]));
  assert.throws(() => parseMaintainArgs(["apply", "--sha"]));
});

test("topology validator enforces complete Compose allowlist", () => {
  const prev = legacyConfig(oldSha);
  const next = segregatedConfig(nextSha);
  assert.equal(
    assertAllowedTopologyTransition(prev, next).topologyChanged,
    true,
  );
  assert.equal(
    assertAllowedTopologyTransition(next, prev).topologyChanged,
    true,
  );

  const prevWithBuild = legacyConfig(oldSha);
  prevWithBuild.services.api.build = {
    context: "/opt/hehuoda/releases/old",
    target: "api",
  };
  prevWithBuild.services.web.build = {
    context: "/opt/hehuoda/releases/old",
    target: "web",
  };
  const nextWithBuild = segregatedConfig(nextSha);
  nextWithBuild.services.api.build = {
    context: "/opt/hehuoda/releases/next",
    target: "api",
  };
  nextWithBuild.services.web.build = {
    context: "/opt/hehuoda/releases/next",
    target: "web",
  };
  assert.equal(
    assertAllowedTopologyTransition(prevWithBuild, nextWithBuild)
      .topologyChanged,
    true,
  );

  assert.throws(
    () =>
      assertAllowedTopologyTransition(
        prev,
        segregatedConfig(nextSha, {}, "postgres:17-alpine"),
      ),
    /Database service configuration changed/,
  );

  const webPortDrift = segregatedConfig(nextSha);
  webPortDrift.services.web.ports = [{ published: "8081", target: 80 }];
  assert.throws(
    () => assertAllowedTopologyTransition(prev, webPortDrift),
    /Web service structural configuration changed/,
  );

  const extraService = segregatedConfig(nextSha);
  extraService.services.sidecar = { image: "busybox" };
  assert.throws(
    () => assertAllowedTopologyTransition(prev, extraService),
    /Compose service set changed/,
  );

  const apiEnvDrift = segregatedConfig(nextSha);
  apiEnvDrift.services.api.environment.UNEXPECTED = "1";
  assert.throws(
    () => assertAllowedTopologyTransition(prev, apiEnvDrift),
    /API service structural configuration changed/,
  );
});

test("subnet conflict checker inspects Docker labels, host routes, and web IP bounds", () => {
  assert.equal(cidrsOverlap("172.29.227.0/24", "172.29.0.0/16"), true);
  assert.equal(cidrsOverlap("172.29.227.0/24", "172.29.228.0/24"), false);
  const mockDocker = (args) => {
    if (args[0] === "network" && args[1] === "ls") return "other_net";
    if (args[0] === "network" && args[1] === "inspect")
      return JSON.stringify({
        Id: "112233445566",
        Labels: {
          "com.docker.compose.project": "other",
          "com.docker.compose.network": "proxy",
        },
        IPAM: { Config: [{ Subnet: "172.29.227.0/24" }] },
      });
    return "";
  };
  assert.throws(
    () =>
      assertNoSubnetConflict(
        "172.29.227.0/24",
        "172.29.227.10",
        "hehuoda-deploy",
        mockDocker,
        () => [],
      ),
    /conflicts with existing Docker network/,
  );

  const ownProxyDocker = (args) => {
    if (args[0] === "network" && args[1] === "ls")
      return "hehuoda-deploy_proxy";
    if (args[0] === "network" && args[1] === "inspect")
      return JSON.stringify({
        Id: "aabbccddeeff0011",
        Labels: {
          "com.docker.compose.project": "hehuoda-deploy",
          "com.docker.compose.network": "proxy",
        },
        IPAM: { Config: [{ Subnet: "172.29.227.0/24" }] },
      });
    return "";
  };
  assertNoSubnetConflict(
    "172.29.227.0/24",
    "172.29.227.10",
    "hehuoda-deploy",
    ownProxyDocker,
    () => [{ cidr: "172.29.227.0/24", dev: "br-aabbccddeeff" }],
  );
  assert.throws(
    () =>
      assertNoSubnetConflict(
        "172.29.227.0/24",
        "172.29.227.10",
        "hehuoda-deploy",
        ownProxyDocker,
        () => [{ cidr: "172.29.227.0/24", dev: "tun0" }],
      ),
    /conflicts with host route/,
  );
});

test("preflight freezes all snapshot keys including prior H5 origins and never triggers pulls", async (t) => {
  const f = fixture(t);
  const origReleaseContext = f.operations.releaseContext;
  f.operations.releaseContext = (tag, record) =>
    record
      ? origReleaseContext(tag, record)
      : {
          releaseDirectory: join(f.directory, "releases", nextSha),
          images: {
            api: `ghcr.io/hehuoda/hehuoda/api@sha256:${"1".repeat(64)}`,
            web: `ghcr.io/hehuoda/hehuoda/web@sha256:${"2".repeat(64)}`,
          },
          delivery: "registry",
          tls: true,
          publicUrl: "https://hehuoda.xyz",
        };
  f.operations.ensureReleaseImages = () => {
    throw new Error("preflight must not call ensureReleaseImages/pull");
  };
  const report = await maintain(
    "preflight",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  assert.equal(report.ok, true);
  assert.equal(report.settings.H5_ALLOWED_ORIGINS, "https://h5.hehuoda.xyz");
  assert.equal(report.settings.ADMIN_ALLOWED_ORIGINS, "https://hehuoda.xyz");
  assert.equal(existsSync(join(f.directory, "release.lock")), false);
});

test("apply transitions, supports same-SHA snapshot history, deploys web on cross-SHA, and preserves regular releases", async (t) => {
  const f = fixture(t);
  // First step: switch topology with login closed.
  await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  const closedHash = f.state().configurationHash;
  assert.equal(f.state().settings.ADMIN_ALLOWED_ORIGINS, "");

  // Second step: same-SHA enablement verifies isolation and retains previous config hash in history.
  f.events.length = 0;
  await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  assert.equal(
    f.events.some((e) => e.command === "verifyIsolation"),
    true,
  );
  assert.equal(f.state().history.length, 3);
  assert.equal(
    f
      .state()
      .history.some(
        (item) => item.sha === nextSha && item.configurationHash === closedHash,
      ),
    true,
  );

  // Cross-SHA maintenance must deploy both api and web.
  f.events.length = 0;
  const thirdSha = "3".repeat(40);
  await maintain(
    "apply",
    {
      sha: thirdSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  assert.equal(
    f.events.some(
      (e) =>
        e.command === "up" &&
        e.tag === thirdSha &&
        e.args.includes("api") &&
        e.args.includes("web"),
    ),
    true,
  );

  // Regular release on the fourth SHA inherits snapshot settings.
  const fourthSha = "4".repeat(40);
  await release(fourthSha, f.operations, f.directory);
  assert.equal(f.state().sha, fourthSha);
  assert.equal(f.state().settings.ADMIN_ALLOWED_ORIGINS, "https://hehuoda.xyz");
});

test("same-SHA maintenance enables ingestion and later releases inherit it", async (t) => {
  const f = fixture(t);
  const options = { sha: nextSha, skipManagedDirCheck: true };
  await maintain("apply", options, f.operations, f.directory);
  const previous = f.state();
  assert.equal(previous.settings.INGESTION_ENABLED, undefined);

  const enable = { ...options, ingestionEnabled: "true" };
  const plan = await maintain("preflight", enable, f.operations, f.directory);
  assert.equal(plan.topologyChanged, false);
  assert.equal(plan.settings.INGESTION_ENABLED, "true");
  assert.deepEqual(f.state(), previous);

  await maintain("apply", enable, f.operations, f.directory);
  assert.equal(f.state().settings.INGESTION_ENABLED, "true");
  assert.ok(
    f
      .state()
      .history.some(
        (item) => item.configurationHash === previous.configurationHash,
      ),
  );

  await release("3".repeat(40), f.operations, f.directory);
  assert.equal(f.state().settings.INGESTION_ENABLED, "true");
});

test("apply restores db/api/web back to default topology when stage 2 fails", async (t) => {
  const f = fixture(t, { failStage2: true });
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  assert.equal(f.state().sha, oldSha);
  assert.equal(
    f.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
    true,
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
  assert.equal(existsSync(join(f.directory, "release.lock")), false);
});

test("rollback inspects live containers so interrupted migration converges db back to default", async (t) => {
  const f = fixture(t, { liveOverride: "segregated" });
  // Simulate crash mid-apply: current.json still says oldSha (default), but live db is on internal.
  const rolled = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  assert.equal(rolled.topologyChanged, true);
  assert.equal(
    f.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
    true,
  );
});

test("cleanup refuses removing non-empty or foreign networks", async (t) => {
  const f = fixture(t);
  const removed = [];
  const origDocker = f.operations.docker;
  f.operations.docker = (args) => {
    if (args[0] === "network" && args[1] === "inspect") {
      return JSON.stringify({
        Labels: {
          "com.docker.compose.project": "hehuoda-deploy",
          "com.docker.compose.network": "default",
        },
        Containers: { busyContainer: {} },
        IPAM: { Config: [{ Subnet: "172.18.0.0/16" }] },
      });
    }
    if (args[0] === "network" && args[1] === "rm") {
      removed.push(args[2]);
    }
    return origDocker(args);
  };
  await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  assert.deepEqual(removed, []);
  mkdirSync(join(f.directory, "release.lock"));
  await assert.rejects(
    maintain(
      "apply",
      { sha: nextSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    /Another release owns the deployment lock/,
  );
});

test("topology validator accepts cross-directory TLS mounts and rejects top-level, mount, and network attachment drift", () => {
  const tlsOld = segregatedConfig(oldSha);
  tlsOld.services.web.volumes = [
    {
      type: "bind",
      source: "/opt/hehuoda/releases/old/deploy/nginx/https.conf",
      target: "/etc/nginx/conf.d/default.conf",
      read_only: true,
    },
    {
      type: "bind",
      source: "/etc/letsencrypt/live/hehuoda.xyz",
      target: "/etc/nginx/tls",
      read_only: true,
    },
  ];
  const tlsNext = segregatedConfig(nextSha);
  tlsNext.services.web.volumes = [
    {
      type: "bind",
      source: "/opt/hehuoda/releases/next/deploy/nginx/https.conf",
      target: "/etc/nginx/conf.d/default.conf",
      read_only: true,
    },
    {
      type: "bind",
      source: "/etc/letsencrypt/live/hehuoda.xyz",
      target: "/etc/nginx/tls",
      read_only: true,
    },
  ];
  assert.equal(
    assertAllowedTopologyTransition(tlsOld, tlsNext).nextSegregated,
    true,
  );

  const badMount = structuredClone(tlsNext);
  badMount.services.web.volumes[0].source = "/tmp/malicious.conf";
  assert.throws(
    () => assertAllowedTopologyTransition(tlsOld, badMount),
    /Web service structural configuration changed/,
  );

  const topDrift = structuredClone(tlsNext);
  topDrift.secrets = { leaked: {} };
  assert.throws(
    () => assertAllowedTopologyTransition(tlsOld, topDrift),
    /Unsupported top-level Compose configuration/,
  );

  const netAttrDrift = structuredClone(tlsNext);
  netAttrDrift.networks.internal.attachable = true;
  assert.throws(
    () => assertAllowedTopologyTransition(tlsOld, netAttrDrift),
    /Unsupported structural change/,
  );

  const netAttachDrift = structuredClone(tlsNext);
  netAttachDrift.services.web.networks.proxy.aliases = ["shadow"];
  assert.throws(
    () => assertAllowedTopologyTransition(tlsOld, netAttachDrift),
    /Unsupported structural change/,
  );
});

test("inspectLiveStack rejects bind-mounted database volumes and defaultHostRoutes fails closed on Linux errors", () => {
  const cfg = segregatedConfig(oldSha);
  const badMountDocker = () =>
    JSON.stringify([
      {
        Id: "ctr",
        Image: "postgres:17.10-bookworm",
        Config: {
          Image: "postgres:17.10-bookworm",
          Env: ["PGDATA=/var/lib/postgresql/data"],
        },
        State: { Running: true },
        Mounts: [
          {
            Type: "bind",
            Source: "/tmp/database",
            Destination: "/var/lib/postgresql/data",
          },
        ],
        NetworkSettings: { Networks: { "hehuoda-deploy_internal": {} } },
      },
    ]);
  assert.throws(
    () =>
      inspectLiveStack(
        "hehuoda-deploy",
        badMountDocker,
        (args) => (args.at(-1) === "db" ? "ctr" : ""),
        cfg,
        oldSha,
        {},
      ),
    /does not mount expected database volume/,
  );

  const validDocker = (args) => {
    const id = args[1];
    const net =
      id === "db"
        ? { "hehuoda-deploy_internal": {} }
        : id === "web"
          ? { "hehuoda-deploy_proxy": {} }
          : { "hehuoda-deploy_internal": {}, "hehuoda-deploy_proxy": {} };
    return JSON.stringify([
      {
        Id: id,
        Image: "sha256:" + "c".repeat(64),
        Config: {
          Image: "postgres:17.10-bookworm",
          Env: ["PGDATA=/var/lib/postgresql/data"],
        },
        State: { Running: true },
        Mounts: [
          {
            Type: "volume",
            Name: "hehuoda-deploy_database",
            Destination: "/var/lib/postgresql/data",
          },
        ],
        NetworkSettings: { Networks: net },
      },
    ]);
  };
  const inspected = inspectLiveStack(
    "hehuoda-deploy",
    validDocker,
    (args) => args.at(-1),
    cfg,
    oldSha,
    {},
  );
  assert.equal(inspected.topology, "segregated");
  assert.equal(inspected.dbRunning, true);

  assert.throws(
    () =>
      defaultHostRoutes(
        () => ({ error: new Error("ip missing"), status: null }),
        "linux",
      ),
    /Failed to inspect Linux host routes/,
  );
});

test("maintain rejects default-topology ADMIN_ALLOWED_ORIGINS, missing archive live image IDs, and unrecovered journals; rollback restores missing db when journal exists", async (t) => {
  const f = fixture(t);
  f.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (args[0] === "config") {
      return JSON.stringify(
        legacyConfig(tag, "postgres:17.10-bookworm", {
          ADMIN_ALLOWED_ORIGINS: ctx?.settings?.ADMIN_ALLOWED_ORIGINS ?? "",
        }),
      );
    }
    return "";
  };
  await assert.rejects(
    maintain(
      "preflight",
      {
        sha: oldSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    /ADMIN_ALLOWED_ORIGINS cannot be enabled on unsegregated default topology/,
  );

  const f2 = fixture(t);
  const inspect = f2.operations.inspectLiveStack;
  f2.operations.inspectLiveStack = (...args) => {
    const live = inspect(...args);
    if (args[4] === nextSha) delete live.imageIds.web;
    return live;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f2.operations,
      f2.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) && /Missing web image ID verification/.test(error.cause?.message || ""),
  );

  const f3 = fixture(t);
  let recoveredDb = false;
  f3.operations.inspectLiveStack = () => ({
    topology: recoveredDb ? "default" : "unknown",
    hasDb: recoveredDb,
    dbRunning: recoveredDb,
    imageIds: {
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    },
  });
  const baseCompose = f3.operations.compose;
  f3.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && args.includes("db")) recoveredDb = true;
    return baseCompose(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f3.operations,
      f3.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /Database container is not running and no maintenance journal exists/.test(
        error.cause?.message || "",
      ),
  );

  writeFileSync(
    join(f3.directory, "maintenance.json"),
    JSON.stringify({
      phase: "started",
      priorSha: oldSha,
      priorHash: f3.state().configurationHash,
    }),
  );
  await assert.rejects(
    maintain(
      "apply",
      { sha: nextSha, skipManagedDirCheck: true },
      f3.operations,
      f3.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) && /maintenance\.json present/.test(error.cause?.message || ""),
  );

  const recovered = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    f3.operations,
    f3.directory,
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.topologyChanged, true);
  const upDbIndex = f3.events.findIndex(
    (e) => e.command === "up" && e.args.includes("db"),
  );
  const backupIndex = f3.events.findIndex((e) => e.command === "backup");
  assert.ok(upDbIndex >= 0 && backupIndex > upDbIndex);
  assert.equal(existsSync(join(f3.directory, "maintenance.json")), false);
});

test("topology validator rejects custom network names and proxy gateways", () => {
  const prev = segregatedConfig(oldSha);
  const badNetName = segregatedConfig(nextSha);
  badNetName.networks.internal.name = "external_shared";
  assert.throws(
    () => assertAllowedTopologyTransition(prev, badNetName),
    /Unsupported structural change/,
  );

  const badGateway = segregatedConfig(nextSha);
  badGateway.networks.proxy.ipam.config[0].gateway = "172.29.227.254";
  assert.throws(
    () => assertAllowedTopologyTransition(prev, badGateway),
    /Unsupported structural change/,
  );
});

test("rollback rejects corrupt/mismatched maintenance.json and missing named database volume without running up db", async (t) => {
  const f = fixture(t);
  f.operations.inspectLiveStack = () => ({
    topology: "unknown",
    hasDb: false,
    dbRunning: false,
    webProxyIp: "",
    imageIds: {
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    },
  });

  writeFileSync(join(f.directory, "maintenance.json"), "{not-json");
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    (error) => /Corrupt maintenance journal/.test(error.cause?.message || ""),
  );

  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      phase: "started",
      priorSha: nextSha,
      priorHash: "0".repeat(64),
    }),
  );
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    (error) =>
      /does not match current release state/.test(error.cause?.message || ""),
  );

  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      phase: "started",
      priorSha: oldSha,
      priorHash: f.state().configurationHash,
    }),
  );
  const origDocker = f.operations.docker;
  f.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      return null;
    }
    return origDocker(args);
  };
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Expected database volume .* does not exist/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    f.events.some((e) => e.command === "up"),
    false,
  );
});

test("maintain rejects legacy default ADMIN_ALLOWED_ORIGINS from shared config, mismatched web proxy IP, and partial registry imageIds", async (t) => {
  const f = fixture(t);
  const origCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    if (args[0] === "config" && tag === oldSha) {
      return JSON.stringify(
        legacyConfig(oldSha, "postgres:17.10-bookworm", {
          ADMIN_ALLOWED_ORIGINS: "https://legacy-shared.invalid",
        }),
      );
    }
    return origCompose(args, tag, opts);
  };
  const legacyOpenHash = configurationHash(
    legacyConfig(oldSha, "postgres:17.10-bookworm", {
      ADMIN_ALLOWED_ORIGINS: "https://legacy-shared.invalid",
    }),
  );
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...f.state(), configurationHash: legacyOpenHash }),
  );
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    (error) =>
      /ADMIN_ALLOWED_ORIGINS cannot be enabled on unsegregated default topology/.test(
        error.cause?.message || "",
      ),
  );

  const f2 = fixture(t);
  f2.operations.releaseContext = (tag, record) =>
    record
      ? {
          ...record,
          ...(record.settings ? {} : { legacyConfiguration: true }),
        }
      : {
          releaseDirectory: join(f2.directory, "releases", tag),
          images: {
            api: `ghcr.io/hehuoda/hehuoda/api@sha256:${"1".repeat(64)}`,
            web: `ghcr.io/hehuoda/hehuoda/web@sha256:${"2".repeat(64)}`,
          },
          delivery: "registry",
          tls: true,
          publicUrl: "https://hehuoda.xyz",
        };
  f2.operations.ensureReleaseImages = () => ({
    api: `sha256:${"a".repeat(64)}`,
    web: undefined,
  });
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f2.operations,
      f2.directory,
    ),
    (error) =>
      /Missing web image ID verification/.test(error.cause?.message || ""),
  );

  const f3 = fixture(t);
  const origLive = f3.operations.inspectLiveStack;
  f3.operations.inspectLiveStack = (...args) => ({
    ...origLive(...args),
    webProxyIp: "172.29.227.99",
  });
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f3.operations,
      f3.directory,
    ),
    (error) =>
      /Live web proxy IP .* does not match target/.test(
        error.cause?.message || "",
      ),
  );
});

test("defaultVerifyOriginGate checks every configured allowed origin and rejects revoked origins", async (t) => {
  const seen = [];
  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    seen.push(origin);
    if (origin === "https://a.example" || origin === "https://b.example") {
      res.writeHead(204).end();
    } else {
      res.writeHead(403).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  await defaultVerifyOriginGate(
    {
      tls: false,
      settings: {
        ADMIN_ALLOWED_ORIGINS: "https://a.example, https://b.example",
      },
    },
    baseUrl,
    undefined,
    undefined,
    { disallowedOrigins: ["https://old.example"] },
  );
  assert.deepEqual(seen, [
    "https://a.example",
    "https://b.example",
    "https://disallowed-origin-probe.invalid",
    "https://old.example",
  ]);
});

test("auto rollback refuses rebuilding a missing original database volume and keeps the journal", async (t) => {
  const f = fixture(t, { failStage2: true });
  const origDocker = f.operations.docker;
  // The forward cross-topology db rebuild still sees a healthy volume; only the
  // automatic rollback sees it gone, which is exactly the window the gate protects.
  let forwardDone = false;
  f.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      if (!forwardDone) return origDocker(args);
      return null;
    }
    return origDocker(args);
  };
  const baseCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    const result = baseCompose(args, tag, opts);
    if (args[0] === "up" && args.includes("db")) forwardDone = true;
    return result;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    // Automatic rollback aborts instead of recreating the database service.
    (error) => /ROLLBACK FAILED/.test(error.message),
  );
  // The automatic rollback must not run `up db` for a volume that no longer exists.
  assert.equal(
    f.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
    false,
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
  assert.equal(f.state().sha, oldSha);
});

test("stage 1 refuses to start containers when the rendered admin Origin gate is not empty", async (t) => {
  const f = fixture(t);
  const origCompose = f.operations.compose;
  let stage1Renders = 0;
  f.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (
      args[0] === "config" &&
      tag === nextSha &&
      ctx?.settings &&
      ctx.settings.ADMIN_ALLOWED_ORIGINS === ""
    ) {
      // Simulate a template that still renders the admin origins although
      // stage 1 explicitly asked for an empty value.
      stage1Renders += 1;
      return JSON.stringify(
        segregatedConfig(tag, { ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz" }),
      );
    }
    return origCompose(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /Stage 1 renders ADMIN_ALLOWED_ORIGINS/.test(error.cause?.message || ""),
  );
  assert.equal(stage1Renders, 1);
  assert.equal(
    f.events.some((e) => e.command === "up"),
    false,
  );
  assert.equal(f.state().sha, oldSha);
});

test("held-lock reconciliation clears a committed journal on every entry point and keeps uncommitted ones refused", async (t) => {
  const f = fixture(t);
  const oldHash = f.state().configurationHash;
  // First maintenance closes the admin Origin gate on the new SHA. It records the
  // maintenance id in both the journal and the committed state.
  await maintain(
    "apply",
    { sha: nextSha, adminOrigins: "", skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(typeof f.state().maintenanceId, "string");
  // A regular release does not mint a maintenance id, so re-stamp the committed
  // record the way a crashed maintenance would have left it: state and journal
  // already carry the same id, only the log removal is missing.
  const crashWindow = (journal) => {
    const committedId = randomUUID();
    const state = f.state();
    writeFileSync(
      join(f.directory, "current.json"),
      JSON.stringify({ ...state, maintenanceId: committedId }),
    );
    writeFileSync(
      join(f.directory, "maintenance.json"),
      JSON.stringify({
        maintenanceId: committedId,
        phase: "stage1-verified",
        priorSha: oldSha,
        priorHash: oldHash,
        targetSha: state.sha,
        targetHash: state.configurationHash,
        stagesCompleted: ["topology-verified-login-closed"],
        ...journal,
      }),
    );
  };

  // Entry point 1 (maintain apply): a committed leftover journal is cleared.
  crashWindow();
  const applied = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  assert.equal(applied.ok, true);
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);

  // Entry point 2 (release): the same committed journal is reconciled, not refused.
  crashWindow();
  const thirdSha = "3".repeat(40);
  await release(thirdSha, f.operations, f.directory);
  assert.equal(f.state().sha, thirdSha);
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);

  // Entry point 3 (delivery): the reconciliation gate is reached and the stale log
  // removed; the injected validation failure proves the run got past that gate.
  crashWindow();
  const deliveryOps = {
    managedReleaseDirectory() {},
    releaseContext: (tag) => ({
      releaseDirectory: join(f.directory, "releases", tag),
      images: {
        api: `hehuoda-local/api:${tag}`,
        web: `hehuoda-local/web:${tag}`,
      },
      delivery: "archive",
      tls: true,
      publicUrl: "https://hehuoda.xyz",
    }),
  };
  await assert.rejects(
    deliver(
      "prepare",
      thirdSha,
      join(f.directory, "releases", thirdSha),
      {},
      f.directory,
      {
        ...deliveryOps,
        validateDeploymentConfig() {
          throw new Error("reached past journal reconciliation");
        },
      },
    ),
    /reached past journal reconciliation/,
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);

  // A journal whose maintenance id differs must never be treated as committed,
  // even when its target SHA and fingerprint equal the committed state. All three
  // entry points keep the log and refuse.
  crashWindow({ maintenanceId: randomUUID() });
  await assert.rejects(
    deliver(
      "prepare",
      thirdSha,
      join(f.directory, "releases", thirdSha),
      {},
      f.directory,
      deliveryOps,
    ),
    /Pending maintenance journal/,
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) && /maintenance\.json present/.test(error.cause?.message || ""),
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);

  // A legacy current.json without a maintenance id cannot prove the journal stale.
  const legacyState = f.state();
  delete legacyState.maintenanceId;
  writeFileSync(join(f.directory, "current.json"), JSON.stringify(legacyState));
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) => /maintenance\.json present/.test(error.cause?.message || ""),
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
});

test("automatic rollback never starts db implicitly: api/web always use --no-deps and db is gated on the volume check", async (t) => {
  const f = fixture(t, { failStage2: true });
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  const oldStackUps = f.events.filter(
    (e) => e.command === "up" && e.tag === oldSha,
  );
  assert.ok(oldStackUps.length > 0);
  // `up api web` without --no-deps would implicitly start db through
  // `depends_on: db: condition: service_healthy`, bypassing the volume gate.
  const apiWebUps = oldStackUps.filter(
    (e) => e.args.includes("api") || e.args.includes("web"),
  );
  assert.ok(apiWebUps.length > 0);
  for (const event of apiWebUps)
    assert.ok(event.args.includes("--no-deps"), JSON.stringify(event.args));
  // db recovery only happens through the explicit branch that ran the volume gate.
  const dbUps = oldStackUps.filter((e) => e.args.includes("db"));
  for (const event of dbUps) {
    assert.deepEqual(
      event.args.filter((arg) => ["api", "web", "db"].includes(arg)),
      ["db"],
      JSON.stringify(event.args),
    );
    assert.equal(event.args.includes("--no-deps"), false);
  }
  const volumeChecks = f.events.filter(
    (e) => e.command === "docker" && e.args[0] === "volume",
  );
  const dbUpsAllPhases = f.events.filter(
    (e) => e.command === "up" && e.args.includes("db"),
  );
  const backupIndex = f.events.findIndex((e) => e.command === "backup");
  const forwardDbUpIndex = f.events.findIndex(
    (e) => e.command === "up" && e.tag === nextSha && e.args.includes("db"),
  );
  const lastForwardUpIndex = f.events.findLastIndex(
    (e) => e.command === "up" && e.tag === nextSha,
  );
  const rollbackDbUpIndex = f.events.findIndex(
    (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
  );
  assert.ok(backupIndex >= 0);
  assert.ok(forwardDbUpIndex > backupIndex);
  assert.ok(lastForwardUpIndex >= forwardDbUpIndex);
  assert.ok(rollbackDbUpIndex > lastForwardUpIndex);

  // Stage-by-stage Gate -> Up pairing:
  // 1) pre-backup gate strictly before backup
  const preBackupGates = volumeChecks.filter(
    (e) => f.events.indexOf(e) < backupIndex,
  );
  assert.equal(preBackupGates.length, 1);
  // 2) forward convergeStack TOCTOU gate strictly between backup and forward up db
  const forwardToctouGates = volumeChecks.filter((e) => {
    const idx = f.events.indexOf(e);
    return idx > backupIndex && idx < forwardDbUpIndex;
  });
  assert.equal(forwardToctouGates.length, 1);
  // 3) automatic rollback moveDbBack gate strictly after forward up failure and before rollback up db
  const rollbackGates = volumeChecks.filter((e) => {
    const idx = f.events.indexOf(e);
    return idx > lastForwardUpIndex && idx < rollbackDbUpIndex;
  });
  assert.equal(rollbackGates.length, 1);
  assert.equal(dbUpsAllPhases.length, 2);
  assert.equal(volumeChecks.length, 3);
});

test("same-topology automatic rollback decouples api/web from db and performs no volume check", async (t) => {
  const f = fixture(t, { liveOverride: "segregated", failStage2: true });
  // Record the prior release as already-segregated so the failure needs no db move.
  const oldConfig = segregatedConfig(oldSha);
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      ...f.state(),
      settings: {
        ADMIN_ALLOWED_ORIGINS: "",
        H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
        API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
        PROXY_SUBNET: "172.29.227.0/24",
        PROXY_WEB_IP: "172.29.227.10",
      },
      configurationHash: configurationHash(oldConfig),
    }),
  );
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  const oldStackUps = f.events.filter(
    (e) => e.command === "up" && e.tag === oldSha,
  );
  assert.ok(oldStackUps.length > 0);
  // No `up api web` without --no-deps may appear in the recovery sequence.
  assert.deepEqual(
    oldStackUps.filter((e) => !e.args.includes("--no-deps")),
    [],
  );
  // Same topology: db is not restarted, so the volume gate must not run either.
  assert.equal(
    oldStackUps.some((e) => e.args.includes("db")),
    false,
  );
  assert.equal(
    f.events.some((e) => e.command === "docker" && e.args[0] === "volume"),
    false,
  );
});

test("apply stages and a same-topology rollback keep api updates independent of db", async (t) => {
  const f = fixture(t);
  await maintain(
    "apply",
    { sha: nextSha, adminOrigins: "", skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  const closedHash = f.state().configurationHash;
  // Stage 2 (same SHA, origins enabled) must not implicitly restart db.
  f.events.length = 0;
  await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  const stage2Ups = f.events.filter((e) => e.command === "up");
  assert.ok(stage2Ups.length > 0);
  for (const event of stage2Ups) {
    assert.ok(event.args.includes("--no-deps"), JSON.stringify(event.args));
    assert.equal(event.args.includes("db"), false, JSON.stringify(event.args));
  }

  // Same-topology rollback (moveDb=false, deployWeb=true) is the path that used
  // to drop --no-deps and implicitly start db: same SHA, reverted fingerprint.
  f.events.length = 0;
  const rolled = await maintain(
    "rollback",
    { sha: nextSha, configurationHash: closedHash, skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.topologyChanged, false);
  const rollbackUps = f.events.filter((e) => e.command === "up");
  assert.ok(rollbackUps.length > 0);
  for (const event of rollbackUps) {
    assert.ok(event.args.includes("--no-deps"), JSON.stringify(event.args));
    assert.equal(event.args.includes("db"), false, JSON.stringify(event.args));
  }
  assert.equal(
    f.events.some((e) => e.command === "docker" && e.args[0] === "volume"),
    false,
  );
});

test("rollback to the current SHA/fingerprint keeps a journal whose maintenance id differs so recovery is still possible", async (t) => {
  const f = fixture(t);
  const currentHash = f.state().configurationHash;
  const interrupted = {
    maintenanceId: randomUUID(),
    phase: "rollback-started",
    priorSha: oldSha,
    priorHash: currentHash,
    targetSha: oldSha,
    targetHash: currentHash,
  };
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify(interrupted),
  );
  // Restart straight into the interrupted rollback: no container is running.
  f.setLiveTopology("default");
  f.operations.inspectLiveStack = () => ({
    topology: "unknown",
    hasDb: false,
    dbRunning: false,
    imageIds: {
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    },
  });
  const baseCompose = f.operations.compose;
  let recoveredDb = false;
  f.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && args.includes("db")) recoveredDb = true;
    return baseCompose(args, tag, opts);
  };
  f.operations.inspectLiveStack = () => ({
    topology: recoveredDb ? "default" : "unknown",
    hasDb: recoveredDb,
    dbRunning: recoveredDb,
    imageIds: {
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    },
  });
  const rolled = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  // The recovery credential still did its job: db was restored after the volume gate.
  assert.equal(recoveredDb, true);
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
  assert.equal(f.state().sha, oldSha);
});

test("a failed journal cleanup after the state commit never rolls the old stack back", async (t) => {
  const f = fixture(t);
  const calls = [];
  f.operations.removeJournal = (journalPath) => {
    calls.push(journalPath);
    throw Object.assign(new Error("EACCES: injected cleanup failure"), {
      code: "EACCES",
    });
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Maintenance state was committed \(current\.json already records the new release\), but post-commit cleanup failed/.test(
        error.message,
      ) &&
      /journal cleanup failed \(EACCES: injected cleanup failure\)/.test(
        error.message,
      ) &&
      /injected cleanup failure/.test(error.cause?.message || "") &&
      // Journal cleanup and retired-release cleanup are distinguishable.
      !/retired release cleanup failed/.test(error.message),
  );
  // current.json already advanced, and no old-stack `up` may have been started.
  assert.equal(f.state().sha, nextSha);
  assert.equal(calls.length, 1);
  assert.equal(
    f.events.some((e) => e.command === "up" && e.tag === oldSha),
    false,
  );
  // The journal stays for the next lock holder, and it is already reconcilable
  // because state and journal share the maintenance id.
  const journalPath = join(f.directory, "maintenance.json");
  assert.equal(existsSync(journalPath), true);
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  assert.equal(journal.maintenanceId, f.state().maintenanceId);
  delete f.operations.removeJournal;
  const next = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    f.operations,
    f.directory,
  );
  assert.equal(next.ok, true);
  assert.equal(existsSync(journalPath), false);
});

test("a failed journal cleanup during rollback keeps the committed state and skips the old-stack restart", async (t) => {
  const f = fixture(t);
  await maintain(
    "apply",
    { sha: nextSha, adminOrigins: "", skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  f.events.length = 0;
  f.operations.removeJournal = () => {
    throw new Error("EACCES: injected cleanup failure");
  };
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    /Maintenance state was committed \(current\.json already records the new release\), but post-commit cleanup failed: journal cleanup failed \(EACCES: injected cleanup failure\)/,
  );
  assert.equal(f.state().sha, oldSha);
  assert.equal(
    f.events.filter((e) => e.command === "up" && e.tag === nextSha).length,
    0,
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
});

test("stage 1 render refusal happens before runBackup and any container start", async (t) => {
  const f = fixture(t);
  const origCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (
      args[0] === "config" &&
      tag === nextSha &&
      ctx?.settings &&
      ctx.settings.ADMIN_ALLOWED_ORIGINS === ""
    )
      return JSON.stringify(
        segregatedConfig(tag, { ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz" }),
      );
    return origCompose(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /Stage 1 renders ADMIN_ALLOWED_ORIGINS/.test(error.cause?.message || ""),
  );
  // Backup verification starts an isolated restore container, so the refusal must
  // precede runBackup entirely, not merely the stack start.
  assert.equal(
    f.events.some((e) => e.command === "backup"),
    false,
  );
  assert.equal(
    f.events.some((e) => e.command === "up"),
    false,
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
  assert.equal(f.state().sha, oldSha);
});

test("rollback takes over a legacy current.json without maintenanceId instead of being blocked", async (t) => {
  const f = fixture(t);
  const state = f.state();
  delete state.maintenanceId;
  writeFileSync(join(f.directory, "current.json"), JSON.stringify(state));
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: randomUUID(),
      phase: "started",
      priorSha: oldSha,
      priorHash: state.configurationHash,
      targetSha: nextSha,
      targetHash: "0".repeat(64),
    }),
  );
  // Conservative reconciliation keeps the log pending, but rollback must still be
  // able to take over using it instead of being blocked by the stale-state gate.
  const rolled = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
  assert.equal(typeof f.state().maintenanceId, "string");
});

/** Docker stub that reports a database volume owned by another Compose project. */
function foreignVolumeDocker(operations, onInspect) {
  const origDocker = operations.docker;
  operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      onInspect?.();
      return JSON.stringify({
        Name: args[2],
        Driver: "local",
        Options: null,
        Labels: { "com.docker.compose.project": "another-project" },
      });
    }
    return origDocker(args);
  };
}

test("forward cross-topology apply refuses a foreign database volume before any db rebuild", async (t) => {
  const f = fixture(t);
  let volumeInspections = 0;
  foreignVolumeDocker(f.operations, () => {
    volumeInspections += 1;
  });
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /is not owned by project hehuoda-deploy/.test(error.cause?.message || ""),
  );
  // The gate must run (volume inspected) and must block every db rebuild.
  assert.ok(volumeInspections > 0);
  assert.equal(
    f.events.filter((e) => e.command === "up" && e.args.includes("db")).length,
    0,
  );
  assert.equal(f.state().sha, oldSha);
});

test("cross-topology rollback with a running db refuses a foreign database volume before any db rebuild", async (t) => {
  const f = fixture(t, { liveOverride: "segregated" });
  let volumeInspections = 0;
  foreignVolumeDocker(f.operations, () => {
    volumeInspections += 1;
  });
  const causeMessages = (error) => {
    const messages = [];
    for (let current = error; current; current = current.cause)
      messages.push(String(current.message || ""));
    return messages.join(" | ");
  };
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    (error) => {
      const chain = causeMessages(error);
      // The forward convergence refuses; the automatic restore refuses too, so the
      // reported category is the fail-closed one, with the ownership cause kept.
      return (
        /ROLLBACK FAILED|Maintenance failed; release state was not advanced/.test(
          error.message,
        ) &&
        /is not owned by project hehuoda-deploy/.test(chain) &&
        /state was not advanced/.test(chain)
      );
    },
  );
  assert.ok(volumeInspections > 0);
  assert.equal(
    f.events.filter((e) => e.command === "up" && e.args.includes("db")).length,
    0,
  );
  assert.equal(f.state().sha, oldSha);
});

test("rollback ignores a non-string or empty journal maintenance id and mints a reconcilable one", async (t) => {
  for (const journalId of [7, "", { id: "nested" }]) {
    const f = fixture(t);
    const currentHash = f.state().configurationHash;
    writeFileSync(
      join(f.directory, "maintenance.json"),
      JSON.stringify({
        maintenanceId: journalId,
        phase: "stage1-verified",
        priorSha: oldSha,
        priorHash: currentHash,
        targetSha: nextSha,
        targetHash: "0".repeat(64),
      }),
    );
    const rolled = await maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    );
    assert.equal(rolled.ok, true);
    const committed = f.state();
    // The unusable id must never reach current.json, otherwise the journal could
    // never reconcile and every later release would stay refused.
    assert.equal(typeof committed.maintenanceId, "string");
    assert.ok(committed.maintenanceId.length > 0);
    assert.notEqual(committed.maintenanceId, journalId);
    assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
    // A fresh journal carrying the committed id reconciles as committed.
    writeFileSync(
      join(f.directory, "maintenance.json"),
      JSON.stringify({
        maintenanceId: committed.maintenanceId,
        phase: "rollback-started",
        priorSha: oldSha,
        priorHash: currentHash,
        targetSha: committed.sha,
        targetHash: committed.configurationHash,
      }),
    );
    assert.deepEqual(
      reconcileJournal(
        join(f.directory, "current.json"),
        join(f.directory, "maintenance.json"),
      ),
      { committed: true, pending: false },
    );
  }
});

test("a taken-over rollback mints its own id so the pre-commit log is not mistaken for committed", async (t) => {
  const f = fixture(t);
  const currentHash = f.state().configurationHash;
  const previousId = randomUUID();
  // Interrupted before the state commit, targeting exactly the recorded SHA and
  // fingerprint. If the takeover reused `previousId`, this log would look committed
  // and be deleted before the rollback actually ran.
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: previousId,
      phase: "rollback-started",
      priorSha: oldSha,
      priorHash: currentHash,
      targetSha: oldSha,
      targetHash: currentHash,
    }),
  );
  const journalPath = join(f.directory, "maintenance.json");
  // Freeze the recovery point: capture the journal the moment before the first `up`.
  let snapshotBeforeUp;
  const baseCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && !snapshotBeforeUp && existsSync(journalPath)) {
      snapshotBeforeUp = {
        journal: JSON.parse(readFileSync(journalPath, "utf8")),
        reconcile: reconcileJournal(
          join(f.directory, "current.json"),
          journalPath,
        ),
      };
    }
    return baseCompose(args, tag, opts);
  };
  const rolled = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  assert.ok(snapshotBeforeUp, "the rollback must converge the stack");
  // Before the first container change the log is pending, not committed.
  assert.deepEqual(snapshotBeforeUp.reconcile, {
    committed: false,
    pending: true,
  });
  assert.equal(snapshotBeforeUp.journal.maintenanceId, f.state().maintenanceId);
  assert.notEqual(snapshotBeforeUp.journal.maintenanceId, previousId);
  // The old id survives only as traceability metadata.
  assert.equal(snapshotBeforeUp.journal.takenOverFromId, previousId);
  assert.equal(existsSync(journalPath), false);
});

test("rollback with a pending journal recovers the exact prior fingerprint instead of guessing", async (t) => {
  // Same SHA, two effective configurations: the journal's prior fingerprint is the
  // recorded current one, and an older entry for the same SHA exists in history.
  const f = fixture(t);
  const currentRecord = f.state();
  const closedHash = configurationHash(segregatedConfig(oldSha, {}));
  const openHash = configurationHash(
    segregatedConfig(oldSha, { ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz" }),
  );
  const settings = {
    ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
    H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
    API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
    PROXY_SUBNET: "172.29.227.0/24",
    PROXY_WEB_IP: "172.29.227.10",
  };
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      ...currentRecord,
      settings,
      configurationHash: openHash,
      history: [
        {
          ...currentRecord,
          settings: undefined,
          configurationHash: closedHash,
        },
      ],
    }),
  );
  const baseCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    if (args[0] === "config" && tag === oldSha)
      return JSON.stringify(segregatedConfig(tag, opts?.release?.settings));
    return baseCompose(args, tag, opts);
  };
  f.setLiveTopology("segregated");
  const journalPath = join(f.directory, "maintenance.json");
  const interruptedId = randomUUID();
  writeFileSync(
    journalPath,
    JSON.stringify({
      maintenanceId: interruptedId,
      phase: "started",
      priorSha: oldSha,
      priorHash: openHash,
      targetSha: nextSha,
      targetHash: "0".repeat(64),
    }),
  );
  // Omit both flags: the controller must take priorSha + priorHash from the journal,
  // not the older same-SHA configuration the heuristic would pick.
  const rolled = await maintain(
    "rollback",
    { skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  assert.equal(rolled.sha, oldSha);
  assert.equal(rolled.configurationHash, openHash);
  assert.equal(f.state().configurationHash, openHash);
  assert.equal(f.state().settings.ADMIN_ALLOWED_ORIGINS, "https://hehuoda.xyz");

  // An explicit --config-hash that contradicts the journal is refused.
  const f2 = fixture(t);
  writeFileSync(
    join(f2.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: randomUUID(),
      phase: "started",
      priorSha: oldSha,
      priorHash: f2.state().configurationHash,
      targetSha: nextSha,
      targetHash: "0".repeat(64),
    }),
  );
  await assert.rejects(
    maintain(
      "rollback",
      {
        sha: oldSha,
        configurationHash: "0".repeat(64),
        skipManagedDirCheck: true,
      },
      f2.operations,
      f2.directory,
    ),
    (error) =>
      /contradicts the pending maintenance journal/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    f2.events.some((e) => e.command === "up"),
    false,
  );
  assert.equal(existsSync(join(f2.directory, "maintenance.json")), true);

  // An explicit --sha that contradicts the journal is refused the same way.
  await assert.rejects(
    maintain(
      "rollback",
      { sha: nextSha, skipManagedDirCheck: true },
      f2.operations,
      f2.directory,
    ),
    (error) =>
      /contradicts the pending maintenance journal/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(existsSync(join(f2.directory, "maintenance.json")), true);
});

test("maintenance apply is blocked by a malformed recorded success history while rollback still recovers", async (t) => {
  const f = fixture(t);
  const before = readFileSync(join(f.directory, "current.json"), "utf8");
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...f.state(), history: [null, { sha: "" }] }),
  );
  const damaged = readFileSync(join(f.directory, "current.json"), "utf8");
  // Forward maintenance runs retention right after the state commit, so a damaged
  // history must stop it before any container change or state rewrite.
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /Recorded successful release history/.test(error.cause?.message || "") &&
      /usable SHA/.test(error.cause?.message || ""),
  );
  assert.equal(
    f.events.some((e) => e.command === "up" || e.command === "backup"),
    false,
  );
  assert.equal(
    readFileSync(join(f.directory, "current.json"), "utf8"),
    damaged,
  );
  assert.notEqual(before, damaged);

  // Rollback must not be blocked by the same damage: recovery comes first, and the
  // retention failure is reported separately as a post-commit cleanup failure.
  const rolled = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  assert.equal(f.state().sha, oldSha);
});

test("M1-a: foreign/missing volume gate runs before backup and changed=true so neither docker run nor any up occurs on rejection or backup error", async (t) => {
  // 1. Forward apply with foreign volume: zero backup, zero up (including old-stack up).
  const fApply = fixture(t);
  foreignVolumeDocker(fApply.operations);
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fApply.operations,
      fApply.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      !/ROLLBACK FAILED/.test(error.message) &&
      /is not owned by project hehuoda-deploy/.test(error.cause?.message || ""),
  );
  assert.equal(
    fApply.events.some((e) => e.command === "backup"),
    false,
  );
  assert.equal(
    fApply.events.some((e) => e.command === "docker" && e.args[0] === "run"),
    false,
  );
  assert.equal(
    fApply.events.some((e) => e.command === "up"),
    false,
  );

  // 2. Cross-topology rollback (dbAlive=true) with foreign volume: zero backup, zero up.
  const fRollback = fixture(t, { liveOverride: "segregated" });
  foreignVolumeDocker(fRollback.operations);
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      fRollback.operations,
      fRollback.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      !/ROLLBACK FAILED/.test(error.message) &&
      /is not owned by project hehuoda-deploy/.test(error.cause?.message || ""),
  );
  assert.equal(
    fRollback.events.some((e) => e.command === "backup"),
    false,
  );
  assert.equal(
    fRollback.events.some((e) => e.command === "up"),
    false,
  );

  // 3. Backup failure on apply and rollback (dbAlive=true): changed stays false, zero up.
  for (const mode of ["apply", "rollback"]) {
    const fBackup = fixture(t, {
      liveOverride: mode === "rollback" ? "segregated" : "default",
    });
    fBackup.operations.backup = (tag) => {
      fBackup.events.push({ command: "backup", tag });
      throw new Error("backup restore container failed");
    };
    await assert.rejects(
      maintain(
        mode,
        mode === "apply"
          ? {
              sha: nextSha,
              adminOrigins: "https://hehuoda.xyz",
              skipManagedDirCheck: true,
            }
          : { sha: oldSha, skipManagedDirCheck: true },
        fBackup.operations,
        fBackup.directory,
      ),
      (error) =>
        /Maintenance failed; release state was not advanced/.test(
          error.message,
        ) && /backup restore container failed/.test(error.cause?.message || ""),
    );
    assert.equal(
      fBackup.events.some((e) => e.command === "up"),
      false,
    );
  }

  // 4. TOCTOU: volume disappears after backup succeeds, right before convergeStack `up db`:
  //    convergeStack's re-check still catches it with zero `up` (including no old-stack `up`).
  const fToctou = fixture(t);
  let backupRan = false;
  const origBackup = fToctou.operations.backup;
  fToctou.operations.backup = (tag) => {
    backupRan = true;
    return origBackup(tag);
  };
  const origDocker = fToctou.operations.docker;
  fToctou.operations.docker = (args) => {
    if (backupRan && args[0] === "volume" && args[1] === "inspect") {
      return null;
    }
    return origDocker(args);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fToctou.operations,
      fToctou.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /Expected database volume hehuoda-deploy_database does not exist/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    fToctou.events.some((e) => e.command === "up"),
    false,
  );
});

test("M1-b: custom volumes.database.name is inspected instead of hardcoded project_database, and unmanaged mounts fail", async (t) => {
  const withCustomVolume = (cfg, volName) => ({
    ...cfg,
    volumes: { database: { name: volName } },
  });

  // Custom named volume `other_database` missing while `hehuoda-deploy_database` exists -> rejected, 0 up db.
  const fMissingCustom = fixture(t);
  const oldCfg = withCustomVolume(legacyConfig(oldSha), "other_database");
  writeFileSync(
    join(fMissingCustom.directory, "current.json"),
    JSON.stringify({
      ...fMissingCustom.state(),
      configurationHash: configurationHash(oldCfg),
    }),
  );
  fMissingCustom.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (args[0] === "config") {
      if (tag === oldSha && !ctx?.settings) return JSON.stringify(oldCfg);
      return JSON.stringify(
        withCustomVolume(
          segregatedConfig(tag, ctx?.settings),
          "other_database",
        ),
      );
    }
    fMissingCustom.events.push({ command: args[0], args, tag });
    return "";
  };
  const inspectedVolumes = [];
  const origDocker = fMissingCustom.operations.docker;
  fMissingCustom.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      inspectedVolumes.push(args[2]);
      if (args[2] === "other_database") return null;
      return JSON.stringify({
        Name: args[2],
        Driver: "local",
        Options: null,
        Labels: { "com.docker.compose.project": "hehuoda-deploy" },
      });
    }
    return origDocker(args);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fMissingCustom.operations,
      fMissingCustom.directory,
    ),
    (error) =>
      /Expected database volume other_database does not exist/.test(
        error.cause?.message || "",
      ),
  );
  assert.deepEqual(inspectedVolumes, ["other_database"]);
  assert.equal(
    fMissingCustom.events.some((e) => e.command === "up"),
    false,
  );

  // When `other_database` is owned by `hehuoda-deploy`, apply succeeds and inspects `other_database`.
  const fValidCustom = fixture(t);
  writeFileSync(
    join(fValidCustom.directory, "current.json"),
    JSON.stringify({
      ...fValidCustom.state(),
      configurationHash: configurationHash(oldCfg),
    }),
  );
  const origComposeValid = fValidCustom.operations.compose;
  fValidCustom.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (args[0] === "config") {
      if (tag === oldSha && !ctx?.settings) return JSON.stringify(oldCfg);
      return JSON.stringify(
        withCustomVolume(
          segregatedConfig(tag, ctx?.settings),
          "other_database",
        ),
      );
    }
    return origComposeValid(args, tag, opts);
  };
  const validInspected = [];
  const origDockerValid = fValidCustom.operations.docker;
  fValidCustom.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      validInspected.push(args[2]);
    }
    return origDockerValid(args);
  };
  const applied = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    fValidCustom.operations,
    fValidCustom.directory,
  );
  assert.equal(applied.ok, true);
  assert.ok(validInspected.length > 0);
  assert.ok(validInspected.every((name) => name === "other_database"));

  // Bind mount, anonymous volume, external volume, and missing top-level volume are rejected
  // even when previous and candidate configs agree on them.
  const baseCfg = legacyConfig(oldSha);
  const nextSegCfg = segregatedConfig(nextSha);
  const badBind = structuredClone(baseCfg);
  const badBindNext = structuredClone(nextSegCfg);
  for (const cfg of [badBind, badBindNext]) {
    cfg.services.db.volumes = [
      { type: "bind", source: "/tmp/db", target: "/var/lib/postgresql/data" },
    ];
  }
  assert.throws(
    () => assertAllowedTopologyTransition(badBind, badBindNext),
    /Cannot determine database volume/,
  );
  const badAnon = structuredClone(baseCfg);
  const badAnonNext = structuredClone(nextSegCfg);
  for (const cfg of [badAnon, badAnonNext]) {
    cfg.services.db.volumes = [
      { type: "volume", target: "/var/lib/postgresql/data" },
    ];
  }
  assert.throws(
    () => assertAllowedTopologyTransition(badAnon, badAnonNext),
    /Cannot determine database volume/,
  );
  const badExternal = structuredClone(baseCfg);
  const badExternalNext = structuredClone(nextSegCfg);
  for (const cfg of [badExternal, badExternalNext]) {
    cfg.volumes = { database: { external: true, name: "other_database" } };
  }
  assert.throws(
    () => assertAllowedTopologyTransition(badExternal, badExternalNext),
    /Cannot determine database volume/,
  );
});

test("M4: rollback recovers with pending journal even when history is {}, 'x', or null, and cleans [null] without writing {}", async (t) => {
  for (const malformedHistory of [{}, "x", null]) {
    const f = fixture(t);
    const currentHash = f.state().configurationHash;
    writeFileSync(
      join(f.directory, "current.json"),
      JSON.stringify({ ...f.state(), history: malformedHistory }),
    );
    writeFileSync(
      join(f.directory, "maintenance.json"),
      JSON.stringify({
        maintenanceId: randomUUID(),
        phase: "started",
        priorSha: oldSha,
        priorHash: currentHash,
        targetSha: nextSha,
        targetHash: "0".repeat(64),
      }),
    );
    const rolled = await maintain(
      "rollback",
      { skipManagedDirCheck: true },
      f.operations,
      f.directory,
    );
    assert.equal(rolled.ok, true);
    assert.equal(f.state().sha, oldSha);
    assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
    assert.ok(Array.isArray(f.state().history));
    assert.equal(f.state().history.length, 1);
    assert.equal(f.state().history[0].sha, oldSha);
  }

  // history: [null] -> rollback commits clean history without {}, so subsequent apply succeeds.
  const fNull = fixture(t);
  writeFileSync(
    join(fNull.directory, "current.json"),
    JSON.stringify({ ...fNull.state(), history: [null] }),
  );
  const rolled = await maintain(
    "rollback",
    { sha: oldSha, skipManagedDirCheck: true },
    fNull.operations,
    fNull.directory,
  );
  assert.equal(rolled.ok, true);
  assert.deepEqual(
    fNull.state().history.map((r) => r.sha),
    [oldSha],
  );
  const applied = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    fNull.operations,
    fNull.directory,
  );
  assert.equal(applied.ok, true);
  assert.equal(fNull.state().sha, nextSha);

  // Without a journal, non-array history produces an actionable error instead of TypeError.
  const fNoJournal = fixture(t);
  writeFileSync(
    join(fNoJournal.directory, "current.json"),
    JSON.stringify({ ...fNoJournal.state(), history: {} }),
  );
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      fNoJournal.operations,
      fNoJournal.directory,
    ),
    (error) =>
      !(error.cause instanceof TypeError) &&
      /not a list of release records/.test(error.cause?.message || ""),
  );
});

test("Minor 2: rollback without journal or --config-hash refuses ambiguous same-SHA configurations and lists available fingerprints", async (t) => {
  const f = fixture(t);
  const closedCfg = segregatedConfig(oldSha, {});
  const openCfg = segregatedConfig(oldSha, {
    ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
  });
  const closedHash = configurationHash(closedCfg);
  const openHash = configurationHash(openCfg);
  const settings = {
    ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
    H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
    API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
    PROXY_SUBNET: "172.29.227.0/24",
    PROXY_WEB_IP: "172.29.227.10",
  };
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      ...f.state(),
      settings,
      configurationHash: openHash,
      history: [
        {
          ...f.state(),
          settings: undefined,
          configurationHash: closedHash,
        },
      ],
    }),
  );
  await assert.rejects(
    maintain(
      "rollback",
      { sha: oldSha, skipManagedDirCheck: true },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Multiple configurations exist/.test(error.cause?.message || "") &&
      error.cause.message.includes(openHash) &&
      error.cause.message.includes(closedHash),
  );
  assert.equal(
    f.events.some((e) => e.command === "backup" || e.command === "up"),
    false,
  );
});

test("Minor 3 & real cleanRetired path: unlock failure reports path/entries/commit status and production retention deletes retired dir on disk", async (t) => {
  // Real cleanRetired production path via maintain apply across 4 releases.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hehuoda-maint-ret-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prevRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevRoot;
  });

  const f = fixture(t);
  const makeDir = (sha) => {
    const dir = join(root, "releases", sha);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "marker.txt"), sha);
    return dir;
  };
  const sha1 = "1".repeat(40);
  const sha2 = "2".repeat(40);
  const sha3 = "3".repeat(40);
  const sha4 = "4".repeat(40);
  const dir1 = makeDir(sha1);
  const dir2 = makeDir(sha2);
  const dir3 = makeDir(sha3);
  const dir4 = makeDir(sha4);
  const dirs = { [sha1]: dir1, [sha2]: dir2, [sha3]: dir3, [sha4]: dir4 };

  f.operations.releaseContext = (tag, record) =>
    record
      ? { ...record, ...(record.settings ? {} : { legacyConfiguration: true }) }
      : {
          releaseDirectory: dirs[tag],
          images: {
            api: `hehuoda-local/api:${tag}`,
            web: `hehuoda-local/web:${tag}`,
          },
          delivery: "registry",
          tls: true,
          publicUrl: "https://hehuoda.xyz",
        };
  const segHash = (sha) =>
    configurationHash(
      segregatedConfig(sha, { ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz" }),
    );
  const settings = {
    ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
    H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
    API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
    PROXY_SUBNET: "172.29.227.0/24",
    PROXY_WEB_IP: "172.29.227.10",
  };
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      sha: sha3,
      releaseDirectory: dir3,
      delivery: "registry",
      images: {
        api: `hehuoda-local/api:${sha3}`,
        web: `hehuoda-local/web:${sha3}`,
      },
      settings,
      configurationHash: segHash(sha3),
      history: [
        {
          sha: sha3,
          releaseDirectory: dir3,
          delivery: "registry",
          settings,
          configurationHash: segHash(sha3),
        },
        {
          sha: sha2,
          releaseDirectory: dir2,
          delivery: "registry",
          settings,
          configurationHash: segHash(sha2),
        },
        {
          sha: sha1,
          releaseDirectory: dir1,
          delivery: "registry",
          settings,
          configurationHash: segHash(sha1),
        },
      ],
    }),
  );
  f.setLiveTopology("segregated");
  f.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (args[0] === "config") {
      return JSON.stringify(segregatedConfig(tag, ctx?.settings));
    }
    f.events.push({ command: args[0], args, tag });
    return "";
  };

  await maintain(
    "apply",
    { sha: sha4, adminOrigins: "https://hehuoda.xyz" },
    f.operations,
    f.directory,
  );
  assert.equal(existsSync(dir1), false);
  assert.equal(existsSync(dir2), true);
  assert.equal(existsSync(dir3), true);
  assert.equal(existsSync(dir4), true);

  // Unlock failure after commit reports path, remaining entry, commit status, and ENOTEMPTY cause.
  const fUnlock = fixture(t);
  const origBackup = fUnlock.operations.backup;
  fUnlock.operations.backup = (tag) => {
    writeFileSync(join(fUnlock.directory, "release.lock", "dirty.tmp"), "1");
    return origBackup(tag);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fUnlock.operations,
      fUnlock.directory,
    ),
    (error) =>
      /release\.lock/.test(error.message) &&
      /dirty\.tmp/.test(error.message) &&
      /state was committed/.test(error.message) &&
      error.cause?.code === "ENOTEMPTY",
  );
  assert.equal(fUnlock.state().sha, nextSha);

  // Pre-commit failure combined with unlock failure keeps original cause chain.
  const fUnlockFail = fixture(t, { failStage2: true });
  const origBackupFail = fUnlockFail.operations.backup;
  fUnlockFail.operations.backup = (tag) => {
    writeFileSync(join(fUnlockFail.directory, "release.lock", "stale"), "1");
    return origBackupFail(tag);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fUnlockFail.operations,
      fUnlockFail.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /release\.lock/.test(error.message) &&
      /stale/.test(error.message) &&
      /state was NOT committed/.test(error.message) &&
      /Stage 2 verification injected failure/.test(
        error.cause?.cause?.message || "",
      ) &&
      error.unlockError?.code === "ENOTEMPTY",
  );
  assert.equal(fUnlockFail.state().sha, oldSha);
});

test("Major 1: partial topology mutation on first compose up failure triggers automatic rollback, while pre-gate/backup errors do not", async (t) => {
  // 1. First `up db` mutates live topology to segregated, then `--wait` times out -> auto rollback runs.
  const fPartialDb = fixture(t);
  const origComposeDb = fPartialDb.operations.compose;
  let failedOnce = false;
  fPartialDb.operations.compose = (args, tag, opts) => {
    const out = origComposeDb(args, tag, opts);
    if (!failedOnce && args[0] === "up" && args.includes("db")) {
      failedOnce = true;
      throw new Error("container db is unhealthy (--wait timeout)");
    }
    return out;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fPartialDb.operations,
      fPartialDb.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) && /unhealthy/.test(error.cause?.message || ""),
  );
  assert.equal(fPartialDb.state().sha, oldSha);
  assert.ok(
    fPartialDb.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
    "automatic rollback must restore db when first up db partially mutated topology",
  );
  assert.ok(
    fPartialDb.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("api"),
    ),
  );
  assert.equal(
    existsSync(join(fPartialDb.directory, "maintenance.json")),
    false,
  );

  // 2. First `up db` fails AND automatic rollback fails -> maintenance.json is retained.
  const fPartialDbRollbackFails = fixture(t);
  const origComposeDbFail = fPartialDbRollbackFails.operations.compose;
  fPartialDbRollbackFails.operations.compose = (args, tag, opts) => {
    const out = origComposeDbFail(args, tag, opts);
    if (args[0] === "up" && tag === nextSha && args.includes("db")) {
      throw new Error("wait timeout after db recreate");
    }
    if (args[0] === "up" && tag === oldSha) {
      throw new Error("rollback failed");
    }
    return out;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fPartialDbRollbackFails.operations,
      fPartialDbRollbackFails.directory,
    ),
    /ROLLBACK FAILED/,
  );
  assert.equal(
    existsSync(join(fPartialDbRollbackFails.directory, "maintenance.json")),
    true,
  );

  // 3. Same-topology already-segregated first `up api` fails during `--wait` -> auto rollback runs.
  const fPartialApi = fixture(t, { liveOverride: "segregated" });
  const segOld = segregatedConfig(oldSha, {
    ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
  });
  writeFileSync(
    join(fPartialApi.directory, "current.json"),
    JSON.stringify({
      ...fPartialApi.state(),
      settings: {
        ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
        H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
        API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
        PROXY_SUBNET: "172.29.227.0/24",
        PROXY_WEB_IP: "172.29.227.10",
      },
      configurationHash: configurationHash(segOld),
    }),
  );
  const origComposeApi = fPartialApi.operations.compose;
  fPartialApi.operations.compose = (args, tag, opts) => {
    const out = origComposeApi(args, tag, opts);
    if (args[0] === "up" && tag === nextSha && args.includes("api")) {
      throw new Error("api wait timeout");
    }
    return out;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fPartialApi.operations,
      fPartialApi.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  assert.ok(
    fPartialApi.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("api"),
    ),
  );

  // 4. Pre-gate / backup error still sets no `changed` and triggers zero `up`.
  const fGateFail = fixture(t);
  fGateFail.operations.backup = () => {
    throw new Error("backup failed before up");
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fGateFail.operations,
      fGateFail.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) && /backup failed before up/.test(error.cause?.message || ""),
  );
  assert.equal(
    fGateFail.events.some((e) => e.command === "up"),
    false,
  );
});

test("Major 2: Stage 1 rejects volume/db drift from targetConfig before backup or up, and consistent Stage 1 checks its own rendered volume", async (t) => {
  // 1. Target matches prior (`kept_database`), while Stage 1 (`ADMIN_ALLOWED_ORIGINS=""`) renders `database` -> refused before backup/up.
  const fDrift = fixture(t);
  const oldKept = legacyConfig(oldSha);
  oldKept.volumes = { database: { name: "kept_database" } };
  writeFileSync(
    join(fDrift.directory, "current.json"),
    JSON.stringify({
      ...fDrift.state(),
      configurationHash: configurationHash(oldKept),
    }),
  );
  const origComposeDrift = fDrift.operations.compose;
  fDrift.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (args[0] === "config") {
      if (tag === oldSha && !ctx?.settings) {
        return JSON.stringify(oldKept);
      }
      const cfg = segregatedConfig(tag, ctx?.settings);
      if (ctx?.settings?.ADMIN_ALLOWED_ORIGINS) {
        cfg.volumes = { database: { name: "kept_database" } };
      }
      return JSON.stringify(cfg);
    }
    return origComposeDrift(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fDrift.operations,
      fDrift.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) &&
      /Stage 1 rendering differs from target configuration.*diff at volumes/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    fDrift.events.some((e) => e.command === "backup" || e.command === "up"),
    false,
  );

  // 2. Consistent custom volume on both Stage 1 and target succeeds and inspects that volume in both gates.
  const fConsistent = fixture(t);
  const oldCustom = legacyConfig(oldSha);
  oldCustom.volumes = { database: { name: "shared_custom_db" } };
  writeFileSync(
    join(fConsistent.directory, "current.json"),
    JSON.stringify({
      ...fConsistent.state(),
      configurationHash: configurationHash(oldCustom),
    }),
  );
  const origComposeConsistent = fConsistent.operations.compose;
  fConsistent.operations.compose = (args, tag, opts) => {
    const ctx = opts?.release;
    if (args[0] === "config") {
      const cfg =
        tag === oldSha && !ctx?.settings
          ? legacyConfig(oldSha)
          : segregatedConfig(tag, ctx?.settings);
      cfg.volumes = { database: { name: "shared_custom_db" } };
      return JSON.stringify(cfg);
    }
    return origComposeConsistent(args, tag, opts);
  };
  const inspected = [];
  const origDockerConsistent = fConsistent.operations.docker;
  fConsistent.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      inspected.push(args[2]);
    }
    return origDockerConsistent(args);
  };
  const applied = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    fConsistent.operations,
    fConsistent.directory,
  );
  assert.equal(applied.ok, true);
  assert.deepEqual(inspected, ["shared_custom_db", "shared_custom_db"]);
});

test("Major 3 & 6: inspectLiveStack shares PostgreSQL data mount rules and corrupt retention-pending.json does not block rollback", async (t) => {
  // 1. inspectLiveStack rejects init-only mount and accepts /var/lib/postgresql (Postgres 18+).
  const cfg = segregatedConfig(oldSha);
  assert.throws(
    () =>
      inspectLiveStack(
        "hehuoda-deploy",
        () =>
          JSON.stringify([
            {
              Id: "ctr",
              Image: "postgres:17.10-bookworm",
              Config: {
                Image: "postgres:17.10-bookworm",
                Env: ["PGDATA=/var/lib/postgresql/data"],
              },
              State: { Running: true },
              Mounts: [
                {
                  Type: "volume",
                  Name: "hehuoda-deploy_database",
                  Destination: "/docker-entrypoint-initdb.d",
                },
              ],
              NetworkSettings: { Networks: { "hehuoda-deploy_internal": {} } },
            },
          ]),
        (args) => (args.at(-1) === "db" ? "ctr" : ""),
        cfg,
        oldSha,
        {},
      ),
    /does not mount expected database volume/,
  );

  const pg18Cfg = segregatedConfig(oldSha, {}, "postgres:18-bookworm");
  pg18Cfg.services.db.environment = {
    POSTGRES_USER: "hehuoda",
    PGDATA: "/var/lib/postgresql/18/docker",
  };
  pg18Cfg.services.db.volumes = [
    { source: "database", target: "/var/lib/postgresql" },
  ];
  const live18 = inspectLiveStack(
    "hehuoda-deploy",
    (args) => {
      const id = args[1];
      const net =
        id === "db"
          ? { "hehuoda-deploy_internal": {} }
          : id === "web"
            ? { "hehuoda-deploy_proxy": {} }
            : { "hehuoda-deploy_internal": {}, "hehuoda-deploy_proxy": {} };
      return JSON.stringify([
        {
          Id: id,
          Image: "sha256:" + "c".repeat(64),
          Config: {
            Image: "postgres:18-bookworm",
            Env: ["PGDATA=/var/lib/postgresql/18/docker"],
          },
          State: { Running: true },
          Mounts: [
            {
              Type: "volume",
              Name: "hehuoda-deploy_database",
              Destination: "/var/lib/postgresql",
            },
          ],
          NetworkSettings: { Networks: net },
        },
      ]);
    },
    (args) => args.at(-1),
    pg18Cfg,
    oldSha,
    {},
  );
  assert.equal(live18.topology, "segregated");

  // 1b. Shadowing anonymous sub-mount (/var/lib/postgresql/18) and PG 17 parent-only mount are rejected.
  assert.throws(
    () =>
      inspectLiveStack(
        "hehuoda-deploy",
        () =>
          JSON.stringify([
            {
              Id: "ctr",
              Image: "sha256:" + "c".repeat(64),
              Config: {
                Image: "postgres:18-bookworm",
                Env: ["PGDATA=/var/lib/postgresql/18/docker"],
              },
              State: { Running: true },
              Mounts: [
                {
                  Type: "volume",
                  Name: "hehuoda-deploy_database",
                  Destination: "/var/lib/postgresql",
                },
                {
                  Type: "volume",
                  Name: "anon_shadow_vol",
                  Destination: "/var/lib/postgresql/18",
                },
              ],
              NetworkSettings: { Networks: { "hehuoda-deploy_internal": {} } },
            },
          ]),
        (args) => (args.at(-1) === "db" ? "ctr" : ""),
        pg18Cfg,
        oldSha,
        {},
      ),
    /multiple PostgreSQL data mounts/,
  );

  const pg17ParentCfg = segregatedConfig(oldSha, {}, "postgres:17.10-bookworm");
  pg17ParentCfg.services.db.volumes = [
    { source: "database", target: "/var/lib/postgresql" },
  ];
  assert.throws(
    () =>
      inspectLiveStack(
        "hehuoda-deploy",
        () =>
          JSON.stringify([
            {
              Id: "ctr",
              Image: "sha256:" + "c".repeat(64),
              Config: {
                Image: "postgres:17.10-bookworm",
                Env: ["PGDATA=/var/lib/postgresql/data"],
              },
              State: { Running: true },
              Mounts: [
                {
                  Type: "volume",
                  Name: "hehuoda-deploy_database",
                  Destination: "/var/lib/postgresql",
                },
              ],
              NetworkSettings: { Networks: { "hehuoda-deploy_internal": {} } },
            },
          ]),
        (args) => (args.at(-1) === "db" ? "ctr" : ""),
        pg17ParentCfg,
        oldSha,
        {},
      ),
    /requires matching PostgreSQL version and PGDATA/,
  );

  // 2. Corrupt retention-pending.json ("{") must not block maintenance rollback; original file preserved with warning.
  const f = fixture(t);
  const currentHash = f.state().configurationHash;
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: randomUUID(),
      phase: "started",
      priorSha: oldSha,
      priorHash: currentHash,
      targetSha: nextSha,
      targetHash: "0".repeat(64),
    }),
  );
  const pendingPath = join(f.directory, "retention-pending.json");
  writeFileSync(pendingPath, "{");
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  t.after(() => {
    console.warn = origWarn;
  });

  const rolled = await maintain(
    "rollback",
    { skipManagedDirCheck: true },
    f.operations,
    f.directory,
  );
  assert.equal(rolled.ok, true);
  assert.equal(f.state().sha, oldSha);
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);
  assert.equal(readFileSync(pendingPath, "utf8"), "{");
  assert.ok(
    warnings.some(
      (line) =>
        line.includes("status=corrupt-pending") && line.includes(pendingPath),
    ),
  );
});

test("Major 1 & 2 & 5: no-change first up skips rebuild, mixed API-only failure skips db rebuild, uninspectable fallback stays conservative, Stage 1 catches PGDATA/db env drift, and tmp dir write-back failure does not abort apply", async (t) => {
  const makeContainers = (
    topo,
    {
      dbId = "db-1",
      apiId = "api-1",
      webId = "web-1",
      apiRunning = true,
      apiNets,
    } = {},
  ) => ({
    db: {
      id: dbId,
      image: "sha256:db",
      startedAt: "2026-11-30T00:00:00Z",
      running: true,
      networks: [
        topo === "segregated"
          ? "hehuoda-deploy_internal"
          : "hehuoda-deploy_default",
      ],
    },
    api: apiId
      ? {
          id: apiId,
          image: "sha256:api",
          startedAt: "2026-11-30T00:00:00Z",
          running: apiRunning,
          networks:
            apiNets ||
            (topo === "segregated"
              ? ["hehuoda-deploy_internal", "hehuoda-deploy_proxy"]
              : ["hehuoda-deploy_default"]),
        }
      : null,
    web: {
      id: webId,
      image: "sha256:web",
      startedAt: "2026-11-30T00:00:00Z",
      running: true,
      networks: [
        topo === "segregated"
          ? "hehuoda-deploy_proxy"
          : "hehuoda-deploy_default",
      ],
    },
  });

  // 1. First `up` image pull fails and live containers did not change -> NO rollback `up`, reports 未发生实际变更，请重试.
  const fNoChange = fixture(t);
  fNoChange.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: "default",
    hasDb: true,
    dbRunning: true,
    webProxyIp: "",
    dbNetworks: ["hehuoda-deploy_default"],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: makeContainers("default"),
  });
  const origComposeNoChange = fNoChange.operations.compose;
  fNoChange.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && tag === nextSha) {
      fNoChange.events.push({ command: "up", args, tag });
      throw new Error("manifest unknown (image pull failed)");
    }
    return origComposeNoChange(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fNoChange.operations,
      fNoChange.directory,
    ),
    (error) =>
      /未发生实际变更，请重试/.test(error.message) &&
      /image pull failed/.test(error.cause?.message || ""),
  );
  assert.equal(
    fNoChange.events.some((e) => e.command === "up" && e.tag === oldSha),
    false,
  );
  assert.equal(
    existsSync(join(fNoChange.directory, "maintenance.json")),
    false,
  );

  // 2. First `up db` mutates db topology and then times out -> normal rollback runs.
  const fDbMutated = fixture(t);
  let dbRecreated = false;
  fDbMutated.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: dbRecreated ? "segregated" : "default",
    hasDb: true,
    dbRunning: !dbRecreated,
    webProxyIp: "",
    dbNetworks: [
      dbRecreated ? "hehuoda-deploy_internal" : "hehuoda-deploy_default",
    ],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: makeContainers(dbRecreated ? "segregated" : "default", {
      dbId: dbRecreated ? "db-2" : "db-1",
    }),
  });
  const origComposeDbMut = fDbMutated.operations.compose;
  fDbMutated.operations.compose = (args, tag, opts) => {
    const out = origComposeDbMut(args, tag, opts);
    if (args[0] === "up" && tag === nextSha && args.includes("db")) {
      dbRecreated = true;
      throw new Error("wait timeout after db recreate");
    }
    if (args[0] === "up" && tag === oldSha && args.includes("db"))
      dbRecreated = false;
    return out;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fDbMutated.operations,
      fDbMutated.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  assert.ok(
    fDbMutated.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
  );

  // 3. When inspect fails during rollback catch (cannot determine), conservative rollback still runs.
  const fInspectFail = fixture(t);
  let inRollbackCheck = false;
  fInspectFail.operations.inspectLiveStack = (...args) => {
    if (inRollbackCheck) {
      inRollbackCheck = false;
      throw new Error("docker daemon transient inspect error");
    }
    return {
      topology: "default",
      hasDb: true,
      dbRunning: true,
      webProxyIp: "",
      dbNetworks: ["hehuoda-deploy_default"],
      imageIds: {
        api: args[5]?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
        web: args[5]?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
      },
      containers: makeContainers("default"),
    };
  };
  const origComposeInsp = fInspectFail.operations.compose;
  fInspectFail.operations.compose = (args, tag, opts) => {
    const out = origComposeInsp(args, tag, opts);
    if (args[0] === "up" && tag === nextSha) {
      inRollbackCheck = true;
      throw new Error("up failed ambiguously");
    }
    return out;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fInspectFail.operations,
      fInspectFail.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  assert.ok(
    fInspectFail.events.some(
      (e) => e.command === "up" && e.tag === oldSha && e.args.includes("db"),
    ),
  );

  // 4. Same-SHA API-only update fails leaving topology "mixed" while db is healthy on internal -> db is NOT recreated.
  const fMixedApi = fixture(t, { liveOverride: "segregated" });
  const segClosed = segregatedConfig(oldSha, { ADMIN_ALLOWED_ORIGINS: "" });
  writeFileSync(
    join(fMixedApi.directory, "current.json"),
    JSON.stringify({
      ...fMixedApi.state(),
      settings: {
        ADMIN_ALLOWED_ORIGINS: "",
        H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
        API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
        PROXY_SUBNET: "172.29.227.0/24",
        PROXY_WEB_IP: "172.29.227.10",
      },
      configurationHash: configurationHash(segClosed),
    }),
  );
  let apiBroken = false;
  fMixedApi.operations.inspectLiveStack = (_p, _d, _c, _cfg, _t, ctx) => ({
    topology: apiBroken ? "mixed" : "segregated",
    hasDb: true,
    dbRunning: true,
    webProxyIp: "172.29.227.10",
    dbNetworks: ["hehuoda-deploy_internal"],
    imageIds: {
      api: ctx?.imageIds?.api ?? `sha256:${"a".repeat(64)}`,
      web: ctx?.imageIds?.web ?? `sha256:${"b".repeat(64)}`,
    },
    containers: makeContainers("segregated", {
      apiId: apiBroken ? "api-2" : "api-1",
      apiRunning: !apiBroken,
      apiNets: apiBroken ? ["hehuoda-deploy_proxy"] : undefined,
    }),
  });
  const origComposeMixed = fMixedApi.operations.compose;
  fMixedApi.operations.compose = (args, tag, opts) => {
    if (args[0] === "up" && opts?.release?.settings?.ADMIN_ALLOWED_ORIGINS) {
      fMixedApi.events.push({ command: "up", args, tag });
      apiBroken = true;
      throw new Error("api wait timeout during origin enablement");
    }
    if (args[0] === "up" && tag === oldSha) {
      apiBroken = false;
    }
    return origComposeMixed(args, tag, opts);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: oldSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fMixedApi.operations,
      fMixedApi.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  const mixedRollbackUps = fMixedApi.events.filter(
    (e) => e.command === "up" && e.tag === oldSha,
  );
  assert.equal(mixedRollbackUps.length, 2);
  const restoreApi = mixedRollbackUps.at(-1);
  assert.ok(restoreApi.args.includes("--no-deps"));
  assert.deepEqual(restoreApi.args.slice(restoreApi.args.indexOf("180") + 1), [
    "api",
  ]);
  assert.deepEqual(
    fMixedApi.events[fMixedApi.events.indexOf(restoreApi) + 1].args,
    ["exec", "-T", "web", "nginx", "-s", "reload"],
  );

  // 5. Stage 1 db.environment drift (PGDATA or non-Origin db env) is rejected before backup/up.
  const fDbEnvDrift = fixture(t);
  const oldWithPgdata = legacyConfig(oldSha);
  oldWithPgdata.services.db.environment.PGDATA =
    "/var/lib/postgresql/data/first";
  writeFileSync(
    join(fDbEnvDrift.directory, "current.json"),
    JSON.stringify({
      ...fDbEnvDrift.state(),
      configurationHash: configurationHash(oldWithPgdata),
    }),
  );
  const origComposeEnvDrift = fDbEnvDrift.operations.compose;
  fDbEnvDrift.operations.compose = (args, tag, opts) => {
    const out = origComposeEnvDrift(args, tag, opts);
    if (args[0] === "config") {
      const cfg = JSON.parse(out);
      if (tag === oldSha) {
        cfg.services.db.environment.PGDATA = "/var/lib/postgresql/data/first";
      } else if (tag === nextSha) {
        cfg.services.db.environment.PGDATA = opts?.release?.settings
          ?.ADMIN_ALLOWED_ORIGINS
          ? "/var/lib/postgresql/data/first"
          : "/var/lib/postgresql/data/second";
      }
      return JSON.stringify(cfg);
    }
    return out;
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fDbEnvDrift.operations,
      fDbEnvDrift.directory,
    ),
    (error) =>
      /Maintenance failed; release state was not advanced/.test(
        error.message,
      ) && /services\.db\.environment\.PGDATA/.test(error.cause?.message || ""),
  );
  assert.equal(
    fDbEnvDrift.events.some(
      (e) => e.command === "backup" || e.command === "up",
    ),
    false,
  );

  // 6. Major 5: retention-pending.json.tmp as directory during maintain apply does not abort apply.
  const fTmpDir = fixture(t);
  const prevDeployRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = fTmpDir.directory;
  t.after(() => {
    if (prevDeployRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevDeployRoot;
  });
  const pendingPath = join(fTmpDir.directory, "retention-pending.json");
  writeFileSync(pendingPath, "[null]");
  mkdirSync(`${pendingPath}.tmp`, { recursive: true });
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  t.after(() => {
    console.warn = origWarn;
  });
  const appliedWithPendingFail = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    fTmpDir.operations,
    fTmpDir.directory,
  );
  assert.equal(appliedWithPendingFail.ok, true);
  assert.equal(readFileSync(pendingPath, "utf8"), "[null]");
  assert.ok(warnings.some((w) => w.includes("status=io-error")));

  // 7. Review 10 D: missing DEPLOY_ROOT does not trigger post-commit cleanup failure on maintain apply,
  //    while corrupt maintenance.json still fails closed.
  const fMissingRoot = fixture(t);
  process.env.DEPLOY_ROOT = join(fMissingRoot.directory, "nonexistent-root");
  warnings.length = 0;
  const appliedMissingRoot = await maintain(
    "apply",
    {
      sha: nextSha,
      adminOrigins: "https://hehuoda.xyz",
      skipManagedDirCheck: true,
    },
    fMissingRoot.operations,
    fMissingRoot.directory,
  );
  assert.equal(appliedMissingRoot.ok, true);
  assert.equal(fMissingRoot.state().sha, nextSha);
  assert.ok(warnings.some((w) => w.includes("reason=missing-deploy-root")));

  const fCorruptJournal = fixture(t);
  writeFileSync(join(fCorruptJournal.directory, "maintenance.json"), "{");
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      fCorruptJournal.operations,
      fCorruptJournal.directory,
    ),
    /Maintenance failed; release state was not advanced/,
  );
  assert.equal(
    fCorruptJournal.events.some((e) => e.command === "up"),
    false,
  );
});

test("Review 11 B1: maintain verifies activated db container mounts immediately after Stage 1 up db", async (t) => {
  const f = fixture(t);
  let dbStarted = false;
  const origCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    const out = origCompose(args, tag, opts);
    if (args[0] === "up" && args.includes("db")) dbStarted = true;
    return out;
  };
  const origDocker = f.operations.docker;
  f.operations.docker = (args) => {
    if (dbStarted && args[0] === "inspect" && args.at(-1) === "live-db") {
      return JSON.stringify([
        {
          Name: "/live-db",
          Config: {
            Image: "postgres:17.10-bookworm",
            Env: ["PGDATA=/var/lib/postgresql/data"],
          },
          Mounts: [
            {
              Type: "volume",
              Name: "rogue_inherited_volume",
              Destination: "/var/lib/postgresql/data",
            },
          ],
        },
      ]);
    }
    return origDocker(args);
  };
  await assert.rejects(
    maintain(
      "apply",
      {
        sha: nextSha,
        adminOrigins: "https://hehuoda.xyz",
        skipManagedDirCheck: true,
      },
      f.operations,
      f.directory,
    ),
    (error) =>
      /Activated db container does not mount expected database volume/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    f.events.some(
      (e) => e.command === "up" && e.tag === nextSha && e.args.includes("api"),
    ),
    false,
  );
  assert.equal(f.state().sha, oldSha);
});
