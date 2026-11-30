import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { release, configurationHash } from "../release.mjs";
import { deliver, parseDeliveryArgs } from "../delivery.mjs";
import { isMissingDatabaseVolume } from "../runtime.mjs";

const old = "1".repeat(40);
const next = "2".repeat(40);

test("configuration fingerprint ignores object key order without ignoring changed values", () => {
  assert.equal(
    configurationHash({ b: 2, a: 1 }),
    "43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777",
  );
  assert.equal(
    configurationHash({ a: 1, b: 2 }),
    "43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777",
  );
  assert.notEqual(
    configurationHash({ a: 1, b: 3 }),
    configurationHash({ a: 1, b: 2 }),
  );
});

function fixture(
  t,
  {
    first = false,
    failMigration = false,
    failCheck = false,
    failRollback = false,
    backupFails = false,
    changeDatabase = false,
    missingApi = false,
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "hehuoda-release-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const configuration = (tag) => ({
    name: "test-deployment",
    services: {
      api: { image: `test/api:${old}` },
      db: {
        image: changeDatabase && tag === next ? "postgres:18" : "postgres:17",
        volumes: [{ source: "database", target: "/var/lib/postgresql/data" }],
      },
    },
    volumes: { database: {} },
  });
  if (!first)
    writeFileSync(
      join(directory, "current.json"),
      JSON.stringify({
        sha: old,
        releaseDirectory: join(directory, "releases", old),
        configurationHash: configurationHash(configuration(old)),
      }),
    );
  const events = [];
  let dbCreated = !first;
  const operations = {
    releaseContext(tag, record) {
      if (record && !record.releaseDirectory)
        throw new Error("Missing previous release directory");
      return record || { releaseDirectory: join(directory, "releases", tag) };
    },
    compose(args, tag, options) {
      events.push({ command: args[0], args, tag, context: options?.release });
      if (args[0] === "ps") {
        if (first) {
          return dbCreated && args.at(-1) === "db" ? "new-db" : "";
        }
        if (args.at(-1) === "api") return missingApi ? "" : "old-api";
        if (args.at(-1) === "db") return "old-db";
        return "old-container";
      }
      if (args[0] === "config") return JSON.stringify(configuration(tag));
      if (args[0] === "exec") return first ? "0" : "1";
      if (args[0] === "run" && failMigration)
        throw new Error("Migration failed");
      if (args[0] === "up" && args.includes("db")) dbCreated = true;
      if (args[0] === "up" && tag === old && failRollback)
        throw new Error("Old application failed");
      return "";
    },
    docker(args, options) {
      events.push({ command: "docker", args });
      if (args[0] === "volume" && args[1] === "inspect") {
        if (!dbCreated) {
          assert.equal(options?.allowMissingVolume, true);
          return null;
        }
        return JSON.stringify({
          Name: args[2],
          Driver: "local",
          Options: null,
          Labels: { "com.docker.compose.project": "test-deployment" },
        });
      }
      if (
        args[0] === "inspect" &&
        (args.at(-1) === "old-db" || args.at(-1) === "new-db")
      ) {
        return JSON.stringify([
          {
            Name: `/${args.at(-1)}`,
            Config: { Env: ["PGDATA=/var/lib/postgresql/data"] },
            Mounts: [
              {
                Type: "volume",
                Name: "test-deployment_database",
                Destination: "/var/lib/postgresql/data",
              },
            ],
          },
        ]);
      }
      return `test/api:${old}`;
    },
    validateDeploymentConfig() {},
    backup(tag) {
      events.push({ command: "backup", tag });
      if (backupFails) throw new Error("Restore verification failed");
      return "isolated.dump";
    },
    verifyApplication(tag) {
      events.push({ command: "check", tag });
      if (failCheck && tag === next) throw new Error("New application failed");
    },
    async verifyPublicApplication() {},
  };
  return {
    directory,
    events,
    operations,
    state: () =>
      JSON.parse(readFileSync(join(directory, "current.json"), "utf8")),
  };
}

test("successful update backs up before migration and advances state only after readiness", async (t) => {
  const f = fixture(t);
  await release(next, f.operations, f.directory);
  assert.equal(f.state().sha, next);
  assert.equal(f.state().previous, old);
  assert.ok(
    f.events.findIndex((e) => e.command === "backup") <
      f.events.findIndex((e) => e.command === "run"),
  );
  assert.equal(f.events.at(-1).command, "check");
  assert.equal(existsSync(join(f.directory, "release.lock")), false);
});

test("empty first installation skips backup and records its first SHA", async (t) => {
  const f = fixture(t, { first: true });
  await release(next, f.operations, f.directory);
  assert.equal(f.state().previous, null);
  assert.equal(
    f.events.some((e) => e.command === "backup"),
    false,
  );
});

const dockerBin = process.env.DOCKER_BIN || "docker";

test(
  "Review 12: real PG17.10 Compose first installation and subsequent release",
  { skip: spawnSync(dockerBin, ["compose", "version"]).status !== 0 },
  async (t) => {
    for (const first of [true, false]) {
      await t.test(
        first ? "clean first installation" : "subsequent release",
        async (subtest) => {
          const f = fixture(subtest, { first });
          const envFile = join(f.directory, ".env");
          writeFileSync(
            envFile,
            [
              "POSTGRES_USER=test",
              "POSTGRES_PASSWORD=test-only",
              "POSTGRES_DB=test",
              "DATABASE_URL=postgresql://test:test-only@db:5432/test",
              "IMAGE_PREFIX=hehuoda-local",
              "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
            ].join("\n"),
          );
          const render = (tag) => {
            const result = spawnSync(
              dockerBin,
              [
                "compose",
                "--project-name",
                "test-deployment",
                "--env-file",
                envFile,
                "-f",
                "compose.deploy.yaml",
                "config",
                "--format",
                "json",
              ],
              { encoding: "utf8", env: { ...process.env, IMAGE_TAG: tag } },
            );
            assert.equal(result.status, 0, result.stderr);
            const config = JSON.parse(result.stdout);
            assert.equal(config.services.db.image, "postgres:17.10-bookworm");
            assert.equal(
              config.services.db.volumes[0].target,
              "/var/lib/postgresql/data",
            );
            assert.equal(config.volumes.database.driver_opts, undefined);
            assert.equal(config.services.db.environment.PGDATA, undefined);
            return config;
          };
          const previousConfig = first ? null : render(old);
          const nextConfig = render(next);
          const compose = f.operations.compose;
          f.operations.compose = (args, tag, options) =>
            args[0] === "config"
              ? JSON.stringify(tag === old ? previousConfig : nextConfig)
              : compose(args, tag, options);
          if (!first) {
            const record = f.state();
            record.configurationHash = configurationHash(previousConfig);
            writeFileSync(
              join(f.directory, "current.json"),
              JSON.stringify(record),
            );
          }
          const docker = f.operations.docker;
          f.operations.docker = (args, options) =>
            args.at(-1) === "old-api"
              ? previousConfig.services.api.image
              : docker(args, options);
          await release(next, f.operations, f.directory);
          assert.equal(f.state().sha, next);
          const backup = f.events.findIndex(
            (event) => event.command === "backup",
          );
          if (first) assert.equal(backup, -1);
          else {
            assert.ok(backup >= 0);
            assert.ok(
              backup < f.events.findIndex((event) => event.command === "run"),
            );
          }
        },
      );
    }
  },
);

