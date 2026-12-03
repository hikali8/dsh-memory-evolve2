# ROADMAP

> 2026-12-04 收口：P0 → P6 全部落地，设置页九个内页；测试 62 条全绿。
> 本文只记「做了什么 / 明确不做什么」，实现在 `lib/`，坑与排查手法在 `docs/安装.md`。

## 已完成

### 记忆层

- **P0 记忆层（2026-12-04）**：MEM/ 五个注入轨 + archive/ 两个归档轨 + daily/ 日志；三种写法与首部声明行；注入写法明示；归档只注入名字；数量上限告警；注入确认队列；Web 记忆面板（浏览/KaTeX/编辑保存/时间戳分条）；设置页「DSH记忆」。
- **P0.5 日志并轨（2026-12-04）**：`MEM/archive/LOG.md` 按日拆成 `daily/<日期>.md`（600 条 → 52 个文件），LOG.md 删除；**`project` 轨从插件移除**，日志只有 daily 一轨。
- **P1+ 渐进披露（2026-12-04）**：两档——`snapshotEntryChars`（每条留前 N 字）与 `keyProgressiveDisclosure: 'summary'`（每条只给 `[mem-xxxxxxxx]` + 首行，体积小一个量级）；两档都有静态提示行。**摘要档给的 id 能直接拿去 `memory expand`**（`findMatchIndex` 先按 id 认）。

### 待办

- **P1 待办 dtodo（2026-12-04）**：`dtodo`（list/add/done/undo/update/remove/clear）＋四轨（life/work 全局、project/daily 本项目）＋`/api/todo`＋会话区「待办」栏。清单不进系统提示，只一行静态收尾提示。
- **P1+ 四象限（2026-12-04）**：`[q1]`–`[q4]`（也可用 important/urgent 换算）；排序=未完成 → 到期升序 → 象限 → 时间；支持按象限过滤。
- **P1+ 过期标记（2026-12-04）**：`listTodos` 给每条算 `overdue`（未完成且 due < 今天）与 `today`，面板在条目元信息里显示「已过期」，`/api/todo` 另给 `overdue` 计数。
- **P1+ 待办文件的名字（2026-12-04）**：`MEM/archive/TODO.md`、`global_mem/TODO-life.md`、`global_mem/TODO-work.md` 在面板里显示成「待办清单（本项目/生活/工作）」，不再是一串文件名。

### 面板与工具

- **P2 技能管理与建议队列（2026-12-04）**：`skill_manage`（list/read/create/update/delete/suggest/suggestions/approve/reject）写 `<cwd>/.dsh/skills/<名字>/SKILL.md`；`memory_suggest` 一律进确认队列；技能建议落 `MEM/SUGGESTIONS.jsonl`，**用户批准才写文件**。
- **P3 渠道（2026-12-04）**：`de_notify` / `de_channel_send`。web 渠道自实现：正文落 `MEM/notifications/notifications.json`（30 天 / 500 条）、附件落 `MEM/notifications/attachments/`（≤20MB、每条 ≤10 个）。附件来源 **path / url / base64 / sessionImage** 四种；外部 IM 走 `globalThis.__dshChannelNotify`，没装如实报错。
- **P3+ sessionImage（2026-12-04）**：`sessionImage: true` 取本会话最近一张图（`agents` 找到会话 → 消息里的 image block ref → `attachments.imageHostPath(ref)` 拿真实路径）；`index` 可退回上一张；缺服务如实报错。
- **P4 设置页内页（2026-12-04）**：设置 / 技能 / 通知 / 模型 / 同步（+ 下面 P5/P6 的四个）。
- **P4+ 手编辑「规范化」（2026-12-04）**：面板文件底栏多一个按钮，按文件自己的写法重排（编号、间距、补 id、补声明行）；**会改内容就整份放弃**（列表式文件有条目前言时拒绝），先备份再写。

### 记忆面板（2026-12-04 追加）

