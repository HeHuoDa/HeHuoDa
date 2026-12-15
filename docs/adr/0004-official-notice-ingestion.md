# ADR 0004：官方通知候选与正式比赛分离

> **2026-11-18 范围与目标端说明**：依据 [ADR 0011](0011-android-h5-and-sicau-only-auth.md)，用户端已收敛为 H5 与 Android（放弃微信小程序）；27 院官方通知采集扩展与规模化运营验收（#49/#178/#179/#206）当前已暂缓，不阻塞 M1 手工比赛维护与上线。严禁因手工比赛外链规则（见 ADR 0011）而放宽 `packages/sicau-connectors/src/notices` 与采集白名单。下文保留完整采集架构与历史记录。

## 2026-10-28：附件证据与受限解析（#175）

附件与正文分别保存不可变版本，以通知证据修订绑定审核材料。到期、变化或受阻的附件撤销旧批准与预览的有效性，正式公开内容保持不变。原始附件字节存入数据库 bytea，换取与版本一致的备份、清理及不透明寻址；代价是数据库磁盘与备份增长，后续容量验收必须计入。

不采用 Promise 超时或仅有 Node 权限标志的解析。默认容器中 bubblewrap 命名空间创建受阻，因此 Linux 镜像使用 seccomp/Landlock 受限启动器，不增加容器特权或 Docker socket。解析子进程只接收字节，环境不继承凭据；仅允许只读代码、依赖和运行库，禁止网络和进程派生。宿主缺少 Landlock 或非 Linux 时转人工，不悄然降级到普通解析。

- 状态：采用
- 日期：2026-10-11
- 关联：Issue #23，依赖 Issue #22 / ADR 0003

## 背景

学院通知可能转载、改期、混合多个赛段，也可能只有材料截止或不完整资格。直接把采集结果写成正式比赛会让旧公开数据失效，且无法追溯人工依据。当前没有管理员认证与编辑界面，首批只处理信息工程学院、生命科学学院的公开 HTML。

## 决策

在现有 API 内实现调度与适配器，维护者通过 CLI 执行采集、修正、批准、导入和发布。PostgreSQL 独立保存来源、运行游标、不可变通知版本、候选修订、正式映射与操作日志。每天北京时间 12:00 执行，可通过配置关闭；所有 API/CLI 进程使用同源及全局会话锁，网络并发为 1，并限制页数、请求、时间与响应大小。

采集仅写候选。发布单位、承办学院、参赛资格和报名/材料/比赛时间分别提取并保留证据；无法确定的字段保持未知。转载只提供人工关联提示。新版重新进入审核，来源失效只标记需要核对，已公开比赛继续使用原正式数据。

> **2026-11-13（#206 阶段一）**：候选自动提取收敛到七个字段（赛事名、届次、主办单位、参赛成员、参赛范围、承办单位、赛道名称），其余九个字段退出一期自动提取但仍保留在契约中。退役字段只清空取值，原文与附件定位证据继续保存和展示；管理端用统一的「本期不自动提取」说明而不是「未提取」，以免误读为正文缺信息。正式比赛必填校验不因本收敛而降低。范围定义见 [ADR 0010](0010-candidate-field-contract.md)，名单保护仍是独立保存边界，不因字段减少而移除。

审核文件绑定来源版本、候选修订、原文及元数据、正式比赛与全部关系摘要。批准与导入在事务内锁定并校验，复用原人工导入器的校验及关系更新规则；正式写入、映射和操作日志共同提交或回滚。导入器保留独立入口，并提供调用方持有事务的核心函数，避免嵌套提交。新增草稿与修改草稿可在批准后导入；修改已发布内容须先审阅同一文件的预览再显式确认，不能退回草稿；发布是独立操作。相同操作及输入幂等，过期输入拒绝。