test("Review 12 B: first-attempt survives partial startup, blocks identity drift and allows a verified retry", async (t) => {
  const f = fixture(t, { first: true });
  const attemptPath = join(f.directory, "first-attempt.json");
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-attempt-delivery-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const previousRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = root;
  t.after(() => {
    if (previousRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = previousRoot;
  });
  const releaseDirectory = join(root, "releases", old);
  mkdirSync(releaseDirectory, { recursive: true });
  const runCompose = f.operations.compose;
  let fail = true;
  let change;
  f.operations.compose = (args, tag, options) => {
    const result = runCompose(args, tag, options);
    if (args[0] === "up" && args.includes("db") && fail) {
      const record = JSON.parse(readFileSync(attemptPath, "utf8"));
      assert.equal(record.project, "test-deployment");
      assert.equal(record.databaseVolume, "test-deployment_database");
      assert.equal(record.sha, next);
      assert.match(record.candidateFingerprint, /^[a-f0-9]{64}$/);
      assert.ok(Number.isFinite(Date.parse(record.startedAt)));
      throw new Error("interrupted after db was created");
    }
    if (args[0] === "config" && change) {
      const config = JSON.parse(result);
      change(config);
      return JSON.stringify(config);
    }
    return result;
  };
  await assert.rejects(
    release(next, f.operations, f.directory),
    /interrupted after db was created/,
  );
  assert.equal(existsSync(join(f.directory, "current.json")), false);
  const originalAttempt = readFileSync(attemptPath, "utf8");
  fail = false;
  for (const [edit, expected] of [
    [
      (config) => {
        config.name = "another-project";
      },
      /recorded project=test-deployment.*candidate project=another-project/,
    ],
    [
      (config) => {
        config.volumes.database.name = "another-volume";
      },
      /recorded project=test-deployment, volume=test-deployment_database.*volume=another-volume/,
    ],
    [
      (config) => {
        config.services.db.environment = {
          PGDATA: "/var/lib/postgresql/data/second",
        };
      },
      /database configuration changed/,
    ],
  ]) {
    f.events.length = 0;
    change = edit;
    await assert.rejects(release(old, f.operations, f.directory), expected);
    assert.equal(
      f.events.some((event) => ["ps", "up", "pull"].includes(event.command)),
      false,
    );
    assert.equal(readFileSync(attemptPath, "utf8"), originalAttempt);
  }
  change = (config) => {
    config.name = "another-project";
  };
  await assert.rejects(
    deliver("prepare", old, releaseDirectory, {}, f.directory, {
      ...f.operations,
      releaseContext: () => ({ releaseDirectory, delivery: "registry" }),
    }),
    /recorded project=test-deployment.*candidate project=another-project/,
  );
  change = undefined;
  const docker = f.operations.docker;
  f.operations.docker = (args, options) =>
    args[0] === "volume" && args[1] === "inspect"
      ? JSON.stringify({
          Name: args[2],
          Driver: "local",
          Options: null,
          Labels: {},
        })
      : docker(args, options);
  await assert.rejects(release(old, f.operations, f.directory), /is not owned/);
  f.operations.docker = docker;
  await release(old, f.operations, f.directory, {
    candidate: { ...f.operations.releaseContext(old), sha: next },
  });
  assert.ok(f.events.some((event) => event.command === "backup"));
  assert.equal(f.state().sha, old);
  assert.equal(existsSync(attemptPath), false);
});

test("Review 12 B: corrupt records and invalid candidate fields block first startup", async (t) => {
  const f = fixture(t, { first: true });
  const attemptPath = join(f.directory, "first-attempt.json");
  for (const corrupt of ["{", "{}", "null"]) {
    writeFileSync(attemptPath, corrupt);
    await assert.rejects(
      release(next, f.operations, f.directory),
      /Cannot trust first-attempt\.json/,
    );
    assert.equal(readFileSync(attemptPath, "utf8"), corrupt);
  }
  rmSync(attemptPath);
  const compose = f.operations.compose;
  f.operations.compose = (args, tag, options) => {
    const output = compose(args, tag, options);
    if (args[0] !== "config") return output;
    const config = JSON.parse(output);
    delete config.name;
    return JSON.stringify(config);
  };
  await assert.rejects(
    release(next, f.operations, f.directory),
    /missing Compose project name/,
  );
  assert.equal(existsSync(attemptPath), false);
  assert.equal(
    f.events.some((event) => ["pull", "up"].includes(event.command)),
    false,
  );
});

test("Review 12 B: failed first up clears attempt only after confirming no services and no volume", async (t) => {
  for (const inspectFails of [false, true]) {
    const f = fixture(t, { first: true });
    const attemptPath = join(f.directory, "first-attempt.json");
    const compose = f.operations.compose;
    const docker = f.operations.docker;
    let failed = false;
    f.operations.compose = (args, tag, options) => {
      if (args[0] === "up") {
        assert.equal(existsSync(attemptPath), true);
        failed = true;
        throw new Error("up failed before creating anything");
      }
      return compose(args, tag, options);
    };
    f.operations.docker = (args, options) => {
      if (inspectFails && failed && args[0] === "volume")
        throw new Error("daemon unreachable");
      return docker(args, options);
    };
    await assert.rejects(
      release(next, f.operations, f.directory),
      inspectFails
        ? /up failed.*Could not confirm a clean rollback/
        : /up failed/,
    );
    assert.equal(existsSync(attemptPath), inspectFails);
    assert.equal(existsSync(join(f.directory, "current.json")), false);
  }
});

test("Review 12 C: only the exact Docker response for the requested volume confirms absence", () => {
  const volume = "test-deployment_database";
  const missing = {
    status: 1,
    stdout: "\n",
    stderr: `Error response from daemon: get ${volume}: no such volume\n`,
  };
  assert.equal(isMissingDatabaseVolume(missing, volume), true);
  for (const variant of [
    { stderr: "no such volume" },
    { stderr: missing.stderr + "daemon unavailable\n" },
    { stderr: "warning\n" + missing.stderr },
    { stderr: missing.stderr.replace(volume, "other-volume") },
    { status: 2 },
    { status: null, signal: "SIGTERM" },
    { error: new Error("ETIMEDOUT") },
    { stdout: "{}" },
  ]) {
    assert.equal(
      isMissingDatabaseVolume({ ...missing, ...variant }, volume),
      false,
    );
  }
});

test("Review 12 C: release checks orphan volume ownership and storage before up and backs up an owned volume", async (t) => {
  for (const fields of [
    { Labels: { "com.docker.compose.project": "foreign" } },
    { Labels: undefined },
    { Driver: undefined },
    { Options: undefined },
    { Name: undefined },
    { Options: { type: "tmpfs" } },
    new Error("Error response from daemon: connection failed; no such volume"),
    {},
  ]) {
    const f = fixture(t, { first: true });
    const runDocker = f.operations.docker;
    f.operations.docker = (args, options) => {
      if (args[0] !== "volume" || args[1] !== "inspect")
        return runDocker(args, options);
      if (fields instanceof Error) throw fields;
      return JSON.stringify({
        Name: args[2],
        Driver: "local",
        Options: null,
        Labels: { "com.docker.compose.project": "test-deployment" },
        ...fields,
      });
    };
    if (Object.keys(fields).length || fields instanceof Error) {
      await assert.rejects(release(next, f.operations, f.directory), (error) =>
        /database volume.*docs\/deployment\.md/i.test(
          error.cause?.message || "",
        ),
      );
      assert.equal(
        f.events.some((event) =>
          ["up", "backup", "run"].includes(event.command),
        ),
        false,
      );
      assert.equal(existsSync(join(f.directory, "current.json")), false);
    } else {
      await release(next, f.operations, f.directory);
      const backupIndex = f.events.findIndex(
        (event) => event.command === "backup",
      );
      assert.ok(backupIndex >= 0);
      assert.ok(
        backupIndex < f.events.findIndex((event) => event.command === "run"),
      );
      assert.equal(f.state().sha, next);
    }
  }
});

test("backup restore failure prevents migration and application replacement", async (t) => {
  const f = fixture(t, { backupFails: true });
  await assert.rejects(release(next, f.operations, f.directory));
  assert.equal(f.state().sha, old);
  assert.equal(
    f.events.some((e) => e.command === "run"),
    false,
  );
  assert.equal(
    f.events.some((e) => e.command === "up" && e.args.includes("api")),
    false,
  );
});

test("migration failure leaves old applications and release state intact", async (t) => {
  const f = fixture(t, { failMigration: true });
  await assert.rejects(release(next, f.operations, f.directory));
  assert.equal(f.state().sha, old);
  assert.equal(
    f.events.some((e) => e.command === "up" && e.args.includes("api")),
    false,
  );
});

test("failed readiness restores old application without executing any database downgrade", async (t) => {
  const f = fixture(t, { failCheck: true });
  const previousDirectory = join(f.directory, "releases", old);
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...f.state(), releaseDirectory: previousDirectory }),
  );
  await assert.rejects(release(next, f.operations, f.directory));
  assert.equal(f.state().sha, old);
  assert.ok(f.events.some((e) => e.command === "up" && e.tag === old));
  assert.equal(f.events.at(-1).tag, old);
  assert.equal(f.events.filter((e) => e.command === "run").length, 1);
  assert.equal(
    f.events.find((e) => e.command === "up" && e.tag === old).context
      .releaseDirectory,
    previousDirectory,
  );
  assert.equal(
    f.events.find(
      (e) => e.command === "up" && e.tag === next && e.args.includes("api"),
    ).context.releaseDirectory,
    join(f.directory, "releases", next),
  );
});

