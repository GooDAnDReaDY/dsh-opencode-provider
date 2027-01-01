# 📦 @goodandready/dsh-opencode-provider

<div align="center">

<h3>面向 DeepSeek Harness 的 OpenCode Console 与 OpenCode Go 提供商插件</h3>

<p>
  <a href="https://goodandready.app/"><img src="https://img.shields.io/badge/🌐_DSH_Hub-goodandready.app-ff4500.svg?style=for-the-badge&labelColor=1a1a2e" alt="GoodAndReady 插件展厅"></a>
  <a href="https://www.npmjs.com/package/@goodandready/dsh-opencode-provider"><img src="https://img.shields.io/npm/v/@goodandready/dsh-opencode-provider?style=for-the-badge&color=crimson&logo=npm" alt="npm 版本"></a>
  <a href="https://github.com/GooDAnDReaDY/dsh-opencode-provider/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="许可证"></a>
</p>

</div>

<table align="center">
  <tr>
    <td align="center">
      ⭐ <strong>如果您喜欢这个插件，请在 GitHub 上为它点亮 Star</strong> — 这能让我知道插件对您有用，并鼓励我继续开发和维护它。
      <br><br>
      🐛 <strong>如果您发现 Bug 或希望增加功能</strong>，请使用任意语言在 GitHub 上提交 Issue — 我会评估您的建议，并在后续版本中实现有价值的改进。
    </td>
  </tr>
</table>

---

面向 [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/)（dsh）的 OpenCode / OpenCode Go 提供商插件。

插件注册两个原生 LLM 路由：

| 路由 | 产品 / 方案 | 基础接口 | 特性说明 |
|---|---|---|---|
| `opencode-direct` | OpenCode Console / Zen | `https://opencode.ai/inference` | 按量计费（pay-as-you-go） |
| `opencode-go-direct` | OpenCode Go / Go Plus | `https://opencode.ai/inference/go` | 订阅专属，含 5小时/每周/每月配额估算 |

密钥在每次调用时动态解析：在设置中或环境文件中更换凭据无需重启服务器即可立即生效。

`-direct` 后缀用于避免与内置 `llm-pi-ai` 已声明的 `opencode` / `opencode-go` 冲突。
重复 id 会触发 `DUPLICATE_DIRECTORY`，导致核心丢弃内置目录、其他提供商消失并禁用添加按钮。
旧会话继续使用内置路由；要使用本插件的账户、配额、回退和遥测，请选择
**OpenCode (plugin)** 或 **OpenCode Go (plugin)**。

## 架构示意

```mermaid
graph LR
    subgraph DSH["DeepSeek Harness 核心"]
        Agent["DSH 智能体 / 聊天"]
        Creds["凭据服务 / auth.json"]
    end

    subgraph Plugin["dsh-opencode-provider"]
        Router{"路由选择器"}
        Pool["多账户连接池<br/>(智能轮换与冷却)"]
        Heatmap["遥测与请求热力图<br/>(5小时 / 周 / 月)"]
        
        subgraph Transports["4 种底层传输协议 (Wire Transports)"]
            T1["OpenAI Chat"]
            T2["Anthropic Messages<br/>(Thinking Signatures)"]
            T3["OpenAI Responses"]
            T4["Google GenAI<br/>(thoughtSignature 重放)"]
        end
    end

    subgraph OpenCode["OpenCode 网关"]
        Console["opencode-direct (Console / Zen)"]
        Go["opencode-go-direct (Go / Go Plus)"]
    end

    Agent --> Router
    Creds -.-> Pool
    Router -->|opencode-direct| Pool
    Router -->|opencode-go-direct| Pool
    Pool --> Heatmap
    Pool --> Transports
    T1 & T2 & T3 & T4 --> Console & Go
```

## 功能全貌

- **4 种原生传输协议**，按模型自动优选：
  - OpenAI Chat Completions（DeepSeek、GLM、Kimi、MiMo、LongCat、Hy3、Step 等）。
  - Anthropic Messages（Claude、MiniMax、Qwen）。
  - OpenAI Responses（GPT、Grok、Muse）。
  - Google Generative AI（Gemini）。
