import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  assertExistingDatabaseVolume,
  assertLiveDatabaseMounts,
  resolveDatabaseVolume,
} from "../runtime.mjs";

test("Review 12 A: configured and inspected database volumes require default local storage", () => {
  const config = {
    name: "project",
    services: {
      db: {
        image: "postgres:17.10-bookworm",
        volumes: [
          {
            type: "volume",
            source: "database",
            target: "/var/lib/postgresql/data",
          },
        ],
      },
    },
    volumes: { database: {} },
  };
  for (const [driver, options] of [
    ["remote", null],
    ["local", { type: "tmpfs", device: "tmpfs", o: "size=8m" }],
    ["local", { type: "none", device: "/dev/shm", o: "bind" }],
    ["local", { type: "nfs", device: ":/data" }],
    ["local", { type: "cifs", device: "//host/data" }],
    ["local", { device: "/dev/shm" }],
    ["local", { o: "size=8m" }],
  ]) {
    config.volumes.database = { driver, driver_opts: options };
    assert.throws(() => resolveDatabaseVolume(config), /Driver=.*Options=/);
    assert.throws(
      () =>
        assertExistingDatabaseVolume("project_database", "project", () =>
          JSON.stringify({
            Name: "project_database",
            Driver: driver,
            Options: options,
            Labels: { "com.docker.compose.project": "project" },
          }),
        ),
      /Driver=.*Options=/,
    );
  }
  config.volumes.database = {};
  assert.equal(resolveDatabaseVolume(config), "project_database");
  config.services.db.volumes[0].volume = { subpath: "second" };
  assert.throws(() => resolveDatabaseVolume(config), /volume\.subpath/);
  assert.throws(
    () =>
      assertLiveDatabaseMounts([], "project_database", "db", {
        liveMountOptions: [{ VolumeOptions: { Subpath: "second" } }],
      }),
    /volume\.subpath/,
  );
});

test("Review 10 G: deployment docs record recovery, retention and PGDATA boundaries", () => {
  const docs = readFileSync(
    new URL("../../docs/deployment.md", import.meta.url),
    "utf8",
  );
  assert.match(docs, /EndpointID.*StartedAt/);
  assert.match(docs, /同 SHA 的独立目录按实际路径区分/);
  assert.match(docs, /根目录无法解析或写队列失败时，新退役项可能来不及入队/);
  assert.match(docs, /PostgreSQL 17.*\/var\/lib\/postgresql\/17\/docker/);
  assert.match(docs, /PostgreSQL 18.*\/var\/lib\/postgresql\/18\/docker/);
  assert.match(docs, /cluster\/base/);
});

test("Review 10 B: rendered and live mounts must cover all of normalized PGDATA", () => {
  const root = "/var/lib/postgresql";
  const data = root + "/data";
  const model = (image, target, pgdata, tmpfs) => ({
    name: "project",
    services: {
      db: {
        image,
        environment: pgdata === undefined ? {} : { PGDATA: pgdata },
        volumes: [{ source: "database", target }],
        tmpfs,
      },
    },
    volumes: { database: {} },
  });
  const assertLive = (config, livePgdata, { mounts = [], liveTmpfs } = {}) => {
    const db = config.services.db;
    assertLiveDatabaseMounts(
      [
        {
          Destination: db.volumes[0].target,
          Type: "volume",
          Name: "project_database",
        },
        ...mounts,
      ],
      "project_database",
      "db",
      {
        image: db.image,
        env: db.environment,
        liveEnv: livePgdata === undefined ? [] : ["PGDATA=" + livePgdata],
        liveTmpfs,
      },
    );
  };

  for (const [pgdata, shadow] of [
    [data + "/branch/pg", data + "/branch"],
    [data + "//branch", data + "/branch"],
    [data + "/cluster", data + "/cluster/base"],
    [data + "/cluster", data + "/./cluster//pg_wal"],
  ]) {
    const config = model("postgres:17.10-bookworm", data, pgdata, [
      shadow + ":size=8m",
    ]);
    assert.throws(
      () => resolveDatabaseVolume(config),
      /multiple PostgreSQL data mounts/,
    );
    assert.throws(
      () =>
        assertLive(config, pgdata, {
          mounts: [{ Destination: shadow, Type: "tmpfs" }],
        }),
      /multiple PostgreSQL data mounts/,
    );
    assert.throws(
      () => assertLive(config, pgdata, { liveTmpfs: { [shadow]: "size=8m" } }),
      /multiple PostgreSQL data mounts/,
    );
  }
  const escape = model("postgres:17", data, data + "/../../tmp/db");
  assert.throws(
    () => resolveDatabaseVolume(escape),
    /no PostgreSQL data mount covers PGDATA/,
  );
  assert.throws(
    () => assertLive(escape, escape.services.db.environment.PGDATA),
    /no PostgreSQL data mount covers PGDATA/,
  );
  const direct = model("postgres:17", data, data + "//branch/./");
  assert.equal(resolveDatabaseVolume(direct), "project_database");
  assertLive(direct, data + "/branch", {
    liveTmpfs: { [data + "/Branch"]: "" },
  });
  assert.throws(() => assertLive(direct, undefined), /live PGDATA \(<unset>\)/);
  const implicit17 = model("postgres:17", data);
  assert.throws(
    () => assertLive(implicit17, "/tmp/elsewhere"),
    /live PGDATA.*differs/,
  );
  assert.throws(
    () => assertLive(implicit17, undefined),
    /live PGDATA \(<unset>\)/,
  );
  assertLive(implicit17, data);

  const optIn = model("postgres:17", root, root + "/17/docker");
  assert.equal(resolveDatabaseVolume(optIn), "project_database");
  assertLive(optIn, root + "/17/docker", {
    mounts: [{ Destination: data, Type: "volume", Name: "anonymous" }],
  });
  assert.throws(
    () => resolveDatabaseVolume(model("postgres:17", root)),
    /requires matching PostgreSQL version/,
  );

  const pg18 = root + "/18/docker";
  const invalid18 = model("postgres:18-bookworm", data);
  assert.throws(
    () => resolveDatabaseVolume(invalid18),
    /no PostgreSQL data mount covers PGDATA/,
  );
  assert.throws(
    () => assertLive(invalid18, pg18),
    /no PostgreSQL data mount covers PGDATA/,
  );
  const official18 = model("docker.io/library/postgres:18-bookworm", root);
  assert.equal(resolveDatabaseVolume(official18), "project_database");
  assertLive(official18, pg18);
  assert.throws(
    () => resolveDatabaseVolume(model("ghcr.io/example/postgres:18", root)),
    /known official image default/,
  );
});