每次连接前校验 DNS 的全部结果并固定实际连接地址，每次跳转重新校验来源白名单和 robots，保持 TLS 域名验证。对本机 FakeIP 提供仅限固定来源及经核实公网地址的可选配置，不放行保留地址。完整响应默认 30 天清理，正文、证据、人工修正与审计长期保留；报名者名单不进入候选和响应存储，附件只记录链接。

## 取舍与后续

与直接导入草稿相比，独立候选增加表与版本校验，但保留既有公开数据，并能区分采集、人工判断、导入和发布。与新增管理服务相比，CLI 复用现有 API 与数据库，减少当前认证及部署范围；操作身份是维护者填写的审计标识，访问控制由运行环境和数据库权限承担，不能当作管理员认证。

10 页上限意味着一次扫描可能部分完成；CLI 的游标与非零退出码要求维护者检查并续跑。2026-10-12 合入的 PR #48 补充定时新扫描与历史续跑交替、续跑链持久化，以及新通知发现与旧通知复查预算分配；单次部分完成仍不表示来源已完整遍历。操作与诊断字段以 README 为准。结构化规则仍需人工确认年份、多赛段与资格，不能声称自动理解任意官网。未来扩展来源、管理界面和权限须另行设计。源码测试离线运行，真实网站验收单独记录，不让 CI 依赖官网。

当前不改公开查询契约。服务端 Node HTTPS、HTML 解析、数据库锁和调度不迁移到 uni-app；H5 请求地址/CORS、微信小程序合法域名、来源 web-view 及复制入口仍需目标端验证，见迁移待办。新增迁移不删除正式数据，关闭调度和回退应用时保留全部表，避免自动破坏审计。

## 2026-10-24：两院公开通知内核抽包（Issue #129）

来源、公开 HTTP 边界、HTML 与候选解析迁入私有 Node.js workspace 包 `@hehuoda/sicau-connectors/notices`，入口指向构建后的 ESM 与声明。API 负责显式目录／时间转换，并保留锁、游标恢复、通知版本、去重摘要、审核、导入和发布；此调整不改变上述领域决策和数据结构。包不依赖 API、NestJS 或数据库，当前没有 `/auth` 导出，不增加学院或客户端运行时依赖。构建和回退说明见[共享包文档](../sicau-connectors.md)。

## 2026-10-28：多栏目与独立阶段（Issue #174）

来源身份仍按发布单位及稳定来源 ID 保存，学院目录 ID 与来源 ID 分别表达；`life-sciences` 映射 `life-science` 而不重命名历史来源。栏目是来源内部的入口与解析配置，通知仍按来源＋规范化 URL 唯一，多栏目发现只增加关联，不复制候选链。主机、路径、解析规则随代码审阅发布，人工核验记录只能登记结论，不能增大网络访问能力。

选择在原 PostgreSQL 锁／runner 上增加任务与调度轮，而非引入另一个抓取池、队列或 Redis。新通知首页检查按轮独立留痕，旧 fresh 积压与固定的一年 backfill、已知通知快照 revisit、失败 URL retry 独立保存；新一轮检查不能反复重写旧任务的范围。代价是保留多个历史任务与范围，但可以区分新发现机会、部分完成和实际遍历，预算和故障也不会由首个学院永久独占。

任务保存完整静态配置指纹，变更导致旧游标不安全时要求显式重建并关联唯一前驱，而不自动迁移游标到新规则。旧运行、游标与审核文件继续保留兼容读取，默认栏目与兼容触发器允许应用回退后继续原调用；数据库新增结构不因回退自动删除。27 院候选核验元数据与执行注册表分离，pending 清单不表示开放采集；扩大正式范围仍依 #173／#178 验收。详细操作、指标与验证边界见[共享包文档](../sicau-connectors.md#多栏目底座与持续扫描174)。

## 2026-12-14：fresh 收敛、revisit 冷却与调度预算护栏

