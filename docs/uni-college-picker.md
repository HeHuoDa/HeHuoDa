# uni-app 学院筛选组件

首页（`pages/index/index.vue`）的学院筛选由两个组件承担（Issue #254）：顶部的 `apps/uni/src/components/CompetitionFilterCard.vue` 提供横滑院徽轨与快捷入口，底部的 `CollegeSelectSheet.vue` 提供完整的四列多选面板。原 #66 的 `CollegePicker` 已随首页重构移除；本文件保留原路径以维持既有链接。

## CompetitionFilterCard

统一筛选大卡，单个 `.hhr-panel`，依次为顶栏、横滑院徽轨、1px 分割线、柔化搜索框与状态胶囊轨。

| 属性 / 事件            | 约定                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hosts`                | `CollegeSelection`：`all` 不限、`[]` 未选且无结果、ID 数组自选。顶栏右侧依次显示「全部学院 ›」「已选 N 项 ›」「选择学院 ›」，点击发出 `open-colleges`。       |
| `status`               | 当前状态筛选；胶囊为「全部」加 `open` / `upcoming` / `closed` / `unknown` / `conflict` 五个真实状态，激活态品牌绿实心加粗，以 `aria-pressed` 表达。           |
| `search` / `committed` | `search` 为输入框当前文本（`v-model:search`），`committed` 为已生效的关键词；输入停顿 280ms 后发出 `search(value)`，清空已生效关键词时立即发出 `search("")`。 |
| `update:hosts`         | 点选学院沿共享 `toggleCollegeSelection` 切换；「全部」在 `all` 与 `[]` 之间切换；选满不折叠为 `all`。                                                         |

横滑轨使用 `<scroll-view scroll-x>` 并声明 `touch-action: pan-y`，只接管横向手势。轨道依次为「全部」、27 个学院与「更多」；学院项显示 3～4 字简称（`data/colleges.ts` 的 `collegeShortNames`），完整名称放在 `aria-label`，简称强制单行。选中态在院徽区加品牌绿描边与角标 `✓`。右缘 24px 透明至 `--hhr-color-surface` 的渐隐遮罩在 `scrolltolower` 时淡出，回滚后恢复。无 PNG 的 `agricultural-engineering` 与 `civil-engineering` 由 `CollegeEmblem` 的首字圆章兜底。

横滑轨院徽圆框为 32px，保留 26px 内容盒；完整面板圆框为 48px，在不超过 767px 的视口缩为 36px。圆框用 `overflow: hidden` 做圆形裁切，底色用 `--hhr-color-brand-soft` 而不是 surface，图片绘制到 1px 边框内侧，避免未铺满时露出白色月牙。按素材特征分三类处理：`economics`、`information-engineering`、`life-science`、`arts-media` 的图案贴到画布边缘，`aspectFill` 会裁掉图案本身，用 `scaleToFill` 非等比铺满；其中前三张带不透明白底，用 `mix-blend-mode: multiply` 融进圆框底色；四张白色透明院徽（园艺、食品、机电、建城）裁切会损失图案，保留 `aspectFit` 与深品牌底；资源学院与理学院图案偏浅，也用深品牌底提高对比。两个无素材学院由首字圆章兜底。

搜索防抖与输入法协调抽为 `components/search-debounce.ts` 的 `createSearchScheduler`：选词期间（`compositionstart` 到 `compositionend`）不提交，忽略 `isComposing` 或 `keyCode === 229` 的回车，普通回车与「搜索」按钮立即提交。外部改动输入框（页面重置、地址回填、返回恢复）通过 `sync(value)` 只记录新值并丢弃待执行的防抖，避免旧计时器在重置之后又把旧关键词写回地址与结果；组件自身输入的回写不触发该路径。H5 与 App-Plus 均用可聚焦 `view` 承担按钮角色，并补 Enter / Space。

## CollegeSelectSheet

底部弹出的四列面板，27 个学院按完整名称展示并支持本地搜索过滤。

| 属性 / 事件 | 约定                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `open`      | 打开时以 `selection` 初始化草稿并清空搜索；关闭时注销弹窗栈。                                   |
| `selection` | 当前已生效选择，仅用于初始化草稿。                                                              |
| `close`     | 关闭按钮、遮罩点击、Escape 与 Android 硬件返回（经 `dialogStack.closeTop()`）触发；不提交草稿。 |
| `confirm`   | 「确定」发出当前草稿（`all` 或按目录顺序的 ID 数组）。                                          |

「全选 / 取消全选」在 `all` 与 `[]` 之间切换草稿，「重置」把草稿恢复为 `all` 并清空搜索；两者都不立即生效。面板通过 `dialogStack` 注册，H5 复用 `forms/dialog-h5.ts` 的 `attachH5Dialog` 提供 `inert` 隔离、焦点托管与可视视口尺寸；面板与内部滚动区使用 `overscroll-behavior: contain`，不修改 `html` / `body`。

## 验证

`scripts/college-filter.test.mjs` 通过既有 SFC 宿主分别在 H5 与 APP-PLUS 执行：目录与共享业务目录一致、简称完整、顶栏入口文案、横滑轨与遮罩、状态胶囊、搜索防抖与输入法、面板草稿 / 全选 / 重置 / 确定 / 本地搜索与弹窗栈注册；`scripts/search-debounce.test.mjs` 覆盖防抖与输入法纯逻辑。H5 四档视口实测与 Android 待复测项见[迁移记录](agents/uni-app-migration.md#issue-254首页紧凑学院筛选与届次聚合列表)。