- **完整数据类型流式支持**：文本、思考推理（reasoning）、流式工具调用（tool calls）、用量统计与 finish reasons。
- **多模态图像传输**：通过持久化附件服务，按协议原生转换与传输；**文件**转为 DSH 确定性 handle 文本（由 harness 提供只读路径），不传 inline 字节。
- **工具结果中的图像**在 Anthropic、OpenAI Responses、Google 和 OpenAI Chat 中内联；offloaded 或无法解析的图像保留文本占位符。
- **账户引导**：**Import all from auth.json** 将所有 OpenCode 密钥导入独立 credential ref 并添加账户；**Check all accounts** 刷新每个账户的配额与健康状态。
- **协议特定元数据重放**：
  - Anthropic 思考签名（`thinking signatures`）。
  - Google 历史函数调用中的 `thoughtSignature`。
- **多账户智能无缝轮换**：
  - 在生成流开始前，遇到 401/403/429 或配额用尽响应（400/402/403/429）自动重试下一个账户。
  - 最多 20 个账户，支持拖拽调整优先级。无效密钥冷却 5 分钟，超额冷却 10 分钟（或遵循 `Retry-After`），速率限制冷却 60 秒。上次成功服务的账户会提升到首位并在重启后保留。
  - 正在流式传输中的请求不会被打断，下一个请求会自动使用下一个可用密钥。