test("legacy release state without its configuration refuses replacement before pulling or migrating", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ sha: old }),
  );
  await assert.rejects(
    release(next, f.operations, f.directory),
    /release state was not advanced/,
  );
  assert.equal(
    f.events.some((event) => ["pull", "run", "up"].includes(event.command)),
    false,
  );
});

test("database image or storage changes require a separate maintenance plan before replacement", async (t) => {
  const f = fixture(t, { changeDatabase: true });
  await assert.rejects(release(next, f.operations, f.directory));
  assert.equal(
    f.events.some((event) => ["pull", "run", "up"].includes(event.command)),
    false,
  );
  assert.equal(f.state().sha, old);
});

test("a missing application container does not bypass recorded database protection", async (t) => {
  const f = fixture(t, { changeDatabase: true, missingApi: true });
  await assert.rejects(release(next, f.operations, f.directory));
  assert.equal(
    f.events.some((event) => ["pull", "run", "up"].includes(event.command)),
    false,
  );
});

test("host configuration drift refuses update before changing the running release", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      sha: old,
      releaseDirectory: join(f.directory, "releases", old),
      configurationHash: "0".repeat(64),
    }),
  );
  await assert.rejects(release(next, f.operations, f.directory));
  assert.equal(
    f.events.some((event) => ["pull", "run", "up"].includes(event.command)),
    false,
  );
});

test("same SHA cannot silently ignore a requested TLS or check URL change", async (t) => {
  const f = fixture(t);
  const context = f.operations.releaseContext;
  f.operations.releaseContext = (tag, record) => ({
    ...context(tag, record),
    tls: !record,
    publicUrl: record ? "" : "https://test.invalid",
  });
  await assert.rejects(release(old, f.operations, f.directory));
  assert.equal(
    f.events.some((event) => ["pull", "run", "up"].includes(event.command)),
    false,
  );
});

test("rollback failure and first-deployment failure have distinct actionable errors", async (t) => {
  const rollback = fixture(t, { failCheck: true, failRollback: true });
  await assert.rejects(
    release(next, rollback.operations, rollback.directory),
    /ROLLBACK FAILED/,
  );
  assert.equal(rollback.state().sha, old);
  const first = fixture(t, { first: true, failCheck: true });
  await assert.rejects(
    release(next, first.operations, first.directory),
    /FIRST DEPLOYMENT FAILED/,
  );
  assert.equal(existsSync(join(first.directory, "current.json")), false);
});

test("same SHA is checked without duplicate migrations; concurrent release locks are preserved", async (t) => {
  const f = fixture(t);
  await release(old, f.operations, f.directory);
  assert.equal(
    f.events.some((e) => e.command === "run" || e.command === "pull"),
    false,
  );
  mkdirSync(join(f.directory, "release.lock"));
  await assert.rejects(
    release(next, f.operations, f.directory),
    /Another release owns/,
  );
  assert.equal(existsSync(join(f.directory, "release.lock")), true);
});

test("archive deployments never pull or build API/Web and preserve three successful versions", async (t) => {
  const f = fixture(t);
  const context = f.operations.releaseContext;
  f.operations.releaseContext = (tag, record) => ({
    ...context(tag, record),
    delivery: record?.delivery || "archive",
  });
  f.operations.ensureReleaseImages = () => ({
    api: `sha256:${"a".repeat(64)}`,
    web: `sha256:${"b".repeat(64)}`,
  });
  for (const tag of [next, "3".repeat(40), "4".repeat(40)])
    await release(tag, f.operations, f.directory);
  assert.deepEqual(
    f.state().history.map((r) => r.sha),
    ["4".repeat(40), "3".repeat(40), next],
  );
  assert.equal(
    f.events.some((e) => e.command === "pull"),
    false,
  );
  for (const event of f.events.filter((e) =>
    ["run", "up"].includes(e.command),
  )) {
    assert.ok(event.args.includes("--pull") && event.args.includes("never"));
    if (event.command === "up") assert.ok(event.args.includes("--no-build"));
  }
});

test("explicit application rollback skips migrations and promotes a retained success", async (t) => {
  const f = fixture(t);
  await release(next, f.operations, f.directory);
  f.events.length = 0;
  const target = f.state().history.find((r) => r.sha === old);
  await release(old, f.operations, f.directory, {
    candidate: target,
    rollback: true,
  });
  assert.equal(f.state().sha, old);
  assert.deepEqual(
    f.state().history.map((r) => r.sha),
    [old, next],
  );
  assert.equal(
    f.events.some((e) => e.command === "run"),
    false,
  );
  assert.equal(
    f.events.some((e) => e.command === "backup"),
    true,
  );
});

test("subsequent releases inherit active non-secret snapshot settings", async (t) => {
  const f = fixture(t);
  const current = f.state();
  const settings = {
    ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
    H5_ALLOWED_ORIGINS: "",
    API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
    PROXY_SUBNET: "172.29.227.0/24",
    PROXY_WEB_IP: "172.29.227.10",
  };
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...current, settings }),
  );
  await release(next, f.operations, f.directory);
  assert.deepEqual(f.state().settings, settings);
  assert.equal(f.state().legacyConfiguration, undefined);
});

test("rollback rejects missing or drifted target configuration fingerprints before running backup or up", async (t) => {
  const f = fixture(t);
  await release(next, f.operations, f.directory);
  f.events.length = 0;
  const target = f.state().history.find((r) => r.sha === old);
  await assert.rejects(
    release(old, f.operations, f.directory, {
      candidate: { ...target, configurationHash: "0".repeat(64) },
      rollback: true,
    }),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Rollback target configuration changed/.test(error.cause?.message || ""),
  );
  await assert.rejects(
    release(old, f.operations, f.directory, {
      candidate: { ...target, configurationHash: undefined },
      rollback: true,
    }),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Rollback target configuration changed/.test(error.cause?.message || ""),
  );
  assert.equal(
    f.events.some((e) => e.command !== "config"),
    false,
  );
});

test("release rejects activation if current.json changed after delivery preflight lock", async (t) => {
  const f = fixture(t);
  const stale = JSON.stringify(f.state());
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      ...f.state(),
      settings: { ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz" },
    }),
  );
  await assert.rejects(
    release(next, f.operations, f.directory, { expectedPriorJson: stale }),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Release state changed before activation/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    f.events.some((e) => ["pull", "run", "up"].includes(e.command)),
    false,
  );
});

test("release rollback restores earlier configuration hash on same SHA instead of skipping", async (t) => {
  const f = fixture(t);
  const baseCompose = f.operations.compose;
  f.operations.compose = (args, tag, options) => {
    const out = baseCompose(args, tag, options);
    if (args[0] === "config") {
      const cfg = JSON.parse(out);
      cfg.services.api.environment = {
        ...cfg.services.api.environment,
        ADMIN_ALLOWED_ORIGINS:
          options?.release?.settings?.ADMIN_ALLOWED_ORIGINS ?? "",
      };
      return JSON.stringify(cfg);
    }
    return out;
  };
  const baseState = f.state();
  const baseHash = configurationHash(
    JSON.parse(f.operations.compose(["config"], old, { release: baseState })),
  );
  const priorClosed = { ...baseState, configurationHash: baseHash };
  const openCandidate = {
    ...baseState,
    settings: {
      ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
      H5_ALLOWED_ORIGINS: "https://h5.hehuoda.xyz",
      API_TRUSTED_PROXY_CIDRS: "172.29.227.10/32",
      PROXY_SUBNET: "172.29.227.0/24",
      PROXY_WEB_IP: "172.29.227.10",
    },
  };
  openCandidate.configurationHash = configurationHash(
    JSON.parse(
      f.operations.compose(["config"], old, { release: openCandidate }),
    ),
  );
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      ...openCandidate,
      history: [priorClosed],
    }),
  );

  await release(old, f.operations, f.directory, {
    candidate: priorClosed,
    rollback: true,
  });
  assert.equal(f.state().configurationHash, priorClosed.configurationHash);
  assert.equal(
    f.events.some((e) => e.command === "up"),
    true,
  );
});