- **日志栏「本地记忆-日志」（2026-12-04）**：日志一天一份文件，堆在文件树里没法翻 → 从树里拿出来，左栏底部在「注入记忆确认区」**之上**单独一栏。点它右栏显示日志：顶部右侧「日历 ▾」点开是月视图（`‹ 2026 年 12 月 ›` 翻月、日一二三四五六 排布、**只有真有日志的日期是亮的可点**、没日志的灰掉点不动、今天带小圆点、当前这天描边高亮；点一天就跳过去并自动收起，点浮层外面也收起）、正文按条目渲染，底栏「‹ 前一天 / 后一天 › / 最近一天 / 共 N 份」翻页；默认落在最近一天。宿主半 `tree` 多返回 `daily: { dir, files }`、`groups` 回到四组；客户端兼容旧宿主（还当第五组给的）——从组里取数、并从树里滤掉，刷新即生效不用重启。
- **日志日期选择改成日历（2026-12-04 四改）**：原来的 `<select>` 下拉换成左栏同一行的「日历 ▾」浮层（`position:absolute` 挂在 `position:relative` 的 wrapper 上，`zIndex:60`）——月视图自己算（`monthGrid`：月初前补空格、末尾补满周），日期优先取宿主的 `row.date`，旧宿主没这个字段就从 `2026-12-04.md` 文件名里抠（所以两个版本的宿主都能用）。测试断言：点「日历」出月份标题与星期行、12-03 可点／12-10 灰掉、点 12-03 正文换成三号日志且浮层收起。
- **点击被宿主宽度把手吞掉（2026-12-04 五改）**：症状——鼠标在面板上变 `col-resize`、拖动改的是消息区宽度，且左栏文件树/日志栏/确认区栏、右栏「日历」按钮都点不动；「轨迹」页没这毛病。成因（宿主源码实证）：会话视图里有两根 `.wSkVaW_widthHandle`（`position:absolute; top:0; bottom:0; z-index:0; cursor:col-resize; width:min(10px, …)`，`data-side=left` 用 `right:calc(50% + --dsh-chat-content-width/2 + 24px)`、`data-side=right` 用对称的 `left`），横跨整列且不随视图切换消失；`conversation.view` 里注册的面板根节点是静态布局，就排在它们下面，pointer 事件被把手先接走。`轨迹` 页不受影响是因为它自己的根 `.Y0dWHa_split` 本就是 `position:relative`。修法：面板根（记忆 `MemoryPanel`、待办 `TodoPanel`）加 `position:'relative'; zIndex:1`，盖住 `z-index:0` 那一层即可（不往 11 抬，免得盖住布局层的右侧栏把手）。测试里钉住 `element.props.style.position === 'relative'` 与 `zIndex === 1`（根节点没有 DOM 可断言的命中测试，只能钉样式声明）。
- **待办面板右边永远「暂无条目」（2026-12-04 六改）**：症状——左栏「本项目」计数是 1、点开右栏说「暂无条目」。成因：`todoPayload` 拿的是 `runTodoAction(…, 'list', …)` 的返回值，而那个返回值是**给人读的摘要**（`tracks` + `message` 文本 + `total/pending`），**`list` 分支根本不返回 `items`**；面板 `.filter(item => item.track === track)` 于是永远过滤空数组。修法：web 层直接调 `listTodos`（结构化那份），自己拼 `{ ok, date, tracks, items, total, pending, overdue, cwd }`；`runTodoAction` 保持只回摘要（工具结果不带全量 items，别撑大模型输入）。回归断言在 `tests/memory.test.js` 的 Web 用例里（写一条 `MEM/archive/TODO.md` → `GET api/todo?track=&all=0` → `items.length === 1`、`track === 'project'`、id/象限/正文逐项对）。**这是宿主半改动，要重启 dsh 才生效**（前两次的日历与 z-index 都只是客户端）。
- **数量上限改成两条合计（2026-12-04 七改，作者本人定）**：原先是按层分四项（本项目注入 6 / 本项目归档 6 / 全局注入 3 / 全局归档 3），改成 **注入全文 ≤8、归档 ≤13**（本项目 + 全局合计，不分区）；归档额度更大是因为每个注入文件都可能有一个 `*-archive.md` 版本落进归档。改动点：`layout.js` 的 `CAPS` 只剩 `injected/archive` 两键、`paths.js` 的分桶从四个变两个、`web.js` 的 `counts` 同步、面板设置页文案改成「上限：注入 x/8，归档 y/13」。回归断言：8 个注入文件**不**告警、第 9 个才告警且消息里带「上限 8」（`tests/memory.test.js`）。**只告警不删文件**这条不变。
- **面板跟着会话走（2026-12-04 八改，修「切换工作区后记忆栏还显示旧工作区」）**：槽位 `inject(sessionId)` 把当前会话 id 交给面板，面板每个请求都带 `session=`；宿主 `workspaceOfSession()` 按 `<DSH_HOME>/sessions/<编码工作区>/<会话 id>` 反查回路径（`cwdOf` 优先级：显式 `cwd` > 会话 id > 上一次见到的 cwd）。`guardPath` 也走这条解析，所以**给别的工区存文件不会再被按本工区拦下**。认不出的会话 id 退回老行为，不报错。