- **流中断恢复**：在首个有效输出前出现连接中断、空响应、可重试 SSE 错误（`overloaded_error`、`rate_limit_error`、`api_error`、`server_error`）或首包超时时，会在下一个健康账户上重试。未完成的第一个工具调用不会发送给 DSH；一旦输出有效文本、推理或完整工具调用，就禁止重试。由 `midStreamRetryEnabled`（默认开启）和 `firstTokenTimeoutMs`（默认 0，关闭）控制。
- **跨模型回退**：可选的 `fallbackChains`、`fallbackEnabled` 与 `fallbackOn`（`rate_limit`、`quota`、`server_error`、`timeout`）在当前模型所有账户失败后切换到下一个模型。最多三次切换，拒绝循环，图片请求跳过纯文本模型；请求会按目标传输协议重新构造并记录实际使用的模型。
- **跨传输历史清理器**：孤立 tool_result 转为安全文本，未闭合 tool-call 补充 `[tool execution interrupted]` 结果，丢弃没有有效签名的外部 thinking 块，移除空文本并合并连续同角色消息，为 Anthropic/Google 规范化工具调用 ID。
- **外发密钥脱敏**：`secretRedaction.mode`（默认 `off`，可选 `redact`、`block`）与 `notifyUser`。扫描 system、消息文本和 tool_result（跳过图像与文件块）：PEM 私钥、常见 token 前缀、URL 凭据、经过校验的自定义正则和精确 allowlist。`redact` 替换为 `[REDACTED:TYPE#N]`；`block` 在本地以 `LlmError` 码 `SECRET_DETECTED` 终止并仅返回规则类型。请求日志只记录 `redactedCount`/`ruleTypes`；设置页提供本地规则测试，`notifyUser` 在输入框下方显示提示。
- **提示词缓存（Anthropic）**：Claude 模型默认 `promptCaching: auto`，`promptCachingMinChars` 默认 1024；添加最多 4 个 ephemeral `cache_control` 断点（system、tools、最近消息块），保留已有标记；从 `message_start` 与 `message_delta` 合并 `cache_read_input_tokens`/`cache_creation_input_tokens`。分析面板展示 Prompt cache 区块（命中率与预计节省）；cache read 按 0.1×、cache write 按 1.25× input 计费，除非网关提供明确费率。
- **工具 Schema 优化**：`toolSchemaOptimization`（默认 `off`，可选 `safe`、`aggressive`）与 `toolDescriptionMaxChars`（240）。safe 移除 `$schema`/`$id`、多余空白、空 description 与冗余 title，并确定性地排序键；aggressive 另外截断描述，保留首句与 enum。校验关键字保持不变，结果使用 LRU 32 缓存，`toolSchemaSavedChars`/`toolSchemaSavedTokens` 记录到请求日志和分析摘要。
- **预算上限**：可选的供应商级与按账户 USD `dailyUsd` / `weeklyUsd` / `sessionUsd` 限制；日/周按 UTC（周一 00:00 UTC）重置，会话按当前 DSH 会话 ID 统计，消费来自持久化请求日志，重启不丢计数。软阈值每个周期/会话只警告一次；硬上限按 `onHardCap` 执行（`block` → `BUDGET_EXCEEDED`、`rotate_account` 或 `fallback_free` 到 `fallbackModelId`）。未知价格模型按 `$0` 计入并标记 `unpricedRequests`；`/state` 与 `/analytics` 提供预算状态（`ok`/`soft`/`hard`、消费、上限、重置时间），修改上限无需重启。
- **并发与速率整形**：可按账户设置 `maxConcurrentPerAccount` 与 `maxRpmPerAccount`，使用 FIFO 队列和 `queueTimeoutMs`（`QUEUE_TIMEOUT`）；`AbortSignal` 取消立即生效，请求无论成功、失败或取消都在 `finally` 释放槽位。首选账户繁忙且存在空闲账户时（无硬性固定限制）直接路由到空闲账户；`0` 表示完全透明。`/state` 输出每账户 `inFlight`/`queued` 及完整 `/state.shaper` 快照。
- **Token 估算与 Context Guard**：发送前使用快速本地启发式（`system + tools + messages + images`，拉丁/西里尔/CJK 不同系数，JSON 工具 Schema、代码块与每图固定 1024 token）。`contextGuard.mode` 默认 `warn`（记录带 breakdown 的警告与请求日志字段 `estimatedInputTokens`、`contextWindow`、`contextUtilizationPct`、`contextBreakdown`，绝不阻塞），`off` 关闭，`auto_upgrade_window` 在估算利用率 ≥98% 时于发网前切换到 `largeContextModelId`。
- **自适应账户路由**：`routingStrategy` 默认 `weighted`（按配置顺序）；`adaptive_latency` 通过每账户最近 20 次请求的内存环形缓冲区、15 分钟窗口计算 EWMA/p50/p95 TTFT、错误率与时间衰减，并按 `baseWeight × latencyFactor × stabilityFactor` 排序。`latencyPenaltyThresholdMs` 默认 5000；新账户保持中性，用户取消与队列超时不扣分，与账户无关的请求/模型错误（如不支持的协议 400）只记日志而不降低健康度，固定账户与模型规则保持优先，粘性/提升账户仅在严重退化时让位。`/state.accounts[]` 提供 `ttftP50Ms`、`ttftP95Ms`、`errorRate`，设置页显示紧凑健康徽章。
- **账户层级与时间表**：账户可设为 `primary`（默认）或 `backup`；仅当所有 primary 都不可用/失败（冷却、预算、时间表外、禁用或本次请求失败）时才尝试 backup。可选 `schedule`（`enabled`、IANA `timezone`、`days` 0–6、`startTime`/`endTime` `HH:MM` 支持跨午夜、`mode` `allow`/`quiet`）在发送前过滤账户；跳过的账户记录原因 `outside_schedule`，若全部账户都在时间表外则返回 `NO_ACCOUNT_IN_SCHEDULE` 并附带最近活跃窗口。`/state.accounts[]` 提供 `tier` 与 `scheduleActive`；设置页提供角色选择、时间表编辑器与状态徽章。粘性 backup 账户在 primary 恢复后自动回到 primary。
- **自动路由 `opencode/auto`**：`autoRouter.enabled` 为 true 时，虚拟模型 `opencode/auto` 出现在目录中并按本地确定性规则路由（无额外网络调用）：图片 → `visionModel`（回退 `heavyModel`），大上下文 / 大量工具 / 复杂分析标记 → `heavyModel`，无工具的短提示 → `fastModel`，其余 → `balancedModel`。阈值：`shortPromptMaxChars`（800）、`heavyContextMinChars`（32000）、`heavyToolsMinCount`（10）；提示中的手动覆盖（`@auto:fast`、`[auto=heavy]`、`/auto vision`）优先。请求日志记录虚拟模型名（`requestedModel`/`virtualModel`）、实际服务模型、`autoReason` 与 `autoTier`；token/费用归属实际模型，分析摘要增加 `autoRoutedRequests`、`autoReasons`、`autoRoutes`。选中的模型沿用常规账户 failover 与跨模型回退。关闭时（默认）目录与路由行为不变；关闭时请求 `opencode/auto` 返回 `AUTO_ROUTER_DISABLED`。
- **侧边栏配额卡片**：**Auto / Always / Off** 模式；`Auto` 在存在 Go 用量时显示，`Off` 停止后台轮询。
- **多账户额度与健康监控**：每行独立展示 5 小时、每周与每月使用情况，活跃账户驱动侧边栏与配额面板。
- **每账户预计可用时长**：按各窗口的平均消耗速度估算耗尽时间，并标记在重置前最先耗尽的窗口；API 仅提供当前百分比与重置时间，因此为近似值。
- **模型 ➔ 账户路由规则**：支持 Glob 通配符（如 `*free*`、`deepseek-*`）将模型优先绑定至特定账户，其他账户保留为备用。
- **按模型覆盖**：可在设置中为每个模型修改上下文窗口和输出上限；`0` 表示该模型省略输出上限。
- **配额回退**：在设置中选择免费模型；Go 返回配额错误时，同一请求通过 Console/Zen 重试一次。若回退也失败，返回原始配额错误。
- **会话粘性账户**：同一会话优先使用上次成功的账户，并通过本地 `sticky.json` 跨重启保留（仅哈希后的 session id 和密钥指纹）；显式模型规则、固定账户和配额回退优先。
- **路由追踪**：配额面板显示最近的账户/模型决策（`rule`、`sticky`、`rotation`、`quota-fallback`、`model-fallback`、`outside_schedule`、`auto-router`），不记录提示词或密钥。
- **按账户请求统计**：请求日志记录 `ok`、`latencyMs`、`ttftMs` 和 `error`；热力图表格显示每个账户的请求数、错误数及平均延迟/TTFT。
- **本地时间请求热力图**：星期×小时交互式热力图，排除系统心跳与重复记录，可按模型或账户过滤，请求日志仅保存 `{at, provider, model, purpose, account, reason, ok, latencyMs, ttftMs, error, attempts, requestedModel, retryReason, session, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, redactedCount, ruleTypes, toolSchemaSavedChars, toolSchemaSavedTokens, estimatedInputTokens, contextWindow, contextUtilizationPct, contextBreakdown, virtualModel, autoReason, autoTier}` 元数据（不适用时省略可选字段），不保存任何提示词、回复、密钥或检测到的密钥值。
- **稳定的 `x-opencode-session` 标头**：根据 DSH 会话 ID 派生，确保重试与连续对话复用相同的网关路由键。
- **实时模型目录**：自动从 `/v1/models` 同步，并以 `models.dev` 生成文件作为回退。
- **代理模式**：实时 `proxyMode`（`system`、`direct` 或 `custom`）控制推理、模型目录和额度检查。`system` 跟随宿主 `HTTP_PROXY`/`HTTPS_PROXY` 环境；`direct` 忽略代理环境强制直连；`custom` 使用 `proxyUrl`（HTTP、HTTPS 或 SOCKS5）并复用 dispatcher。默认行为不变：空的 `proxyUrl` 继承宿主系统代理，`proxyUrl: ""` 并不等于直连；已有非空 `proxyUrl` 的旧配置仍按 `custom` 处理。`proxyUsername` 与凭据服务中的密码可为 HTTP 和 SOCKS5 启用 Basic 认证，密码不会返回浏览器。使用 `system` 时也可将 `opencode.ai` 加入 `NO_PROXY` 来绕过宿主代理。
- **路由开关**：可独立启用或禁用 Console/Zen 与 Go/Go Plus 路由；禁用的路由会从选择器移除并拒绝请求，至少保留一个路由。
- **Go 订阅额度估算**：每月美元额度以及 5 小时、每周和每月的估算请求次数。
- **`/opencode` 斜杠指令**：快速查询状态、配额、账户、模型及执行联通性测试。
- **TUI 设置**：`/settings → OpenCode` 支持密钥、端点、allowlist、活动账户、回退模型、粘性路由和超时。
- **Web UI 一键更新**：设置页集成版本比对与一键热更新按钮。
- **MCP 工具上限防护**：在大规模 MCP 工具集达到 128 工具限制时，优先保留 DSH 核心系统工具。