const docker = process.env.DOCKER_BIN || "docker";
const available =
  spawnSync(docker, ["compose", "version"], { encoding: "utf8" }).status === 0;

test(
  "Review 12 A: real Compose short syntax has no subpath and long or inherited subpaths are rejected",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-r12-subpath-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const file = join(directory, "compose.yaml");
    const longMount = [
      "    volumes:",
      "      - type: volume",
      "        source: database",
      "        target: /var/lib/postgresql/data",
      "        volume:",
      "          subpath: second",
    ].join("\n");
    const base = "\n    image: postgres:17.10-bookworm\n";
    const render = (services) => {
      writeFileSync(file, `services:\n${services}\nvolumes:\n  database: {}\n`);
      return spawnSync(
        docker,
        [
          "compose",
          "--project-name",
          "hehuoda-r12-subpath",
          "-f",
          file,
          "config",
          "--format",
          "json",
        ],
        { encoding: "utf8" },
      );
    };
    const short = render(
      `  db:${base}    volumes:\n      - database:/var/lib/postgresql/data:subpath=second`,
    );
    if (short.status === 0) {
      const config = JSON.parse(short.stdout);
      assert.equal(config.services.db.volumes[0].volume.subpath, undefined);
      assert.equal(
        resolveDatabaseVolume(config),
        "hehuoda-r12-subpath_database",
      );
    } else {
      assert.match(short.stderr, /subpath=second|invalid.*mount/i);
    }
    for (const services of [
      `  db:${base}${longMount}`,
      `  storage:${base}${longMount}\n  db:\n    extends:\n      service: storage`,
    ]) {
      const result = render(services);
      assert.equal(result.status, 0, result.stderr);
      const config = JSON.parse(result.stdout);
      assert.equal(config.services.db.volumes[0].volume.subpath, "second");
      assert.throws(() => resolveDatabaseVolume(config), /volume\.subpath/);
    }
  },
);