- **阶段职责收敛与显式 URL 隔离（`fresh` 专职新发现）**：无显式 `url` 的 `fresh` 扫描在列表入队与游标消费两处，对已存在且满足 `latest_version IS NOT NULL`、适配版本与当前栏目一致、`health <> 'needs-check'` 且（若开启 `INGESTION_ATTACHMENTS_ENABLED=true`）无未完成附件恢复义务的通知跳过详情 HTTP 请求，不更新 `ingestion_notices.fetched_at`，保留 `ingestion_notice_channels.last_discovered_at` 刷新并在非预览下触发幂等 `refreshExtraction`；仅在显式 `url`、适配器升级、`needs-check` 或开启附件且存在附件恢复义务（存在 `pending`/`stale` 附件、按当前 `article` 解析的合格链接缺失或缺少有效版本结果，或仅存在旧版 `blocked` 身份行；保留当前版本已完成的隐私拒绝与同字节复检）时才发网复抓。无 `resume`/`taskId`/`rebuildTaskId` 的独立显式 `url` 单通知扫描走独立路径，绕过活跃阶段任务续跑、范围快照、空任务跳过与旧活跃阶段任务 `config_hash` 指纹拦截（仍保留当前栏目启用、核验与路径白名单）；外部新提交 `url` 禁止与 `resume`/`taskId`/`rebuildTaskId` 同传（管理端在受理前同步拒绝 `url + rebuildTaskId`），而管理端对单 URL 运行执行 `resume` 或有 `runId` 的 `retry` 时内部剥离继承 `url` 并保留原运行/栏目指纹校验，由 `runner` 从原运行恢复目标 `url` 与 `cursor`。`fetcher.checkRobots()` 改为首次真实列表/详情请求前惰性执行，且 `checkRobots()` 失败直接走外层来源错误处理而不污染未联网通知 `health`，使历史 `partial fresh` 已知游标可零网络请求清退且不误标当日首页为 `checked`。
- **`revisit` 7 天冷却、防饥饿与锁内空任务跳过**：定时调度（`trigger = 'scheduled'`）新建 `revisit` 任务按可控时钟 `this.now()` 强制 `fetched_at < now - 7 days` 冷却，排除有效非赛事（`c.notice_id IS NULL OR COALESCE(c.classification_override, c.classification) <> 'non_competition'`），先按日期等条件以无损 `fetched_at::text` 微秒游标每批取 `LIMIT 150` 条（每批检查取消信号与运行时长），再跳过个人名单与超范围日期补足最多 150 条，并将空串、`null`、非字符串 JSON 标量及非闰年 `02-29` 等非法日期统一视为未知、斜杠等规范格式由 `normalizeKnownDate` 归一后比较；管理员手动 `revisit` 不受 7 天冷却拦截。定时新建 `revisit`/`retry` 在合并历史失败叶运行游标后若仍为空，则在锁内直接返回 `skipped`（`empty-phase`），不写入任务/运行记录、不请求 `robots.txt`、不推进 `rotation_seq`。
- **调度轮护栏、轮转与收尾补标**：维持全轮 200 请求／15 分钟硬上限不变；常规片门槛为 `Math.min(2, slice, requestLimit)`，`stale` 附件轮转门槛为 `Math.min(3, slice, requestLimit)` 并在循环内复读最新 `backoff_until`；开启附件时以本轮余量与共享日窗口（`ingestion_network_windows` 200 额度）余量的较小值判定起片门槛并在耗尽时及时中止轮次。单栏目局部 `durationMs` 超时只终止该片，当轮将其记录为局部超时零进展：保留该栏目 `fresh_check_status = 'pending'`、未完成任务与原 `rotation_seq`（绝不伪造 `checked`），同时在 Phase 2 跳过该局部超时栏目并允许其他正常栏目继续推进历史 `fresh`、`backfill`、`revisit`、`retry`。`rotation_seq` 仅在非 `locked`、非 `skipped` 且非零进展预算耗尽时推进，错误退避（`failed > 0`）仍正常让出队首。Phase 2 `attempted` 在 `pending` 选择与新建阶段两处均按 `taskId` 与 `sourceId/channelId/phase` 双键判重；本轮终态通过 `channels.every` 核对全启用栏目均为 `checked`/`backoff`（且无未完成必需任务及无 `stale` 附件），而旧轮补记 SQL 仅对 `fresh_check_status <> '{}'::jsonb` 中非 `checked`/`backoff` 的待补标任务校验真实抓页记录（`pages > 0`）后方可补记为 `checked` 并结束旧轮，避免将无任务缺席栏目误标为已补齐。