## 安装指南

从源码构建与打包：

```bash
npm install
npm run build
npm pack
```

通过**打包文件 (.tgz)**安装：

```bash
dsh plugin --profile web add /absolute/path/to/goodandready-dsh-opencode-provider-<version>.tgz
# DSH 桌面端：
dsh plugin --profile desktop add /absolute/path/to/goodandready-dsh-opencode-provider-<version>.tgz

# 或从 npm 安装已发布版本：
dsh plugin --profile web add @goodandready/dsh-opencode-provider@<version>
```

安装完成后重启 dsh 或 DSH 桌面端，在模型选择器中选择 **OpenCode (plugin)** 或 **OpenCode Go (plugin)** 即可。

## 配置示例

```yaml
- id: llm-opencode
  name: "@goodandready/dsh-opencode-provider"
  config:
    apiKeyEnv: OPENCODE_API_KEY   # 环境变量或 DSH 凭据名
    # apiKey: oc_sk_...           # 仅本地调试，严禁提交代码库
    openCodeAuthEntry: opencode-go
    requestTimeoutMs: 300000
    streamIdleTimeoutMs: 300000
    visibleModels: []
    modelTransports: {}
    # fallbackEnabled: false
    # fallbackOn: [rate_limit, quota, server_error]
    # fallbackChains: { "gpt-6-luna": ["claude-haiku-5-5"] }
    # midStreamRetryEnabled: true
    # firstTokenTimeoutMs: 0
    # secretRedaction: { mode: off, notifyUser: true, customPatterns: [], allowlist: [] }
    # promptCaching: auto
    # promptCachingMinChars: 1024
    # toolSchemaOptimization: off
    # toolDescriptionMaxChars: 240
    # budgets: { dailyUsd: 5, weeklyUsd: 25, softThresholdPct: 80, onHardCap: block, fallbackModelId: "", accounts: { "Go #2": { dailyUsd: 2 } } }
    # maxConcurrentPerAccount: 0
    # maxRpmPerAccount: 0
    # queueTimeoutMs: 30000
    # contextGuard: { mode: warn, warnThresholdPct: 85, largeContextModelId: "" }
    # routingStrategy: weighted       # weighted | adaptive_latency
    # latencyPenaltyThresholdMs: 5000
    # autoRouter: { enabled: false, fastModel: "", balancedModel: "", heavyModel: "", visionModel: "", shortPromptMaxChars: 800, heavyContextMinChars: 32000, heavyToolsMinCount: 10 }
    accounts:
      - label: Go #2
        apiKeyEnv: OPENCODE_API_KEY_2
        # tier: backup
        # schedule: { enabled: true, timezone: Europe/Moscow, days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "18:00", mode: allow }
    activeAccount: ''            # 固定指定活跃账户名称
```

