# 技术栈维护 SOP

目标是保持技术栈受支持、可验证、可回退。没有值得升级的项也算完成；不以全部依赖追到 `latest` 为目标。具体版本从仓库和官方发布源实时核对，不在本 SOP 固定。

## 触发与范围

项目 Skill 源文件为 `.agents/skills/maintain-stack/SKILL.md`，Claude Code 通过 `.claude/skills` 目录软链接发现它。

| 输入 | 行为 |
| --- | --- |
| `/maintain-stack` | 盘点全项目，执行适合的常规维护，验证后创建 PR 并按授权合并 |
| `/maintain-stack check` | 只读核查，输出候选和风险；不安装、改锁文件、创建分支、提交、推送或合并 |
| `/maintain-stack web` | 只维护 Web、其依赖闭包及必要的根工具链 |
| `/maintain-stack android` / `ios` / `video` | 只维护对应端或独立工程 |
| `/maintain-stack check android` | 只读核查指定范围 |

范围支持 `web`、`android`、`ios`、`video`，可以组合；无范围为全项目，包含内容工具。只问“有哪些能升级”也按 check 处理。未知参数先澄清，不能悄悄转为全量执行。Claude Code 未发现新 Skill 时，在项目根重开会话；也可以明确要求 Agent 读取技能源文件执行。这个入口不配置定时任务。

## 授权与决策

本项目所有者在建立此流程时明确要求常规维护完成“核查 → 修改 → 验证 → PR → 检查通过后合并”；这是 `AGENTS.md` 所要求的明确合并授权在本流程内的具体适用范围。调用 `/maintain-stack` 执行模式沿用该授权，不需逐个 PR 重问。普通技术咨询、check 模式和其他任务不带合并授权；当次明确的只建 PR、不合并或撤销授权优先。不要将此约定带到其他仓库，也不要从其他人编辑的文件推断新的授权。

| 候选 | 默认动作 |
| --- | --- |
| 稳定补丁、兼容的小版本、安全修复 | 查明兼容要求后实施并验证 |
| 官方要求的局部工具链迁移 | 在现有功能和数据契约可保持、可验证时实施 |
| 主版本升级 | 阅读迁移指南并评估；改动局部且证据充分可按常规维护执行，否则提出方案 |
| 框架替换、数据迁移、公开接口语义变化 | 先明确收益和具体改动，由用户决定 |
| 新增费用、账户授权或扩大采集范围 | 由用户决定，不调用付费接口来试探权限 |
| 预发布版本、无修复版、兼容性未知 | 暂缓，记录原因及再次处理条件 |
| 本地适用检查失败、未完成或合并冲突 | 阻止合并，排查或报告具体阻塞，不绕过门禁；已知远程失败同样处理或报告 |

保留用户既有选择：X 采集暂时保留 bird，不能仅因弃用公告就切换付费 API 或停止采集。强推、直接推默认分支、历史重写、生产数据操作不属于本授权。

## 七步流程

### 1. 确认现场

- 读取根及相关目录的 `AGENTS.md`、平台 README；遵守当前项目约定。修改 TanStack Start / Vite / Nitro / Turbo 前读取安装包内匹配版本的文档（TanStack Start 指南从 `apps/web/node_modules/@tanstack/react-start/skills/` 读取）。
- 检查 `git status`、当前分支和相关 PR，记录既有未提交改动。只处理本轮路径，不提交其他任务的修改。
- 执行模式从最新主分支建立主题分支，或继续同一维护 PR。既有改动阻碍安全切换时，先处理不冲突的范围；不要自动 reset、clean、stash 或合并他人改动。
- check 模式不进行上述 Git 写操作。不要把本机已安装版本、锁文件版本和线上运行版本当成同一事实。

### 2. 完整盘点

核查以下层次，而非只运行一次 outdated：

- 根 Node / Bun / Turbo / TypeScript / lint 工具链，以及所有 workspace 的声明与锁定依赖。
- Web 框架、组件、动画、数据、模型 SDK 和测试工具；内容管道及共享包依赖。
- Android 版本目录、Gradle wrapper、JDK / SDK；iOS 的 Xcode / Swift 编译器、语言模式和部署目标。
- 存在时检查 `video-promo/remotion` 等独立工程及独立锁文件。忽略目录内结果只能标为本地变更，不能强制加入仓库。
- 直接依赖、间接依赖、安全公告、弃用状态和相关 CI 工具。