test(
  "real Compose resolves retained configuration and digest references for each release",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );
    const source = readFileSync(
      new URL("../../compose.deploy.yaml", import.meta.url),
      "utf8",
    );
    for (const [digit, seconds] of [
      ["1", 47],
      ["2", 51],
    ]) {
      const sha = digit.repeat(40);
      const snapshot = join(directory, sha);
      mkdirSync(snapshot);
      writeFileSync(
        join(snapshot, "compose.deploy.yaml"),
        source.replace(
          "stop_grace_period: 30s",
          `stop_grace_period: ${seconds}s`,
        ),
      );
      const images = {
        api: `ghcr.io/hehuoda/hehuoda/api@sha256:${digit.repeat(64)}`,
        web: `ghcr.io/hehuoda/hehuoda/web@sha256:${digit.repeat(64)}`,
      };
      writeFileSync(
        join(snapshot, "release.json"),
        JSON.stringify({ sha, images }),
      );
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
      const { releaseContext, compose, validateDeploymentConfig } = await import(${JSON.stringify(new URL("../runtime.mjs", import.meta.url).href)});
      const context = releaseContext(${JSON.stringify(sha)}, ${JSON.stringify({ releaseDirectory: snapshot, images, tls: false, publicUrl: "" })});
      validateDeploymentConfig(${JSON.stringify(sha)}, context);
      console.log(compose(['config', '--format', 'json'], ${JSON.stringify(sha)}, { release: context }));
    `,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            DOCKER_BIN: docker,
            DEPLOY_ENV_FILE: envFile,
            DEPLOY_STATE_DIR: join(directory, "state"),
          },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      const config = JSON.parse(result.stdout);
      assert.equal(config.services.api.image, images.api);
      assert.equal(
        config.services.api.environment.WECHAT_LOGIN_ENABLED,
        "false",
      );
      assert.equal(
        config.services.api.environment.WECHAT_LOGIN_ADAPTER,
        "real",
      );
      assert.equal(
        config.services.api.environment.CAMPUS_VERIFICATION_ENABLED,
        "false",
      );
      assert.equal(config.services.api.environment.CAMPUS_TERMS, "[]");
      assert.equal(config.services.api.environment.CAMPUS_PROFILE_KEYS, "{}");
      assert.equal(
        config.services.api.environment.API_TRUSTED_PROXY_CIDRS,
        "172.29.227.10/32",
      );
      assert.equal(config.services.api.ports, undefined);
      assert.deepEqual(Object.keys(config.services.db.networks), ["internal"]);
      assert.deepEqual(Object.keys(config.services.api.networks).sort(), [
        "internal",
        "proxy",
      ]);
      assert.deepEqual(Object.keys(config.services.web.networks), ["proxy"]);
      assert.equal(
        config.services.web.networks.proxy.ipv4_address,
        "172.29.227.10",
      );
      assert.deepEqual(Object.keys(config.networks).sort(), [
        "internal",
        "proxy",
      ]);
      assert.equal(config.networks.internal.internal, true);
      assert.equal(config.services.web.image, images.web);
      assert.equal(config.services.api.stop_grace_period, `${seconds}s`);
    }
  },
);

test(
  "real Compose injects protected auth settings without changing database or web",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-auth-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    const settings = {
      ADMIN_ALLOWED_ORIGINS: "https://admin.example",
      H5_ALLOWED_ORIGINS: "https://h5.example",
      ADMIN_SESSION_HOURS: "12",
      ADMIN_RATE_LOGIN_ACCOUNT: "5",
      ADMIN_RATE_LOGIN_SOURCE: "30",
      ADMIN_RATE_LOGIN_GLOBAL: "100",
      WECHAT_LOGIN_ENABLED: "true",
      WECHAT_APP_ID: "wxsynthetic",
      WECHAT_APP_SECRET: "synthetic-secret",
      CAMPUS_VERIFICATION_ENABLED: "true",
      CAMPUS_TERMS: JSON.stringify([
        {
          id: "synthetic",
          startAt: "2026-09-07T00:00:00+08:00",
          endAt: "2027-01-19T00:00:00+08:00",
        },
      ]),
      CAMPUS_SUBJECT_HMAC_KEY: Buffer.alloc(32, 1).toString("base64"),
      CAMPUS_PROFILE_KEYS: JSON.stringify({
        v1: Buffer.alloc(32, 2).toString("base64"),
      }),
      CAMPUS_PROFILE_KEY_ID: "v1",
      CAMPUS_RATE_SUBMIT_USER: "7",
    };
    writeFileSync(
      envFile,
      "POSTGRES_USER=test\nPOSTGRES_PASSWORD=test-only\nPOSTGRES_DB=test\nDATABASE_URL=postgresql://test:test-only@db:5432/test\nIMAGE_PREFIX=synthetic\nIMAGE_TAG=" +
        "1".repeat(40) +
        "\n" +
        Object.entries(settings)
          .map(([key, value]) => key + "=" + value)
          .join("\n") +
        "\n",
    );
    const result = spawnSync(
      docker,
      [
        "compose",
        "--env-file",
        envFile,
        "-f",
        fileURLToPath(new URL("../../compose.deploy.yaml", import.meta.url)),
        "config",
        "--format",
        "json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(result.stdout);
    for (const [key, value] of Object.entries(settings)) {
      assert.equal(config.services.api.environment[key], value, key);
      assert.equal(config.services.db.environment[key], undefined, key);
      assert.equal(config.services.web.environment?.[key], undefined, key);
    }
  },
);

test(
  "legacy records ignore shell overrides while snapshotted records override shared env",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-snapshot-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "ADMIN_ALLOWED_ORIGINS=",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );
    const sha = "3".repeat(40);
    const snapshot = join(directory, sha);
    mkdirSync(snapshot);
    writeFileSync(
      join(snapshot, "compose.deploy.yaml"),
      readFileSync(
        new URL("../../compose.deploy.yaml", import.meta.url),
        "utf8",
      ),
    );
    const images = {
      api: `ghcr.io/hehuoda/hehuoda/api@sha256:${"3".repeat(64)}`,
      web: `ghcr.io/hehuoda/hehuoda/web@sha256:${"3".repeat(64)}`,
    };
    writeFileSync(
      join(snapshot, "release.json"),
      JSON.stringify({ sha, images }),
    );
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      const { releaseContext, compose, validateDeploymentConfig } = await import(${JSON.stringify(new URL("../runtime.mjs", import.meta.url).href)});
      const legacy = releaseContext(${JSON.stringify(sha)}, { releaseDirectory: ${JSON.stringify(snapshot)}, images: ${JSON.stringify(images)}, tls: false, publicUrl: "" });
      const legacyConfig = JSON.parse(compose(['config', '--format', 'json'], ${JSON.stringify(sha)}, { release: legacy }));
      const snap = releaseContext(${JSON.stringify(sha)}, {
        releaseDirectory: ${JSON.stringify(snapshot)},
        images: ${JSON.stringify(images)},
        tls: false,
        publicUrl: "",
        settings: {
          ADMIN_ALLOWED_ORIGINS: "https://hehuoda.xyz",
          API_TRUSTED_PROXY_CIDRS: "172.29.230.10/32",
          PROXY_SUBNET: "172.29.230.0/24",
          PROXY_WEB_IP: "172.29.230.10",
        },
      });
      validateDeploymentConfig(${JSON.stringify(sha)}, snap);
      const snapConfig = JSON.parse(compose(['config', '--format', 'json'], ${JSON.stringify(sha)}, { release: snap }));
      console.log(JSON.stringify({
        legacyOrigin: legacyConfig.services.api.environment.ADMIN_ALLOWED_ORIGINS,
        snapOrigin: snapConfig.services.api.environment.ADMIN_ALLOWED_ORIGINS,
        snapTrusted: snapConfig.services.api.environment.API_TRUSTED_PROXY_CIDRS,
        snapWebIp: snapConfig.services.web.networks.proxy.ipv4_address,
      }));
    `,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          DOCKER_BIN: docker,
          DEPLOY_ENV_FILE: envFile,
          DEPLOY_STATE_DIR: join(directory, "state"),
          ADMIN_ALLOWED_ORIGINS: "https://leaked-shell.invalid",
          API_TRUSTED_PROXY_CIDRS: "10.0.0.0/8",
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.legacyOrigin, "");
    assert.equal(parsed.snapOrigin, "https://hehuoda.xyz");
    assert.equal(parsed.snapTrusted, "172.29.230.10/32");
    assert.equal(parsed.snapWebIp, "172.29.230.10");

    for (const [badCidr, badOrigin] of [
      ["172.29.227.0/24", "https://hehuoda.xyz"],
      ["0.0.0.0/0", "https://hehuoda.xyz"],
      ["172.29.227.99/32", "https://hehuoda.xyz"],
      ["172.29.227.10/32,172.29.227.11/32", "https://hehuoda.xyz"],
      ["", "https://hehuoda.xyz"],
      ["172.29.227.10/32", "http://hehuoda.xyz"],
      ["172.29.227.10/32", "https://hehuoda.xyz/admin/"],
      ["172.29.227.10/32", "https://*.hehuoda.xyz"],
    ]) {
      const rejected = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        const { releaseContext, validateDeploymentConfig } = await import(${JSON.stringify(new URL("../runtime.mjs", import.meta.url).href)});
        const bad = releaseContext(${JSON.stringify(sha)}, {
          releaseDirectory: ${JSON.stringify(snapshot)},
          images: ${JSON.stringify(images)},
          tls: false,
          publicUrl: "",
          settings: {
            ADMIN_ALLOWED_ORIGINS: ${JSON.stringify(badOrigin)},
            API_TRUSTED_PROXY_CIDRS: ${JSON.stringify(badCidr)},
            PROXY_SUBNET: "172.29.227.0/24",
            PROXY_WEB_IP: "172.29.227.10",
          },
        });
        validateDeploymentConfig(${JSON.stringify(sha)}, bad);
      `,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            DOCKER_BIN: docker,
            DEPLOY_ENV_FILE: envFile,
          },
        },
      );
      assert.notEqual(rejected.status, 0, `${badCidr} / ${badOrigin}`);
    }
  },
);

test(
  "real Compose TLS rendering across two release directories passes assertAllowedTopologyTransition",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-tls-crossdir-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    mkdirSync(join(directory, "certs"), { recursive: true });
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=hehuoda",
        "POSTGRES_PASSWORD=synthetic-password",
        "POSTGRES_DB=hehuoda_test",
        "DATABASE_URL=postgresql://hehuoda:synthetic-password@db:5432/hehuoda_test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        `TLS_CERT_DIR=${join(directory, "certs")}`,
        "ADMIN_ALLOWED_ORIGINS=https://admin.example",
        "H5_ALLOWED_ORIGINS=https://h5.example",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "PROXY_SUBNET=172.29.227.0/24",
        "PROXY_WEB_IP=172.29.227.10",
      ].join("\n") + "\n",
    );
    const dirA = join(directory, "rel-a");
    const dirB = join(directory, "rel-b");
    for (const dir of [dirA, dirB]) {
      mkdirSync(join(dir, "deploy/nginx"), { recursive: true });
      copyFileSync(
        new URL("../../compose.deploy.yaml", import.meta.url),
        join(dir, "compose.deploy.yaml"),
      );
      copyFileSync(
        new URL("../../compose.tls.yaml", import.meta.url),
        join(dir, "compose.tls.yaml"),
      );
      writeFileSync(join(dir, "deploy/nginx/https.conf"), "# synthetic\n");
    }
    const shaA = "a".repeat(40);
    const shaB = "b".repeat(40);
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        const { compose } = await import(${JSON.stringify(new URL("../runtime.mjs", import.meta.url).href)});
        const { assertAllowedTopologyTransition } = await import(${JSON.stringify(new URL("../maintain.mjs", import.meta.url).href)});
        const a = JSON.parse(compose(["config", "--format", "json"], ${JSON.stringify(shaA)}, {
          release: { releaseDirectory: ${JSON.stringify(dirA)}, images: { api: "ghcr.io/hehuoda/hehuoda/api@sha256:${"1".repeat(64)}", web: "ghcr.io/hehuoda/hehuoda/web@sha256:${"2".repeat(64)}" }, tls: true, publicUrl: "https://hehuoda.xyz" },
          noDiagnosticsLog: true,
        }));
        const b = JSON.parse(compose(["config", "--format", "json"], ${JSON.stringify(shaB)}, {
          release: { releaseDirectory: ${JSON.stringify(dirB)}, images: { api: "ghcr.io/hehuoda/hehuoda/api@sha256:${"3".repeat(64)}", web: "ghcr.io/hehuoda/hehuoda/web@sha256:${"4".repeat(64)}" }, tls: true, publicUrl: "https://hehuoda.xyz" },
          noDiagnosticsLog: true,
        }));
        console.log(JSON.stringify(assertAllowedTopologyTransition(a, b)));
      `,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          DOCKER_BIN: docker,
          DEPLOY_ENV_FILE: envFile,
          DEPLOY_STATE_DIR: join(directory, "state"),
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const transition = JSON.parse(result.stdout);
    assert.equal(transition.nextSegregated, true);
    assert.equal(transition.topologyChanged, false);
  },
);

