# 单机容器部署与恢复

本说明对应共享部署基础设施及 Issue #143、#215、#227、#228。依据 [ADR 0011](adr/0011-android-h5-and-sicau-only-auth.md)，目标部署拓扑收敛为：

- `web` 容器（Nginx）：承载 `apps/uni` 的 H5（`/`）与 `apps/admin` 管理端（`/admin/`，#215 集成接入，不新增独立 Node 服务）；已放弃微信小程序，不部署任何小程序产物。
- `api` 容器（NestJS/Fastify）：承载 `/api/v1/`（生产环境不注册 `/docs` 与 `/docs-json` 且 Nginx 拒绝访问）。
- Android 签名 APK：由独立发布流程与 HTTPS 下载入口分发（M3 / #228），不内置于容器静态目录中或通过应用商店发布。

历史部署记录见下方 ADR 与既有 Issue；尚无对应阶段生产演练证据时，不能将流程描述为已经上线。

## 当前交付决策

TCR 推送的有限重试和状态诊断避免了无限等待，但最近一次 main 试运行仍连续超时，远端也没有目标 manifest。因此，新版本改由 SSH 直传已经通过真实镜像冒烟的归档包，免去新版本 API/Web 镜像依赖 GHCR/TCR。重复出现的层状态只是诊断线索，不能单独证明 TCR 服务端根因。

```text
质量检查 → 构建实际 API/Web 镜像并冒烟 → 保存镜像归档及清单
→ SSH 校验、传输与导入 → 数据库备份/迁移 → 更新应用及健康检查
→ 成功记录版本；失败恢复旧应用
```

CI 直接归档通过冒烟的 API 与 Web 两个镜像，Web 内含 H5 和管理端。artifact 按提交 SHA 和 CI attempt 命名，保留 **7 天**。清单绑定仓库、SHA、CI run/attempt、平台、归档 SHA-256 与字节长度、API/Web 完整标签及 image ID。服务器最多保留 **三个成功版本**（当前版和前两个成功版本）。新 CI 不再向 GHCR/TCR 上传镜像；旧镜像与 digest 清单保留供旧版本兼容恢复。PostgreSQL `17.10-bookworm` 仍是单独镜像依赖，缺失时显式准备，版本与数据卷不变。

## 主机准备与首次演练

目标主机为 Linux 单机，需 Docker Engine、Node `24.15.0`、Compose 插件（TLS 配置要求至少 `2.24.4`）、可运行 Docker 的部署用户、可写的项目目录及足够空间。Docker 组权限等价于主机管理权限。默认目录 `/opt/hehuoda` 由管理员预建，建议权限 `700`；`.env` 权限 `600`。部署程序只检查 `.env` 存在，不输出其内容。数据库/镜像仓库凭据只保留在服务器受控配置。

服务器目录大致如下：

```text
/opt/hehuoda/
  .env
  releases/<SHA>/<run>-<attempt>/  # artifact、目标 Compose 与受信控制器
  controller/<run>-<attempt>/      # 仅回滚时传输的受信控制器
  state/current.json              # 当前发布和最多三个成功版本
  state/first-attempt.json        # 首次启动前写入，保留未收尾的项目与数据库卷身份
  state/release.lock/
  state/logs/                      # 主机本地受控诊断
  backups/                         # 数据库备份，不随版本清理
```

首次手动运行 Deploy 时选择 `prepare`（默认动作），输入完整 40 位 SHA。工作流先验证产物来源及摘要，再通过严格主机验证的 SSH 检查服务器能力。1 MiB 随机探针和完整归档均使用 rsync over SSH，不回退 SCP。探针步骤上限 **2 分钟**、进程内部上限 **90 秒**；首次整包步骤 **25 分钟**、内部 **24 分钟**，唯一一次续传步骤 **15 分钟**、内部 **14 分钟**，间隔 **10 秒**。SSH 连接超时 **30 秒**；rsync 连续 **120 秒**无数据活动即退出，内部硬时限先发送 TERM、10 秒后仍未退出则终止整个本地传输进程组。原发布控制器内部上限 **20 分钟**、步骤 **22 分钟**；最终清理步骤 **2 分钟**；Deploy 总上限 **75 分钟**。不按短探针耗时推算整包时长。上传前在 runner 侧（发送方）启用 `net.ipv4.tcp_congestion_control=bbr`、`net.core.default_qdisc=fq` 与 `net.ipv4.tcp_mtu_probing=1`；内核不支持 bbr 时只记录 `phase=runner-tuning status=unavailable` 并继续，不阻断传输。

两次尝试复用同一份源文件与本次私有 staging，使用 `--partial-dir=.rsync-partial` 保留中断数据；不启用额外传输压缩、append 或 inplace 模式。只支持同一次工作流内续传：重试前保留半成品，整个任务失败或取消后清理，不跨运行缓存。两次上传即使客户端返回失败，也必须检查最终文件的长度与 SHA-256；完整才解包交付，不完整或损坏则以完整性错误停止。目标发布目录存在时拒绝覆盖。公开日志只输出白名单数字进度、逻辑速率、耗时及新传/复用字节；原始 stdout/stderr 仅存私有临时文件，不公开地址或路径。逻辑进度不能当作网络发送字节统计，失败时没有完整统计会显式标记。

`prepare` 不运行迁移、不替换服务、不推进成功历史。记录并比较演练前后 API/Web 容器、镜像 ID、健康状态与 `current.json`，确认当前服务不变。只有演练通过后，维护者才开启 `DEPLOY_ARCHIVE_ACTIVATE=true`，并以 `deploy` 显式部署同一 SHA/artifact。该开关初始关闭。首发验证通过后，后续 main CI 成功才允许自动归档更新；原 `DEPLOY_ENABLED` 语义及当前值保持不变。

## CI 与产物消费

`CI` 保留契约生成、类型检查、构建、单元/集成/e2e、部署测试及实际镜像冒烟。主分支完整检查要求质量检查、镜像冒烟和归档清单上传全部成功。默认工作流没有 GHCR/TCR 发布任务和包写权限。Deploy 必须核验 artifact 来自本仓库对应 SHA 的成功 main CI，包括 run、attempt、任务成功状态、有效期和 manifest 字段；错误来源、摘要、平台或 image ID 都拒绝部署。后续传输重试使用同一 artifact。