JS 使用 `bun outdated`、`bun audit --json` 辅助检查（Bun 无 `--prod` / `--recursive` 变体，dev 与各 workspace 从各自目录运行）；独立工程从自己的目录运行。非零退出码可能表示发现告警，要解析结果；网络或解析失败应标为“未核实”，不能报全部最新。pnpm 时代的 `minimumReleaseAge` 发布冷却期门禁已随包管理器迁移移除：版本由 `bun.lock` 全量锁定，升级时人工核对发布时间与变更面。

优先查询官方 npm registry、Google Maven、Maven Central、运行时发布计划和官方迁移指南。区分稳定版、LTS、Current、RC / beta。证书或网络失败可以改用正常验证 TLS 的客户端；不关闭 TLS 验证。远端服务的实际运行版本未经访问验证时明确标为未知。

### 3. 判断收益

逐项给出当前版本、目标版本、来源、收益、兼容条件以及“升级 / 暂缓 / 替换评估”。

- 不能把所有包一起升级到 latest；匹配框架、插件、编译器和运行时的兼容矩阵。
- 安全公告同时记录依赖路径、生产或开发范围、影响条件及是否已有补丁；安装了受影响版本不等于已证明实际可利用。
- 优先使用正常依赖更新；上游范围无法解决时才加入最小、兼容的 override，并在后续核查是否仍需要。
- 已停止维护但无替代授权时记录风险，不破坏现有能力。运行时优先部署平台支持的 LTS。
- Node 运行时以部署平台当前支持的最大稳定 major 为上界（Vercel 以官方版本页为准：https://vercel.com/docs/functions/runtimes/node-js/node-js-versions ，具体版本以 manifest 与 README 记录为准），`engines.node` 保留实际所需最低版本并显式带 major 上界（如 `>=24.21.0 <25`），避免范围自动解析到新 major。上界调整按主版本升级规则单独评估，不得改成无界 `>=`、`latest` 或其他缺 major 上界的写法来自动跟进。

### 4. 最小实施

- 按兼容关系分组，保持每个 PR 可独立理解和回退。复用现有实现，不为升级引入并行业务 API、兼容层或新框架。
- 同步 manifest、锁文件及必要文档。已有生成物和安装目录先检查；不混用新旧包管理器依赖树，不保留两个互相矛盾的活动锁文件。
- 独立本地工程的修改与受版本控制的修改分别报告；不发布视频素材、原始数据或凭据。
- 不执行 curation、同步、回填、归档、清理、数据库发布来充当验证。相关边界见 [敏感数据说明](sensitive-data.md)。

### 5. 验证结果

应用代码或配置变更按根 `AGENTS.md` 运行 `bun run typecheck`、`bun run lint`、`bun run test`、`bun run build`，并执行受影响端的验证。纯文档 / Skill 指令变更核对路径、链接、参数语义和 `git diff --check`，无需应用构建。

| 范围 | 额外验证 |
| --- | --- |
| 依赖与锁文件 | 验证冻结锁文件安装；检查实际解析版本和必要的原生构建脚本 |
| Web UI / 缓存 | 相关浏览器 e2e 回归（`bun run test:e2e`）；用 ego lite 检查真实页面、编译问题和浏览器错误；缓存变更验证生产路由分类及 MISS / HIT |
| Android | 按 README 构建 Debug、运行 JVM 单测和仪器测试；核对实际 Kotlin / 插件版本 |
| iOS | 按 README 构建并运行相关测试；不把语言模式当编译器版本 |
| Remotion | 类型检查、Remotion 子包版本一致、实际渲染；渲染器 / 媒体处理升级比较帧数、音轨、节拍同步与已验收产物 |
| 内容工具 | 使用合成数据验证解析、分页、取消及失败保护；不读取私有源数据或运行真实采集 |

已有未提交改动可能影响验证，报告其边界。检查通过后不要无理由重复整套测试；修复了失败或追加相关改动后重跑相应检查。未运行、失败、跳过分别记录，不能用编译成功代替运行测试。默认以本地适用的检查作为验证依据，不等待或要求全部远程 CI；远程检查不是合并前置条件。

### 6. PR 与合并

