# dsh-memory-evolve2

DSH（DeepSeek Harness）的分层记忆插件：**记忆文件放在你自己的工作区里**，跟着项目走——换机器、换目录、备份工作区，记忆一起搬。
带 Web 记忆面板（Markdown + KaTeX、直接编辑保存）、独立日志栏、四轨待办、注入记忆确认区，以及设置里的「DSH记忆」九个内页。

零运行时依赖（唯一的第三方文件是 vendored 的 KaTeX，用来渲染公式）。

## 和上游的关系

本项目是对 **[csyangwen/dsh-memory-evolve](https://github.com/csyangwen/dsh-memory-evolve)** 的一次**改进重构**，不是原样搬运。主要三处不同：

1. **重做了记忆栏、待办栏的 UI**——记忆面板换成「四组文件树 + 独立日志栏 + 日历选日期 + KaTeX 正文渲染 + 就地编辑保存」；待办面板换成「四轨 + 四象限过滤 + 已过期标记 + 一条行内新建」。
2. **扩展了记忆文件的数量**——一共 10 个记忆轨：项目层 8 个（5 个全文注入 + 2 个归档 + 按天拆分的日志），全局层 2 个；并带「超出上限只告警、不丢文件」的体检。
3. **把项目记忆文件放回项目工作区**——从 `<DSH_HOME>/memories/projects/<hash>/` 搬到 `<cwd>/MEM/`，让**项目记忆随项目工作区移动**，而不是锁在 DSH 主目录里的一个哈希目录中。

上游是 MIT 许可；本重构版同样 MIT，见 [LICENSE](./LICENSE)。

## 记忆文件布局

项目层在**工作区**里（`<cwd>/MEM/`），全局层在 DSH 主目录（`<DSH_HOME>/memory/global_mem/`）。
"注入" 决定它进不进系统提示。

### 本项目 `<cwd>/MEM/`

| 轨名 | 文件 | 写法 | 注入 |
|---|---|---|---|
| `priorities` | `PRIORITIES.md` | 有序列表、不盖时间戳 | 全文 |
| `scenario` | `SCENARIO.md` | 时间戳 | 全文 |
| `motivation` | `MOTIVATION.md` | 时间戳 | 全文 |
| `todo` | `TODO.md` | 时间戳 | 全文 |
| `key` | `KEY_NOTE.md` | 时间戳 | 全文 |
| `user` | `archive/USER_PROFILE.md` | 时间戳 | 只注入名字 |
| `criterion` | `archive/CRITERION.md` | 时间戳 | 只注入名字 |
| `daily` | `archive/daily/<YYYY-MM-DD>.md` | 时间戳（到分钟） | 不注入 |

### 全局 `<DSH_HOME>/memory/global_mem/`

| 轨名 | 文件 | 写法 | 注入 |
|---|---|---|---|
| `memory` | `MEMORY.md` | 时间戳 | 全文 |
| `globalUser` | `USER.md` | 时间戳 | 全文 |

数量上限（**按层合计，不分区**；超出**只告警、不丢文件**）：

- **注入全文 ≤ 8**（本项目 + 全局合计）
- **归档 ≤ 13**（本项目 + 全局合计）——额度比注入大，因为每个注入文件都可能有一个 `*-archive.md` 版本落在归档里

设了这个上限是为了别让系统提示被记忆吃满：注入的每一条都进上下文，归档的不进。

## 三种写法 + 首部声明行

每个记忆文件第一行是机器可读的声明，**不进注入**：

```
<!-- dsh-memory-format: timestamp -->
<!-- dsh-memory-format: ordered; stamp: off -->
<!-- dsh-memory-format: unordered -->
```

- `timestamp`：条目以 `[YYYY-MM-DD]`（或 `[YYYY-MM-DD HH:MM]`、`[HH:MM]`）开头，条目之间用一行 `§` 分隔。
- `ordered`：每条是一个顶格的 `1. ` `2. ` 列表项，续行缩进 3 空格，编号每次写盘自动重排。
- `unordered`：每条是一个顶格的 `- ` 项，续行缩进 2 空格。

没有声明行时按内容嗅探；存量的 `§` 块在三种写法下都读得出来（混排也不会读错）。

## 注入长什么样

系统提示里按写法分组明示，模型据此决定怎么写：

```
## 记忆文件写法（写条目时照此写，别混）
- Timestamp list: MEM/SCENARIO.md, MEM/MOTIVATION.md, MEM/TODO.md, MEM/KEY_NOTE.md
- Ordered list: MEM/PRIORITIES.md

## 归档记忆（默认不注入全文，需要时用 memory 工具按轨名读）
- MEM/archive/CRITERION.md（关键判据（归档），Timestamp list）
```

- 三个 `*-archive.md` 与 `archive/daily/` **不注入**——它们每次写入都变，注入只会打掉前缀缓存。
- `keyProgressiveDisclosure: 'summary'` 可把 key 轨换成「每条只给 id + 首行」，条目多时体积小一个量级，要用全文再 `memory expand`。
- 条目 id：每条落盘带 `[id:xxxxxxxx]`（8 位 sha1），替换正文时保住原 id，注入与匹配时看不见它。

## 注入记忆确认区

往**注入全文**的轨（priorities / scenario / motivation / todo / key / memory / globalUser）里 `add`，不会立刻写盘：
先进 `MEM/.pending.json`（全局的进 `global_mem/.pending.json`），面板左下「注入记忆确认区」亮数字，
点开每条一个可编辑盒子（同一文件的多次写入合并进同一个盒子）。点「确认」按各文件写法落盘，点「丢弃」全部清空。
归档轨（user / criterion / daily）直接落盘，不进队列。

## 工具（12 个）

| 工具 | 干什么 |
|---|---|
| `memory` | 读写分层记忆：add / list / replace / remove / archive / restore / expand / files |
| `memory_suggest` | 把一条内容放进确认队列等用户点头（不直接落盘） |
| `dtodo` | 待办四轨：life / work / project / daily，带四象限、到期日、按 id 勾选与改删 |
| `skill_manage` | 工作区技能管理：list / read / create / update / delete / suggest / approve / reject |
| `de_notify` | 给用户发通知（站内 / 已装的外部 IM 渠道），可带附件 |
| `de_channel_send` | 把文本、图片、文件直接发到用户眼前（不是「通知」语义） |
| `de_models` | 查可用模型清单（只读） |
| `dbookmark` | 给这轮对话打书签，落 `MEM/bookmarks/` |
| `dcanvas` | 记忆画板：节点与连线落 `MEM/canvas/boards.json` |
| `de_session` | 会话编排：list / send / tail / create（create 默认关） |
| `dbroadcast` | 广播：往一个 / 多个 / 全部本工作区会话投消息，带审计 |
| `dadvisor` | 建议投递：push / list / drop / deliver（deliver 默认关） |

会话类工具只认**活着的**会话（本插件不接宿主的 `sessionPersistence`）；跨工作区投放与投给自己默认拒绝。

## Web 面板

对话区上方「记忆」页：

- 左：**文件树四组**（本地记忆 / 本地记忆-归档 / 全局记忆 / 全局记忆-归档）+ 顶部「刷新」；
  底部两条切换栏——上面是 **「本地记忆-日志」**，下面是 **「注入记忆确认区」**（两者与右栏按钮区等高）。
- 日志栏：一天一份文件，所以不塞进树里。右栏是日志阅读器——顶部「日历 ▾」点开是月视图
  （只有真有日志的日期是亮的可点，没日志的灰掉；今天带小圆点，当前这天描边），
  底栏「‹ 前一天 / 后一天 › / 最近一天 / 共 N 份」，默认落在最近一天。
- 右：Markdown 渲染（标题/列表/表格/引用/代码块/行内样式/**KaTeX 公式**）；底部「编辑」→ 输入框 + 「保存」；
  「规范化」按该文件自己的写法重排（会改内容的地方一律拒绝——这个按钮只整理格式，不动一个字）。
- 保存前自动备份到 `<cwd>/临时/记忆备份/`，并做结构体检（空文件、编号断裂、缺声明行）——**只提示，不阻止**。

对话区上方「待办」页：左边四轨 + 四象限过滤 + 「显示已完成」，右边是条目（勾选、改、删、已过期标记），底部一条行内新建。

设置 →「DSH记忆」：九个内页——设置 / 技能 / 通知 / 模型 / 同步 / 书签 / 画板 / 会话 / 建议。

KaTeX：样式与字体由 DSH 前端全局加载，本插件只带 `vendor/katex.min.js`（0.16.22），经 `/memory-evolve2/katex.js` 按需加载。

## 配置

写在 `cordis.patch.yml` 的插件配置里（未知键会直接报错，避免拼错后静默失效）：

| 键 | 默认 | 说明 |
|---|---|---|
| `toolName` | `memory` | 记忆工具名（接管宿主原 `memory`） |
| `workspaceDir` | `MEM` | 工作区记忆根，**相对会话 cwd**，不许写绝对路径 |
| `globalDir` | `null` | 全局层根；null → `<DSH_HOME>/memory/global_mem` |
| `injectMemory` | `true` | 注入总开关 |
| `snapshotOrder` | `500` | 系统提示段顺序 |
| `injectionRules` | `{}` | 单文件注入覆盖：`{'MEM/KEY_NOTE.md': false}` |
| `injectSessionId` | `true` | 是否注入会话 ID 段 |
| `entryDatePrefix` | `true` | 写入时盖 `[YYYY-MM-DD]` |
| `confirmBeforeWrite` | `'injected'` | `injected` 只拦注入全文的轨 / `all` / `off` |
| `createDirs` | `true` | 首次写入自动建目录 |
| `snapshotEntryChars` | `0` | 注入时每条最多留几个字（0＝不截断） |
| `keyProgressiveDisclosure` | `'off'` | `off` 全文 / `summary` 只给 id + 首行 |
| `allowSessionCreate` | `false` | 允许 `de_session create` 真开会话（会花 token） |
| `allowAdvisorDeliver` | `false` | 允许 `dadvisor deliver` 真往当前会话塞消息 |

## 安装 / 更新

```
# 装（DSH 0.2.2+，profile 名按自己的来）
dsh plugin --profile web add <本目录或 git 地址>

# 改完源码后同步到安装副本（file:/git 依赖装进来是实体拷贝）
node scripts/sync.mjs

# 然后重启 dsh（模块与客户端 bundle 只在启动时装配）
```

只改 `lib/client.js`（浏览器半）时不用重启：bundle 的 rev 由文件 mtime/size 算出，刷新页面就取到新版。
改宿主半（`lib/*.js` 里除 client 之外的部分）必须重启。

## 测试

```
npm test
```

65 条用例，覆盖：三种写法的往返、条目 id、确认队列、归档移入移出、记路径与上限体检、注入文本、Web 路由（树/设置/读/存/待办）、
待办四轨与四象限、同步导出合并、会话与广播、建议投递、会话 id → 工作区反查（面板跟着会话走）、
以及客户端面板的结构断言（渲染出来的树、三条底栏等高、日历选日期、面板定位、每个请求都带 `session=`）。

## 迁移

```
# 旧布局 → 现布局：改名 + 补声明行 + 补建空文件，不动条目内容，改前整份备份
node scripts/migrate-layout.mjs --cwd <工作区> [--dry-run]

# 从 <DSH_HOME>/memories/projects/<hash>/ 搬进工作区 MEM/
node scripts/migrate.mjs [--dry-run]

# 给存量条目补 [id:xxxxxxxx]
node scripts/migrate-entry-ids.mjs [--dry-run]

# 把一份手写的判据 Markdown 并入 archive/CRITERION.md
node scripts/import-criterion.mjs --source <文件.md> [--dry-run]
```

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
- 同步是「手动导出 → 手动合并」，没有后台定时 worker。
- 面板注册在宿主 `conversation.view`：会话区仍是「记忆 / 待办」两个 Tab，不往会话区再加别的页；九宫格靠 tab 排，窄窗口会挤。

## 许可与致谢

MIT。上游 [csyangwen/dsh-memory-evolve](https://github.com/csyangwen/dsh-memory-evolve) 同为 MIT，其版权声明一并保留在 [LICENSE](./LICENSE) 中。
KaTeX 归其作者所有（MIT），`vendor/katex.min.js` 为未改动的原样分发。

开发过程与取舍记录见 [ROADMAP.md](./ROADMAP.md)。