test("release rejects concurrent first deployment when expectedPriorJson is null", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    release(next, f.operations, f.directory, { expectedPriorJson: null }),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Release state changed before activation/.test(
        error.cause?.message || "",
      ),
  );
});

test("release rejects activation while maintenance.json is present", async (t) => {
  const f = fixture(t);
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({ phase: "started" }),
  );
  await assert.rejects(
    release(next, f.operations, f.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /maintenance\.json/.test(error.cause?.message || ""),
  );
});

test("parseDeliveryArgs handles documented --config-hash, positional form, and rejects missing flag values", () => {
  const hash = "a".repeat(64);
  assert.deepEqual(
    parseDeliveryArgs(["rollback", old, "--config-hash", hash]),
    {
      action: "rollback",
      tagArg: old,
      targetDirectory: undefined,
      configurationHash: hash,
    },
  );
  assert.deepEqual(
    parseDeliveryArgs([
      "rollback",
      old,
      "/opt/hehuoda/rel",
      "--config-hash",
      hash,
    ]),
    {
      action: "rollback",
      tagArg: old,
      targetDirectory: "/opt/hehuoda/rel",
      configurationHash: hash,
    },
  );
  assert.deepEqual(parseDeliveryArgs(["rollback", old, hash]), {
    action: "rollback",
    tagArg: old,
    targetDirectory: undefined,
    configurationHash: hash,
  });
  assert.deepEqual(parseDeliveryArgs(["prepare", next, "/opt/hehuoda/rel"]), {
    action: "prepare",
    tagArg: next,
    targetDirectory: "/opt/hehuoda/rel",
    configurationHash: undefined,
  });
  assert.throws(
    () => parseDeliveryArgs(["rollback", old, "--config-hash"]),
    /Invalid --config-hash value/,
  );
  assert.throws(
    () => parseDeliveryArgs(["rollback", old, "--bogus"]),
    /Invalid delivery argument/,
  );
});

test("release reconciles a committed leftover journal but still refuses an uncommitted one", async (t) => {
  const f = fixture(t);
  // A committed leftover carries the same maintenance id as the committed state.
  const committedId = randomUUID();
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...f.state(), maintenanceId: committedId }),
  );
  const committedTarget = f.state();
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: committedId,
      phase: "stage1-verified",
      priorSha: old,
      priorHash: f.state().configurationHash,
      targetSha: committedTarget.sha,
      targetHash: committedTarget.configurationHash,
    }),
  );
  await release(next, f.operations, f.directory);
  assert.equal(f.state().sha, next);
  assert.equal(existsSync(join(f.directory, "maintenance.json")), false);

  // Same target SHA and fingerprint but a different maintenance id is not proof of
  // commit: the log is retained and the release is refused.
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...f.state(), maintenanceId: committedId }),
  );
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: randomUUID(),
      phase: "started",
      priorSha: next,
      priorHash: f.state().configurationHash,
      targetSha: f.state().sha,
      targetHash: f.state().configurationHash,
    }),
  );
  await assert.rejects(
    release("3".repeat(40), f.operations, f.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /maintenance\.json/.test(error.cause?.message || ""),
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
  assert.equal(f.state().sha, next);

  // A legacy current.json without a maintenance id is equally conservative.
  const legacy = f.state();
  delete legacy.maintenanceId;
  writeFileSync(join(f.directory, "current.json"), JSON.stringify(legacy));
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: randomUUID(),
      phase: "rollback-started",
      priorSha: next,
      priorHash: legacy.configurationHash,
      targetSha: legacy.sha,
      targetHash: legacy.configurationHash,
    }),
  );
  await assert.rejects(
    release("3".repeat(40), f.operations, f.directory),
    (error) => /maintenance\.json/.test(error.cause?.message || ""),
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
  assert.equal(f.state().sha, next);

  // Log written before the atomic state commit still blocks regular releases.
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({ ...f.state(), maintenanceId: committedId }),
  );
  writeFileSync(
    join(f.directory, "maintenance.json"),
    JSON.stringify({
      maintenanceId: randomUUID(),
      phase: "started",
      priorSha: next,
      priorHash: f.state().configurationHash,
      targetSha: "3".repeat(40),
      targetHash: "0".repeat(64),
    }),
  );
  await assert.rejects(
    release("3".repeat(40), f.operations, f.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /maintenance\.json/.test(error.cause?.message || ""),
  );
  assert.equal(existsSync(join(f.directory, "maintenance.json")), true);
  assert.equal(f.state().sha, next);
});

test("delivery rollback rejects stray positional words while keeping empty and absolute-path compatibility", async () => {
  assert.throws(
    () => parseDeliveryArgs(["rollback", old, "bogus"]),
    /Invalid delivery argument near bogus/,
  );
  assert.deepEqual(parseDeliveryArgs(["rollback", old, ""]), {
    action: "rollback",
    tagArg: old,
    targetDirectory: "",
    configurationHash: undefined,
  });
  assert.deepEqual(parseDeliveryArgs(["rollback", old, "/opt/hehuoda/rel"]), {
    action: "rollback",
    tagArg: old,
    targetDirectory: "/opt/hehuoda/rel",
    configurationHash: undefined,
  });
  // Defense in depth: a directly-passed relative directory is refused as well.
  await assert.rejects(
    deliver("rollback", old, "bogus"),
    /Invalid delivery argument near bogus/,
  );
});

test("malformed recorded success history fails before the commit and never replaces the application", async (t) => {
  for (const history of [[null], [{ sha: "" }], [{ releaseDirectory: "/x" }]]) {
    const f = fixture(t);
    writeFileSync(
      join(f.directory, "current.json"),
      JSON.stringify({ ...f.state(), history }),
    );
    const before = readFileSync(join(f.directory, "current.json"), "utf8");
    await assert.rejects(
      release(next, f.operations, f.directory),
      (error) =>
        /release state was not advanced/.test(error.message) &&
        /Recorded successful release history/.test(
          error.cause?.message || "",
        ) &&
        /usable SHA/.test(error.cause?.message || ""),
    );
    // Early failure: no container change and current.json untouched.
    assert.equal(
      f.events.some((event) => ["pull", "run", "up"].includes(event.command)),
      false,
      JSON.stringify(history),
    );
    assert.equal(
      readFileSync(join(f.directory, "current.json"), "utf8"),
      before,
    );
    assert.equal(f.state().sha, old);
  }
});

test("a failing retired-release cleanup after the commit keeps the new state and never restarts the old stack", async (t) => {
  const f = fixture(t);
  f.operations.cleanRetired = () => {
    throw Object.assign(new Error("EACCES: injected retention failure"), {
      code: "EACCES",
    });
  };
  await assert.rejects(
    release(next, f.operations, f.directory),
    (error) =>
      /Release state was committed \(current\.json already records 2{40}\)/.test(
        error.message,
      ) &&
      /retired release cleanup failed: EACCES: injected retention failure/.test(
        error.message,
      ) &&
      /injected retention failure/.test(error.cause?.message || ""),
  );
  // current.json already advanced and no old-stack `up` may have been issued.
  assert.equal(f.state().sha, next);
  assert.equal(
    f.events.some((event) => event.command === "up" && event.tag === old),
    false,
  );
  assert.equal(
    f.events.filter((event) => event.command === "up").length,
    2,
    "only the new release (db + api/web) may have been started",
  );
  assert.deepEqual(
    [
      ...new Set(
        f.events
          .filter((event) => event.command === "up")
          .map((event) => event.tag),
      ),
    ],
    [next],
  );
  assert.equal(existsSync(join(f.directory, "release.lock")), false);
});