- 审查完整 diff，运行 `git diff --check`、`bun run git:safety`，只暂存本轮已审查路径。
- 按中文 Conventional Commits 提交，并使用执行 Agent 的实际模型署名。PR 描述写清问题、最终行为、验证和剩余限制。
- 本地工程不进入 Git；没有仓库变更时不要创建空 PR。用户只要 check 或只建 PR 时在对应边界停止。
- 等待/核查与本次提交相关的远程检查时，已知失败必须处理或明确报告；远程绿灯不能替代本地验证。默认按本地适用检查收尾，不为等待全部远程 CI 推迟合并。记录已知的 head SHA；若有新提交，重新验证受影响范围。
- 有授权且本地适用检查通过时使用正常合并方式，并用 `--match-head-commit` 等机制绑定已验证提交。失败或冲突需要处理，不能使用 admin bypass、强推或直接写主分支。
- 长检查可后台等待，但“已启动等待/合并命令”不是“已合并”。完成通知后重新读取 PR 状态，确认 merge commit。

### 7. 合并后确认

确认 PR 已合并，检查相关主分支任务和部署结果；Web 部署需要确认发布成功及相关健康检查。只影响 Android 或文档时，说明相应产物和部署是否适用。远端暂不可访问时报告已合并与未验证部署两种状态，不伪造闭环。

回退优先 revert 本轮提交；本地独立工程保留可恢复的原版本信息或产物。数据迁移不是本流程默认动作，不能假定 revert 代码就能恢复数据。

## 结果模板

```text
本轮范围：实际检查的工程，以及未核实部分
完成升级：组件、旧版本 → 新版本、原因
验证结果：通过 / 失败 / 未运行及关键证据
交付状态：本地修改 / PR 待检查 / 已合并 / 部署已确认
遗留事项：影响、暂缓原因、再次处理的触发条件
回退方式：对应提交或本地产物
```

报告保持简洁，提供必要的文件或 PR 链接。版本检查失败、无补丁公告和停止维护的依赖都要保留在结果里。不要承诺会自动定期执行；需要持久调度时另行配置 GitHub Actions 等服务，复用本 SOP 的规则。

## 版本基线（2026-12-19）

README 只保留栈型概述。下表是本轮维护的版本快照，仅作参考；维护时仍按本文流程从仓库与官方发布源实时核对，精确依赖以各工作区 `package.json`、`bun.lock` 和 `apps/android/gradle/libs.versions.toml` 为准。

| 层 | 版本 |
| --- | --- |
| Web | TanStack Start 1.170.1（TanStack Router 1.171.0、Vite 8.4.4、Nitro 3.0.260903-beta）、React 19.3.1、Tailwind CSS 4.3.5（已移除未使用的 `@tailwindcss/postcss` / `postcss`）、shadcn CLI 4.24.1 / `@shadcn/react` 0.3.1、Radix UI 1.9.1、Motion 15.0.3、Lucide 1.94.0、OpenUI Lang 1.3.1 / UI 0.20.7、Satori 0.67.1、KaTeX 0.19.1、tw-animate-css 1.5.0；部署在 Vercel |
| 运行时与工程工具 | Node.js `>=24.21.0 <25`（本机 24.22.2，Vercel 24.x/26.x 均受支持，26.x LTS 留作独立主版本评估）、Bun 1.5.0（包管理器、CI 与默认脚本/测试运行时）、TypeScript 7.1.2、`@types/node` 24.19.5（对齐 Node 24 运行时）、`@types/react` 19.3.4、Effect 4.2.1、Turbo 2.11.17、oxlint 1.98.0、`@shadcn/lint` 0.2.5、Portless 0.19.0；测试使用 Vitest 5.1.2、jsdom 31.3.0、Playwright 1.66.1、`e2e` 0.26.1 / `@e2e-dev/web` 0.17.2 |
| 数据与 AI | Supabase JS 2.120.1、better-sqlite3 13.2.0、AI SDK 7.1.15 / Anthropic 4.0.125、Pi 1.10.0、Transformers.js 4.3.2、sqlite-vec 0.1.9 |
| 原生客户端（Android） | AGP 9.5.3、Gradle 9.9.4、Kotlin 2.5.0、Compose BOM 2026.12.00、Lifecycle 2.11.1、kotlinx-serialization 1.13.0、OkHttp 5.5.1、Haze 2.3.0、CommonMark 0.33.0、compileSdk 37.1（minSdk 31，Android 12+）、JDK 17+ |
| 原生客户端（iOS） | Xcode 27.0（27A266a）、Swift 6 语言模式、SwiftUI、iOS 26+，无第三方依赖 |
| 原生客户端（微信小程序） | Effect 4.2.1、`bun-types` 1.5.0、`miniprogram-api-typings` 5.3.2、esbuild 0.28.2 |

## 依赖审计遗留