Deploy 的新控制器来自受信 main 提交；目标 SHA 只提供与该版本配套的 Compose、Nginx/TLS 配置和清单。旧目标版本自己的控制器不能读取新版本状态，不能将其作为新控制器使用。API/Web 通过本地导入镜像运行，Compose 禁止自动拉取与现场构建。数据库镜像独立检查，不因应用归档切换而改变版本或数据卷。

自动工作流仅处理未过时的 main SHA；过时任务跳过。手动入口提供 `prepare`、`deploy` 和 `rollback`：

- `prepare` 只导入并验证，默认动作。
- `deploy` 要求激活开关开启，执行原有备份、迁移、更新、健康与公开入口检查。
- `rollback` 必须指定准确 SHA，并通过旧有授权与镜像身份校验。

需要手动补跑 main CI 时，在已登录且有工作流运行权限的维护机执行：

```bash
gh workflow run ci.yml --repo HeHuoDa/HeHuoDa --ref main
gh run list --repo HeHuoDa/HeHuoDa --workflow ci.yml --branch main \
  --event workflow_dispatch --limit 5 \
  --json databaseId,headSha,status,conclusion,url
```

部署前确认 run 的 SHA 和成功结论，并从同一 run 下载该 SHA 的 `release-archive` artifact（内含 `images.tar.gz` 与 `release.json`）。手动部署入口按动作显式调用：

```bash
gh workflow run deploy.yml --repo HeHuoDa/HeHuoDa --ref main \
  -f sha=<完整 40 位 SHA> -f action=prepare
```

`action` 取 `prepare`（默认）、`deploy` 或 `rollback`。`rollback` 只传输受信控制器，不要求 GitHub artifact 仍然存在。CI 成功仅代表部署包可用，并不能证明已连接服务器或已上线。

| 类型     | 名称                                        | 用途                                   |
| -------- | ------------------------------------------- | -------------------------------------- |
| Variable | `DEPLOY_ENABLED`                            | 沿用现有自动部署总开关及原值           |
| Variable | `DEPLOY_ARCHIVE_ACTIVATE`                   | prepare 真实演练通过后由维护者显式开启 |
| Variable | `DEPLOY_PATH`                               | 主机目录，默认 `/opt/hehuoda`          |
| Variable | `DEPLOY_TLS`、`DEPLOY_PUBLIC_URL`           | 原有 TLS 模式及公开入口检查地址        |
| Secret   | `DEPLOY_HOST`、`DEPLOY_PORT`、`DEPLOY_USER` | SSH 主机、端口和部署用户               |
| Secret   | `DEPLOY_KNOWN_HOSTS`                        | 经独立可信渠道核验的主机指纹           |
| Secret   | `DEPLOY_PASSWORD` 或 `DEPLOY_SSH_KEY`       | 两种 SSH 认证方式之一                  |

`DEPLOY_KNOWN_HOSTS` 必须包含目标主机与端口对应的已核验公钥，支持哈希条目及行尾注释。OpenSSH 只使用本次私有信任文件并启用 `StrictHostKeyChecking=yes`，不扫描增加信任、不使用全局信任文件、不自动更新主机密钥。移除旧 SCP Action 专属的算法排名和 fingerprint 参数；rsync 的私有 SSH 包装脚本复用认证、端口与保活，传输时保留 `-T` 并去掉会关闭协议输入的 `-n`，普通远端控制命令仍使用 `-n`。Secrets 不得出现在聊天、Issue、PR 或截图。

## 成功历史、更新失败与回滚

`state/current.json` 记录当前成功版本和最多三个成功版本的历史，保存完整 SHA、交付类型、受管版本目录、有效配置指纹、镜像引用与身份。只有应用健康及公开检查通过后才原子推进。首次迁移必须根据实际运行状态验证并纳管，目录存在不能证明部署成功。

更新前校验旧版本配置指纹、项目/数据库服务、数据卷、网络及运行镜像身份。归档及镜像校验失败时不执行迁移或应用替换；只有全部前置校验通过才进入数据库备份、隔离恢复验证、迁移和应用更新。更新后健康检查失败会尝试按旧配置和旧镜像恢复应用，并报告恢复结果；应用回滚**不自动降级数据库**。数据库结构兼容性仍须单独评估，单实例替换可能短暂中断。

包在 GitHub 过期后，可用服务器保留的三个成功版本按准确 SHA 显式回滚。回滚前验证历史配置及本地镜像身份；旧 digest 版本继续兼容原供应路径。版本既不在服务器保留历史、artifact 也不可获取时明确失败，不重建相同 SHA 冒充原产物。发布成功后，只清理成功历史中登记且路径通过校验的过期项目资源；失败部署不淘汰回滚目标，不删除数据库备份，不执行全局 Docker prune，不触碰未纳管目录。

新受信控制器与目标版本配置分离：以新控制器解释 `current.json`，使用目标版本的 Compose/Nginx/TLS 配置启动对应镜像。旧 `current.json` 若只有单个 previous SHA，先核实真实运行容器、镜像、历史配置和清单；不能把目录直接列为成功历史。证据不足时维持当前应用并停止自动更新。

候选版本的镜像冒烟检查 `/admin/`，历史镜像按该版本的 H5 和 API 健康契约恢复。若共享 `.env` 的 `ADMIN_ALLOWED_ORIGINS` 从空值调整为正式 Origin，旧版本的 Compose 也会读取新值，可能改变已登记的有效配置指纹。变更前在隔离环境用历史版本目录和计划配置比较指纹。如果漂移，停止常规发布，先审阅主机维护方案，核实当前运行配置、数据库与备份，以及历史版本的可恢复性。保留配置指纹门禁与历史记录。

## HTTP 与 HTTPS

### 统一身份认证、管理端与 Android 环境变量配置