test("release rejects missing or foreign database volume on existing deployment without running up, while first install allows volume creation", async (t) => {
  // Missing volume with previous release.
  const fMissing = fixture(t);
  const origDockerMissing = fMissing.operations.docker;
  fMissing.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      return null;
    }
    return origDockerMissing(args);
  };
  await assert.rejects(
    release(next, fMissing.operations, fMissing.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Expected database volume test-deployment_database does not exist/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    fMissing.events.some((e) => ["pull", "run", "up"].includes(e.command)),
    false,
  );
  assert.equal(fMissing.state().sha, old);

  // Foreign volume with previous release.
  const fForeign = fixture(t);
  const origDockerForeign = fForeign.operations.docker;
  fForeign.operations.docker = (args) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      return JSON.stringify({
        Name: args[2],
        Driver: "local",
        Options: null,
        Labels: { "com.docker.compose.project": "other-project" },
      });
    }
    return origDockerForeign(args);
  };
  await assert.rejects(
    release(next, fForeign.operations, fForeign.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /is not owned by project test-deployment/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    fForeign.events.some((e) => ["pull", "run", "up"].includes(e.command)),
    false,
  );
  assert.equal(fForeign.state().sha, old);

  // First installation (no previous / priorRecord): volume inspect must not block `up db`.
  const fFirst = fixture(t, { first: true });
  let firstVolumeChecks = 0;
  const origDockerFirst = fFirst.operations.docker;
  fFirst.operations.docker = (args, options) => {
    if (args[0] === "volume" && args[1] === "inspect") {
      firstVolumeChecks += 1;
    }
    return origDockerFirst(args, options);
  };
  await release(next, fFirst.operations, fFirst.directory);
  assert.equal(firstVolumeChecks, 3);
  assert.equal(
    fFirst.events.some((e) => e.command === "up" && e.args.includes("db")),
    true,
  );
  assert.equal(fFirst.state().sha, next);
});

test("release persists failed retired cleanup to retention-pending.json and retries on next held lock", async (t) => {
  const f = fixture(t);
  const root = mkdtempSync(join(tmpdir(), "hehuoda-release-retention-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prevRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevRoot;
  });

  const makeRelease = (tag) => {
    const dir = join(root, "releases", tag);
    mkdirSync(dir, { recursive: true });
    return {
      releaseDirectory: dir,
      delivery: "archive",
      images: { api: `api:${tag}`, web: `web:${tag}` },
      imageIds: {
        api: `sha256:${tag.slice(0, 64).padEnd(64, "a")}`,
        web: `sha256:${tag.slice(0, 64).padEnd(64, "b")}`,
      },
    };
  };
  const sha1 = "1".repeat(40);
  const sha2 = "2".repeat(40);
  const sha3 = "3".repeat(40);
  const sha4 = "4".repeat(40);
  const sha5 = "5".repeat(40);
  const rel1 = makeRelease(sha1);
  const rel2 = makeRelease(sha2);
  const rel3 = makeRelease(sha3);
  const rel4 = makeRelease(sha4);
  const rel5 = makeRelease(sha5);
  const mapBySha = {
    [sha1]: rel1,
    [sha2]: rel2,
    [sha3]: rel3,
    [sha4]: rel4,
    [sha5]: rel5,
  };
  f.operations.releaseContext = (tag, record) => record || mapBySha[tag];

  const cfgHash = configurationHash(
    JSON.parse(f.operations.compose(["config"], sha3, { release: rel3 })),
  );
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      sha: sha3,
      ...rel3,
      configurationHash: cfgHash,
      history: [
        { sha: sha3, ...rel3, configurationHash: cfgHash },
        { sha: sha2, ...rel2, configurationHash: cfgHash },
        { sha: sha1, ...rel1, configurationHash: cfgHash },
      ],
    }),
  );

  let failImageRm = true;
  const removedImages = [];
  const origDocker = f.operations.docker;
  f.operations.docker = (args) => {
    if (args[0] === "image" && args[1] === "ls") return "sha256:present";
    if (args[0] === "image" && args[1] === "inspect") {
      const ref = args.at(-1);
      const tag = ref.split(":")[1];
      return ref.startsWith("api:")
        ? mapBySha[tag].imageIds.api
        : mapBySha[tag].imageIds.web;
    }
    if (args[0] === "image" && args[1] === "rm") {
      if (failImageRm) throw new Error("image busy");
      removedImages.push(args[2]);
      return "";
    }
    return origDocker(args);
  };

  // Release 4 retires release 1; image rm fails -> retention-pending.json is written.
  await release(sha4, f.operations, f.directory);
  const pendingPath = join(f.directory, "retention-pending.json");
  assert.equal(existsSync(pendingPath), true);
  assert.equal(existsSync(rel1.releaseDirectory), true);
  const pending = JSON.parse(readFileSync(pendingPath, "utf8"));
  assert.equal(pending.length, 1);
  assert.equal(pending[0].sha, sha1);
  assert.equal(pending[0].project, "test-deployment");

  // Release 5 acquires the lock, retries pending retention first, succeeds, and clears the file.
  failImageRm = false;
  await release(sha5, f.operations, f.directory);
  assert.equal(existsSync(pendingPath), false);
  assert.equal(existsSync(rel1.releaseDirectory), false);
  assert.equal(existsSync(rel2.releaseDirectory), false);
  assert.ok(removedImages.includes(`api:${sha1}`));
  assert.ok(removedImages.includes(`web:${sha1}`));
});

test("release unlock failure reports lock path, remaining entries, commit status, and preserves primary error cause", async (t) => {
  // Post-commit unlock failure.
  const fCommitted = fixture(t);
  const origBackupCommitted = fCommitted.operations.backup;
  fCommitted.operations.backup = (tag) => {
    writeFileSync(join(fCommitted.directory, "release.lock", "stray.txt"), "x");
    return origBackupCommitted(tag);
  };
  await assert.rejects(
    release(next, fCommitted.operations, fCommitted.directory),
    (error) =>
      /release\.lock/.test(error.message) &&
      /stray\.txt/.test(error.message) &&
      /state was committed/.test(error.message) &&
      error.cause?.code === "ENOTEMPTY",
  );
  assert.equal(fCommitted.state().sha, next);

  // Pre-commit failure combined with unlock failure keeps original cause chain.
  const fFailed = fixture(t, { backupFails: true });
  const origBackupFailed = fFailed.operations.backup;
  fFailed.operations.backup = (tag) => {
    writeFileSync(join(fFailed.directory, "release.lock", "leftover"), "y");
    return origBackupFailed(tag);
  };
  await assert.rejects(
    release(next, fFailed.operations, fFailed.directory),
    (error) =>
      /Deployment failed; release state was not advanced/.test(error.message) &&
      /release\.lock/.test(error.message) &&
      /leftover/.test(error.message) &&
      /state was NOT committed/.test(error.message) &&
      /Restore verification failed/.test(error.cause?.cause?.message || "") &&
      error.unlockError?.code === "ENOTEMPTY",
  );
  assert.equal(fFailed.state().sha, old);
});