### 密钥解析顺序

1. DSH 配置中的 `config.apiKey`。
2. DSH 凭据服务中由 `apiKeyEnv` 指定的凭据。
3. `~/.local/share/opencode/auth.json` 中的 `openCodeAuthEntry` 项（默认 `opencode-go`）。
4. 进程环境变量或 `$DSH_HOME/.env`。

### 模型到账户路由规则

```yaml
modelAccountRules:
  - pattern: "*free*"
    account: "free"
  - pattern: "your-provider-*"
    account: "go"
```

### 跨模型回退与流恢复

在 **设置 → OpenCode → Model fallback chains** 或 YAML 中配置：

```yaml
fallbackEnabled: true
fallbackOn: [rate_limit, quota, server_error, timeout]
fallbackChains:
  "gpt-6-luna": ["claude-haiku-5-5", "deepseek-v4.1-flash"]
```

先在所有账户上尝试主模型；只有全部账户都因所选触发条件失败时才切换到链中的下一个模型（最多三次切换，拒绝循环）。400 请求错误、无效凭据和用户取消不会触发回退；含图片的请求会跳过纯文本模型。`midStreamRetryEnabled`（默认开启）会在首个有效输出前于下一个账户上重试中断、空或停滞的流；`firstTokenTimeoutMs`（默认 0，关闭）设置首输出超时。部分工具调用在完成前不会暴露给 DSH。请求日志、路由追踪和分析会把费用与 token 归属到实际服务的模型。