2026-12-19 `bun audit --json` 剩余 1 项高危告警：`zod` 3.25.76（[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)，`<4.6.6`）来自 `@openuidev/react-ui` 0.20.7 → `@openuidev/react-headless` → `@ag-ui/core` 0.0.53 精确锁定的 Zod 3 路径，Zod 3 无稳定修复版且不能跨大版本覆盖为 Zod 4。所有 Zod 4 路径已解析至 4.6.7；此前记录的 `braces` 3.0.3 告警不再出现在当前审计结果中。

本轮补丁与再次处理条件：

- 新增 2 项 `semver` 同主版本最小安全补丁覆盖（修复中危 ReDoS [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)）：`semver@6.3.1 → 6.3.2`、`semver@7.8.5 → 7.8.6`。上游放宽约束后优先移除。
- 既有 7 项覆盖仍被 `bun.lock` 引用，暂保留：`cross-spawn@7.0.6 → 7.1.2`、`fast-uri@3.1.8 → 3.1.9`、`ip-address → 10.7.7`、`katex → 0.19.1`、`minimatch@11.0.9 → 11.0.10`、`systeminformation@5.33.10 → 5.33.32`、`undici@7.29.1 → 7.30.5`。
- 清理 Next.js 迁移残留：移除 `apps/web/package.json` 未使用的 `@tailwindcss/postcss` 与 `postcss`，以及 `turbo.json` 的 `NEXT_PUBLIC_*`。

Android 当前已升级至 Gradle 9.9.4、`core-ktx` 1.20.0、`activity-compose` 1.13.1、`coil` 3.7.0、`haze` 2.3.0；AGP 9.5.3 / Gradle 9.9.4 高于 Kotlin 2.5.0 官方 fully-supported 矩阵上限（AGP 9.4.1、Gradle 9.8.1），本地 Debug 构建、JVM 单测与排版/开场帧检查均通过。被忽略的本地工程 `video-promo/remotion/` 已同步至 Remotion 4.0.550、`@types/react` 19.3.4、TypeScript 7.1.2、Bun 1.5.0（冻结安装、`tsc --noEmit` 与静帧渲染通过；仍未入库）。

另有两条运行时约束。Node.js 26 LTS 已发布且 Vercel 已支持 26.x，本机当前仍运行 24.22.2，保持 `engines.node` 为 `>=24.21.0 <25` 与 `@types/node` 24.x，待本机升级 Node 26 后再单独评估主版本上界。Nitro 官方 `latest` 仍为预发布版本（`3.0.261211-rc`），暂缓等 3.0 正式版；TypeScript 7.1 已发正式版并升至 7.1.2。`@steipete/bird` 0.8.0 已停止维护且无新版，按既有授权保留。

2026-10-18 全工作区官方版本复核：除 KaTeX 外，已跟踪的 Web、小程序、共享包及内容工具直接依赖均无新的稳定升级项。根与 Web 的 `@types/node` 从 26.6.5 对齐到 Node 24 维护线最新的 24.19.2，避免类型检查接受生产 Node 24 不具备的接口。KaTeX 0.19.0 的 strict 回调行为变化不影响当前调用方（未设置 strict 回调）；直接依赖、间接渲染器覆盖与 CSS 保持同版，四视口 OpenUI 公式回归通过。

Nitro 的官方 `latest` 仍为 3.0.260903-beta，维持现有版本，不切换到弃用版本或 alpha；`fflate` 和 KaTeX 覆盖仍为上游依赖范围所需。Bun、Node 24 运行线与 CI Actions 已符合当前稳定支持范围。被忽略的本地 Remotion 工程保持 4.0.536，清理一个不在锁文件中的 4.0.534 安装残留后，冻结安装、类型检查与带音轨短片段渲染通过，未修改其清单、锁文件或已有视频产物。

2026-10-19 全工作区复核：升级 `@shadcn/lint` 0.2.3、shadcn CLI 4.22.1、Motion 14.4.0、Satori 0.63.0、postcss 8.5.31，均为当天/近期稳定补丁或小版本，无迁移指南要求。`@types/node` 保持 24.19.2（Node 24 维护线最新，26.6.5 仅对应 Node 26 Current）。Android 版本目录、Gradle wrapper、Bun 1.4.3、Node 24.22.0、浏览器端 Remotion 4.0.536 及独立 iOS 工程均无新版；Nitro 仍只有 beta `latest`。`braces` 3.0.3 上游 latest 仍为 3.0.3，告警状态不变。