test("Major 4: release re-verifies volume and db container mount immediately before up db after pull", async (t) => {
  // 1. Volume disappears during pull -> rejected immediately before up db; current.json stays at old.
  const f = fixture(t);
  let pulled = false;
  const origCompose = f.operations.compose;
  f.operations.compose = (args, tag, options) => {
    if (args[0] === "pull") pulled = true;
    return origCompose(args, tag, options);
  };
  const origDocker = f.operations.docker;
  f.operations.docker = (args) => {
    if (pulled && args[0] === "volume" && args[1] === "inspect") {
      return null;
    }
    return origDocker(args);
  };
  await assert.rejects(
    release(next, f.operations, f.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Expected database volume test-deployment_database does not exist/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(pulled, true);
  assert.equal(
    f.events.some((e) => e.command === "up"),
    false,
  );
  assert.equal(f.state().sha, old);

  // 2. Existing db container mounts a bind/wrong path -> rejected immediately before up db.
  const fBadDbMount = fixture(t);
  const origDockerMount = fBadDbMount.operations.docker;
  fBadDbMount.operations.docker = (args) => {
    if (args[0] === "inspect" && args.at(-1) === "old-db") {
      return JSON.stringify([
        {
          Name: "/old-db",
          Mounts: [
            {
              Type: "volume",
              Name: "test-deployment_database",
              Destination: "/docker-entrypoint-initdb.d",
            },
          ],
        },
      ]);
    }
    return origDockerMount(args);
  };
  await assert.rejects(
    release(next, fBadDbMount.operations, fBadDbMount.directory),
    (error) =>
      /release state was not advanced/.test(error.message) &&
      /Existing db container does not mount expected database volume/.test(
        error.cause?.message || "",
      ),
  );
  assert.equal(
    fBadDbMount.events.some((e) => e.command === "up"),
    false,
  );
  assert.equal(fBadDbMount.state().sha, old);

  // 3. Minor 7: empty [], multi-element [{...},{...}], and missing Mounts [{}] / {} inspect payloads are rejected.
  for (const badPayload of [
    [],
    [
      {
        Name: "/old-db-1",
        Mounts: [
          {
            Type: "volume",
            Name: "test-deployment_database",
            Destination: "/var/lib/postgresql/data",
          },
        ],
      },
      {
        Name: "/old-db-2",
        Mounts: [
          {
            Type: "volume",
            Name: "test-deployment_database",
            Destination: "/var/lib/postgresql/data",
          },
        ],
      },
    ],
    [{}],
    {},
  ]) {
    const fBadInspect = fixture(t);
    const origDockerInspect = fBadInspect.operations.docker;
    fBadInspect.operations.docker = (args) => {
      if (args[0] === "inspect" && args.at(-1) === "old-db") {
        return JSON.stringify(badPayload);
      }
      return origDockerInspect(args);
    };
    await assert.rejects(
      release(next, fBadInspect.operations, fBadInspect.directory),
      (error) =>
        /release state was not advanced/.test(error.message) &&
        /Existing db container inspect returned an invalid or ambiguous payload/.test(
          error.cause?.message || "",
        ),
    );
    assert.equal(
      fBadInspect.events.some((e) => e.command === "up"),
      false,
    );
    assert.equal(fBadInspect.state().sha, old);
  }
});

test("Major 5: release protects pending in-flight candidate from retryPendingRetention deletion", async (t) => {
  const f = fixture(t);
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-release-inflight-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prevRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevRoot;
  });

  const candidateDir = join(root, "releases", next);
  const oldDir = join(root, "releases", old);
  mkdirSync(candidateDir, { recursive: true });
  mkdirSync(oldDir, { recursive: true });
  writeFileSync(join(candidateDir, "marker.txt"), "keep-me");
  const candidateImageId = `sha256:${"c".repeat(64)}`;
  const cfgHash = configurationHash(
    JSON.parse(f.operations.compose(["config"], old, { release: f.state() })),
  );
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      sha: old,
      releaseDirectory: oldDir,
      configurationHash: cfgHash,
    }),
  );
  writeFileSync(
    join(f.directory, "retention-pending.json"),
    JSON.stringify([
      {
        sha: next,
        releaseDirectory: candidateDir,
        deployRoot: root,
        project: "test-deployment",
        delivery: "archive",
        images: { api: `api:${next}`, web: `web:${next}` },
        imageIds: { api: candidateImageId, web: candidateImageId },
      },
    ]),
  );

  const removedImages = [];
  const origDocker = f.operations.docker;
  f.operations.docker = (args) => {
    if (args[0] === "image" && args[1] === "ls") return "sha256:present";
    if (args[0] === "image" && args[1] === "inspect") return candidateImageId;
    if (args[0] === "image" && args[1] === "rm") {
      removedImages.push(args[2]);
      return "";
    }
    return origDocker(args);
  };
  const origCompose = f.operations.compose;
  f.operations.compose = (args, tag, opts) => {
    if (args[0] === "pull") {
      assert.equal(
        existsSync(join(candidateDir, "marker.txt")),
        true,
        "in-flight candidate directory must still exist at pull",
      );
    }
    return origCompose(args, tag, opts);
  };

  await release(next, f.operations, f.directory);
  assert.equal(f.state().sha, next);
  assert.equal(existsSync(join(candidateDir, "marker.txt")), true);
  assert.deepEqual(removedImages, []);
});

test("Minor 1: deliver prepare retries pending while protecting candidate and checks DB volume before image pull/load", async (t) => {
  const f = fixture(t);
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-deliver-prepare-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prevRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevRoot;
  });

  const candDir = join(root, "releases", next);
  const retiredDir = join(root, "releases", "9".repeat(40));
  const oldDir = join(root, "releases", old);
  for (const d of [candDir, retiredDir, oldDir])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(candDir, "images.tar.gz"), "fake");

  const oldCfgHash = configurationHash(
    JSON.parse(f.operations.compose(["config"], old, { release: f.state() })),
  );
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      sha: old,
      releaseDirectory: oldDir,
      images: { api: `test/api:${old}`, web: `test/web:${old}` },
      configurationHash: oldCfgHash,
    }),
  );
  writeFileSync(
    join(f.directory, "retention-pending.json"),
    JSON.stringify([
      {
        sha: next,
        releaseDirectory: candDir,
        deployRoot: root,
        project: "test-deployment",
      },
      {
        sha: "9".repeat(40),
        releaseDirectory: retiredDir,
        deployRoot: root,
        project: "test-deployment",
      },
    ]),
  );

  // 1. Foreign DB volume stops prepare BEFORE verifyArchive / image load / ensureReleaseImages.
  let archiveChecked = false;
  let imagesEnsured = false;
  const origDocker = f.operations.docker;
  await assert.rejects(
    deliver("prepare", next, candDir, {}, f.directory, {
      compose: f.operations.compose,
      docker: (args) => {
        if (args[0] === "volume" && args[1] === "inspect") {
          return JSON.stringify({
            Name: args[2],
            Driver: "local",
            Options: null,
            Labels: { "com.docker.compose.project": "foreign-proj" },
          });
        }
        return origDocker(args);
      },
      releaseContext: (tag, rec) =>
        rec || {
          releaseDirectory: candDir,
          delivery: "archive",
          images: { api: `api:${tag}`, web: `web:${tag}` },
          imageIds: {
            api: `sha256:${"a".repeat(64)}`,
            web: `sha256:${"b".repeat(64)}`,
          },
        },
      validateDeploymentConfig() {},
      ensureReleaseImages() {
        imagesEnsured = true;
        return {
          api: `sha256:${"a".repeat(64)}`,
          web: `sha256:${"b".repeat(64)}`,
        };
      },
      async verifyArchive() {
        archiveChecked = true;
        return { archive: { file: "images.tar.gz", bytes: 4 } };
      },
    }),
    /not owned by project test-deployment/,
  );
  assert.equal(archiveChecked, false);
  assert.equal(imagesEnsured, false);

  // 2. Healthy prepare retries pending: retiredDir removed, candDir protected.
  const prepareCompose = (args, tag, opts) => {
    if (args[0] === "ps") return `ctr-${args.at(-1)}`;
    return f.operations.compose(args, tag, opts);
  };
  await deliver("prepare", next, candDir, {}, f.directory, {
    compose: prepareCompose,
    docker: (args) => {
      if (args[0] === "inspect") {
        const isWeb = args.at(-1) === "ctr-web";
        return JSON.stringify({
          State: { Running: true, Health: { Status: "healthy" } },
          Image: `sha256:${(isWeb ? "b" : "a").repeat(64)}`,
          Config: {
            Image: isWeb ? `test/web:${old}` : `test/api:${old}`,
          },
        });
      }
      return origDocker(args);
    },
    releaseContext: (tag, rec) =>
      rec || {
        releaseDirectory: candDir,
        delivery: "archive",
        images: { api: `api:${tag}`, web: `web:${tag}` },
        imageIds: {
          api: `sha256:${"a".repeat(64)}`,
          web: `sha256:${"b".repeat(64)}`,
        },
      },
    validateDeploymentConfig() {},
    verifyApplication() {},
    async verifyPublicApplication() {},
    ensureReleaseImages: () => ({
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    }),
    async verifyArchive() {
      return { archive: { file: "images.tar.gz", bytes: 4 } };
    },
    hostPreflight() {},
    rejectTagConflicts() {},
    verifyLocalImages() {},
  });
  assert.equal(existsSync(retiredDir), false);
  assert.equal(existsSync(candDir), true);
});

