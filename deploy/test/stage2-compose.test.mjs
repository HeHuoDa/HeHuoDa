import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { stage2ComposeEnv } from "../stage2.mjs";

const docker = process.env.DOCKER_BIN || "docker";
const available =
  spawnSync(docker, ["compose", "version"], { encoding: "utf8" }).status === 0;

// 真实 Compose 解析校验：覆盖文件必须与生产合并后仍然可用，且只引入
// 测试项目名、仅回环入口、资源上限与可清理标签。
test(
  "stage2 override keeps the stack isolated, bounded and labelled for exact cleanup",
  { skip: !available },
  (t) => {
    const directory = mkdtempSync(join(tmpdir(), "hehuoda-stage2-compose-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const envFile = join(directory, ".env");
    writeFileSync(
      envFile,
      [
        "COMPOSE_PROJECT_NAME=hehuoda-stage2",
        "IMAGE_PREFIX=hehuoda-local",
        "IMAGE_TAG=" + "b".repeat(40),
        "POSTGRES_USER=stage2",
        "POSTGRES_PASSWORD=synthetic-password",
        "POSTGRES_DB=hehuoda_stage2_test",
        "DATABASE_URL=postgresql://stage2:synthetic-password@db:5432/hehuoda_stage2_test",
        "HTTP_BIND=127.0.0.1",
        "HTTP_PORT=18080",
        "PROXY_SUBNET=172.29.228.0/24",
        "PROXY_WEB_IP=172.29.228.10",
        "API_TRUSTED_PROXY_CIDRS=172.29.228.10/32",
        "INGESTION_ENABLED=false",
        "",
      ].join("\n"),
    );
    const result = spawnSync(
      docker,
      [
        "compose",
        "--env-file",
        envFile,
        "-f",
        fileURLToPath(new URL("../../compose.deploy.yaml", import.meta.url)),
        "-f",
        fileURLToPath(
          new URL("../stage2.compose.override.yaml", import.meta.url),
        ),
        "config",
        "--format",
        "json",
      ],
      {
        encoding: "utf8",
        env: stage2ComposeEnv({
          ...process.env,
          HTTP_BIND: "0.0.0.0",
          CAMPUS_VERIFICATION_ENABLED: "true",
          API_IMAGE: "evil/api:latest",
          PROXY_SUBNET: "172.29.227.0/24",
          COMPOSE_PROJECT_NAME: "hehuoda-deploy",
        }),
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(result.stdout);

    // 独立项目名只来自 `.env` 模板：这里故意在宿主环境泄漏生产项目名，
    // 且不再显式传 --project-name，由 `stage2ComposeEnv` 白名单真正阻断。
    assert.equal(config.name, "hehuoda-stage2");
    assert.equal(config.services.db.ports, undefined);
    assert.equal(config.services.api.ports, undefined);
    assert.deepEqual(config.services.web.ports, [
      {
        mode: "ingress",
        host_ip: "127.0.0.1",
        target: 80,
        published: "18080",
        protocol: "tcp",
      },
    ]);

    // 资源上限合计不超过服务器余量的一小部分，并为生产留出空间。
    const limits = { db: 512, api: 768, web: 96 };
    let total = 0;
    for (const [service, mebibytes] of Object.entries(limits)) {
      const declared = Number(config.services[service].mem_limit);
      assert.equal(declared, mebibytes * 1024 * 1024, service);
      assert.ok(Number(config.services[service].cpus) > 0, service);
      total += mebibytes;
    }
    assert.ok(total <= 1536, `test stack memory ${total}MiB must stay small`);

    // 每个可清理资源都带固定任务标签，清理脚本以此精确匹配。
    for (const service of ["db", "api", "web"])
      assert.equal(
        config.services[service].labels["hehuoda.task"],
        "issue206-stage2",
      );
    for (const network of ["proxy", "internal"])
      assert.equal(
        config.networks[network].labels["hehuoda.task"],
        "issue206-stage2",
      );
    assert.equal(
      config.services.web.networks.proxy.ipv4_address,
      "172.29.228.10",
    );
    assert.equal(
      config.services.api.environment.API_TRUSTED_PROXY_CIDRS,
      "172.29.228.10/32",
    );
    assert.equal(
      config.volumes.database.labels["hehuoda.task"],
      "issue206-stage2",
    );

    // 关闭项在合并后仍然关闭，不会被覆盖文件意外打开。
    assert.equal(config.services.api.environment.INGESTION_ENABLED, "false");
    assert.equal(config.services.api.environment.WECHAT_LOGIN_ENABLED, "false");
    assert.equal(
      config.services.api.environment.CAMPUS_VERIFICATION_ENABLED,
      "false",
    );
    // 模板里的开关只有被 compose 显式引用才会注入容器；未引用的键不进容器，
    // 因此不能把「写在 .env 里」当成「已生效」。此处锁定当前实际注入面。
    for (const key of [
      "INGESTION_ATTACHMENTS_ENABLED",
      "SENSITIVE_BUSINESS_ENABLED",
    ])
      assert.equal(
        config.services.api.environment[key],
        undefined,
        `${key} is not wired into the container; template comment must say so`,
      );
    // 磁盘告警门槛必须真的注入容器，否则写在模板里也只是死配置。
    assert.equal(config.services.api.environment.DISK_WARNING_MIB, "5120");
    assert.equal(config.services.api.environment.DISK_CRITICAL_MIB, "1024");
    // 生产项目名与代理段不会被覆盖，镜像来自 .env 模板而非宿主环境。
    assert.notEqual(config.name, "hehuoda-deploy");
    assert.equal(
      config.services.api.image,
      `hehuoda-local/api:${"b".repeat(40)}`,
    );
    assert.equal(
      config.networks.proxy.ipam.config[0].subnet,
      "172.29.228.0/24",
    );
  },
);