### 外发密钥脱敏、提示词缓存与工具 Schema

在 **设置 → OpenCode** 或 YAML 中配置：

```yaml
secretRedaction:
  mode: redact                  # off（默认）| redact | block
  notifyUser: true
  customPatterns: ["tok_[A-Z]{3}\\d{2}"]
  allowlist: ["keep-me"]
promptCaching: auto             # auto（默认）| off
promptCachingMinChars: 1024
toolSchemaOptimization: safe    # off（默认）| safe | aggressive
toolDescriptionMaxChars: 240
```

密钥脱敏在任何传输请求之前本地执行，不修改原始 DSH 消息，并跳过图像/文件块。内置规则覆盖 PEM 私钥、`sk-ant-*`/`sk-proj-*`/`sk-*`、GitHub token、AWS 密钥、Slack token 与 URL 凭据；自定义正则最多 32 条、每条 200 字符，拒绝嵌套量词、歧义重复/重叠无限量词与反向引用，单条消息扫描上限 256 KiB。Allowlist 使用精确值匹配。`redact` 按类型编号占位符（`[REDACTED:OPENAI_KEY#1]`）；`block` 不访问网络并以 `SECRET_DETECTED` 仅携带规则类型终止。静态配置中的无效规则会在设置页显示以便修正，运行时跳过；`/config` 对无效的脱敏/提示缓存/工具 Schema 值返回 400。提示词缓存仅用于 Claude 模型，已有 `cache_control` 会保留并计入四个断点上限。工具 Schema 优化使用 32 项 LRU 缓存相同输入，`off` 保持不变；Secret redaction 卡片中的本地测试按钮可预览脱敏结果而不发送任何请求。

### 预算、并发整形与 Context Guard

在 **设置 → OpenCode** 或 YAML 中配置：

```yaml
budgets:
  dailyUsd: 5                    # 留空则关闭该限制
  weeklyUsd: 25
  sessionUsd: 2
  softThresholdPct: 80
  onHardCap: block               # block | fallback_free | rotate_account
  fallbackModelId: ""
  accounts:
    Go #2: { dailyUsd: 2, weeklyUsd: 10 }
maxConcurrentPerAccount: 2       # 0 表示关闭
maxRpmPerAccount: 60             # 0 表示关闭
queueTimeoutMs: 30000            # 0 表示关闭队列超时
contextGuard:
  mode: warn                     # off | warn | auto_upgrade_window
  warnThresholdPct: 85
  largeContextModelId: ""
```

预算在发送请求前基于持久化请求日志计算；每日按 UTC 00:00 重置，每周按周一 00:00 UTC 重置，会话按当前 DSH 会话 ID 统计。软阈值记录警告并在每个周期/会话发送一次 composer 通知；硬上限返回结构化 `BUDGET_EXCEEDED`（上限、累计消费、重置时间），或轮换账户、切换到 `fallbackModelId`。未知价格请求按 `$0` 计入并标记 `unpricedRequests`。`GET /dsh-opencode/state` 与 `/analytics` 返回 `budgets`，`/state.accounts[]` 返回实时 `inFlight`/`queued`。整形器按账户限制并发与 RPM，使用 FIFO 队列，`AbortSignal` 取消立即移除，超时返回 `QUEUE_TIMEOUT` 并允许常规 failover；单账户覆盖使用 `accounts[].maxConcurrentPerAccount`/`maxRpmPerAccount`。Context Guard 的估算仅为启发式：`warn` 永不阻塞，`auto_upgrade_window` 在估算利用率 ≥98% 时于发网前切换到 `largeContextModelId` 并将估算写入请求日志。