### 书签 / 画板 / 全景

- **P5-1 书签（2026-12-04）**：`dbookmark`（list/add/remove）→ `MEM/bookmarks/bookmarks.json`（≤500）。
- **P5-2 画板（2026-12-04）**：`dcanvas`（list/get/upsert/remove）→ `MEM/canvas/boards.json`（≤50 块、每块 ≤200 节点 / ≤400 连线，连线两端必须是已有节点）；面板 SVG 按坐标画。
- **P6-2 简版全景（2026-12-04）**：`lib/coi.js` 的 `layeredLayout`（纯函数）把画板按连线分层：入度 0 当根、BFS 定层、环里的节点接在最后一层不丢；`/api/canvas` 每块板都带 `tree`，面板可切「按坐标 / 简版全景」。**不做自动总结**（原插件那套靠 LLM 反复总结，2128 行，不移植）。

### 会话

- **P5-3 广播（2026-12-04）**：`dbroadcast`（sessions/send/history）→ 审计 `MEM/broadcast/history.jsonl`。边界是硬的：默认只投本工作区、不投自己、跨区要显式开；`ctx.get('agents')` 缺了就如实说宿主没这个能力。
- **P5-4 会话编排（2026-12-04）**：`de_session`（list/send/tail/create）。list 列活会话（标注自己/别的工作区）、send 三种投法（followup / steer / inject）、tail 读最近消息（只取文本块）、create **默认关闭**（`allowSessionCreate`，会真开会话真花 token），审计 `MEM/sessions/created.jsonl`。
- **P6-1 建议投递（2026-12-04）**：`dadvisor`（push/list/drop/deliver）→ `MEM/advisor/queue.json` + `seen.json`。正文 sha1 前 8 位当 id，**同一条永远只投一次**；投递默认关闭（`allowAdvisorDeliver`），开了也要有当前会话 id 才投。

### 真同步

- **P6-3 记忆同步（2026-12-04）**，分三步做完：
  1. **条目身份证**：`lib/entryid.js`，每条落盘盖 `[id:xxxxxxxx]`（8 位 sha1），位置紧跟时间戳；**替换正文时保住原 id**；注入与匹配都看不见它（`stripMeta`/`normalizeForMatch` 先剥）。迁移脚本 `scripts/migrate-entry-ids.mjs`（`--dry-run`、有前言就跳过、写后回读比对、失败还原）：本工作区 **61 个 .md / 55 个文件 / 729 条** 已补 id，备份在 `临时/记忆备份/entryids-*`。
  2. **合并纯函数**：`lib/syncdoc.js` 的 `mergeEntryLists`（同 id 比对、按日期取新、冲突留本地并列出）与 `planSyncDoc`（只算不写）。
  3. **导出/合并**：`sync export`（文档落 `<cwd>/临时/记忆同步/`）、`sync merge`（先备份再原子写）、`api/sync` 的 export/merge 动作 + 面板「导出（下载 JSON）／导入合并」。git 那条线只做 status/commit/push，不碰合并。

## 明确不做（附理由）

- **通知附件 `attachmentId` 来源**：宿主 `readImage(ref)` 要一整份 ref（id+mediaType+bytes+宽高），只给一个 id 拼不出来，硬拼只会造假 ref。→ 用 `sessionImage`。
- **面板里切模型**：DSH 输入框左侧本来就有模型选择器，插件再写一份会打架。
- **COI 完整版（≥1500 行）**：需要 LLM 反复总结的数据模型，收益不确定；简版复用画板已够用。
- **同步的后台定时 worker 与三方 git 合并**：现在的顺序是「手动导出 → 手动合并」，可回滚、可预演（`plan`）。真跑后台拉取需要另一套冲突面板，未见需求。
- **`CRITERION.md` 的内容不自动生成**：它是一份手写的判据合集，插件只负责「按归档轨读、按写法写」，怎么填由使用者的材料决定；批量导入用 `scripts/import-criterion.mjs --source <文件>`。

## 已知限制

- 会话相关的三个工具（`de_session` / `dbroadcast` / `dadvisor deliver`）只认**活着的**会话；关掉的会话读不到也投不进（宿主 `sessionPersistence` 未接）。
- `de_session create` 打开的会话由宿主 core 装配；本插件只保证「开了 / 投了第一条」，装配细节不归它管。
- 注入只在渲染文本变化时追加快照；三个 `*-archive.md` 与 daily 不注入（会打掉前缀缓存）。
- 面板九宫格靠 tab 排，窄窗口会挤（不再往会话区加 Tab，会话区仍是「记忆 / 待办」两个）。