test(
  "real Compose resolves custom and default database volume names and rejects invalid names",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-vol-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );
    const baseCompose = readFileSync(
      new URL("../../compose.deploy.yaml", import.meta.url),
      "utf8",
    );
    const sha = "c".repeat(40);
    const images = {
      api: `ghcr.io/hehuoda/hehuoda/api@sha256:${"c".repeat(64)}`,
      web: `ghcr.io/hehuoda/hehuoda/web@sha256:${"c".repeat(64)}`,
    };

    const runCheck = (yamlText, expectError = false) => {
      const snap = join(
        directory,
        `snap-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(snap);
      writeFileSync(join(snap, "compose.deploy.yaml"), yamlText);
      writeFileSync(
        join(snap, "release.json"),
        JSON.stringify({ sha, images }),
      );
      const res = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
            const { releaseContext, compose, validateDeploymentConfig, resolveDatabaseVolume } = await import(${JSON.stringify(new URL("../runtime.mjs", import.meta.url).href)});
            const ctx = releaseContext(${JSON.stringify(sha)}, { releaseDirectory: ${JSON.stringify(snap)}, images: ${JSON.stringify(images)}, tls: false, publicUrl: "" });
            validateDeploymentConfig(${JSON.stringify(sha)}, ctx);
            const cfg = JSON.parse(compose(["config", "--format", "json"], ${JSON.stringify(sha)}, { release: ctx }));
            console.log(resolveDatabaseVolume(cfg));
          `,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            DOCKER_BIN: docker,
            DEPLOY_ENV_FILE: envFile,
            DEPLOY_STATE_DIR: join(directory, "state"),
          },
        },
      );
      if (expectError) {
        assert.notEqual(res.status, 0);
        assert.match(
          res.stderr,
          /Database volume name must be a valid Docker named volume/,
        );
      } else assert.equal(res.status, 0, res.stderr);
      return res.stdout.trim();
    };

    // Default Compose name
    assert.equal(runCheck(baseCompose), "hehuoda-deploy_database");
    // Custom named volume
    assert.equal(
      runCheck(
        baseCompose.replace(
          "volumes:\n  database:",
          "volumes:\n  database:\n    name: other_database",
        ),
      ),
      "other_database",
    );
    // Invalid volume name rejected by validateDeploymentConfig
    runCheck(
      baseCompose.replace(
        "volumes:\n  database:",
        "volumes:\n  database:\n    name: invalid/volume name",
      ),
      true,
    );
  },
);