### 自适应路由、账户层级、时间表与 `opencode/auto`

在 **设置 → OpenCode** 或 YAML 中配置：

```yaml
routingStrategy: adaptive_latency  # weighted（默认）| adaptive_latency
latencyPenaltyThresholdMs: 5000
autoRouter:
  enabled: true
  fastModel: "fast-model-id"
  balancedModel: "balanced-model-id"
  heavyModel: "heavy-model-id"
  visionModel: "vision-model-id"
  shortPromptMaxChars: 800
  heavyContextMinChars: 32000
  heavyToolsMinCount: 10
accounts:
  - label: primary-work
    apiKeyEnv: OPENCODE_API_KEY_1
  - label: reserve
    apiKeyEnv: OPENCODE_API_KEY_2
    tier: backup
    schedule:
      enabled: true
      timezone: Europe/Moscow
      days: [1, 2, 3, 4, 5]
      startTime: "09:00"
      endTime: "18:00"
      mode: allow
```

`adaptive_latency` 为每个账户保留最近 20 次完成请求的环形缓冲区（15 分钟窗口），计算带时间衰减的 EWMA/p50/p95 TTFT 与错误率。有效权重为 `baseWeight × latencyFactor × stabilityFactor`；冷启动账户权重为 1.0，慢速或失败账户随衰减恢复。用户取消与队列超时不计入健康统计。固定账户与模型规则不重排；粘性/提升账户保持优先，除非权重因子 ≤ 0.25 或错误率 ≥ 50%。`/state.accounts[]` 提供 `ttftP50Ms`、`ttftP95Ms`、`errorRate`，账户编辑器中显示健康徽章。

层级与时间表在账户排序前应用。backup 候选排在 primary 之后，仅在所有 primary 候选耗尽/不可用（含同一请求内重试后失败）时尝试。`schedule.days` 使用 0 = 周日 … 6 = 周六，空数组表示每天；跨午夜窗口以起始星期为准；`mode: quiet` 表示安静时段（窗口内禁用）。`/state.accounts[]` 提供 `tier` 和 `scheduleActive`，设置页提供 Primary/Backup 选择、时间表编辑器及状态徽章。

`autoRouter.enabled: true` 时，虚拟模型 `opencode/auto` 加入目录并按确定性规则本地路由：提示覆盖（`@auto:fast`、`[auto=heavy]`、`/auto vision`）、图片 → `visionModel`（回退 `heavyModel`）、大上下文 / 工具过多 / 复杂分析标记 → `heavyModel`、无工具短提示 → `fastModel`、其余 → `balancedModel`。选中的模型沿用账户轮换、冷却与跨模型回退链；token 与费用归属实际服务模型。请求日志记录 `requestedModel`/`virtualModel`、实际模型、`autoReason`、`autoTier`；分析摘要增加 `autoRoutedRequests`、`autoReasons`、`autoRoutes`。关闭（默认）时目录与行为不变。

## 常用指令

```bash
/opencode status            # 查看账户健康状态、配额与路由规则
/opencode usage             # 查看当前配额窗口
/opencode accounts          # 账户列表与 5h/周/月消耗
/opencode models            # 模型列表与 Go 方案限制
/opencode rules             # 模型到账户规则
/opencode test [model]      # 发送最小化测试请求
```

在 **设置 → OpenCode → `/opencode` 命令语言** 中选择 `中文` 即可切换输出语言，默认英语。

### 引擎矩阵