## 2026-12-14（续）：同源静态内嵌正文 PDF 与 `download.jsp` 解耦（首期仅 `economics`）

- **模式单一真源与首期范围**：在保留 `INGESTION_ATTACHMENTS_ENABLED=true` 全量模式最高优先级的前提下，新增同源静态内嵌正文 PDF 自动提取模式（`INGESTION_ATTACHMENTS_ENABLED !== "true"` 且 `INGESTION_EMBEDDED_STATIC_PDF_ENABLED !== "false"` 且来源显式开启 `embeddedStaticPdfAutoFetch: true`）。首期仅经济学院（`economics`，适配版本升至 `"2"`）开启 `embeddedStaticPdfAutoFetch: true`；`food-science`、`information-engineering`、`sports` 维持关闭，确保对线上既有运行院零意外触发。
- **来源标记、精准守卫与禁止伪 PDF／跳 JSP**：`extractArticle` 为 `showVsbpdfIframe` 项标记 `embedded: true`，同规范 URL 合并保留所有锚点与内嵌标题且名单拒绝信号永远优先于去重；旧快照无 `embedded` 标记时不凭标题猜测。静态模式仅下载 `embedded === true`、`eligibility === "eligible"` 且满足全锚定 `/__local/[0-9A-F]/[0-9A-F]{2}/[0-9A-F]{2}/[A-Za-z0-9_]+\.pdf$`（无非追踪查询串）的同源 PDF，下载禁用重定向（严禁 302 跳往 `download.jsp`），仅将字节签名确认为 `application/pdf` 的内容送入受限沙箱（拒绝 DOCX/HTML 等伪 PDF）。未激活的 `manual` 与 `download.jsp` 保持零身份行、零网络、零证据副作用；`blocked` 绝不下载，已有历史敏感/过期证据仍按原规则脱敏或失效。
- **三路冻结、每日到期与独立日窗政策**：新版、同 hash 与 304 三路在进入下载前加锁幂等注册缺失的当版合格静态 PDF 并撤销旧批准。保留每日北京时间 12:00 `queueDueAttachments` 到期置 `stale` 与撤批契约；调度轮的 `stale` 轮转与收尾统计在静态模式仅消费及统计可自动恢复的静态 PDF 行，避免历史残留 `download.jsp` 行阻塞轮次或饿死后续静态 PDF。非预算／非验证码终态失败（含 `sandbox-unavailable`、HTTP 非 200、非 PDF）保留 `markAttachmentNeedsReview`（`latest_version` 仍为 `null`）并绑定当前 `discovered_version` 与 `last_checked_at`，使同版 `fresh` 跳过且避免重复失败无限递增修订；同篇多 PDF 恢复片优先处理未完成项以保证 3 请求小片收敛。静态模式扫描与手动 `recheck` 均不读扣 `ingestion_network_windows` 每日 200 共享窗（仍受轮次 200/15 分钟、手动独立运行、`recheck` 单次 10 请求上限、全局锁、来源启用、`robots.txt`、DNS/TLS 与 5 MiB 字节上限约束），并在入队与 `checkRobots()` 前拒绝静态模式下的禁抓链接。
- **宿主机 Landlock 探针前置**：静态模式正式开放任何学院前，须在目标生产宿主机使用待部署 API 同 digest 镜像执行只读零业务写入探针（`docker run --rm -i --network none --user node --entrypoint node ...` 调用 `parseAttachmentIsolated` 校验核准 PDF 样本），确认 Landlock ABI ≥ 3 与受限启动器正常返回 `"extracted"` 后方可在管理端登记启用。