2026-10-23 全工作区复核：升级均为近期稳定补丁/小版本，无迁移指南要求——Web `@tanstack/react-start` 1.169.4、`@tanstack/react-router` 1.170.46、`ai` 7.0.150、`@ai-sdk/anthropic` 4.0.87、`motion` 14.6.0、`lucide-react` 1.61.0、`satori` 0.63.2、`vite` 8.3.5；根 `effect` 4.0.6（传入 Web / public-data / effect 包 / content / 小程序）、`turbo` 2.11.10、`oxlint` 1.89.0、`portless` 0.15.9；数据侧 `@earendil-works/pi-coding-agent` 1.4.0；Android Gradle wrapper 9.8.1 → 9.8.2。新增 `ip-address` 覆盖到 10.7.4 修复中危告警。`@types/node` 保持 24.19.2（24 线最新即为 24.19.2）。`bun-types` 暂留 1.4.3，与 `packageManager` 锁定的 Bun 1.4.3 运行时保持同版；Bun 1.4.4 刚发布一天，随运行时一起评估。AGP / Kotlin / Compose BOM、iOS 工程、浏览器端本地 Remotion 4.0.536 无新版；Nitro `latest` 仍为 beta。验证：typecheck / lint / test（web 234、content 23、repo 27）/ build 通过；`test:e2e` 109 例通过，1 例 `curation-detail` agent 用例因 e2e 模型供应商余额不足（`[1113]`）失败，属环境问题非回归；`test:e2e:touch` 16 例通过；Android Debug 构建与 JVM 单测通过；dev 模式 Vite 8.3.5 启动、`/` 与 `/curation` 返回 200。

2026-12-06 全工作区升级：推进 Bun 至 1.4.5（含 CI 工作流、`bun-types` 与文档），升级 Web / 共享包 / 小程序 / 内容工具与 Android 全栈稳定版本（含 Motion 14.6.0 → 15.0.1、jsdom 30.1.3 → 31.0.1、Effect 4.0.6 → 4.2.0、AI SDK 7.0.150 → 7.1.1、OpenUI 1.2.1 / 0.20.3、TanStack Start 1.170.0、Vite 8.4.1、Vitest 5.1.2、Playwright 1.65.2、`e2e` 0.26.1、oxlint 1.96.0、Portless 0.19.0、Pi 1.8.0、AGP 9.5.3、Gradle 9.9.3、Kotlin 2.5.0、Compose BOM 2026.12.00、Haze 2.2.0、CommonMark 0.33.0）。随升级顺手适配了 5 处工具链契约变更：`use-stream-feed.ts` 将渲染期写 ref 移入 `useEffect` 以满足 oxlint 1.96 `react(refs)`、`vite.config.ts` 补全 `.ts` 扩展名以消除 Vite 8.4 原生配置加载告警、`e2e/helpers/loader-key.ts` 声明 `{ auto: true }` 适配 `e2e` 0.26 懒加载 fixture、`e2e/open-source-motion.e2e.ts` 同步拦截 Motion 15 的 `KeyframeEffect`、`e2e/reading-mode.e2e.ts` 等待 FLIP 过渡结束、`e2e/stream-load-more-resilience.e2e.ts` 改用轮询断言 `toContainText`。被忽略的本地 `video-promo/remotion` 工程单独更新至 Remotion 4.0.548、`@types/react` 19.3.3、Bun 1.4.5、`fast-uri` 3.1.9，冻结安装与 `tsc --noEmit` 通过（保留在本地未入库）。验证：`bun install --frozen-lockfile`、`bun run typecheck`（5/5）、`bun run lint`（6/6）、`bun run test`（web 247、effect 4、public-data、miniprogram、content、repo 33 全绿）、`bun run build`（Web + 小程序）、`test:e2e:touch`（16/16）、小程序 `test:e2e` 与 `check:templates`（wcc/wcsc 8 页）、Vite 8.4.1 dev 模式（`/curation`、`/open-source` 返回 200）、Android `:app:assembleDebug` + `:app:testDebugUnitTest` + 排版/开场帧静态检查、iOS Xcode 27.0 / iPhone 18 Pro 模拟器 `ChenYuanSiteTests` 全绿。Web `test:e2e` 中 `curation-detail` agent 用例因本机模型网关缺少 `group/flash` 映射失败，`avatar-name-intro-races` 重载 `/` 超时及 `avatar-mascot` 偶发超时源于主干自 10 月 26 日起未合并的 `ai-news` 归档 PR（#168–#177）导致 `/` 每次在线拉取约 40 天 Supabase 增量（`curl` 实测 TTFB 20.4s，而 `/curation` 仅 24ms），均属环境/数据归档积压而非依赖回归。