test("Review 10 B: release rejects live db with missing/mismatched PGDATA or tmpfs shadowing PGDATA", async (t) => {
  // 1. Config declares PGDATA, live container Config.Env omits PGDATA -> rejected before up.
  const fMissingLive = fixture(t);
  const origComposeMissing = fMissingLive.operations.compose;
  fMissingLive.operations.compose = (args, tag, opts) => {
    if (args[0] === "config") {
      const cfg = JSON.parse(origComposeMissing(args, tag, opts));
      cfg.services.db.environment = { PGDATA: "/var/lib/postgresql/data/pg" };
      return JSON.stringify(cfg);
    }
    return origComposeMissing(args, tag, opts);
  };
  writeFileSync(
    join(fMissingLive.directory, "current.json"),
    JSON.stringify({
      ...fMissingLive.state(),
      configurationHash: configurationHash(
        JSON.parse(fMissingLive.operations.compose(["config"], old)),
      ),
    }),
  );
  const origDockerMissing = fMissingLive.operations.docker;
  fMissingLive.operations.docker = (args) => {
    if (args[0] === "inspect" && args.at(-1) === "old-db") {
      return JSON.stringify([
        {
          Name: "/old-db",
          Config: { Image: "postgres:17", Env: ["POSTGRES_USER=hehuoda"] },
          Mounts: [
            {
              Type: "volume",
              Name: "test-deployment_database",
              Destination: "/var/lib/postgresql/data",
            },
          ],
        },
      ]);
    }
    return origDockerMissing(args);
  };
  await assert.rejects(
    release(next, fMissingLive.operations, fMissingLive.directory),
    (error) =>
      /Existing db container/.test(error.cause?.message || "") &&
      /live PGDATA \(<unset>\) differs/.test(error.cause?.message || ""),
  );
  assert.equal(
    fMissingLive.events.some((e) => e.command === "up"),
    false,
  );

  // 2. Live container mounts tmpfs over PGDATA descendant -> rejected before up.
  const fShadowTmpfs = fixture(t);
  const origDockerTmpfs = fShadowTmpfs.operations.docker;
  fShadowTmpfs.operations.docker = (args) => {
    if (args[0] === "inspect" && args.at(-1) === "old-db") {
      return JSON.stringify([
        {
          Name: "/old-db",
          Config: {
            Image: "postgres:17",
            Env: ["PGDATA=/var/lib/postgresql/data"],
          },
          HostConfig: {
            Tmpfs: { "/var/lib/postgresql/data/base": "size=8m" },
          },
          Mounts: [
            {
              Type: "volume",
              Name: "test-deployment_database",
              Destination: "/var/lib/postgresql/data",
            },
          ],
        },
      ]);
    }
    return origDockerTmpfs(args);
  };
  await assert.rejects(
    release(next, fShadowTmpfs.operations, fShadowTmpfs.directory),
    (error) =>
      /multiple PostgreSQL data mounts/.test(error.cause?.message || ""),
  );
  assert.equal(
    fShadowTmpfs.events.some((e) => e.command === "up"),
    false,
  );
});

test("Review 11 B1: release rejects inherited db config and verifies activated db mounts before backup or migration", async (t) => {
  // 1. volumes_from and extends on db are rejected before up/backup on both first install and update.
  for (const [label, patch] of [
    ["volumes_from", { volumes_from: ["storage"] }],
    ["extends", { extends: { service: "base_db" } }],
  ]) {
    const fInherit = fixture(t, { first: true });
    const origCompose = fInherit.operations.compose;
    fInherit.operations.compose = (args, tag, opts) => {
      if (args[0] === "config") {
        const cfg = JSON.parse(origCompose(args, tag, opts));
        Object.assign(cfg.services.db, patch);
        return JSON.stringify(cfg);
      }
      return origCompose(args, tag, opts);
    };
    await assert.rejects(
      release(next, fInherit.operations, fInherit.directory),
      (error) =>
        label === "volumes_from"
          ? /db service must not inherit volumes via volumes_from/.test(
              error.cause?.message || "",
            )
          : /db service must not inherit configuration via extends/.test(
              error.cause?.message || "",
            ),
    );
    assert.equal(
      fInherit.events.some((e) => e.command === "up" || e.command === "backup"),
      false,
    );
    assert.equal(existsSync(join(fInherit.directory, "current.json")), false);
  }

  // 2. Post-up db inspect returning wrong volume or deeper tmpfs fails BEFORE backup/migration/commit (first install & upgrade).
  for (const first of [true, false]) {
    for (const [kind, badMount] of [
      [
        "wrong volume",
        {
          Config: { Env: ["PGDATA=/var/lib/postgresql/data"] },
          Mounts: [
            {
              Type: "volume",
              Name: "other_unexpected_vol",
              Destination: "/var/lib/postgresql/data",
            },
          ],
        },
      ],
      [
        "deeper tmpfs shadow",
        {
          Config: { Env: ["PGDATA=/var/lib/postgresql/data"] },
          HostConfig: { Tmpfs: { "/var/lib/postgresql/data/pg_wal": "" } },
          Mounts: [
            {
              Type: "volume",
              Name: "test-deployment_database",
              Destination: "/var/lib/postgresql/data",
            },
          ],
        },
      ],
    ]) {
      const fPostUp = fixture(t, { first });
      let dbActivated = false;
      const origCompose = fPostUp.operations.compose;
      fPostUp.operations.compose = (args, tag, opts) => {
        const out = origCompose(args, tag, opts);
        if (args[0] === "up" && args.includes("db")) dbActivated = true;
        return out;
      };
      const origDocker = fPostUp.operations.docker;
      fPostUp.operations.docker = (args, options) => {
        if (
          dbActivated &&
          args[0] === "inspect" &&
          (args.at(-1) === "old-db" || args.at(-1) === "new-db")
        ) {
          return JSON.stringify([{ Name: `/${args.at(-1)}`, ...badMount }]);
        }
        return origDocker(args, options);
      };
      await assert.rejects(
        release(next, fPostUp.operations, fPostUp.directory),
        (error) =>
          kind === "wrong volume"
            ? /Activated db container does not mount expected database volume/.test(
                error.cause?.message || "",
              )
            : /multiple PostgreSQL data mounts/.test(
                error.cause?.message || "",
              ),
      );
      assert.equal(
        fPostUp.events.some((e) => e.command === "backup"),
        false,
        `first=${first} ${kind}: zero backup`,
      );
      assert.equal(
        fPostUp.events.some((e) => e.command === "run"),
        false,
        `first=${first} ${kind}: zero migration`,
      );
      if (first) {
        assert.equal(
          existsSync(join(fPostUp.directory, "current.json")),
          false,
        );
      } else {
        assert.equal(fPostUp.state().sha, old);
      }
    }
  }
});