test(
  "Major 3: resolveDatabaseVolume rejects init-only mounts and selects explicit PostgreSQL data mounts (17 and 18+)",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-vol-target-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );
    const baseCompose = readFileSync(
      new URL("../../compose.deploy.yaml", import.meta.url),
      "utf8",
    );
    const renderConfig = (yamlText) => {
      const composePath = join(
        directory,
        `compose-${Math.random().toString(36).slice(2)}.yaml`,
      );
      writeFileSync(composePath, yamlText);
      const res = spawnSync(
        docker,
        [
          "compose",
          "--env-file",
          envFile,
          "-f",
          composePath,
          "config",
          "--format",
          "json",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, IMAGE_TAG: "d".repeat(40) },
        },
      );
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };

    const runtimeUrl = new URL("../runtime.mjs", import.meta.url).href;

    // 1. Init-only mount must be rejected (no single-volume fallback).
    const initOnlyCfg = renderConfig(
      baseCompose
        .replace(
          "      - database:/var/lib/postgresql/data",
          "      - init:/docker-entrypoint-initdb.d",
        )
        .replace("volumes:\n  database:", "volumes:\n  init:"),
    );
    const initOnlyRes = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { resolveDatabaseVolume } = await import(${JSON.stringify(runtimeUrl)});
         const fs = await import("node:fs");
         resolveDatabaseVolume(JSON.parse(fs.readFileSync(0, "utf8")));`,
      ],
      { encoding: "utf8", input: JSON.stringify(initOnlyCfg) },
    );
    assert.notEqual(initOnlyRes.status, 0);
    assert.match(initOnlyRes.stderr, /no PostgreSQL data mount/);

    // 2. Data mount + init mount selects database volume.
    const dataPlusInitCfg = renderConfig(
      baseCompose
        .replace(
          "      - database:/var/lib/postgresql/data",
          "      - init:/docker-entrypoint-initdb.d\n      - database:/var/lib/postgresql/data",
        )
        .replace("volumes:\n  database:", "volumes:\n  init:\n  database:"),
    );
    const dataPlusInitRes = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { resolveDatabaseVolume } = await import(${JSON.stringify(runtimeUrl)});
         const fs = await import("node:fs");
         console.log(resolveDatabaseVolume(JSON.parse(fs.readFileSync(0, "utf8"))));`,
      ],
      { encoding: "utf8", input: JSON.stringify(dataPlusInitCfg) },
    );
    assert.equal(dataPlusInitRes.status, 0, dataPlusInitRes.stderr);
    assert.equal(dataPlusInitRes.stdout.trim(), "hehuoda-deploy_database");

    // 3. Postgres 17.10 with parent mount /var/lib/postgresql (no relocated PGDATA) must be rejected.
    const pg17ParentCfg = renderConfig(
      baseCompose.replace(
        "      - database:/var/lib/postgresql/data",
        "      - database:/var/lib/postgresql",
      ),
    );
    const pg17ParentRes = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { resolveDatabaseVolume } = await import(${JSON.stringify(runtimeUrl)});
         const fs = await import("node:fs");
         resolveDatabaseVolume(JSON.parse(fs.readFileSync(0, "utf8")));`,
      ],
      { encoding: "utf8", input: JSON.stringify(pg17ParentCfg) },
    );
    assert.notEqual(pg17ParentRes.status, 0);
    assert.match(
      pg17ParentRes.stderr,
      /requires matching PostgreSQL version and PGDATA/,
    );

    // 4. An official Postgres 18 model can use its image default or an explicit PGDATA with the parent volume.
    const pg18NoPgdataCfg = renderConfig(
      baseCompose
        .replace(
          "image: postgres:17.10-bookworm",
          "image: postgres:18-bookworm",
        )
        .replace(
          "      - database:/var/lib/postgresql/data",
          "      - database:/var/lib/postgresql",
        ),
    );
    const pg18NoPgdataRes = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { resolveDatabaseVolume } = await import(${JSON.stringify(runtimeUrl)});
         const fs = await import("node:fs");
         resolveDatabaseVolume(JSON.parse(fs.readFileSync(0, "utf8")));`,
      ],
      { encoding: "utf8", input: JSON.stringify(pg18NoPgdataCfg) },
    );
    assert.equal(pg18NoPgdataRes.status, 0, pg18NoPgdataRes.stderr);

    const pg18Cfg = renderConfig(
      baseCompose
        .replace(
          "image: postgres:17.10-bookworm",
          "image: postgres:18-bookworm",
        )
        .replace(
          "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}",
          "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}\n      PGDATA: /var/lib/postgresql/18/docker",
        )
        .replace(
          "      - database:/var/lib/postgresql/data",
          "      - database:/var/lib/postgresql",
        ),
    );
    const pg18Res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { resolveDatabaseVolume } = await import(${JSON.stringify(runtimeUrl)});
         const fs = await import("node:fs");
         console.log(resolveDatabaseVolume(JSON.parse(fs.readFileSync(0, "utf8"))));`,
      ],
      { encoding: "utf8", input: JSON.stringify(pg18Cfg) },
    );
    assert.equal(pg18Res.status, 0, pg18Res.stderr);
    assert.equal(pg18Res.stdout.trim(), "hehuoda-deploy_database");
  },
);

test(
  "Major 2: real Compose PGDATA drift between Stage 1 and target is rejected with diff path, while origin-only diff passes",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-stage1-pgdata-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const baseCompose = readFileSync(
      new URL("../../compose.deploy.yaml", import.meta.url),
      "utf8",
    );
    const pgdataCompose = join(directory, "compose.deploy.yaml");
    writeFileSync(
      pgdataCompose,
      baseCompose.replace(
        "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}",
        "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}\n      PGDATA: /var/lib/postgresql/data/sub${ADMIN_ALLOWED_ORIGINS:+_open}",
      ),
    );
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );

    const renderWithOrigin = (composePath, origin) => {
      const res = spawnSync(
        docker,
        [
          "compose",
          "--env-file",
          envFile,
          "-f",
          composePath,
          "config",
          "--format",
          "json",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            IMAGE_TAG: "e".repeat(40),
            ADMIN_ALLOWED_ORIGINS: origin,
          },
        },
      );
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };

    const s1Drift = renderWithOrigin(pgdataCompose, "");
    const tgtDrift = renderWithOrigin(pgdataCompose, "https://hehuoda.xyz");
    assert.equal(
      s1Drift.services.db.environment.PGDATA,
      "/var/lib/postgresql/data/sub",
    );
    assert.equal(
      tgtDrift.services.db.environment.PGDATA,
      "/var/lib/postgresql/data/sub_open",
    );

    const standardCompose = join(directory, "compose.standard.yaml");
    writeFileSync(standardCompose, baseCompose);
    const s1Clean = renderWithOrigin(standardCompose, "");
    const tgtClean = renderWithOrigin(standardCompose, "https://hehuoda.xyz");

    const maintainUrl = new URL("../maintain.mjs", import.meta.url).href;
    const releaseUrl = new URL("../release.mjs", import.meta.url).href;
    const runner = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
        import { join } from "node:path";
        import { tmpdir } from "node:os";
        const { maintain } = await import(${JSON.stringify(maintainUrl)});
        const { configurationHash } = await import(${JSON.stringify(releaseUrl)});
        const payloads = JSON.parse(await new Promise((r) => {
          let d = ""; process.stdin.on("data", (c) => d += c); process.stdin.on("end", () => r(d));
        }));
        const oldSha = "1".repeat(40);
        const nextSha = "2".repeat(40);
        const runCase = async (priorCfg, s1Cfg, tgtCfg) => {
          const dir = mkdtempSync(join(tmpdir(), "hehuoda-stage1-run-"));
          try {
            const events = [];
            writeFileSync(join(dir, "current.json"), JSON.stringify({
              sha: oldSha,
              releaseDirectory: join(dir, "releases", oldSha),
              images: { api: priorCfg.services.api.image, web: priorCfg.services.web.image },
              delivery: "registry",
              configurationHash: configurationHash(priorCfg),
              tls: false,
              publicUrl: "https://hehuoda.xyz",
            }));
            const ops = {
              releaseContext: (tag, rec) => rec ? { ...rec, legacyConfiguration: true } : {
                releaseDirectory: join(dir, "releases", tag),
                images: { api: tgtCfg.services.api.image, web: tgtCfg.services.web.image },
                delivery: "registry",
                tls: false,
                publicUrl: "https://hehuoda.xyz",
              },
              compose: (args, tag, opts) => {
                if (args[0] === "config") {
                  if (tag === oldSha) return JSON.stringify(priorCfg);
                  const origin = opts?.release?.settings?.ADMIN_ALLOWED_ORIGINS || "";
                  return JSON.stringify(origin ? tgtCfg : s1Cfg);
                }
                events.push(args[0]);
                return "";
              },
              docker: () => "",
              validateDeploymentConfig: () => {},
              verifyApplication: () => {},
              verifyPublicApplication: async () => {},
              backup: () => { events.push("backup"); return "b.dump"; },
              assertNoSubnetConflict: () => {},
              verifySegregatedIsolation: () => {},
              verifyOriginGate: async () => {},
              inspectLiveStack: () => ({ topology: "segregated", hasDb: true, dbRunning: true, webProxyIp: "172.29.227.10", imageIds: {} }),
            };
            await maintain("apply", { sha: nextSha, adminOrigins: "https://hehuoda.xyz", skipManagedDirCheck: true }, ops, dir);
            return { ok: true, events };
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        };
        let err;
        try { await runCase(payloads.tgtDrift, payloads.s1Drift, payloads.tgtDrift); } catch (e) { err = e; }
        assert.ok(err, "PGDATA drift must be rejected");
        assert.match(err.cause?.message || "", /services\\.db\\.environment\\.PGDATA/);
        const s1OtherDbEnv = structuredClone(payloads.s1Clean);
        s1OtherDbEnv.services.db.environment.CUSTOM_DB_FLAG = "drifted";
        let errEnv;
        try { await runCase(payloads.s1Clean, s1OtherDbEnv, payloads.tgtClean); } catch (e) { errEnv = e; }
        assert.ok(errEnv, "Other db.environment drift must be rejected");
        assert.match(errEnv.cause?.message || "", /services\\.db\\.environment\\.CUSTOM_DB_FLAG/);
        const okRes = await runCase(payloads.s1Clean, payloads.s1Clean, payloads.tgtClean);
        assert.equal(okRes.ok, true);
        console.log("PASS");
        `,
      ],
      {
        encoding: "utf8",
        input: JSON.stringify({ s1Drift, tgtDrift, s1Clean, tgtClean }),
      },
    );
    assert.equal(runner.status, 0, runner.stderr);
    assert.equal(runner.stdout.trim(), "PASS");
  },
);

