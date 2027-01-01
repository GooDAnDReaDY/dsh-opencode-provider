# 📦 @goodandready/dsh-opencode-provider

<div align="center">

<h3>OpenCode Console & OpenCode Go LLM Provider for DeepSeek Harness</h3>

<p>
  <a href="https://goodandready.app/"><img src="https://img.shields.io/badge/🌐_DSH_Hub-goodandready.app-ff4500.svg?style=for-the-badge&labelColor=1a1a2e" alt="GoodAndReady Showcase"></a>
  <a href="https://www.npmjs.com/package/@goodandready/dsh-opencode-provider"><img src="https://img.shields.io/npm/v/@goodandready/dsh-opencode-provider?style=for-the-badge&color=crimson&logo=npm" alt="npm version"></a>
  <a href="https://github.com/GooDAnDReaDY/dsh-opencode-provider/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge" alt="License"></a>
</p>

</div>

<table align="center">
  <tr>
    <td align="center">
      ⭐ <strong>If you like this plugin, please star it on GitHub</strong> — it shows me that the plugin is useful to you and motivates me to keep developing it.
      <br><br>
      🐛 <strong>If you find a bug or would like to request a feature</strong>, open a GitHub issue in any language — I will review your proposal and implement useful suggestions in a future plugin version.
    </td>
  </tr>
</table>

---

OpenCode / OpenCode Go provider plugin for [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) (dsh).

It registers two native LLM routes:

| Route | Product | Base |
|---|---|---|
| `opencode-direct` | OpenCode Console / Zen (pay-as-you-go) | `https://opencode.ai/inference` |
| `opencode-go-direct` | OpenCode Go / Go Plus subscription | `https://opencode.ai/inference/go` |

Requests resolve the key per call, so a changed credential reaches the next request without a restart.

The ids use the `-direct` suffix because the built-in `llm-pi-ai` catalog already owns
`opencode` and `opencode-go`. Reusing those ids makes the core registry reject the
duplicate (`DUPLICATE_DIRECTORY`) and drop the built-in catalog, which hides the other
providers and disables the add button. Existing sessions recorded under the old ids stay on
the built-in routes; select **OpenCode (plugin)** or **OpenCode Go (plugin)** for this
plugin's accounts, quotas, fallback and telemetry.

## Architecture