test("Review 11 B2: partial first install without current.json is rejected across release and delivery prepare", async (t) => {
  const makePartialOps = ({
    foundServices = { db: "partial-db" },
    mountVolume = "test-deployment_database",
    volumeProject = "test-deployment",
    configVolume = "database",
  } = {}) => {
    const f = fixture(t, { first: true });
    const origCompose = f.operations.compose;
    f.operations.compose = (args, tag, opts) => {
      if (args[0] === "config") {
        const cfg = JSON.parse(origCompose(args, tag, opts));
        if (configVolume !== "database") {
          cfg.services.db.volumes = [
            { source: configVolume, target: "/var/lib/postgresql/data" },
          ];
          cfg.volumes = { [configVolume]: {} };
        }
        return JSON.stringify(cfg);
      }
      if (args[0] === "ps") {
        return foundServices[args.at(-1)] || "";
      }
      return origCompose(args, tag, opts);
    };
    const origDocker = f.operations.docker;
    f.operations.docker = (args) => {
      if (args[0] === "inspect" && args.at(-1) === "partial-db") {
        return JSON.stringify([
          {
            Name: "/partial-db",
            Config: { Env: ["PGDATA=/var/lib/postgresql/data"] },
            Mounts: [
              {
                Type: "volume",
                Name: mountVolume,
                Destination: "/var/lib/postgresql/data",
              },
            ],
          },
        ]);
      }
      if (args[0] === "volume" && args[1] === "inspect") {
        return JSON.stringify({
          Name: args[2],
          Driver: "local",
          Options: null,
          Labels: { "com.docker.compose.project": volumeProject },
        });
      }
      return origDocker(args);
    };
    return f;
  };

  // 1. Only db container exists with a different volume name -> rejected with both actual & configured names.
  const fDiffVol = makePartialOps({
    mountVolume: "stale_custom_db_vol",
    configVolume: "fresh_db",
  });
  await assert.rejects(
    release(next, fDiffVol.operations, fDiffVol.directory),
    (error) =>
      /stale_custom_db_vol/.test(error.cause?.message || "") &&
      /test-deployment_fresh_db/.test(error.cause?.message || ""),
  );
  assert.equal(
    fDiffVol.events.some((e) => ["up", "backup", "run"].includes(e.command)),
    false,
  );

  // 2. Only db container exists with matching volume name but foreign project label -> rejected.
  const fForeignVol = makePartialOps({ volumeProject: "other-project" });
  await assert.rejects(
    release(next, fForeignVol.operations, fForeignVol.directory),
    (error) =>
      /not owned by project test-deployment/.test(error.cause?.message || ""),
  );
  assert.equal(
    fForeignVol.events.some((e) => ["up", "backup", "run"].includes(e.command)),
    false,
  );

  // 3. Only db container exists with matching volume & project label -> rejected requiring explicit takeover.
  const fSameVol = makePartialOps();
  await assert.rejects(
    release(next, fSameVol.operations, fSameVol.directory),
    (error) =>
      /检测到先前部署痕迹但无发布状态/.test(error.cause?.message || "") &&
      /docs\/deployment\.md/.test(error.cause?.message || ""),
  );
  assert.equal(
    fSameVol.events.some((e) => ["up", "backup", "run"].includes(e.command)),
    false,
  );

  // 4. Only web container exists -> also rejected requiring explicit takeover.
  const fOnlyWeb = makePartialOps({ foundServices: { web: "partial-web" } });
  await assert.rejects(
    release(next, fOnlyWeb.operations, fOnlyWeb.directory),
    (error) =>
      /检测到先前部署痕迹但无发布状态/.test(error.cause?.message || ""),
  );

  // 5. Delivery prepare rejects all three partial-db cases before archive verification.
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-deliver-partial-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prevRoot = process.env.DEPLOY_ROOT;
  process.env.DEPLOY_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevRoot;
  });
  const candDir = join(root, "releases", next);
  mkdirSync(candDir, { recursive: true });
  for (const [opts, pattern] of [
    [
      { foundServices: {}, volumeProject: "other-project" },
      /not owned by project test-deployment/,
    ],
    [
      { mountVolume: "stale_custom_db_vol", configVolume: "fresh_db" },
      /stale_custom_db_vol.*test-deployment_fresh_db/,
    ],
    [
      { volumeProject: "other-project" },
      /not owned by project test-deployment/,
    ],
    [{}, /检测到先前部署痕迹但无发布状态/],
  ]) {
    const fp = makePartialOps(opts);
    let archiveCalled = false;
    await assert.rejects(
      deliver("prepare", next, candDir, {}, fp.directory, {
        compose: fp.operations.compose,
        docker: fp.operations.docker,
        releaseContext: (tag) => ({
          releaseDirectory: candDir,
          delivery: "archive",
          images: { api: `api:${tag}`, web: `web:${tag}` },
          imageIds: {
            api: `sha256:${"a".repeat(64)}`,
            web: `sha256:${"b".repeat(64)}`,
          },
        }),
        validateDeploymentConfig() {},
        async verifyArchive() {
          archiveCalled = true;
          return { archive: { file: "images.tar.gz", bytes: 4 } };
        },
      }),
      pattern,
    );
    assert.equal(archiveCalled, false);
  }
});

test("Review 11 B3: deliver deploy holds lock across prepare and activation so concurrent prepare cannot delete in-flight candidate", async (t) => {
  const f = fixture(t);
  const root = realpathSync(
    mkdtempSync(join(tmpdir(), "hehuoda-deliver-lock-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prevRoot = process.env.DEPLOY_ROOT;
  const prevActivate = process.env.DEPLOY_ARCHIVE_ACTIVATE;
  process.env.DEPLOY_ROOT = root;
  process.env.DEPLOY_ARCHIVE_ACTIVATE = "true";
  t.after(() => {
    if (prevRoot === undefined) delete process.env.DEPLOY_ROOT;
    else process.env.DEPLOY_ROOT = prevRoot;
    if (prevActivate === undefined) delete process.env.DEPLOY_ARCHIVE_ACTIVATE;
    else process.env.DEPLOY_ARCHIVE_ACTIVATE = prevActivate;
  });

  const shaB = "3".repeat(40);
  const oldDir = join(root, "releases", old);
  const candDirA = join(root, "releases", next);
  const candDirB = join(root, "releases", shaB);
  for (const dir of [oldDir, candDirA, candDirB]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(candDirA, "marker.txt"), "keep-A");
  writeFileSync(join(candDirA, "images.tar.gz"), "fake");
  writeFileSync(join(candDirB, "images.tar.gz"), "fake");

  const oldCfgHash = configurationHash(
    JSON.parse(f.operations.compose(["config"], old, { release: f.state() })),
  );
  writeFileSync(
    join(f.directory, "current.json"),
    JSON.stringify({
      sha: old,
      releaseDirectory: oldDir,
      images: { api: `test/api:${old}`, web: `test/web:${old}` },
      configurationHash: oldCfgHash,
    }),
  );
  // Pending item A whose associated version is no longer in current.json history.
  writeFileSync(
    join(f.directory, "retention-pending.json"),
    JSON.stringify([
      {
        sha: next,
        releaseDirectory: candDirA,
        deployRoot: root,
        project: "test-deployment",
      },
    ]),
  );

  const sharedCompose = (args, tag, opts) => {
    if (args[0] === "ps" && args.at(-1) !== "db") return `ctr-${args.at(-1)}`;
    return f.operations.compose(args, tag, opts);
  };
  const sharedDocker = (args) => {
    if (
      args[0] === "inspect" &&
      args[2] !== "{{.Config.Image}}" &&
      args.at(-1) !== "old-db"
    ) {
      const isWeb = args.at(-1) === "ctr-web";
      return JSON.stringify({
        State: { Running: true, Health: { Status: "healthy" } },
        Image: `sha256:${(isWeb ? "b" : "a").repeat(64)}`,
        Config: {
          Image: isWeb ? `test/web:${old}` : `test/api:${old}`,
        },
      });
    }
    return f.operations.docker(args);
  };
  const makeDeliverOps = (dir, extra = {}) => ({
    compose: sharedCompose,
    docker: sharedDocker,
    releaseContext: (tag, rec) =>
      rec || {
        releaseDirectory: dir,
        delivery: "archive",
        images: { api: `api:${tag}`, web: `web:${tag}` },
        imageIds: {
          api: `sha256:${"a".repeat(64)}`,
          web: `sha256:${"b".repeat(64)}`,
        },
      },
    validateDeploymentConfig() {},
    verifyApplication: f.operations.verifyApplication,
    verifyPublicApplication: f.operations.verifyPublicApplication,
    ensureReleaseImages: () => ({
      api: `sha256:${"a".repeat(64)}`,
      web: `sha256:${"b".repeat(64)}`,
    }),
    async verifyArchive() {
      return { archive: { file: "images.tar.gz", bytes: 4 } };
    },
    hostPreflight() {},
    rejectTagConflicts() {},
    verifyLocalImages() {},
    ...extra,
  });

  let concurrentPrepareError = null;
  await deliver("deploy", next, candDirA, {}, f.directory, {
    ...makeDeliverOps(candDirA),
    release: async (tag, _unused, stateDir, opts) => {
      assert.equal(existsSync(join(stateDir, "release.lock")), true);
      assert.equal(opts.heldLock, join(stateDir, "release.lock"));
      // Interleave concurrent prepare B right at the prepare -> activation boundary.
      try {
        await deliver(
          "prepare",
          shaB,
          candDirB,
          {},
          stateDir,
          makeDeliverOps(candDirB),
        );
      } catch (err) {
        concurrentPrepareError = err;
      }
      assert.equal(existsSync(join(candDirA, "marker.txt")), true);
      return release(
        tag,
        {
          ...f.operations,
          compose: sharedCompose,
          docker: sharedDocker,
          releaseContext: makeDeliverOps(candDirA).releaseContext,
        },
        stateDir,
        opts,
      );
    },
  });

  assert.ok(concurrentPrepareError);
  assert.match(
    concurrentPrepareError.message,
    /Another release owns the deployment lock; inspect it before retrying/,
  );
  assert.equal(existsSync(join(candDirA, "marker.txt")), true);
  assert.equal(f.state().sha, next);
  assert.equal(existsSync(join(f.directory, "release.lock")), false);

  // Standalone release() without heldLock still acquires and preserves lock contention.
  mkdirSync(join(f.directory, "release.lock"));
  await assert.rejects(
    release(shaB, f.operations, f.directory),
    /Another release owns the deployment lock; inspect it before retrying/,
  );
  assert.equal(existsSync(join(f.directory, "release.lock")), true);
  rmSync(join(f.directory, "release.lock"), { recursive: true });
  await assert.rejects(
    release(shaB, f.operations, f.directory, {
      heldLock: join(f.directory, "release.lock"),
    }),
    /Held deployment lock is missing or invalid/,
  );
});