test(
  "Review 10 B & E: real Compose PGDATA normalization/tmpfs shadowing and list-vs-map Stage 1 environment",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-r10b-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );
    const baseCompose = readFileSync(
      new URL("../../compose.deploy.yaml", import.meta.url),
      "utf8",
    );
    const render = (yamlText) => {
      const p = join(
        directory,
        `c-${Math.random().toString(36).slice(2)}.yaml`,
      );
      writeFileSync(p, yamlText);
      const res = spawnSync(
        docker,
        [
          "compose",
          "--env-file",
          envFile,
          "-f",
          p,
          "config",
          "--format",
          "json",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, IMAGE_TAG: "f".repeat(40) },
        },
      );
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };

    // Real compose.deploy.yaml (17.10 + /var/lib/postgresql/data, no PGDATA) passes.
    assert.equal(
      resolveDatabaseVolume(render(baseCompose)),
      "hehuoda-deploy_database",
    );

    // PGDATA escaping via '..' is rejected.
    const escapedCfg = render(
      baseCompose.replace(
        "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}",
        "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}\n      PGDATA: /var/lib/postgresql/data/../../tmp/db",
      ),
    );
    assert.throws(
      () => resolveDatabaseVolume(escapedCfg),
      /no PostgreSQL data mount covers PGDATA/,
    );

    // PGDATA with '//' and ancestor tmpfs is rejected.
    const ancestorShadowCfg = render(
      baseCompose
        .replace(
          "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}",
          "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}\n      PGDATA: /var/lib/postgresql/data//branch/pg",
        )
        .replace(
          "      - database:/var/lib/postgresql/data",
          "      - database:/var/lib/postgresql/data\n      - type: tmpfs\n        target: /var/lib/postgresql/data/branch",
        ),
    );
    assert.throws(
      () => resolveDatabaseVolume(ancestorShadowCfg),
      /multiple PostgreSQL data mounts/,
    );

    // Strict descendant tmpfs inside PGDATA is rejected.
    const childShadowCfg = render(
      baseCompose.replace(
        "      - database:/var/lib/postgresql/data",
        "      - database:/var/lib/postgresql/data\n      - type: tmpfs\n        target: /var/lib/postgresql/data/base",
      ),
    );
    assert.throws(
      () => resolveDatabaseVolume(childShadowCfg),
      /multiple PostgreSQL data mounts/,
    );

    // Postgres 18 without PGDATA mounting /var/lib/postgresql/data is rejected.
    const pg18DataCfg = render(
      baseCompose.replace(
        "image: postgres:17.10-bookworm",
        "image: postgres:18-bookworm",
      ),
    );
    assert.throws(
      () => resolveDatabaseVolume(pg18DataCfg),
      /no PostgreSQL data mount covers PGDATA/,
    );

    // Unknown image version without explicit PGDATA is rejected.
    const unknownCfg = render(
      baseCompose.replace(
        "image: postgres:17.10-bookworm",
        "image: ghcr.io/example/custom-pg:latest",
      ),
    );
    assert.throws(
      () => resolveDatabaseVolume(unknownCfg),
      /known official image default/,
    );
  },
);