```mermaid
graph LR
    subgraph DSH["DeepSeek Harness Core"]
        Agent["DSH Agent / Chat"]
        Creds["Credentials / auth.json"]
    end

    subgraph Plugin["dsh-opencode-provider"]
        Router{"Route Selector"}
        Pool["Multi-Account Pool<br/>(Auto-Rotation & Cooldowns)"]
        Heatmap["Heatmap & Quota Telemetry<br/>(5h / Week / Month)"]
        
        subgraph Transports["4 Wire Transports"]
            T1["OpenAI Chat"]
            T2["Anthropic Messages<br/>(Thinking Signatures)"]
            T3["OpenAI Responses"]
            T4["Google GenAI<br/>(thoughtSignature Replay)"]
        end
    end

    subgraph OpenCode["OpenCode Gateway"]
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

## What works

- **Four wire transports**, chosen per model:
  - OpenAI Chat Completions (DeepSeek, GLM, Kimi, MiMo, LongCat, Hy3, Step, …).
  - Anthropic Messages (Claude Haiku, MiniMax, Qwen).
  - OpenAI Responses (GPT, Grok, Muse).
  - Google Generative AI (Gemini).
- **Text, reasoning, streamed tool calls, usage, finish reasons.**
- **Images** through the durable attachment service, rendered natively per transport; **file attachments** are projected to DSH's deterministic handle text (the harness supplies the read-only execution path), never inline bytes.
- **Tool-result images** are inlined by Anthropic, OpenAI Responses, Google and OpenAI Chat; offloaded or unresolved images keep the text placeholder.
- **Replay of provider metadata** where the endpoint requires it:
  - Anthropic thinking signatures.
  - Gemini `thoughtSignature` on historical function calls.
- **Multi-account rotation** before a stream starts: up to 20 accounts in drag-and-drop priority order, 401/403/429 and quota/usage-limit bodies (400/402/403/429). An invalid key cools down for 5 minutes, a quota rejection for 10 minutes or `Retry-After`, a rate limit for 60s or `Retry-After`. The account that served the last request is promoted for following conversations and survives restarts. A request already streaming is never replayed on another account; the next request uses the next usable key.
- **Mid-stream recovery**: when a stream breaks, returns an empty response, emits a retriable SSE error (`overloaded_error`, `rate_limit_error`, `api_error`, `server_error`) or stalls before the first useful output, the request is retried on the next healthy account and the targeted model. A partial first tool call is held back and never delivered to DSH. After any useful text, reasoning or valid tool call has been emitted, retries are forbidden. `midStreamRetryEnabled` (default on) controls this and `firstTokenTimeoutMs` (default 0 = off) adds a first-output deadline.
- **Cross-model fallback**: optional `fallbackChains` with `fallbackEnabled` and `fallbackOn` (`rate_limit`, `quota`, `server_error`, `timeout`) switch to the next model after every account of the current model fails. Up to three transitions are tried, cycles are rejected, and text-only models are skipped for image requests. The cascade rebuilds the request for the target transport and records the actual served model.
- **Cross-transport message sanitizer**: history is normalized for every target transport — orphan tool results become safe user text, unclosed tool calls receive `[tool execution interrupted]` results, foreign unsigned thinking blocks are dropped, empty text blocks and duplicate same-role messages are merged, and tool-call ids are normalized for Anthropic and Google.
- **Outbound secret redaction**: optional `secretRedaction.mode` (`off` default, `redact`, `block`) with `notifyUser`. Scans system text, message text and tool results (image/file blocks are skipped) for PEM private keys, common token prefixes and URL credentials, plus validated custom regexes and an exact allowlist. `redact` replaces matches with `[REDACTED:TYPE#N]`; `block` stops locally with `LlmError` code `SECRET_DETECTED` and rule types only. Request logs record only `redactedCount`/`ruleTypes`; Settings has a local pattern test, and `notifyUser` shows a composer notice.
- **Prompt caching (Anthropic)**: `promptCaching` defaults to `auto` for Claude models with `promptCachingMinChars` 1024. The Anthropic builder adds up to four ephemeral `cache_control` breakpoints (system, tools, recent message blocks), preserving existing markers, and merges `cache_read_input_tokens`/`cache_creation_input_tokens` from `message_start` and `message_delta`. Analytics shows a Prompt cache block with hit rate and estimated savings; pricing bills cache reads at 0.1× and cache writes at 1.25× input unless the gateway provides explicit rates.
- **Tool schema optimization**: `toolSchemaOptimization` (`off` default, `safe`, `aggressive`) and `toolDescriptionMaxChars` (240). Safe mode removes `$schema`/`$id`, collapses whitespace, drops empty descriptions and redundant titles, and sorts keys deterministically; aggressive mode also truncates descriptions while keeping the first sentence and enum lists. Validation keywords are preserved, results are LRU-cached (32), and request-log/analytics report `toolSchemaSavedChars`/`toolSchemaSavedTokens`.
- **Budget caps**: optional provider-wide and per-account USD `dailyUsd` / `weeklyUsd` / `sessionUsd` limits; UTC day/week boundaries (Monday 00:00 UTC) and session-scoped counters derived from the persistent request log, so restarts do not reset spend. Soft threshold warns once per period/session; hard cap follows `onHardCap` (`block` → `BUDGET_EXCEEDED`, `rotate_account`, or `fallback_free` to `fallbackModelId`). Unknown-price requests count as `$0` with an `unpricedRequests` marker. `/state` and `/analytics` expose budget status (`ok`/`soft`/`hard`, spend, limit, reset time); deleting or raising a limit applies without restart for the next request.
- **Concurrency & rate shaper**: optional per-account `maxConcurrentPerAccount` and `maxRpmPerAccount` with FIFO queueing and `queueTimeoutMs` (`QUEUE_TIMEOUT`); queue cancellation via `AbortSignal` is immediate and slots always release after completion, error or cancellation. When the preferred account is busy and another account is free (no pinned restriction), the request routes to the free account without waiting; `0` leaves the path transparent. `/state` reports per-account `inFlight` and `queued`, and `/state.shaper` exposes the full snapshot.
- **Token estimator & context guard**: fast local heuristic (`system + tools + messages + images`, with separate Latin/Cyrillic/CJK ratios, JSON tool schemas, code blocks and fixed 1024 tokens per image) estimates input utilization before dispatch. `contextGuard.mode` defaults to `warn` (logs a warning with breakdown and records `estimatedInputTokens`, `contextWindow`, `contextUtilizationPct`, `contextBreakdown` in request log; never blocks), `off` disables it, and `auto_upgrade_window` redirects requests at ≥98% utilization to `largeContextModelId` before any network call.
- **Adaptive account routing**: `routingStrategy` defaults to `weighted` (configured order); `adaptive_latency` scores accounts from an in-memory ring buffer of the last 20 requests per account over a 15-minute window (EWMA TTFT, p50/p95 TTFT, error rate, recency decay) and orders by `baseWeight × latencyFactor × stabilityFactor`. `latencyPenaltyThresholdMs` defaults to 5000; new accounts start neutral, user aborts and queue timeouts do not penalize, non-account request/model errors (for example unsupported-protocol 400s) remain logged without lowering health, pinned accounts and model rules stay respected, and sticky/promoted accounts are kept unless critically degraded. `/state.accounts[]` exposes `ttftP50Ms`, `ttftP95Ms` and `errorRate`, and Settings shows compact health badges.
- **Account tiers and schedules**: each account can be `primary` (default) or `backup`; backup accounts are attempted only after every primary account is unavailable (cooling, budget-blocked, outside schedule, disabled or failed in this request). Optional `schedule` (`enabled`, IANA `timezone`, `days` 0–6, `startTime`/`endTime` `HH:MM` including overnight windows, `mode` `allow`/`quiet`) filters accounts before dispatch; skipped accounts are logged with reason `outside_schedule`, and an all-outside pool raises `NO_ACCOUNT_IN_SCHEDULE` with the nearest active window. `/state.accounts[]` reports `tier` and `scheduleActive`, and Settings provides role and schedule editors plus status badges. A sticky backup account returns to primary as soon as a primary is available again.
- **Auto-router `opencode/auto`**: when `autoRouter.enabled` is true, the virtual `opencode/auto` model appears in the catalog and deterministically routes locally without extra network calls: images → `visionModel` (fallback `heavyModel`), large context / many tools / complex-analysis markers → `heavyModel`, short prompt without tools → `fastModel`, otherwise `balancedModel`. Thresholds are `shortPromptMaxChars` (800), `heavyContextMinChars` (32000) and `heavyToolsMinCount` (10); a prompt override such as `@auto:fast`, `[auto=heavy]` or `/auto vision` wins. Request logs record the virtual name (`requestedModel`/`virtualModel`), actual served model, `autoReason` and `autoTier`; tokens/cost are attributed to the actual model and analytics aggregates `autoRoutedRequests`, `autoReasons` and `autoRoutes`. Selected tier models flow through normal account failover and cross-model fallback. When disabled (default), the catalog and routing behavior are unchanged.
- **Per-account quotas**: each account row shows its own 5-hour / weekly / monthly usage, the active account drives the sidebar and quota panel, and the panel lists every account side by side.
- **Per-account runway**: estimates time to exhaustion from the average burn rate of each window and marks the first window projected to run out before its reset; approximate because the API exposes only the current percentage and reset time.
- **Model → account rules**: first matching glob pins a preferred account for that model; the other accounts remain fallbacks if it fails or is cooling.
- **Per-model overrides**: context window and output cap can be changed per model in Settings; `0` omits the output cap for that model.
- **Request heatmap** in the quota panel: a Monday-first weekday × hour grid in local time, plus a 24-hour aggregate strip underneath. Selectors switch between all requests, any single model, and any single account. A per-account table shows requests, errors and average latency/TTFT. The adapter appends request metadata `{at, provider, model, purpose?, account, reason, ok, latencyMs, ttftMs?, error?, attempts?, requestedModel?, retryReason?, session?, inputTokens?, outputTokens?, cacheReadTokens?, cacheWriteTokens?, redactedCount?, ruleTypes?, toolSchemaSavedChars?, toolSchemaSavedTokens?, estimatedInputTokens?, contextWindow?, contextUtilizationPct?, contextBreakdown?, virtualModel?, autoReason?, autoTier?}` to `~/.dsh/storages/dsh-opencode/requests.jsonl`; no prompt, response, key or detected secret value is stored. Auxiliary `session-title`/`compaction` calls are excluded from the heatmap and exact duplicate records collapse. The log compacts at 2 MB to the newest 5000 lines. Collection starts with this build — the projection cache only has `lastPromptAt`, not per-request timestamps.
- **Stable `x-opencode-session`** derived from the durable session id, so retries and every turn of a conversation reuse the same routing key.
- **Live catalog** from `/v1/models` with a generated `models.dev` fallback.
- **Proxy modes**: live `proxyMode` (`system`, `direct` or `custom`) controls inference, model discovery and usage checks. `system` follows the host `HTTP_PROXY`/`HTTPS_PROXY` environment; `direct` forces direct connections regardless of proxy environment; `custom` uses `proxyUrl` (HTTP, HTTPS or SOCKS5) with a reusable dispatcher. Default behavior is unchanged: empty `proxyUrl` inherits the host/system proxy and `proxyUrl: ""` does not mean direct; older configs with a non-empty `proxyUrl` remain custom. `proxyUsername` and a password in the credential service add Basic auth for HTTP and SOCKS5; passwords are never returned to the browser. With `system`, `opencode.ai` can also be added to `NO_PROXY` to bypass the host proxy.
- **Route switches**: enable or disable the Console/Zen and Go/Go Plus routes independently; a disabled route is removed from the picker and refuses requests. At least one route stays enabled.
- **Per-model subscription limits** from the OpenCode Go pricing table: monthly dollar allowance plus estimated requests for the 5-hour, weekly and monthly windows, for both Go and Go Plus. Shown in the model picker and the settings page; estimates only — the gateway remains the authority.
- **`/opencode` command** for status, usage, accounts, models, rules, and `test [model]`.
- **TUI settings section** for the terminal profile (`/settings → OpenCode`) with the key, endpoints, proxy, allowlist, active account, fallback model, sticky routing and timeouts.
- **Quota fallback**: choose a free model in Settings → OpenCode; a Go quota rejection retries once through Console/Zen.
- **Sticky account**: the last successful account is preferred for the same conversation and survives restarts via a local `sticky.json` (hashed session ids and key fingerprints only); explicit model rules and pinned accounts win.
- **Routing trace** in the quota panel and per-account heatmap filter.
- **One-click plugin update** in Settings → OpenCode: current/latest version, an update badge, and an **Update now** button that installs the exact npm version through the DSH CLI and asks for a restart. The host endpoint is `GET/POST /dsh-opencode/update`; the POST is loopback-only (a LAN Web profile shows the local-only hint).
- **Plan-aware Go picker**: hides models outside the Go table unless turned off; descriptions carry `Go`, `Console` or `FREE`.
- **Request-wide image budget** (newest images win, oldest become an omitted placeholder), inline images in tool results on all transports including OpenAI Chat, and **object-root tool-schema normalization** for MCP/third-party tools.
- **Usage analytics dashboard** in the quota panel: KPI cards (requests, tokens, success, input/output, reasoning, cache, TTFT, latency, errors), a 7/30/90 selector, and Models / Days / Sessions tables. Success and error cards show `—`: the local projection does not expose failed attempts or reasoning tokens. A **Prompt cache** block shows `cacheHitRate = cacheRead / (input + cacheRead + cacheWrite)` and estimated savings (`estimatedSavingsUsd`); tool-schema savings are aggregated from request-log records.
- **Fallback-aware analytics**: successful requests record actual model, requested model, session and token usage in the request log; when available, the analytics dashboard attributes fallback tokens and cost to the model that actually served each request and keeps the leftover projection total on the session's last-used model.
- **Usage by model** from the local session projection cache: sessions and tokens per OpenCode model. Only numeric metadata is read; titles and message content stay local.
- **On-screen indicators off by default**: All UI badges, buttons and ambient alerts (`usageDisplay` in sidebar footer, `showSwitchNotice` under composer) are initially disabled. Enable them in Settings → OpenCode.
- **Browser UI**:
  - **Settings → OpenCode**: key status, paste/import/clear, quota bars, accounts with primary/backup roles, schedules and health badges, model allowlist, per-model transport overrides, connection settings, outbound secret redaction with a local pattern test, prompt caching and tool-schema optimization, routing strategy, auto-router tiers/thresholds, budgets, shaper and context guard.
  - **Sidebar quota card** (`Off` by default; enable in Settings → OpenCode): a ring with the active account and the highest window, then 5-hour / weekly / monthly rows with remaining quota, reset countdown and bars; clicking opens the full quota panel in the center column. The panel scrolls internally, so the heatmap and usage table below the fold stay reachable.
  - **Cost** is shown only by DSH's native cost display; the plugin does not add a second composer pill.
  - Model price badges in the settings page; the OpenCode auth-entry field autocompletes from `auth.json`.
  - Host routes under `/dsh-opencode/*` serve state and accept writes with same-origin and JSON checks; loopback peers are trusted, and non-loopback profiles require an admin token. `GET /dsh-opencode/health` reports provider registration, accounts and model count.
  - The provider keeps core harness tools (`read`, `write`, `edit`, `bash`, `glob`, `grep`, …) when a large MCP set is trimmed to OpenCode's 128-tool limit.

## Install

Build and pack first:

```bash
npm install
npm run build
npm pack
```

Install the **packed tarball** into a profile:

```bash
dsh plugin --profile web add /absolute/path/to/goodandready-dsh-opencode-provider-<version>.tgz
# DSH Desktop:
dsh plugin --profile desktop add /absolute/path/to/goodandready-dsh-opencode-provider-<version>.tgz

# Or install the published package:
dsh plugin --profile web add @goodandready/dsh-opencode-provider@<version>
```

Restart dsh (or DSH Desktop), then pick **OpenCode (plugin)** or **OpenCode Go (plugin)** in the model picker.

> **Use the tarball, not the directory.** On dsh 0.2.1-rc.2 the Desktop CLI aliases a local
> directory passed to `dsh plugin add` as `@deepseek-ai/dsh-desktop-runtime` and overwrites
> the target's `package.json`. Installing the packed `.tgz` avoids that path and installs
> the package under its real name.

## Verified in DSH Desktop

Compatibility metadata admits DSH **0.2.1-rc.2–0.2.1-rc.5**, **0.2.2**, **0.2.3-alpha.2** and **0.3.0-rc.1** in `dsh.compatibility.dsh`, `dsh.compatibility.dshReleases`, `engines.dsh` and all peer ranges. Historical Desktop verification below was captured on **0.2.2-rc.1** and regression-tested on **0.2.1-rc.2/rc.4**: both routes activate, model discovery returns the live catalog, and a real chat request against the first catalog model returns `OK`.

The historical Desktop verification below was captured on 0.2.1-rc.4 (and retained rc.2/rc.3 compatibility):

- the plugin loads and `/dsh-opencode/state` returns `200`;
- the key is picked up from `~/.local/share/opencode/auth.json`;
- the live catalog returned 37 models with prices and Go limits;
- quota windows returned `rolling / weekly / monthly`;
- `/dsh-opencode/analytics` scanned 7 local sessions (0 OpenCode sessions yet, as expected before the first OpenCode chat);
- `/dsh-opencode/test` against the default flash model returned `{"ok":true,"text":"OK"}`;
- a second Go account was added, the default key was temporarily replaced with an invalid one, and `/test` rotated to the second account and still returned `OK`;
- the second account was already at ~98% of its monthly allowance; the rotation test pushed it over, so a later run surfaced `QUOTA`, marked the default as `invalid-credential` and `Go #2` as `quota` until its reset, with no active account;
- per-account usage returned `default` 1% / 5% / 2% and `Go #2` 9% / 4% / **100%** monthly (`rate-limited`), so the exhausted account is visible without a failed request;
- two `/test` requests produced `Tue 13:00 = 2` in the heatmap and two lines in `requests.jsonl`; the 24-hour strip shows the same value at 13:00;
- a third request with a free-tier model added a second per-model series, so the model selector is populated;
- after restarting Desktop, `Go #2` still showed its persisted `quota` cooldown while the restored default key was active;
- setting `*free* → Go #2` through `/config` returned the normalized rule from `/state`, and clearing it returned `[]`; the account list stayed unchanged;
- the redesigned sidebar card was checked in Desktop: `OpenCode Go` with a 5% ring, `5-Hour Window 99% remaining · 3h`, `Weekly Window 95% remaining · 6d`, `Monthly Window 98% remaining · 29d`; it uses the DSH theme variables and matches the meter's row/ring layout;
- a real chat produced two OpenCode sessions: one standard flash model (4105 in / 243 out, ≈$0.00079) and one free model (10670 in / 171 out, Free); the heatmap counted 6 main requests (the two title calls and exact duplicates are filtered);
- the renderer loaded the client bundle (`settings.opencode` is present in its code cache).

Open **Settings → OpenCode → Sidebar** and choose **Quota display: Auto / Always / Off**. `Auto` shows the meter when OpenCode Go usage exists; `Off` stops its background polling.

## Configure

```yaml
- id: llm-opencode
  name: "@goodandready/dsh-opencode-provider"
  config:
    apiKeyEnv: OPENCODE_API_KEY   # default
    # apiKey: oc_sk_...           # composition only, never commit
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
    # contextWindowOverrides: { model-id: 65536 }
    # maxOutputTokens: 32768
    accounts:
      - label: Go #2
        apiKeyEnv: OPENCODE_API_KEY_2
        # tier: backup
        # schedule: { enabled: true, timezone: Europe/Moscow, days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "18:00", mode: allow }
    activeAccount: ''            # label or credential name to pin
```

Every field except `apiKey` is volatile and appears in dsh settings.

### Keys

1. `config.apiKey` (composition only, `role('secret')`).
2. The dsh credential seam under `apiKeyEnv`.
3. `~/.local/share/opencode/auth.json` → entry `openCodeAuthEntry` (default `opencode-go`), written by OpenCode's own `/connect`.
4. The launch environment (process, project `.env`, `$DSH_HOME/.env`).

Extra `accounts` resolve the same way (literal key or credential reference). If you already use OpenCode, the plugin picks up the stored Go key automatically.

### Accounts and rotation

Add a second account in **Settings → OpenCode → Accounts**: give it a name and a credential reference (for example `OPENCODE_API_KEY_2`), paste its key, then Save. The default account (the key card at the top) always serves first unless `activeAccount` pins another one.

Rotation happens **before any content is streamed**. When the serving key is rejected with an invalid credential, a rate limit, or an exhausted quota, the adapter marks that key and retries the same request with the next usable account. An exhausted pinned account still falls back to the others; it returns to service once its cooldown passes. A request that has already started streaming is not replayed on another account.

Each account row shows the current cooldown (`Invalid key`, `Quota cooldown · 23h`, `Rate limited · 30s`) and its own quota chips. The active marker moves to the first account that is not cooling down. The last account is marked too, so a failed turn explains which key ended it. Quota cooldowns honor the provider's reset (`Retry-After`) when present. The quota panel repeats the numbers in an accounts table, and the sidebar meter uses the active account.

Cooldowns survive restarts: deadlines and reasons are stored in `~/.dsh/storages/dsh-opencode/cooldowns.json` keyed by a SHA-256 fingerprint — raw keys are never written. Expired entries are dropped on load, and the file keeps at most 50 entries.

Accounts may be marked `tier: 'backup'` (default `primary`): backup traffic begins only when every primary is unavailable or failed in the current request, so a reserve key stays unused while a healthy primary exists. Each account can also carry an optional `schedule` (`enabled`, `timezone`, `days`, `startTime`, `endTime`, `mode: allow | quiet`; overnight windows such as `22:00`–`08:00` are supported with the start-day semantics). Outside-schedule accounts are skipped and logged with reason `outside_schedule`; if every account is outside its schedule, the request fails with `NO_ACCOUNT_IN_SCHEDULE` and the nearest active window in both the message and `error.nextActiveAt`. `routingStrategy: 'adaptive_latency'` further reorders accounts by recent TTFT/stability while keeping pinned and model-rule priorities and only breaking sticky preference on critical degradation.

### Model → account rules

Pin a model to a preferred account with a glob. The first matching rule wins; `*` and `?` are supported and matching is case-insensitive. The named account is tried first, and the other accounts remain fallbacks if it is cooling, missing, or rejected — a rule is a preference, not a hard filter. An unknown account label is ignored, and rules apply to both `opencode-direct` and `opencode-go-direct`.

Configure them in **Settings → OpenCode → Model → account rules**, or in YAML:

```yaml
modelAccountRules:
  - pattern: "*free*"
    account: "free"
  - pattern: "your-provider-*"
    account: "go"
```

The account label is the same one shown in **Accounts** (`default` or the extra account's name).

### Cross-model fallback and stream recovery

Configure fallback chains in **Settings → OpenCode → Model fallback chains** or in YAML:

```yaml
fallbackEnabled: true
fallbackOn: [rate_limit, quota, server_error, timeout]
fallbackChains:
  "gpt-6-luna": ["claude-haiku-5-5", "deepseek-v4.1-flash"]
```

The primary model is tried first across all accounts. Only when every account fails with a selected trigger does the request move to the next model in the chain (up to three transitions, cycle-safe). A 400 request error, invalid credential or cancelled request never triggers fallback. A request with images skips text-only fallback models.

`midStreamRetryEnabled` (default `true`) retries a broken, empty or stalled stream before any useful output on the next account, even when the account rotation happens inside the same model; `firstTokenTimeoutMs` (default `0`, disabled) aborts and retries a stream that produced no useful output within the deadline. Partial tool calls are never exposed before completion. The request log and routing trace record the actual model and the requested model, and the analytics panel attributes fallback tokens and cost to the model that actually served them.

### Outbound secret redaction, prompt caching and tool schemas

Configure the release-2 safety and token-efficiency features in **Settings → OpenCode** or YAML:

```yaml
secretRedaction:
  mode: redact                  # off (default) | redact | block
  notifyUser: true
  customPatterns: ["tok_[A-Z]{3}\\d{2}"]
  allowlist: ["keep-me"]
promptCaching: auto             # auto (default) | off
promptCachingMinChars: 1024
toolSchemaOptimization: safe    # off (default) | safe | aggressive
toolDescriptionMaxChars: 240
```

Secret redaction runs locally before any transport request. Built-in patterns cover PEM private keys, `sk-ant-*`/`sk-proj-*`/`sk-*`, GitHub tokens, AWS keys, Slack tokens and URL credentials; custom regexes are limited to 32 patterns and 200 characters each, with nested quantifiers, ambiguous repetition/overlapping unbounded quantifiers and backreferences rejected and custom scans capped at 256 KiB per message. Allowlist entries match exact values. Redaction keeps the original DSH request immutable, skips image/file blocks, and numbers placeholders per rule type (`[REDACTED:OPENAI_KEY#1]`). Block mode never calls the network and throws `SECRET_DETECTED` with rule types only. Request logs store counts and rule types, never values; `notifyUser` adds a non-blocking composer notice. Invalid patterns in static config remain visible in Settings so they can be fixed, while runtime skips them; `/config` rejects invalid redaction/prompt-caching/tool-schema values with 400.

Anthropic caching applies only to Claude models. Existing upstream `cache_control` markers are preserved and counted toward the four-breakpoint limit; prompts smaller than `promptCachingMinChars` are not marked. Tool schema optimization runs before the transport builders and caches identical inputs in a 32-entry LRU; `off` leaves declarations unchanged. The local test button in the Secret redaction card previews redaction with the current draft patterns without sending any request.

### Budget caps, request shaper and context guard

Configure the release-3 controls in **Settings → OpenCode** or YAML:

```yaml
budgets:
  dailyUsd: 5                    # unset/empty disables the limit
  weeklyUsd: 25
  sessionUsd: 2
  softThresholdPct: 80
  onHardCap: block               # block | fallback_free | rotate_account
  fallbackModelId: ""
  accounts:
    Go #2: { dailyUsd: 2, weeklyUsd: 10 }
maxConcurrentPerAccount: 2       # 0 disables
maxRpmPerAccount: 60             # 0 disables
queueTimeoutMs: 30000            # 0 disables the queue timeout
contextGuard:
  mode: warn                     # off | warn | auto_upgrade_window
  warnThresholdPct: 85
  largeContextModelId: ""
```

Budgets are evaluated before key dispatch from persistent request-log records. Daily periods reset at 00:00 UTC, weekly periods reset Monday 00:00 UTC, and session limits follow the current DSH session id. The soft threshold logs a warning and records one composer notice per period/session; hard-cap policies block with a structured `BUDGET_EXCEEDED` error (limit, current spend and reset time), rotate to a non-exhausted account, or override the request model to `fallbackModelId`. Requests with unknown model pricing are counted as `$0` and reported via `unpricedRequests`. `GET /dsh-opencode/state` and `GET /dsh-opencode/analytics` include `budgets` status, and `/state.accounts[]` includes live `inFlight`/`queued` counters.

The shaper caps concurrent requests and RPM per account with a FIFO queue. A queued request cancels immediately through `AbortSignal`; exceeding `queueTimeoutMs` returns `QUEUE_TIMEOUT` and remains eligible for normal account/model failover. Per-account overrides can be set with `accounts[].maxConcurrentPerAccount` and `accounts[].maxRpmPerAccount`. The context guard estimator is heuristic only: `warn` never blocks a request, while `auto_upgrade_window` redirects at ≥98% estimated window utilization to `largeContextModelId` before dispatch and records the context estimate in the request log.

### Adaptive routing, account tiers, schedules and `opencode/auto`

Configure the release-4 routing controls in **Settings → OpenCode** or YAML:

```yaml
routingStrategy: adaptive_latency  # weighted (default) | adaptive_latency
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

`adaptive_latency` maintains a per-account ring buffer of the last 20 completed requests in a 15-minute window, computing EWMA/p50/p95 TTFT and error rate with recency decay. The effective weight is `baseWeight × latencyFactor × stabilityFactor`; cold accounts start at 1.0 and slow/failing accounts recover as samples decay. Caller aborts and queue timeouts are ignored. Pinned accounts and model rules are never reordered; sticky/promoted accounts stay first unless critically degraded (weight factor ≤ 0.25 or error rate ≥ 50%). Health metrics appear in `/state.accounts[]` (`ttftP50Ms`, `ttftP95Ms`, `errorRate`) and as badges in the account editor.

Tier and schedule rules are applied before account ordering. Backup candidates are appended after primary candidates, so they are attempted only once every primary candidate is exhausted/unavailable, including same-request failover after primary retries. `schedule.days` uses 0 = Sunday … 6 = Saturday and an empty list means every day; for overnight windows the listed day is the start day. `mode: quiet` inverts the window. `/state.accounts[]` exposes `tier` and `scheduleActive`.

With `autoRouter.enabled: true`, the virtual model `opencode/auto` is added to the catalog and routed locally in deterministic O(N) order: prompt override (`@auto:fast`, `[auto=heavy]`, `/auto vision`), image input → `visionModel` (fallback `heavyModel`), heavy context / heavy tool count / complex-analysis markers → `heavyModel`, short prompt with no tools → `fastModel`, otherwise `balancedModel`. The chosen model inherits normal account rotation, model cooldowns and cross-model fallback chains; tokens and cost are attributed to the model that actually served. Request logs record `requestedModel`/`virtualModel`, the actual model, `autoReason` and `autoTier`; analytics adds `autoRoutedRequests`, `autoReasons` and `autoRoutes`. With the feature disabled the catalog and routing are unchanged; requesting `opencode/auto` while disabled fails with `AUTO_ROUTER_DISABLED`.

### Request heatmap

The quota panel has a **Request heatmap**: rows are Monday–Sunday, columns are local-time hours, and each cell counts calls made through this adapter (including tool-loop steps and `Test connection`). Auxiliary `session-title` and `compaction` calls are excluded, and exact duplicate records collapse; tool-loop steps are separate adapter requests, so one chat message is not necessarily one cell. Hover a cell to see the exact count. A 24-hour strip below the grid aggregates the same window by hour across all days, so the daily shape stays readable even when the grid is sparse. When more than one model or account has traffic, selectors switch the grid and strip to a single model or account; each option shows its total. The data is append-only metadata in `~/.dsh/storages/dsh-opencode/requests.jsonl`; it never includes prompts, responses or keys. Because the local projection cache stores only the last prompt time per session, the heatmap starts collecting with this build and grows as you use the plugin.

## Settings page

Open **Settings → OpenCode**:

- **Key** — status, paste a new key, import the key OpenCode already stored, clear it, or run a **Test connection** against a chosen model and see the latency and reply.
- **Quota** — 5-hour, weekly and monthly bars with reset dates, plus warning banners at 80% and 95%.
- **Accounts** — add extra accounts by credential reference, set each account's key from the page, see whether it is configured, pin one, or return to automatic rotation. Each account has a **Primary / Backup** role selector, an optional activity-schedule editor (timezone, weekdays, start/end, allow/quiet mode), current **Active** / **Outside schedule** / **Backup** status badges and compact TTFT/error health badges. **Import all from auth.json** copies every OpenCode key into its own credential ref and adds an account for it; **Check all accounts** refreshes the per-account quota/health rows.
- **Models** — search, refresh the live catalog, uncheck models to build an allowlist, override the wire transport per model, and see each model's input/output price plus its Go request estimate (`Go 34.7K/5h`). Hover the estimate for the full Go / Go Plus monthly allowance and 5h/week/month request counts; expand **Subscription limits** for a table of every model with both plans.
- **Model fallback** — enable cross-model fallback, choose the trigger classes and edit primary → fallback chains with cycle and unknown-model validation; inline errors block saving.
- **Secret redaction** — choose `Off` / `Redact` / `Block`, toggle the composer notification, edit custom regexes and allowlist entries, and run a local pattern test with a preview.
- **Account routing strategy** — choose `weighted` or `adaptive_latency` and set the TTFT penalty threshold; per-account p95/error badges expose current health.
- **Auto-router (`opencode/auto`)** — enable the virtual model, choose fast/balanced/heavy/vision target models (configured ids outside the catalog stay selectable), and tune short-prompt/heavy-context/heavy-tools thresholds.
- **Budgets** — set daily/weekly/session USD limits, soft threshold, hard-cap policy, fallback model and per-account overrides; the quota card shows progress rows when the sidebar card is enabled.
- **Concurrency & rate shaper** — global and per-account concurrency/RPM limits plus queue timeout; `/state` exposes live `inFlight`/`queued` counters.
- **Context guard** — `off` / `warn` / `auto_upgrade_window`, warning threshold and a large-context model selector.
- **Connection** — API bases, usage endpoint, timeouts, output cap, context override, stream retry toggle, first-token deadline, prompt caching with minimum prompt length, and tool-schema optimization mode/description limit. The OpenCode auth-entry field autocompletes from the keys present in `auth.json`.
- **Sidebar** — quota display mode `Auto` / `Always` / `Off`. The card refreshes after saving and every 60 seconds while enabled.
- **Plugin update** — current/latest version, update badge, and **Update now**. It installs the exact registry version through the normal `dsh plugin add` path, blocks a second click while installing, and reports when DSH must be restarted.
- **Routing** — sticky account per conversation and the free fallback model used after a Go quota error. The quota panel shows the last routing decisions with their reason.

The sidebar quota card defaults to **Off**: enable it under **Sidebar** as **Auto** (show when Go usage exists) or **Always**. Clicking it opens the full quota panel with the **Usage by model** table (7/30/90-day window).

The Host serves `/dsh-opencode/state`, `/notices`, `/health`, `/analytics`, `/config`, `/key`, `/key/clear`, `/proxy-password`, `/proxy-password/clear`, `/auth-import`, `/refresh`, `/accounts/check`, `/models/refresh`, `/test` and `/update`. Writes require JSON and same-origin Host/Origin. Loopback peers are trusted; a LAN/web profile must set `adminToken` or `OPENCODE_ADMIN_TOKEN`, after which every `/dsh-opencode/*` route requires `x-opencode-token` or `Authorization: Bearer`. The UI prompts for the token once and keeps it in this browser tab.

## Updates

The **Plugin update** card in Settings → OpenCode calls `GET /dsh-opencode/update`, which compares the installed `package.json` with the npm registry. When a newer version exists, **Update now** sends the same-origin request with `x-dsh-plugin-update: 1`; the Host runs the normal DSH CLI:

```text
dsh plugin --profile <profile> add --registry=https://registry.npmjs.org/ @goodandready/dsh-opencode-provider@<exact-version>
```

The update is blocked while another update is running, never uses `--force`, and never installs from a worktree or a `file:` path. The POST is accepted only from a loopback same-origin browser (and still requires the admin token when one is configured); on a LAN Web profile the card shows that automatic update is unavailable there. The card reports that DSH must be restarted after a successful install. If the runtime does not expose the CLI entry, the card says that automatic update is unavailable and points to the DSH plugin manager; the status check still works.

## Visual verification

![OpenCode: adaptive routing, account tiers, schedules and auto-router](media/visual-verification.png)

Visual verification of the 0.5.61 candidate in the DSH Web test profile (light theme): account policy with Primary/Active and Backup/Outside schedule states, Account routing strategy (Adaptive latency / 5000 ms), and Auto-router (opencode/auto) tier targets and thresholds.

## Command

```
/opencode status            # accounts, per-account quotas, rules
/opencode usage             # quota windows only
/opencode accounts          # labels, source, active/cooling, 5h/wk/mo
/opencode models            # ids, FREE/Go limits
/opencode rules             # model → account rules
/opencode test [model]      # minimal real request
```

Set **Settings → OpenCode → `/opencode` command language** to `中文` to localize this output. The default is English.

## Verified API facts

- `GET /inference/go/v1/models` is public and returns the live Go roster.
- `GET /zen/go/v1/usage` returns `rolling` (5h), `weekly`, `monthly` with `percent` and `resetsAt`. It is undocumented; the plugin treats it as fail-open.
- The unified `POST /zen/go/v1/chat/completions` accepts OpenAI-compatible **and** Anthropic-backed models, but **not** Responses-only or Google models.
- Responses-only models and Gemini need their native endpoints, which the plugin uses.
- Gemini requires replaying `thoughtSignature` on historical function calls; the Google transport stores it in dsh's replay state.
- `x-opencode-session` is mandatory. A stable opaque value is enough for a Go key; the canonical `ses_*` shape and CLI impersonation are only needed for the anonymous free lane, which this plugin deliberately does not implement.
- Free-tier anonymous keys are rejected with `403 FreeTierError`; free models work normally with an active Go subscription.

## Development

```bash
npm run typecheck
npm run build
npm test
npm run check         # typecheck + tests + build + client smoke + pack:check
npm run release       # check + packed tarball
npm run sync:models   # regenerate src/models.generated.ts from models.dev
```

GitHub Actions runs `npm run check` and `npm pack` on push/PR (`.github/workflows/ci.yml`).

### Engine matrix

`npm run test:engine -- <candidate.tgz>` validates one immutable, already-built package candidate against `engines.dsh` and `dsh.compatibility.dshReleases`, and checks that only production files are packaged. The command is read-only: it does not install DSH, start a runtime, extract the tarball, touch another plugin, or perform cleanup. Compatibility execution runs on the approved MiniPC test contour against the published candidate — never against a worktree path and never with forced processes or recursive deletion.

## Limitations

- File attachments are forwarded as DSH handle text, not inline bytes; the harness normally supplies the read-only execution path. Tool-result images are inline on Anthropic, OpenAI Responses, Google and OpenAI Chat; offloaded or unresolved images use a placeholder.
- The usage endpoint is unofficial and may change; chat never depends on it.
- Cost is displayed only by DSH's native cost display; this plugin has no second composer cost pill.
- Automatic update requires the DSH CLI entry in the runtime. When it is not exposed, the update card shows the current/latest status and directs the user to the DSH plugin manager.
- Subscription request counts are OpenCode's published estimates, not enforced quotas. They can change when OpenCode updates the Go pricing table; the gateway is the final authority.
- Usage-by-model aggregates the local projection cache and attributes a whole session to its last-used model; fallback requests that recorded session and token usage are re-attributed to the actual serving model, otherwise that session remains approximate. It never reads prompt text or titles.
- `opencode-direct` (Console) billing shows no per-model allowance; the Go route is the primary target.
- The anonymous free lane (`Bearer public` + CLI impersonation) is not implemented. A keyless `big-pickle` probe on 2026-11-05 returned HTTP 429 `FreeUsageLimitError`; use the keyed Console/Zen route for free models.
- The UI requires a web profile (the Host needs `ctx.webServer`); the TUI keeps the `/opencode` command and the model routes.
- Same-origin checks are CSRF protection, not authentication. Set an owner admin token in the profile config (`adminToken`) or `OPENCODE_ADMIN_TOKEN`; every `/dsh-opencode/*` route then requires `x-opencode-token` or `Authorization: Bearer`. The settings UI asks for the token once and keeps it in this browser. Without a token, direct loopback clients work and non-loopback clients (or proxied requests with forwarded headers) receive 401. The updater POST (`/update`) stays loopback-only even with an admin token; LAN profiles get the local-only message in the update card.
- `npm audit` still reports `zod < 4.6.6` (GHSA-mrhx-c7xc-m3w5) because every `@deepseek-ai/dsh-*` 0.2.2-rc.1 package pins `zod` 4.4.3. No DSH 0.2.2 release with 4.6.6 exists yet; this plugin does not bundle zod and no forced override is used. Re-audit after the upstream DSH update.

## Security

Security reviews and automated regression tests run on every release candidate. See [CHANGELOG.md](./CHANGELOG.md) for version-specific remediations.

## License

MIT © [GooDAnDReaDY](https://github.com/GooDAnDReaDY). See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).

## Requirements

- DeepSeek Harness (`dsh`), `engines.dsh`: `>=0.2.1-rc.2 <0.2.3-0 || >=0.2.2-0 <0.2.3-0 || >=0.2.3-0 <0.2.4-0 || >=0.3.0-0 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`.