`npm run test:engine -- <candidate.tgz>` 使用 `engines.dsh`、`dsh.compatibility.dsh` 与 `dsh.compatibility.dshReleases` 校验不可变的已构建包，并检查只打包生产文件。清单在所有兼容性范围中声明 DSH 0.2.1-rc.2–0.2.1-rc.5、0.2.2、0.2.3-alpha.2 与 0.3.0-rc.1。该命令只读：不安装 DSH、不启动运行时、不解压归档、不修改其他插件，也不需要清理。兼容性执行在批准的 MiniPC 测试环境上使用已发布候选包完成，绝不使用 worktree 路径，也不强制结束进程或递归删除。

## 0.5.22–0.5.36 新增

- **代理认证**：`proxyUsername` 与凭据服务中的密码支持 HTTP/HTTPS/SOCKS5，密码不会返回浏览器。
- **路由开关**：Console/Zen 与 Go/Go Plus 可独立启停；禁用路由会从选择器移除并拒绝请求。
- **按模型覆盖**：上下文、输出上限、传输；`0` 表示不发送输出上限。
- **分析与热力图**：请求、令牌、TTFT、延迟、模型/日期/会话及星期×小时网格；只读取本地数值元数据。
- **配额模式** Auto/Always/Off、粘性路由、`autoSwitch`、账户切换提示与更新卡片。
- **Admin token** 用于 LAN/Web profile；通过代理且未配置 token 的请求将被拦截 (401 fail-closed)。

## 安全规范

- 同源检查用于防御 CSRF，并非身份认证。在配置文件（`adminToken`）或 `OPENCODE_ADMIN_TOKEN` 中设置管理员令牌后，所有 `/dsh-opencode/*` 路由都要求 `x-opencode-token` 或 `Authorization: Bearer`；设置界面会要求输入一次并保存在当前浏览器。未设置令牌时 Loopback 客户端可用，LAN 客户端返回 401。更新 POST（`/update`）即使配置 admin token 也仍仅限 loopback；LAN 配置下更新卡片会显示本地限制提示。
- `npm audit` 仍报告 `zod < 4.6.6`（GHSA-mrhx-c7xc-m3w5）：`@deepseek-ai/dsh-*` 0.2.2-rc.1 固定使用 zod 4.4.3。目前没有使用 4.6.6 的 DSH 0.2.2 版本；本插件不打包 zod，也不使用强制 override。待上游 DSH 更新后重新审计。
- 密钥冷却状态通过 SHA-256 哈希指纹持久化，本地日志不保存提示词与明文密钥。

## 限制

- 文件附件以 DSH 的文本句柄转发，而不是内联字节。工具结果中的图片在 Anthropic、OpenAI Responses、Google 与 OpenAI Chat 上内联；offloaded 或无法解析的图片使用文本占位符。
- 配额接口 (`/zen/go/v1/usage`) 是非官方接口，可能变更；聊天不依赖它。
- 费用只由 DSH 原生指示器显示，插件不额外添加 composer 费用标签。
- 自动更新（POST `/update`）仅在 loopback 浏览器或 DSH Desktop 中可用；LAN 配置下更新卡片会显示本地限制提示，即使配置了 admin token。此外还需要运行时暴露 DSH CLI 入口；没有入口时卡片只显示当前/最新版本并指向插件管理器。
- 订阅请求数是 OpenCode 公布的估算值，不是强制配额；最终以网关为准。
- “按模型用量”聚合本地 projection 缓存，并把整个会话归到最后使用的模型；记录了会话与 token 用量的回退请求会归属到实际服务的模型，否则仍为近似值。不会读取提示词或标题。
- `opencode-direct` (Console) 路由没有按模型限额；主要目标是 Go。

## 可视化验证

![OpenCode：自适应路由、账户层级、时间表与自动路由](media/visual-verification.png)

0.5.61 候选版本在 DSH Web 测试 profile（浅色主题）中的可视化验证：账户策略的 Primary/Active 与 Backup/Outside schedule 状态、Account routing strategy（Adaptive latency / 5000 ms），以及 Auto-router（opencode/auto）层级目标模型与阈值设置。

## 许可证

MIT © [GooDAnDReaDY](https://github.com/GooDAnDReaDY)。详见 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。