服务器 `.env` 与开发机 `apps/api/.env` 分别维护，禁止整份覆盖服务器配置；保留服务器数据库、端口、镜像和网络参数。按 `deploy/.env.example` 配置川农核验/登录开关、学期（`CAMPUS_TERMS`）、独立 32 字节随机数密钥（`CAMPUS_SUBJECT_HMAC_KEY`、`CAMPUS_PROFILE_KEYS`）及管理端精确 HTTPS 来源 `ADMIN_ALLOWED_ORIGINS`（只含协议、主机与必要端口，**不包含 `/admin/` 路径与通配符**）。`WECHAT_LOGIN_ENABLED` / `WECHAT_APP_ID` / `WECHAT_APP_SECRET` 为历史遗留字段，将在 #223 下线，禁止在现期部署中启用。

已有绑定或加密资料时必须保留原 HMAC 与资料键，不得直接重生成。配置文件通过已验证主机指纹的 SSH/SFTP 传输并保留 `600` 权限，不进入 Git、镜像、命令参数或日志。Compose 仅向 API 显式注入受控变量；配置生效需重新创建 API 容器，`restart` 不会更新容器环境。

- **网络分段与可信代理（#227）**：`compose.deploy.yaml` 将容器网络拆分为 `proxy`（`web` 与 `api`，`web` 固定 `PROXY_WEB_IP`，默认 `172.29.227.10`，子网 `PROXY_SUBNET` 默认 `172.29.227.0/24`）和隔离的 `internal`（`internal: true`，`api` 与 `db`）。`API_TRUSTED_PROXY_CIDRS` 显式注入 `api`，且 `validateDeploymentConfig` 强制要求单机宿主网段（`/32` 或 `/128`）并覆盖 `web` 固定代理地址；Nginx 在 `/api/` 使用 Docker 内嵌 DNS `resolver 127.0.0.11` 与 `$remote_addr` 覆盖 `X-Forwarded-For`，避免重建 `api` 后出现 502。
- **非秘密配置快照与受控维护入口（`deploy/maintain.mjs`）**：共享 `.env` 只保留秘密与基础设施默认值；`ADMIN_ALLOWED_ORIGINS`、`H5_ALLOWED_ORIGINS`、`API_TRUSTED_PROXY_CIDRS`、`PROXY_SUBNET`、`PROXY_WEB_IP` 会作为完整非秘密 `settings` 快照（未设置项显式冻结为 `""`）按 `SHA + 配置指纹` 保存在 `state/current.json` 与 `history`（新版本常规发布自动继承当前生效快照；历史无快照版本仍按原共享 `.env` 渲染，不受执行终端残留同名环境变量污染）。涉及网络拓扑变更或同 SHA 启用允许来源时，**禁止**手工修改 `current.json` 或绕过指纹门禁，应使用 `deploy/maintain.mjs`：
  - 只读预检：`node deploy/maintain.mjs preflight --sha <40位SHA> [--release-dir <版本目录>] [--proxy-subnet <CIDR>] [--proxy-web-ip <IP>] [--trusted-proxy <IP/32>] [--admin-origins <精确HTTPS来源>]`（校验完整 Compose 差异仅限 `default` ↔ `proxy`/`internal`、核对渲染后子网/宿主路由无冲突与本地镜像存在，且不拉取镜像、不写诊断日志、不加锁、不变更容器，输出校验后的脱敏 JSON）。
  - 自动采集开关：先部署含中午 12:00 调度的新版本，再对当前 SHA 执行 `preflight` 和 `apply`，两个动作均加上 `--ingestion-enabled true`。维护会记录开关及配置指纹，后续常规发布继承生效快照；关闭时传 `false`。没有此字段的旧快照继续读取对应共享环境文件。栏目核验、来源启用和首轮运行须单独核对。

  - 持锁应用：`node deploy/maintain.mjs apply --sha <40位SHA> [同上参数]`（持有 `state/release.lock` 并在 `state/maintenance.json` 记录阶段，拒绝带 `ADMIN_ALLOWED_ORIGINS` 运行在未隔离 `default` 拓扑或未清理 `maintenance.json` 时继续；先核对运行中 `db` 镜像/卷，并在**任何容器创建之前**完成 Stage 1 渲染、`ADMIN_ALLOWED_ORIGINS` 空值断言、Stage 1 与目标配置除允许的 `ADMIN_ALLOWED_ORIGINS` 外完整一致校验（含 `services.db` 的 `PGDATA`/镜像/环境/入口/命令/卷/网络与顶层 `volumes`/`networks`），以及基于实际 Stage 1 渲染模型的数据库卷门禁（备份验证会启动隔离还原容器，因此渲染门禁与卷门禁均早于备份）；随后执行隔离备份恢复校验；换 SHA 或拓扑变化时先在 `ADMIN_ALLOWED_ORIGINS=""` 状态完成 `db`/`api`/`web` 切换、隔离探针与健康校验，再重建 `api`、`nginx -s reload` 开启允许来源并复验 Origin 门禁与镜像身份，全部通过后原子推进 `current.json` 并清理阶段日志；每次发出 `docker compose up` 前置标记变更已开始，若 `up` 失败，先比对容器 ID、镜像、运行状态、健康状态和网络身份/端点（含 `EndpointID` 与 IP）。同一健康 `db` 的 `StartedAt` 单独变化时保留该容器；应用容器发生替换、端点变更或健康劣化（含停止）时恢复受影响服务，纯重启不视为受影响；仅恢复 API 后重载 Nginx。证据不足时保守回滚。删除本次日志前复验旧拓扑、固定代理 IP、镜像身份和隔离，归属明确且没有端点的多余网络可清理；未变更时保留前一操作留下的日志；而未通过前置门禁或备份失败（未发出任何 `up`）时不触发旧栈重建）。
  - 跨拓扑/同 SHA 回滚：存在待处理日志时按日志精确恢复，可省略参数：`node deploy/maintain.mjs rollback`（控制器直接取 `priorRecord` 与 `journal.priorSha` + `journal.priorHash` 作为目标，不依赖或展开 `history`）；显式写法为 `node deploy/maintain.mjs rollback --sha <journal.priorSha> --config-hash <journal.priorHash>`，显式值与日志不一致会被拒绝。无日志时用 `node deploy/maintain.mjs rollback --sha <保留历史SHA> [--config-hash <64位配置指纹>]`；同 SHA 存在多个配置指纹时必须传 `--config-hash`，未传时控制器直接拒绝并列出可用指纹（不在无日志情况下猜测）。（校验目标版本指纹与镜像身份、核对运行容器与 `maintenance.json` 中断阶段——若 `db` 容器缺失且存在中断日志则先通过命名数据库卷门禁按目标拓扑恢复 `db` 再备份；若 `db` 运行中且发生拓扑变化，则在备份之前先通过命名数据库卷门禁——随后按 `db → api/web` 还原旧网络/配置，只清理确定归属本项目且零端点的未使用受管网络，不自动降级数据库）。常规 `delivery.mjs`（`prepare` / `deploy` / `rollback`）在准备锁阶段同样执行已提交维护日志对账、待清理队列重试（保护在途候选）与现有数据库卷存在/归属校验（早于任何镜像拉取或归档导入）；其中 `delivery prepare` 完成校验、待清理重试与镜像准备后即释放 `state/release.lock`，而 `delivery deploy` / `delivery rollback` 在整个准备与激活（`release`）期间持续持有同一把 `state/release.lock` 直至提交或失败收尾后才释放，消除准备与激活之间的锁间隙（独立调用 `release.mjs` 仍自行加锁/解锁）。`delivery.mjs rollback <SHA> [--config-hash <64位配置指纹>]` 也已前置核对目标版本配置指纹，并在后续 `release` 持锁**之后**复核 `expectedPriorJson` 未漂移（含空基线并发冲突）；跨网络拓扑变化仍须走 `maintain.mjs rollback`。
  - 中断恢复：维护日志（`maintenance.json`）与 `current.json` 共同携带同一次维护操作的唯一 ID（`maintenanceId`，仅接受非空字符串），三个中断窗口分别处理：
    - **提交前中断**（`current.json` 未推进）：`release.lock` 会阻止并发发布，`maintenance.json` 保留中断阶段（阶段记录缺失 `targetSha`/`targetHash` 时对账同样保守判为未提交）、`current.json` 仍指向旧版本（且在清理前会阻止直接重新 `apply` 或常规发布）；排查容器实际网络、原数据库卷与现场安全后移除 `release.lock`，再按日志的精确 prior 恢复：省略 `--sha`/`--config-hash` 时控制器取 `journal.priorSha` 与 `journal.priorHash`，显式传入与日志不一致的值会被拒绝；恢复按核验后的日志与容器实际拓扑还原并清除 `maintenance.json`，确认恢复后再重新发起 `apply`。此窗口的恢复凭据不会在对账阶段被删除，包括回滚目标与当前 `current.json` 同 SHA 同配置指纹的情形：每次 `rollback` 接管都会新建本次操作 ID，旧日志 ID 只能写作 `takenOverFromId` 供追溯，不参与对账。
    - **提交后中断**（`current.json` 已原子推进、只差删除日志）：下次 `maintain`（`apply`/`rollback`）、`release` 或 `delivery` 持锁后会自动对账并清理残留日志，通常无需手工干预；若残留目录锁 `release.lock` 仍在（进程在提交后、释放锁前被杀或因目录非空解锁失败），解锁失败会单独报告锁路径、残留条目与状态是否已提交，并保留原始错误链；须先确认锁主进程已退出并核销该目录，才能重新获取锁并推进。
    - **元数据损坏**（`maintenance.json` 或 `current.json` 无法解析、字段缺失）：`apply`、`release`、`delivery` 三个入口按 fail-closed 拒绝，**不得直接重跑 `apply`**；须先人工核验容器实际拓扑与运行镜像，再按上述 `rollback` 流程恢复。`rollback` 本身可接管缺 `targetSha`/`targetHash`/`maintenanceId` 的合法历史快照或日志，且在存在合法 `maintenance.json` 时忽略损坏的 `history` 字段（回滚提交时剔除 `null`/无 SHA 条目并打印告警，不把 `{}` 写入历史）：缺失的 `current.json` ID 只是让对账判为未提交，恢复后仍会写入新 ID；只有元数据无法解析或与当前状态矛盾（`priorSha`/`priorHash` 不符）才必须先人工重建。退役清理会整体保护目录和镜像。SHA 与规范目录均匹配保留记录的项继续由成功历史管理，可移出待清理队列。同 SHA 的独立目录按实际路径区分。其他退役项若因目录重叠、共享镜像或在途候选暂缓，或清理失败，会告警并尝试原子记录到 `state/retention-pending.json`。下次 `release`、`maintain` 或 `delivery` 持锁后重试，仍受保护的项会留在队列。

    对账判定以 `targetSha`、`targetHash` 与 `maintenanceId` **三者同时一致**为已提交，任一项缺失或类型不符即保守判为未提交并保留日志。提交后日志清理失败时，`current.json` 已是新状态，控制器会报告已提交并保留恢复线索。退役清理是辅助操作，解析部署根目录及待清理队列的读写删除 I/O 失败只告警（`io-error`），合法数组以外的内容告警（`corrupt-pending`），现有队列保留供人工核查。队列不存在视为空，根目录无法解析或写队列失败时，新退役项可能来不及入队。合法数组内格式或归属不明的项原样保留，其他项处理后文件可能被重写。主状态文件与维护日志采用严格校验。

    自动回滚和常规维护用 `--no-deps` 启动 `api`/`web`，`db` 通过独立的受管命名卷门禁启动。有效 `PGDATA` 优先取渲染配置的显式值，否则使用已知版本的 Docker 官方镜像默认值。官方 PostgreSQL 17 默认 `/var/lib/postgresql/data` 并在该处声明镜像卷。17 使用父目录卷时须显式将 `PGDATA` 放在 `/var/lib/postgresql` 下且避开 `/data` 子树，例如 `/var/lib/postgresql/17/docker`，这时无关的默认匿名 `/data` 挂载可共存。官方 PostgreSQL 18 默认 `/var/lib/postgresql/18/docker`，使用 `/var/lib/postgresql` 父目录卷。18 及以上的默认路径随主版本变化。参见 [PostgreSQL 官方镜像的 PGDATA 说明](https://github.com/docker-library/docs/blob/master/postgres/README.md#pgdata)。

    渲染模型和现场都按区分大小写的 POSIX 路径归一化，要求受管命名卷覆盖整个 `PGDATA`。挂在其祖先或内部的额外卷、绑定挂载和 tmpfs 都会导致拒绝，例如为 `PGDATA=/var/lib/postgresql/data/cluster` 单独挂载 `cluster/base`。此外，`db` 服务声明 `volumes_from` 或 `extends` 会被 `validateDeploymentConfig` 与 `resolveDatabaseVolume` 拒绝，必须改为显式 `volumes` 挂载受管命名卷；无论首次安装还是续发（含 `maintain.mjs` `up db`），在 `up db` 启动后、备份/迁移/提交之前都会再次复核实际容器 `Mounts` 与 `PGDATA`。现场发现 `db` 后须能解析唯一容器对象和 `Mounts`，且 `Config.Env` 中的实际 `PGDATA` 和预期路径一致。卷名可由 `volumes.database.name` 指定。各门禁与启动间仍有外部 Docker 操作窗口，`release.lock` 协调本仓库入口。重建与发布门禁如下。
    1. **`maintain.mjs` `convergeStack` 的 `moveDb` 分支**（正向跨拓扑 `apply`、运行中 `db` 的跨拓扑 `rollback`）：先在 `runBackup` 之前基于实际要执行的渲染配置（Stage 1 为校验一致后的 `stage1Config`）执行目标命名卷存在与项目归属校验，再在紧邻 `up db` 之前按同一渲染模型复验（缩小备份与启动间窗口，但非跨进程原子保证），`up db` 启动后立即复核实际容器 `Mounts` 与 `PGDATA`，任一步失败均中止且不进入自动回滚（一旦发出 `up` 命令则视为已开始变更）。
    2. **`maintain.mjs` 手工回滚 `db` 缺失恢复分支**（`!dbAlive`）：必须存在合法 `maintenance.json`，在 `up db` 与 `runBackup` 之前先校验目标配置解析出的命名卷存在且归属本项目，否则中止。
    3. **`maintain.mjs` 自动回滚 `moveDbBack` 分支**（提交前且已开始容器变更后的失败恢复）：若现场 `db` 缺失、停止、健康检查异常、容器或镜像身份变化、网络端点/拓扑漂移，或现场无法核验，在 `up db` 之前先校验原配置解析出的命名卷存在且归属本项目，启动后同样复核实际容器 `Mounts`，否则中止并保留 `maintenance.json` 与备份。
    4. **常规发布与交付准备**：数据库命名卷只支持 Docker 默认持久目录，`driver` 省略或设为 `local`，`driver_opts` 省略或留空。拒绝 tmpfs、named bind、NFS、CIFS 及所有其他驱动选项。DB 服务的挂载不得设置非空 `volume.subpath`，现场容器也按同一规则检查子路径。卷现场检查要求 `Driver=local`、`Options=null` 或空对象，并核对 `com.docker.compose.project` 归属。
    5. **首发与重试**：无 `current.json` 时，`prepare` 与 `release` 都检查候选项目的容器和解析出的数据库卷。仅针对该卷的 Docker 精确不存在响应允许创建。探测失败、卷归属或驱动不符均停止。无容器但已有归属一致的卷时，发布必须先备份并验证恢复，再迁移，即使当前查询得到零张表。出现容器而缺少首次尝试记录时进入[显式接管流程](#显式接管流程)。首次 `up db` 前持锁原子写入 `state/first-attempt.json`，包括项目、卷名、SHA、候选及 DB 配置指纹、开始时间。已有记录时要求项目、卷名及 DB 配置指纹一致，仍执行卷与容器检查。损坏的记录阻止发布。提交成功后删除记录。失败后只有确认三个服务均无容器且卷不存在时才删除，其他情况保留供核对。
    6. **续发**：在镜像准备前、紧邻 `up db` 前核对既有卷归属与驱动，并在启动前核对现有 DB 容器的实际卷。首发和续发都在启动后、备份或迁移前复核卷和激活容器的实际挂载与 `PGDATA`。在 Docker 中完成卷探测和启动是两个操作，`release.lock` 的保护范围是本仓库控制器入口。
- **Android APK 与 H5 API 基址**：H5 由 Nginx 同源 `/api/v1/` 代理并提供静态回退，`/admin/` 深路由回退至管理端 `index.html`（静态资源缺失返回 404，#215 验收）。**Android APK 正式构建的 `VITE_API_BASE_URL` 必须是服务器完整 HTTPS API 地址**（禁止关闭 TLS 校验或使用相对地址）；正式 APK 通过独立 HTTPS 入口分发并校验 SHA-256 摘要（#228）。

HTTP 测试与正式 HTTPS 分开验收。证书置于主机受控目录，通过 `.env` 的 `TLS_CERT_DIR`、`HTTP_PORT`、`HTTPS_PORT` 配置；Deploy 使用 `DEPLOY_TLS=true` 与 HTTPS 的 `DEPLOY_PUBLIC_URL` 选择 TLS Compose。Nginx 挂载证书只读，以 TLS 1.2/1.3 终止 HTTPS 并将 HTTP 308 跳转。证书在镜像外申请和续期，禁止把私钥烘焙进镜像。续期后先运行 `nginx -t` 再 reload 并检查公开入口；不以跳过 TLS 校验或自签证书代替正式验收。

### 管理端候选版本与实站验证

Web 镜像内的 H5 入口为 `/usr/share/nginx/html/index.html`，管理端入口为同一目录下的 `admin/index.html`。HTTP 与 TLS 共用应用路由规则。`/admin` 跳转到 `/admin/`，管理入口及深链 HTML 使用 `no-store`。带内容哈希的资源长期缓存，缺失资源返回 404。

1. 获准操作实站后，先确认 #58 的正式域名、可信证书与管理员条件，按 #227 核对正式开放的网络与可信代理前置，并按 #143 确认归档接收路径。使用已过镜像冒烟的同一提交 SHA 的归档，记录 SHA 和两镜像身份。
2. 通过现有发布流程准备、校验并激活。运行 `nginx -t`，核对跳转、管理入口与深链刷新、HTML 缓存头、资源 404，确认 H5 和公开 API 仍可用。
3. 核对管理员是否已存在。需初始化时按[认证说明](admin-auth.md#初始化与配置)使用已迁移的当前 API 容器和交互终端，确认创建审计。
4. 在管理端登录，创建受控测试比赛草稿。在独立匿名窗口核对 H5 首页无此记录、详情不可见。发布后复查首页和详情，隐藏后再次核对两处不可见。退出后刷新管理深链，确认要求重新登录。
5. 保留脱敏证据和部署 SHA，记录发布、隐藏和退出结果，结束时确认测试项保持隐藏。

## 数据库备份与日常运维

发布更新前执行 custom-format `pg_dump`，备份完整写入且通过隔离恢复校验后才继续。恢复校验在新建、无网络、独立匿名卷的临时 PostgreSQL 容器进行；失败阻止迁移和更新。备份不会随版本清理，也不会自动恢复到生产。持久卷不能替代异机备份；异机存储及灾难恢复须单独实际验证。需要业务关系级核对（人工修正、审核、映射、正式发布与保留期内字节哈希）时，用 `deploy/integrity.mjs` 的 `readBusinessIntegrity()` 读取源库摘要，作为 `verifyBackup(file, { integrity })` 的参数传入（该模块无命令行入口，需在运维脚本中调用，详见 [capacity-and-recovery.md](capacity-and-recovery.md)）；省略时仍为四类计数门禁。

### 显式接管流程

1. 暂停自动发布和外部 Docker 变更，确认无持锁的控制器。保留现有容器、卷、备份、控制器状态目录及 `first-attempt.json` 副本。检查 Docker daemon、Compose 项目、DB 容器挂载、现场 `PGDATA`、真实命名卷及其归属与驱动。若存在多个候选数据库，核对业务数据和最近有效备份，确认唯一的数据来源后才继续。
2. 从现场应用容器和受信留存清单确定已运行且健康的 exact 40 位 SHA。核对 API/Web 的镜像引用与镜像 ID、交付类型、绝对受管发布目录、TLS、公开地址和归档制品平台。用该目录与实际生效配置（含原 settings 快照，若有）渲染 Compose，使用 `deploy/release.mjs` 的 `configurationHash` 计算配置指纹。校验项目、DB 卷、健康接口和公开入口，并先完成数据库备份与隔离恢复验证。只有部分栈、SHA 不明、配置或数据证据不足时，先由维护者按审核过的恢复方案恢复到可验证的健康版本，再建立发布记录。
3. 持有 `state/release.lock` 并再次确认现场与记录一致后，使用 `deploy/journal.mjs` 的 `writeAtomicJson` 创建缺失的 `state/current.json`。记录经核实的 `sha`、`releaseDirectory`、`delivery`、`images`、适用的 `imageIds` 和 `platform`、`configurationHash`、`tls`、`publicUrl` 与适用的 `settings`，同时保存 `deployedAt`、`previous: null` 和空 `history`。用同一配置回读记录并复查镜像与健康，归档和清除已核销的 `first-attempt.json`，再释放锁并恢复自动发布。已有有效发布记录的恢复使用维护入口的回滚流程。

运行时迁移 CLI 位于 API 镜像。手动维护使用当前成功版本记录的 SHA、镜像与 Compose 目录；不要从当前源码推断历史配置或手工改写 `current.json`。停机使用同一环境配置执行 Compose `stop` 或 `down`；禁止对现有环境使用 `down --volumes`、`volume prune` 或删除数据库目录。进程存活与就绪分别检查 `/api/v1/health` 和 `/api/v1/health/ready`。

容量度量、30 天清理边界与隔离备份恢复的现行操作见 [capacity-and-recovery.md](capacity-and-recovery.md)。

H5（`/`）与管理端（`/admin/`，#215）由同源 `/api/v1` 提供，静态资源缺失返回 404，API 保持 JSON 错误响应；不启用旧 `apps/web` 作为另一套常态用户端。Android 签名 APK 使用完整 HTTPS API 地址，其打包、真机验收与 HTTPS 分发分别由 #219、#226、#228 承接；容器发布与异机恢复演练、运维责任矩阵按 #143/#227 执行。

## 本地验证与未验收事项

### 2026-10-24 首次真实归档演练

针对 `f951f263bed8c0b34061f2d08a6c25b3963a6e09` 的 [prepare #40096153574](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40096153574) 已完成 runner 上的产物来源与摘要验证，但 129,390,874 字节的 SSH payload 首次传输约 609 秒后超时，第二次尝试期间人工取消。日志没有进入镜像导入或部署控制器，因此未执行数据库迁移、应用替换或成功历史推进；归档激活开关保持关闭。这次结果证明当前传输未通过，不足以判断网络带宽、接收端 I/O 或其他链路因素的具体根因。

[prepare #40102263453](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40102263453) 在 SSH 基础检查通过后，1 MiB 标准输入上传探针 60 秒未成功完成；没有开始完整归档传输、镜像导入或应用更新。该结果仍不足以确定带宽、客户端或远端 SSH 会话的具体根因。之后改用同款 SCP Action 进行小包预检及完整包传输；两仓库目标服务器不同，不能以 iot-pillot 成功证明本项目的目标链路可用。失败或取消后始终尝试清理本次暂存目录与 runner 本地包；不删除已验证版本或其他尝试的目录。前置检查、远端元数据查询与应用操作继续分别限时，控制器只公开固定错误类别、操作和退出码，原始 SSH stderr 不上传公开 artifact。

### 2026-10-25 SCP 成功与后续超时

[prepare #40159311556](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40159311556) 在第一次上传超时后第二次成功，129,431,856 字节 payload 通过校验并导入镜像，日志确认 `application_unchanged=true`。[后续 Deploy #40176834118](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40176834118) 的探针通过，但两次完整上传均达到 10 分钟上限，最终接收校验失败，未执行交付。它们说明链路存在波动、从头重传会浪费已传数据；没有证明服务器双向均限于 3 Mbps。rsync 的目标是复用中断数据和提供可观察性，不保证任意降速下都能完成。（带宽范围与限制点已由下节实测确认。）

### 2026-10-25 跨境链路实测：Deploy #40187609506 根因

[Deploy #40187609506](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40187609506)（main `860ebae`，`action=prepare`）失败在「Verify the received archive before extracting it」：`exit_code=42 category=integrity-mismatch`。完整性错误是结果而非原因——1 MiB 探针耗时 51 秒（20.5 kB/s）；首次整包在内部 24 分钟上限内只推进 26,935,296 字节（18.6 kB/s）；续传在内部 14 分钟上限内推进到 42,168,192 字节（18.0 kB/s，占归档 32%）；两次均以 `exit 124` 超时结束，远端只剩半成品，长度与 SHA-256 校验必然失败。按实测速率推算，129,453,135 字节（123.45 MiB）需要约 2 小时，两次预算合计 38 分钟最多推进约 41 MiB。

2026-10-25 20:35–20:50（UTC+8）在维护机与目标主机上完成只读实测，结论如下。

| 路径                       | 方向 | 单流                       | 备注                          |
| -------------------------- | ---- | -------------------------- | ----------------------------- |
| 维护机 → 目标主机          | 上行 | 8 MiB 5.75 MB/s            | 部署方向                      |
| 腾讯云镜像站 → 目标主机    | 下行 | 115.8 MB/s                 | 国内基线                      |
| Cloudflare → 目标主机      | 下行 | 257 kB/s（短测 1.70 MB/s） | 其他国际源对照                |
| GitHub codeload → 目标主机 | 下行 | 31.1 kB/s                  | 4 并发 87–105 kB/s（约 3 倍） |
| GitHub 资产 CDN → 目标主机 | 下行 | 13.2 kB/s                  | —                             |
| GitHub runner → 目标主机   | 上行 | 16.9–20.5 kB/s             | 即 #40176834118 与本次失败    |

- 排除服务器侧整形：`tc -s qdisc` 只有 `mq` 与 `fq_codel`，无 tbf/htb，`dropped 0 overlimits 0`；`iptables -t mangle` 全为 ACCEPT；nft 只存在云镜防火墙针对个别来源 IP 的 SSH 拒绝规则。整轮实测中 `TcpRetransSegs` 未增长。
- 排除服务器带宽上限：同一时段同一主机从国内镜像站取得 115.8 MB/s、从维护机接收 5.75 MB/s；此前「服务器是否双向限 3 Mbps」的疑问据此关闭。
- 限制点在 GitHub/Azure 与目标主机之间的跨境路径：单条 TCP 流 13–38 kB/s，并发近似线性放大（4 流约 3 倍），属每流受限而非总量封顶；到 github.com 的 TCP 建连 122 ms、TLS 249 ms。
- 与传输实现无关：08:29 的 SCP 实现（#40176834118）与本次 rsync 实现、两个不同 runner，测得同一量级速率。

据此确定后续方向，均尚未实施、未验收：

1. 发送端网络调优：部署方向由 runner 发送，可试 `net.ipv4.tcp_congestion_control=bbr`（runner 内核含 `tcp_bbr` 模块），必要时加 `net.ipv4.tcp_mtu_probing=1`；目标主机只作接收方，改其拥塞控制对该方向无效。
2. 多流或分片传输：实测 4 流约为单流 3 倍，8 流尚待实测（粗估 11–15 分钟完成 123 MB）。
3. 减小跨境载荷：按镜像层内容寻址只传变化层、在目标主机侧构建，或改走实测更快的路径（Cloudflare 单流快 10–50 倍）。国内镜像仓库仍要经过同一跨境段，不能据「国内」推定更快。
4. 失败要快、要准：当前实现不跨运行续传，收尾清理会删除半成品，慢链路下重跑仍从零开始；是否需要中止应基于同一传输的累计进度，而不能用单次探针判定——同日实测中探针 17–20 kB/s 的两次整包无法完成，但另一次探针约 17 kB/s 的运行整包曾达 456 kB/s，启用 bbr 后探针 80 kB/s 而整包 1.56 MB/s。

本轮实测只做只读探测，未改变部署变量、凭据、激活开关、服务器配置或工作流，也未执行镜像导入与应用替换。

### 2026-10-25 发送端拥塞控制验证：prepare #40198449493 成功

[prepare #40198449493](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40198449493) 在 runner 侧启用 `net.ipv4.tcp_congestion_control=bbr`（含 `net.core.default_qdisc=fq` 与 `net.ipv4.tcp_mtu_probing=1`）后，对同一 SHA（`860ebae`）与同一载荷（129,453,174 字节）一次通过：1 MiB 探针 13 秒（同日 cubic 为 51 秒与 62 秒），整包首次尝试 83 秒传完（约 1.56 MB/s；cubic 为 24 分钟仅推进 26.9 MB，约 18.6 kB/s），接收校验与镜像导入均成功、`application_unchanged=true`，作业总耗时 2 分 45 秒。日志记录了调优前后的取值：`status=before cc=cubic qdisc=fq_codel mtu_probing=0` → `status=applied cc=bbr qdisc=fq mtu_probing=1`。

该结果与上一节的实测结论一致：链路有余量，是单个 TCP 流被丢包压死；发送端不再把丢包当作拥塞信号后，同一路径的单流速率提升约两个数量级。调优步骤位于 `scp.sh setup` 之后、探针之前，只改 runner 本地的内核参数，不改传输实现、限额、变量、凭据或服务端配置。

边界：本次只做了单次运行，发送端三项设置同时生效，未单独区分各自贡献；同一链路在上午曾用 cubic 取得 456 kB/s，因此仍需重复验证以排除链路波动（例如再跑 1–2 次 `prepare`，或做同一次运行内的 cubic/bbr 对照）。本次探针速率与整包速率再次明显不一致（80 kB/s 对 1.56 MB/s），进一步说明不能用探针推算整包时长。

### 2026-10-25 首次真实归档发布成功（UTC 15:57–16:01）

[Deploy #40209410441](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40209410441)（`action=deploy`，目标 `9b7b50da2d66856306bf38f244cc3ab81c5b6393`）是归档直传流水线第一次完成真实生产发布，全程 3 分 06 秒：1 MiB 探针 8 秒，129,459,755 字节整包**首次尝试 89 秒**传完（约 1.45 MB/s），随后接收校验、镜像导入、`prepare` 复核（`application_unchanged=true`）、迁移前备份校验、数据库迁移、应用替换、健康与公开入口检查依次通过，最终输出 `Deployed and verified`；`state/current.json` 推进到该 SHA，api/web 容器运行 `hehuoda-local/{api,web}:9b7b50d…` 且健康。

同一晚两次真实发布失败（[#40203110005](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40203110005) 目标 `9e0a154`、[#40204895346](https://github.com/HeHuoDa/HeHuoDa/actions/runs/40204895346) 目标 `e027ada`）都发生在 `verifyPublicApplication`：候选版本切上去、容器内检查与迁移前备份校验全部通过之后，公开入口检查单次判定失败并触发回滚（生产保持旧版本、`current.json` 未推进）。用候选镜像起临时容器实测，四个检查项的响应与现网一致，说明失败是容器重建瞬间公网路径的瞬时不可达，而该检查当时是四类检查中唯一没有重试的。修复见 [PR #160](https://github.com/HeHuoDa/HeHuoDa/pull/160)：公开检查增加有界重试（默认 20 次 × 1.5 秒），并按路径输出脱敏原因 `phase=public-check status=verified|failed path=… reason=…`；本次成功运行的日志已能看到四个路径全部 `verified`。

边界与待办：发布当晚同一载荷的传输耗时在 **89 秒至 718 秒**之间波动（BBR 之前 cubic 在同样载荷下 24 分钟只推进 21%），跨运行续传与分片仍未实现；**生产回滚尚未验收**；`DEPLOY_ARCHIVE_ACTIVATE` 同时充当自动发布闸门，开启后 main 每次 CI 成功都会触发一次真实发布。

CI 在隔离 loopback SSH 服务器运行真实 rsync，使用不可压缩文件、限制速率并中断第一次传输进程；第二次必须出现匹配复用数据，且新传数据少于完整归档，最终摘要一致。测试还覆盖双主机公钥环境下的严格信任、错误主机密钥、缺少/旧版 rsync、密码和密钥认证、I/O 超时、同长度损坏包拒绝、完整接收复用及清理边界。常规 CI 使用缩小载荷；本地可用 `RSYNC_TEST_LARGE_PAYLOAD=true` 执行约 129 MB、128 KiB/s 的隔离限速验证。原有真实应用镜像与独立数据库的 prepare、失败恢复、无归档回滚和三版保留测试继续保留；隔离结果不能代替生产链路验收。

仓库验证入口为 `pnpm install --frozen-lockfile`、`pnpm test:deployment`、`pnpm format:check`、`pnpm lint` 和 `pnpm test:images`。本地镜像冒烟要求 Docker 可用，并在随机项目名、测试密码和隔离卷内运行；不得连接生产 `.env`。

### 客户端发布产物对照

在目标提交的干净工作树中执行 `pnpm test:images`。`IMAGE_TAG` 默认为 HEAD；
显式设置时必须是与 HEAD 一致的完整 Git SHA。可设置 `RELEASE_GIT_TAG`，
其本地 Tag 须指向该提交。镜像构建使用冻结锁文件，H5 使用同源 `/api/v1`。
冒烟从实际 Nginx 容器请求 `/h5-build.json`，核对 Git SHA、可选 Tag 和
锁文件 SHA-256（LF 行尾），验证 H5、`/admin/` 及 API 路由，并扫描最终静态根目录
及其引用，拒绝公开 `.map` 和内联 sourcemap。当前流程不生成映射归档。

CI 在完整冒烟通过后记录该容器的 Web 镜像 ID，同一作业保存已经验证的镜像。
生成部署用 `release.json` 时须通过镜像 ID 和 Git SHA 比对，部署清单沿用版本 2。
本地演练可向 `H5_SMOKE_EVIDENCE` 传入一个尚不存在的文件路径，成功后得到同样的核验记录。
从 CI 下载归档后可用以下步骤以本机 Docker 复核。请将示例中的变量改为实际归档目录。

```powershell
$h5Directory = 'E:\path\to\release-archive'
$androidDirectory = 'E:\path\to\android-5'
$h5 = Get-Content -Raw (Join-Path $h5Directory 'release.json') | ConvertFrom-Json
$android = Get-Content -Raw (Join-Path $androidDirectory 'release.json') | ConvertFrom-Json
node deploy/archive.mjs verify $h5Directory $h5.sha
if ($LASTEXITCODE -ne 0) { throw 'Image archive checksum verification failed' }
docker image load --input (Join-Path $h5Directory $h5.archive.file)
if ($LASTEXITCODE -ne 0) { throw 'Image archive could not be loaded' }
$webId = docker image inspect --format '{{.Id}}' $h5.images.web
if ($LASTEXITCODE -ne 0 -or $webId -cne $h5.imageIds.web) { throw 'Web image ID mismatch' }
$buildJson = docker run --rm --network none --entrypoint cat $webId /usr/share/nginx/html/h5-build.json
if ($LASTEXITCODE -ne 0) { throw 'H5 build metadata unavailable' }
$build = $buildJson | ConvertFrom-Json
if ($build.gitSha -cne $h5.sha -or $build.apiBaseUrl -cne '/api/v1') { throw 'H5 source mismatch' }
foreach ($field in @('gitSha', 'gitTag', 'lockSha256')) {
  if ($build.$field -cne $android.$field) { throw "H5 / Android source mismatch: $field" }
}
```

在 [Android 归档](android-app-build.md#3-校验签名-apk-并原子归档)的 `changes.md`
记录 H5 归档对应的运行 ID、Web 镜像 ID 和比对结果。两端使用 Tag 时，传入同一个本地 Tag。

最终交付须分别报告本地测试、完整远端 CI、artifact 来源和摘要、服务器 `prepare` 演练、激活记录、生产发布与必要的回滚证据。演练未执行时写明待办；不以 CI 通过、PR 合并或 workflow 存在推断服务器状态。Issue #143 全部真实验收完成前保持开放。

rsync over SSH 不需要 rsync 守护进程或额外开放端口。runner 按需安装 rsync/sshpass，服务器只读检查 rsync；双方最低兼容版本为 **3.1**（进度参数兼容门槛），应使用发行版提供的安全更新包。服务器未安装时，以 `dependency-missing` 停止；版本不兼容以 `dependency-version` 停止，不自动安装生产依赖。需由维护者按系统包管理方式安装 rsync，再重新执行 prepare；认证、主机校验或连接失败使用各自类别，不归为缺少依赖。当前实现不修改部署变量、凭据或激活开关，rsync 生产 prepare 与正式发布已有成功证据（见上），生产回滚仍待验收。