test(
  "Review 11 B1: real Compose volumes_from and extends on db are rejected by validateDeploymentConfig and resolveDatabaseVolume",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-r11-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "POSTGRES_USER=test",
        "POSTGRES_PASSWORD=test-only",
        "POSTGRES_DB=test",
        "DATABASE_URL=postgresql://test:test-only@db:5432/test",
        "IMAGE_PREFIX=ghcr.io/hehuoda/hehuoda",
        "API_TRUSTED_PROXY_CIDRS=172.29.227.10/32",
        "",
      ].join("\n"),
    );
    const sha = "a".repeat(40);
    const snapshot = join(directory, sha);
    mkdirSync(snapshot);
    const baseCompose = readFileSync(
      new URL("../../compose.deploy.yaml", import.meta.url),
      "utf8",
    );
    const inheritedCompose = baseCompose
      .replace(
        "services:\n  db:",
        [
          "services:",
          "  storage:",
          "    image: alpine:3.20",
          "    volumes:",
          "      - rogue:/var/lib/postgresql/data/cluster",
          "  db:",
        ].join("\n"),
      )
      .replace(
        "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}",
        "      POSTGRES_DB: ${POSTGRES_DB:?set POSTGRES_DB}\n      PGDATA: /var/lib/postgresql/data/cluster",
      )
      .replace(
        "    volumes:\n      - database:/var/lib/postgresql/data",
        "    volumes_from:\n      - storage\n    volumes:\n      - database:/var/lib/postgresql/data",
      )
      .replace("volumes:\n  database:", "volumes:\n  rogue: {}\n  database:");
    writeFileSync(join(snapshot, "compose.deploy.yaml"), inheritedCompose);
    const images = {
      api: `ghcr.io/hehuoda/hehuoda/api@sha256:${"a".repeat(64)}`,
      web: `ghcr.io/hehuoda/hehuoda/web@sha256:${"a".repeat(64)}`,
    };
    writeFileSync(
      join(snapshot, "release.json"),
      JSON.stringify({ sha, images }),
    );
    const runtimeHref = new URL("../runtime.mjs", import.meta.url).href;
    const res = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import assert from "node:assert/strict";
        const { compose, releaseContext, resolveDatabaseVolume, validateDeploymentConfig } = await import(${JSON.stringify(runtimeHref)});
        const ctx = releaseContext(${JSON.stringify(sha)}, { releaseDirectory: ${JSON.stringify(snapshot)}, images: ${JSON.stringify(images)}, tls: false, publicUrl: "" });
        const rendered = JSON.parse(compose(["config", "--format", "json"], ${JSON.stringify(sha)}, { release: ctx }));
        assert.throws(() => validateDeploymentConfig(${JSON.stringify(sha)}, ctx), /db service must not inherit volumes via volumes_from/);
        assert.throws(() => resolveDatabaseVolume(rendered), /db service must not inherit volumes via volumes_from/);
        const withExtends = structuredClone(rendered);
        delete withExtends.services.db.volumes_from;
        withExtends.services.db.extends = { service: "storage" };
        assert.throws(() => resolveDatabaseVolume(withExtends), /db service must not inherit configuration via extends/);
        console.log("PASS");
        `,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          DOCKER_BIN: docker,
          DEPLOY_ENV_FILE: envFile,
          DEPLOY_STATE_DIR: join(directory, "state"),
        },
      },
    );
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), "PASS");
  },
);
