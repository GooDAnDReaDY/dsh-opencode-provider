## 0.5.61 (2027-01-01)

### Added
- **Adaptive account routing (#242)**: `routingStrategy` (`weighted` default / `adaptive_latency`) with `latencyPenaltyThresholdMs` (5000); per-account in-memory ring buffer of the last 20 attempts over a 15-minute window computes EWMA/p50/p95 TTFT, error rate and recency decay; effective order weight `baseWeight × latencyFactor × stabilityFactor`. New accounts start neutral, caller aborts/AbortError and queue timeouts do not penalize, pinned accounts and model rules stay respected, and sticky/promoted accounts only yield on critical degradation. `/state.accounts[]` exposes `ttftP50Ms`, `ttftP95Ms`, `errorRate`; Settings shows compact p95/error badges; EN/ZH and RU docs.
- **Account tiers and activity schedules (#250)**: per-account `tier` (`primary` default / `backup`) with primary-first candidate selection and backup same-request failover only after every primary is unavailable/failed; sticky backup returns to primary when available. Optional `schedule` (`enabled`, IANA `timezone`, `days` 0–6, `HH:MM` `startTime`/`endTime` including overnight windows, `mode` `allow`/`quiet`) filters accounts before dispatch, logs skipped accounts as `outside_schedule`, and raises `NO_ACCOUNT_IN_SCHEDULE` with the nearest active window when none are active. `/state.accounts[]` exposes `tier` and `scheduleActive`; Settings adds role/schedule editor, status badges and config/route validation.
- **Virtual model `opencode/auto` (#251)**: `autoRouter` (`enabled` false default, fast/balanced/heavy/vision target models, `shortPromptMaxChars` 800, `heavyContextMinChars` 32000, `heavyToolsMinCount` 10) registers the virtual model in the catalog only when enabled and routes locally in O(N): prompt override, images → vision (fallback heavy), heavy context/tools/complex markers → heavy, short no-tools prompt → fast, else balanced. Request logs record the virtual and actual model plus `autoReason`/`autoTier`; tokens and cost attribute to the actual served model, analytics adds `autoRoutedRequests`/`autoReasons`/`autoRoutes`, and the chosen model plugs into normal account failover and cross-model fallback. Settings UI, EN/ZH strings, OpenAPI, README trio and DESIGN are synchronized.

### Fixed
- `scripts/kit/check.mjs` accepts npm 12's object-keyed `npm pack --json` output as well as array output, so `npm run check:self` works with the current npm.
- Token estimator hot loop avoids per-character code-fence state checks by scanning triple-backtick fences with `indexOf` and running a tight script counter between them; 100 KB estimation stays safely under the 5 ms budget on slow CI, and the latency test measures the median of five calls.
- Audit remediation (#299–#305): self-target `opencode/auto` configs no longer recurse (context-window scan and tier fallback skip the virtual id); healthy sticky accounts keep first place while fallback accounts stay health-ranked; error-only accounts render the error badge without a fake `p95 0 ms`; `/config` rejects auto-router thresholds below the schema minimum of 1; non-account 400/unsupported-model errors no longer penalize adaptive account health while 429/5xx/network errors still do; prompt overrides require a token boundary so `myauto:fast` is ignored; README examples use generic model placeholders. 332 tests.

## 0.5.60 (2026-12-29)

### Added
- **Budget caps (#241)**: provider-wide and per-account USD `dailyUsd` / `weeklyUsd` / `sessionUsd` limits with UTC day/week boundaries (Monday 00:00 UTC) and session-scoped persistent spend derived from `requests.jsonl`; `softThresholdPct` (80), `onHardCap` (`block` default / `rotate_account` / `fallback_free` with `fallbackModelId`), per-account `budgets.accounts` overrides. Soft warnings are emitted once per period/session (`logger.warn` + composer notice via `/notices`); hard caps return structured `BUDGET_EXCEEDED` (limit, spend, reset time), skip exhausted accounts in rotation, or switch to the fallback model. Unknown-price requests count as `$0` with `unpricedRequests`; `/state` and `/analytics` expose budget status (`ok`/`soft`/`hard`), and Settings + quota-card progress rows expose the status. Raised/removed limits apply without restart.
- **Concurrency & RPM shaper (#248)**: per-account `maxConcurrentPerAccount`, `maxRpmPerAccount` and `queueTimeoutMs` (30s) with a FIFO queue, immediate `AbortSignal` removal, `QUEUE_TIMEOUT` error with failover eligibility, and strict `finally` slot release. A free secondary account is routed immediately unless pinned; `0` stays fully transparent. Per-account overrides are supported on `accounts[]`, and `/state` reports `inFlight` / `queued` plus `/state.shaper`.
- **Token estimator & Context Guard (#252)**: fast local pre-flight heuristic in `src/token-estimator.ts` covering Latin/Cyrillic/CJK text, JSON tool schemas, code blocks and fixed image tokens (1024/image) with `{estimatedInputTokens, contextWindow, utilizationPct, breakdown}`; `contextGuard.mode` (`warn` default, `off`, `auto_upgrade_window`), `warnThresholdPct` (85) and `largeContextModelId`. Warn mode never blocks and records `estimatedInputTokens`, `contextWindow`, `contextUtilizationPct`, `contextBreakdown` in the request log; auto-upgrade redirects at ≥98% to the larger-window model before dispatch. Settings UI + EN/ZH strings.

### Fixed
- Audit remediation (#286–#293): account budget checks/notices are scoped to requested candidate accounts; session budgets no longer fall back to a historical session for sessionless requests; token estimator safely handles circular tool arguments and supplementary-plane CJK; shaper pool queue routes to whichever eligible account frees first; BudgetCard account rows keep focus while typing; policy model selects keep configured ids visible; RU README settings list synced. 317 tests.

## 0.5.59 (2026-12-29)

### Added
- **Outbound secret redaction (#258)**: opt-in `secretRedaction.mode` (`off` default, `redact`, `block`) with `notifyUser`; built-in linear patterns for PEM private keys, token prefixes (`sk-ant-*`, `sk-proj-*`, `sk-*`, GitHub, AWS, Slack) and URL credentials; validated custom regex and exact allowlist; immutable system/message/tool-result processing skipping image/file blocks with deterministic `[REDACTED:TYPE#N]` placeholders; block mode stops locally with `LlmError` code `SECRET_DETECTED` and rule types only; request logs store only `redactedCount`/`ruleTypes`; Settings card with local preview test and EN/ZH locales; composer notice when `notifyUser` is on.
- **Anthropic prompt caching (#240)**: `promptCaching` (`auto` default for Claude models, `off`) and `promptCachingMinChars` (1024); up to four ephemeral `cache_control` breakpoints (system, tools, last eligible blocks of recent messages) while preserving existing upstream markers; SSE cache usage merged from `message_start`/`message_delta`; separate cacheRead (gateway or 0.1× input) and cacheWrite (gateway `cache.write` or 1.25× input) pricing; analytics `cacheHitRate`/`estimatedSavingsUsd` and Prompt cache UI block.
- **Tool schema optimization (#249)**: `toolSchemaOptimization` (`off` default, `safe`, `aggressive`) and `toolDescriptionMaxChars` (240); safe deterministic key sorting, `$schema`/`$id`/empty description/redundant title cleanup and whitespace collapse; aggressive description truncation keeping the first sentence and enum lists; validation keywords preserved; 32-entry LRU cache; request-log/analytics `toolSchemaSavedChars`/`toolSchemaSavedTokens`.

### Fixed
- Audit remediation (#278–#281): custom regex validation rejects alternating/overlapping unbounded quantifiers and backreferences (`ambiguous-repetition`, EN/ZH error); `/config` rejects invalid redaction/prompt-caching/tool-schema shapes and enums with 400 instead of coercion; invalid static custom patterns stay visible in `/state`/Settings while runtime skips them and caps execution at 32; secret-redaction preview has theme-only `.oc-pre` styling and clears stale results on edits. README EN/RU/ZH, DESIGN, OpenAPI and plan synced; 300 tests.

## 0.5.58 (2026-12-29)

### Added
- **Cross-transport message sanitizer (#257)**: all four request builders share an immutable sanitizer that turns orphan tool results into safe user text, injects `[tool execution interrupted]` for unclosed tool calls, drops unsigned/foreign thinking where the target transport cannot accept it, removes empty text blocks, merges consecutive same-role messages for Anthropic/Google and normalizes tool-call ids for Anthropic/Google.
- **Cross-model fallback (#239)**: opt-in `fallbackEnabled`, `fallbackChains` and `fallbackOn` (`rate_limit`, `quota`, `server_error`, `timeout`); up to three transitions, cycle guard, image capability filtering and per-transport body rebuild. Routing trace and request log record actual and requested models; analytics re-attributes fallback tokens and cost to the served model when request usage is available. Settings UI validates cycles and unknown model ids (EN/ZH).
- **Mid-stream recovery (#243)**: `FirstOutputGate` retries a broken, empty or stalled stream before the first useful output (non-empty text/reasoning delta or valid completed tool call), classifies `overloaded_error`/`rate_limit_error`/`api_error`/`server_error` as retriable, hides partial first tool calls and never retries after useful output. New `midStreamRetryEnabled` (default on) and `firstTokenTimeoutMs` (default 0) settings; request log records `retryReason` and `attempts`.

### Fixed
- Audit remediation (#268–#274): config record normalizers skip prototype keys (`__proto__`, `constructor`, `prototype`); self-referential fallback chains are rejected by `/config` instead of silently dropped; `firstTokenTimeoutMs` works independently of `midStreamRetryEnabled`; SSE quota wording keeps `QUOTA` precedence over `api_error`/`server_error` types; OpenAPI and README schemas synced; unused imports removed; fallback settings card has render-level EN/ZH coverage.

## 0.5.57 (2026-12-27)

### Compatibility
- DSH `0.4.0-rc.1`: `engines.dsh` and DSH `@deepseek-ai/dsh-*` peer ranges extended with `>=0.4.0-rc.1 <0.5.0-0` while preserving 0.2/0.3 support (#265).
- Verified DSH 0.4 runtime/UI contracts and added semver regression coverage.

## [0.5.56] - 2026-12-24

### Added
- Vendored internal dsh-plugin-kit 0.2.0 into lib/kit/ (no runtime package dependency).
- Standard files and scripts/dsh-plugin-check.mjs; npm run check:self.

# Changelog
## 0.5.55 (2026-12-22)

- fix(proxy): add explicit `proxyMode` (`system`/`direct`/`custom`) for inference, catalog and usage traffic. `system` keeps the host environment proxy behavior and remains the default when `proxyUrl` is empty; `direct` bypasses HTTP(S)_PROXY with a direct undici dispatcher; `custom` uses `proxyUrl` and rejects an empty URL. Legacy configs with a non-empty `proxyUrl` infer `custom`. Exposed in the config API, browser settings, TUI settings, locales and READMEs (GitHub #7, Gitea #233).
- fix(messages): serialize images from OpenAI Chat `role: "tool"` results as `image_url` content parts instead of `[image omitted]`, preserving placeholders for offloaded, budget-dropped or unresolved images. Main agents and subagents receive `read_image` pixels again (GitHub #8, Gitea #234).

## 0.5.54 (2026-12-21)

- fix(catalog): refresh the generated `models.dev` OpenCode snapshot (53 models) and the OpenCode Go limits table (current 32-model official page). `deepseek-v4.1-flash-fast` now resolves with 1,000,000 context, `low`/`high`/`max` reasoning efforts, text+image input modalities, and Go limits (GitHub #6, #231).
- fix(updater): resolve the profile directory from `DSH_HOME`, named profile or explicit directory, align spawned CLI `cwd`/`--profile`/`DSH_HOME`/`DSH_PROFILE_DIR`, and disable automatic installation on profile-name/directory conflicts (#230).

## 0.5.53 (2026-12-19)

- DSH 0.3 Desktop (#228): write routes and one-click updater accept admitted owner Peer from DSH 0.3 WebServer for shell-forwarded requests; legacy origin/Host guards remain.


## [0.5.52] — 2026-12-17

### Fixed
- Settings credential actions: **Clear key** accepts the explicit default ref used by the UI, while shared account/proxy refs stay protected (#211); **Import all from auth.json** accepts generated `OPENCODE_AUTH_*` refs, including lowercase hex (#212).
- `allowCustomEndpoints` is enforced by one shared policy at runtime, in the TUI and in the browser settings form; disabling it requires clearing custom endpoints first (#213).
- Saving settings preserves literal per-account `apiKey` values and rejects invalid account credential refs instead of silently dropping them (#215).
- `/config` maps invalid proxy/settings input to 400 and `SETTINGS_CONFLICT` to 409 instead of returning 500 (#219).
- `/state` reports `catalog.source = snapshot` with `failedAt` after a failed live catalog fetch (#220).
- The settings presentation is registered inside `ctx.effect`, so unload/re-inject cleans it up (#221).
- Console-only configurations use the Console provider for Test connection, `/test`, `/opencode models` and `/opencode test` (#222).
- The update card explains that one-click updates are loopback-only; README documents the LAN limitation (#223).
- Windows: the best-effort source guard uses `fileURLToPath` instead of `URL.pathname` (#218).
- Removed residual dead locale keys/exports and localized remaining user-facing UI strings (#224).

### Compatibility
- DSH `0.3.0-rc.1` added to `dsh.compatibility.dshReleases` and `dsh.compatibility.dsh`; peer/engine ranges normalized; the engine validator now checks declared releases against `dsh.compatibility.dsh` (#214).

### Documentation
- OpenAPI contract updated to the 15 host routes, actual security headers and response schemas (#216); README/RU/ZH, `index.md`, `DESIGN.md` and `cordis.patch.yml` synchronized (#217).
- Restored the missing `0.5.49` entry below.

## [0.5.51]

### Fixed
- Image turns on DSH 0.3.0-rc.1 no longer fail with `Image request maxImageBytes must be a positive integer`: `targetOf()` now fills `maxImageBytes` and `imageTargetBytes` in addition to the legacy `maxBytes`, so `readImageRequest` passes the rc1 `validateTarget` check (GitHub #5).
- The image-budget test asserts all three fields, keeping the 0.2.x path covered.

## [0.5.50]

### Fixed
- Preflight no longer reports empty catches on a correct tree: best-effort failures call the side-effectful `bestEffort(scope, error)` marker instead of `void error`, which the bundler erased, so published `lib/` keeps a named, non-empty catch and records only scope/time (#206).
- `AGENTS.md` and `index.md` now state that `lib/` is generated by `tsdown` and that style/safety checks target `src/`.

### Added
- `tests/best-effort.test.ts` guards the source tree against `void error` and empty catches and proves the marker is bounded and stores no error text.

## [0.5.49]

### Fixed
- Compatibility: accept DSH `0.3.0-rc.1` in `engines.dsh` and all `peerDependencies`; the user agent tracks the 0.5.49 version. (Retroactive entry recorded in 0.5.52.)

## [0.5.48]

### Fixed
- Гейт установки проверяет `engines.dsh`, а не `dsh.compatibility.dsh`: в 0.5.47 диапазон обновили только в `compatibility` и `peerDependencies`, поэтому прод-установка была отклонена с `requirements {"engines.dsh":">=0.2.1-rc.2 <0.2.3-0"}` (#201). Теперь `engines.dsh` тоже допускает 0.2.3.

## [0.5.47]

### Fixed
- Совместимость с ядром 0.2.3: `compatibility.dsh` и все 11 `peerDependencies` получили диапазон `>=0.2.3-0 <0.2.4-0`, в `dshReleases` добавлена запись `0.2.3-alpha.2` (#201).

### Changed
- `src/routes.ts` 900 → 720: проверки доверия, JSON-хелперы и доступ к настройкам вынесены в `src/route-guard.ts` (#202).
- `src/adapter.ts` 857 → 788: файловое состояние кулдаунов/закреплений вынесено в `src/adapter-state.ts` (#202).
- `src/client/settings-page.tsx` 1073 → 787: карточки accounts/advanced/sidebar вынесены в `src/client/settings-sections.tsx`, подписи статусов — в `src/client/settings-labels.ts` (#202).
- `npm run check` теперь включает `npm run budget` — падение при любом файле `src/**` больше 800 строк (кроме `models.generated.ts`) (#202).

### Tests
- Поведение не менялось: 205 тестов и typecheck зелёные.

## 0.5.46 — updater and client coverage, derived-field merge conflict, package hygiene (#188, #189, #195, #199)

- **Updater test seam and coverage (#188)**: `PluginUpdaterOptions` accepts `fetchImpl`/`spawnImpl`; `latestVersion` and `installExact` are exported because the handler calls them. Tests cover registry caching, fail-open on errors and malformed bodies, the exact CLI argv and registry, non-zero exit, spawn errors, status reporting, and the 405/403 endpoint guards.
- **Client HTTP-layer tests (#189)**: admin-token header presence and clearing, `ApiError` status/code preservation, non-JSON failures that do not leak the body, `saveConfig` revision payload, and the updater request headers.
- **Settings draft (#199)**: turning on "show all" locally while the remote allowlist changes now produces a `visibleModels` conflict instead of writing `[]` and silently discarding the remote list.
- **Package hygiene (#195)**: removed the unused `@deepseek-ai/dsh-api-remotes` devDependency, dropped `@deepseek-ai/dsh-client-ui-slots` from `peerDependencies` (kept as a type-only devDependency), and `pack:check` now rejects published source maps. The second alternative in the peer version range is kept: semver requires it for `0.2.2` prereleases.
- **Documentation**: install commands use a `<version>` placeholder instead of a release-specific pin; the project index reports the current test matrix.
- **Tests and verification**: 205 tests passing (+12), clean typecheck, build, client smoke and `pack:check`.

## 0.5.45 — trust-boundary hardening, cooldown visibility, transport parity and doc reconciliation (#173–#196)

- **Host trust boundary (#173)**: a hostname may no longer claim the loopback range by prefix. `127.0.0.1.attacker.example` is rejected; only a literal IP passes `127.*` / `::ffff:127.*`. The shared guard is used by the HTTP routes and the updater, with regression tests.
- **Config credential refs (#174)**: `/config` accepts `apiKeyEnv`, `accounts[].apiKeyEnv` and `proxyPasswordRef` only from plugin-owned or `OPENCODE_*` refs, closing the path that could repoint the provider at another service's secret.
- **Two-step custom endpoints (#174, #175)**: enabling `allowCustomEndpoints` and repointing an endpoint must be separate writes. Endpoint scheme policy is shared with the TUI, so a settings write can no longer bypass the route check.
- **Settings refetch loop (#176)**: `adoptState` reads the previous state from a ref instead of depending on it, removing the unbounded `/state` loop; concurrent loads are guarded and conflict messages are idempotent.
- **Visible, persistent cooldowns (#177)**: quota and rate-limit cooldowns are written to `cooldowns.json` and surfaced through `accountHealth`, so account rows show `quota` / `rate-limit` and survive restarts as documented.
- **Account promotion (#178)**: the account that served the last successful request is promoted for new conversations when sticky routing has no entry for that conversation.
- **Image budget (#179)**: both budget passes use the same normalized byte model; large screenshots that fit after downscaling are no longer silently dropped.
- **Transport parity (#180–#183)**: Anthropic falls back to the model's own cap when `maxOutputTokens` is `0`; object-root tool schemas are normalized on all four transports; reasoning efforts are advertised only where the transport honors them; in-band SSE rate-limit errors classify as `RATE_LIMIT` and rotate.
- **Cancellation (#184)**: an already-aborted caller signal stops image preparation immediately instead of reading attachments for up to 60 seconds.
- **No hardcoded model (#185)**: `/test`, `/opencode test` and the settings page pick the first available catalog model instead of a fixed id.
- **User agent and version (#196)**: the product UA follows `package.json`; a test fails on drift.
- **UI and accessibility (#190–#193)**: the switch notice inherits theme tokens; heatmap cells expose values to keyboard and screen readers; account priority is changeable from the keyboard; the quota panel is a labelled dialog; analytics errors no longer render "Loading" forever; the update card can retry; missing `en`/`zh` keys were added.
- **Dead code and packaging (#194, #195)**: removed `_ROUTE_METHOD`, unused `limitTools` and the duplicated `DEFAULT_MAX_TOOLS`; stale release tarballs were moved out of the checkout root.
- **Documentation (#186, #187)**: README states the real default (`Off`), install pins and the route list match the code, the `check` pipeline is documented, and RU/ZH gained the Limitations section.
- **Tests and verification**: 193 tests passing (+11), clean typecheck, build, client smoke and `pack:check`.

## 0.5.44 — project index & deploy standardization, packaging hygiene, publication layer, and bundle domain splitting (#169–#172)

- **Project map & canonical deployment script (#169)**: added comprehensive `index.md` covering project purpose, scripts map, test matrix, and architecture. Created canonical `deploy.sh` script enforcing quality gates (`typecheck`, `test`, `build`, `smoke-client`, `pack:check`), 4-point package identity validation, and safe installation into DSH profiles without `--force`.
- **Packaging hygiene & pack size guard (#170)**: moved 7 release tarballs out of checkout root into `.artifacts-cache/`. Added `scripts/pack-check.mjs` checking for zero root tarballs and enforcing the 256 KiB Store limit per file. Wired `pack:check` into `npm run check` and configured `npm pack --pack-destination /tmp` for `release`.
- **Public tree publication layer (#171)**: added `.gitattributes` (`export-ignore`) and canonical `publish.sh` ensuring internal development files (`AGENTS.md`, `index.md`, `deploy.sh`, `publish.sh`, `docs/**`, `scripts/smoke-*`) stay in Gitea and are completely excluded from the public GitHub tree. Recorded decision on smoke tests and OpenAPI spec retention in Gitea.
- **Client theme tokens, explicit error logging, and bundle domain splitting (#172)**: eliminated 14 hardcoded color literals in `src/client/styles.ts` and `src/client/quota-card.tsx` in favor of DSH theme CSS variables, resolving light-theme rendering issues and achieving 0 color warnings in preflight. Replaced all 13 silent catch blocks with explicit `warn` logging via `ctx.logger` or marked `/* bestEffort */` handlers. Split server bundle into domain entries (`adapter`, `routes`, `config`, `index`), reducing `lib/index.js` from 223 kB down to 37 kB and ensuring no chunk exceeds 93 kB.
- **Tests and verification**: 182 unit tests passing, clean typecheck, build clean, preflight passed with 0 FAIL and reduced warnings.

## 0.5.43 — tool truncation finish reasons, export name consistency, dead code removal, and docs consolidation (#164–#168)

- **Tool call token truncation finish reason (#164)**: in Anthropic, OpenAI Responses, and Google transports, prioritized `max-tokens` / `max_output_tokens` / `MAX_TOKENS` finish status before tool call presence in `finishReasonOf`. Stream chunks now reliably signal `{ kind: 'max-tokens' }` rather than partial `{ kind: 'tool-calls' }` when output limits truncate active tool calls.
- **Exported plugin name consistency (#167)**: aligned `export const name` in `src/index.ts` with the canonical package name `@goodandready/dsh-opencode-provider`, satisfying DSH family plugin authoring standards across all 4 entrypoints.
- **Dead code removal (#168)**: removed obsolete unused `createKeyResolver` single-key facade from `src/credentials.ts` and `src/index.ts`.
- **Design documentation consolidation (#166)**: merged historical architecture and specification docs from root `DESIGN.md` into the canonical `docs/design/DESIGN.md` and deleted the duplicate root file.
- **Tests and verification**: 182 tests passing (+4 new tests covering token limit tool truncation and export name), clean typecheck and preflight.

## 0.5.42 — idle polling termination, explicit schema defaults, design & OpenAPI contracts, and error code standardization (#158–#163)

- **Idle polling termination (#158)**: eliminated unconditional 5s interval polling in `SwitchNotice` when notices are disabled (`showSwitchNotice: false`), freeing client and webserver resources and re-arming polling only on configuration activation events.
- **Explicit default('off') for usageDisplay schema (#159)**: enforced `.default('off')` explicitly in the Cordis/Schemastery schema declaration in `src/config.ts`, guaranteeing that all on-screen badges remain disabled by default.
- **Design contract documentation (#160)**: added `docs/design/DESIGN.md` specifying all 4 user surfaces (`settings.section`, `main`, `sidebar.footer.action`, `conversation.composer.dock`), canonical component states, and locked design invariants.
- **OpenAPI 3.1 contract specification (#161)**: added `docs/openapi.yaml` documenting all 14 `/dsh-opencode/*` HTTP endpoints with request/response schemas, security schemes, and status codes.
- **DSH release compatibility matrix update (#162)**: added official upstream release `0.2.1-rc.5` to `dsh.compatibility.dshReleases` in `package.json`.
- **Standardized machine-readable error codes (#163)**: standardized all HTTP error responses from `/dsh-opencode/*` routes with structured `code` attributes (`METHOD_NOT_ALLOWED`, `FORBIDDEN`, `BAD_REQUEST`, `SETTINGS_CONFLICT`, etc.) and introduced `ApiError` in the client library.
- **Tests and verification**: 178 tests passing (+1 new test), clean typecheck, bundle verified (163.7 kB <= 262 kB), and 0 FAIL on `preflight.sh`.

## 0.5.41 — security and reliability: cross-site origin defense, atomic state persistence, SSE memory limits, and draft sync (#150–#156)

- **GET routes cross-site origin defense (#150)**: enforced `Sec-Fetch-Site` (`same-origin`/`none`) and validated `Referer` same-origin across GET routes (`/dsh-opencode/state`, `/dsh-opencode/notices`, `/dsh-opencode/health`, `/dsh-opencode/analytics`), blocking cross-site probing and timing attacks when browser `Origin` headers are omitted.
- **Atomic state persistence for cooldowns and sticky routing (#151)**: implemented atomic temp-file write and rename (`atomicWriteFile`) for `cooldowns.json` and `sticky.json` in `OpenCodeAdapter`, preventing JSON corruption or truncation during concurrent writes or sudden termination.
- **Atomic request log compaction (#152)**: switched `compactRequestLog` to atomic file replacement, preventing log loss or malformed JSONL records during compaction interruptions.
- **Unconditional image byte budget enforcement (#153)**: enforced individual image size limit check (`cost > limits.maxRequestImageBytes`) unconditionally under default image policies, preventing oversized image budget bypass.
- **SSE streaming buffer cap (#154)**: bounded SSE line/event buffers to a strict maximum limit (`MAX_SSE_EVENT_BYTES = 4MB`) across `sseData` and `sseEvents`, preventing unbounded memory allocation from non-delimited streams.
- **Settings draft remote adoption (#155)**: updated settings page load cycle to invoke `adoptState(next)`, ensuring remote configuration changes are merged cleanly via 3-way merge on re-fetch without dropping user edits.
- **Shared default credential guard (#156)**: protected shared credentials when clearing the default key without an explicit `ref`, rejecting the deletion if configured auxiliary accounts share the credential reference.
- **Tests and verification**: 177 tests passing (+5 new tests), clean typecheck, bundle verified (163 kB <= 262 kB), and 0 FAIL on `preflight.sh`.

## 0.5.40 — audit remediation: proxy auth, CAS draft merge, credential cleanup, image budgets, atomic storage, and engine matrix (#139–#148)

- **Test timeout resolution (#139)**: removed premature timer unreferencing during in-flight image preparation and fetch operations, ensuring deterministic test completion across Node 22 and Node 24 without early event loop termination.
- **Proxy header rejection (#140)**: blocked loopback bypass via forwarded headers (`x-forwarded-for`, `x-real-ip`, `forwarded`, `via`, `x-forwarded-host`, `x-forwarded-proto`) when unauthenticated, failing closed on reverse proxy requests without an admin token.
- **Three-way settings draft merge (#141)**: implemented CAS/3-way draft merge (`mergeDraft`) to prevent overwriting concurrent configuration updates on page refresh while preserving active local edits and flagging conflicting fields.
- **Credential cleanup on account deletion (#142)**: ensured managed and owned credential references are cleaned up from storage upon account removal when no longer referenced by other accounts.
- **Image budget enforcement (#143)**: strictly enforced image limits across repeated attachments and oversized payloads (`policy.requestImageMaxBytes` and `maxImages`), gracefully omitting excess images with explicit omission markers across all transports.
- **Atomic credential registry writes (#144)**: protected managed credential storage against race conditions and corruption using per-path file locks, atomic temp-file replacement, and corrupt-state error handling.
- **Package hygiene (#145)**: stripped internal audit documentation (`AUDIT.md`) and stale report artifacts from public npm distribution package.
- **Strict custom endpoint validation (#146)**: required explicit `allowCustomEndpoints` opt-in for all custom endpoints, including local loopback/private network addresses.
- **API error sanitization (#147)**: sanitized administrative and telemetry API routes to mask internal exception traces and return standardized error messages.
- **DSH engine compatibility matrix (#148)**: enforced semantic version range validation against DSH engine releases and peer dependencies with prerelease-aware matching.
- **Tests and verification**: 172 tests passing (+13 new tests across 5 suites), Node 22 & Node 24 verified, client bundle within budget (163 kB <= 262 kB), and clean preflight.

## 0.5.39 — late-bound fetch for host proxies (billion-context) and tool cap prioritization (GH-3, GH-4)

- **Late-bound fetch (#135, GH-3)**: resolved `fetch` at call time instead of statically capturing at module initialization. Plugins and hosts installing dynamic `globalThis.fetch` wrappers (such as `billion-context` compression layers and reverse proxies) now intercept all model and gateway traffic, restoring context folding and eliminating unbounded-token 400 errors.
- **Tool cap prioritization and config (#136, GH-4)**: prioritized `ops_*` (from `dsh-ops`) and `dsh_*` tool families alongside core harness tools so they survive the cap when large MCP suites (>128 tools) are exposed. Made tool ceiling configurable via `config.maxTools` (16–512, default: 128). Added diagnostic logging that lists omitted tool count and samples.
- **Tests and verification**: 159 tests passing (+3 new suites), typecheck, client smoke, and Store size preflight clean (0 FAIL).

## 0.5.38 — prerelease peer range compatibility and audit cleanup

- **Peer dependencies (#131)**: expanded `@deepseek-ai/*` peer dependencies range to `">=0.2.1-rc.2 <0.2.3-0 || >=0.2.2-0 <0.2.3-0"` to satisfy npm semver prerelease rules for intermediate `0.2.2-rc.1` devDependencies, clearing `preflight.sh` rule #13 and eliminating `pnpm peers check` warnings.
- **Screen indicators fallback (#132)**: guaranteed `QuotaCard` mode fallback resolves strictly to `'off'` (`showSidebarQuota === true ? 'always' : 'off'`) when `state.config.usageDisplay` is omitted or undefined.
- **Dead code and DRY cleanup (#133)**: connected `effectiveTransport` in `src/catalog.ts`, removed dead export `clearAnalyticsCache` from analytics, removed dead exports `hasAdminToken`/`clearAdminToken` from `src/client/admin-token.ts`, and eliminated empty catch block.
- **Tests and verification**: 156 tests passing (+1 new suite), typecheck, client smoke, and 0 FAIL on `preflight.sh`.

## 0.5.37 — on-screen indicators off by default and token hardening

- **Screen indicators (#128)**: all on-screen badges, indicators and notices are initially disabled by default. `usageDisplay` defaults to `'off'` (hidden from sidebar); `showSwitchNotice` (default: `false`) allows toggling composer switch notices in Settings → OpenCode.
- **Security hardening (#127)**: `adminAllowed` uses constant-time SHA-256 hash comparison across all token lengths, preventing timing leakage of secret lengths.
- **Tests and verification**: 155 tests (+2 new suites), typecheck, client smoke and Store size preflight clean.

## 0.5.36 — audit remediation follow-up

- Empty timeout/image/catalog numeric fields now unset the setting instead of silently writing hardcoded defaults; invalid values still fail on save.
- Final audit artifact: 153 tests, client smoke, authenticated LAN route checks.

## 0.5.35 — audit remediation

- **Proxy/auth (#106, #107, #112)**: authenticated proxy URLs are built after bare-address validation; non-loopback peers require the admin token; the updater is behind the same guard; credential refs are restricted to plugin-owned refs; custom endpoints require `allowCustomEndpoints`.
- **Transports (#108, #109, #113, #114)**: `error:null` is ignored, `response.incomplete` finishes as max-tokens, abort listeners are replaced with `AbortSignal.any`, SSE early exit cancels upstream, and `retry-after` is honored for 429/402.
- **Secrets/UI (#110, #111, #119, #122, #123, #124)**: key writes use saved refs and clear drafts on reorder; refresh adopts state without stale drafts; quota polling stops when Off; one 80/95 severity policy; theme-correct heatmap/CSS; alert/status roles and discard confirmation; mapped HTTP errors.
- **Caches/data (#115, #116, #117, #118)**: bounded analytics ranking, directory recreation for request logs, exact-URL pricing with negative catalog cache, and strict `gt` tier boundaries.
- **Tests/docs (#120, #121)**: test glob instead of a hand-maintained list, client smoke in `check`, README/DESIGN sync and RU/ZH feature sections.
- 153 tests.

## 0.5.34 — release 11: engine matrix and audit closure

- **#55 — engine matrix**: `npm run test:engine -- <candidate.tgz>` validates one immutable candidate against `engines.dsh` and `dsh.compatibility.dshReleases`, and rejects test/source content. It never installs DSH, starts a runtime, extracts the tarball, uses a worktree path, or performs forced cleanup; compatibility execution remains on the approved MiniPC contour.
- **#39 — project/security audit**: added `AUDIT.md` with verified findings. Production dependencies audit clean; the dev/peer `zod` advisory and optional-auth/lockfile caveats are recorded as residuals.
- **#82 — Duskriver parity**: all 18 child issues are closed; the parity parent is closed with the evidence index.
- 149 tests.

## 0.5.33 — release 10: admin token and dependency audit

- **#41 — authenticated HTTP routes**: optional owner `adminToken` (profile config or `OPENCODE_ADMIN_TOKEN`). When set, every `/dsh-opencode/*` route requires `x-opencode-token` or a Bearer token with constant-time comparison; forged Host/Origin alone no longer passes. The settings UI prompts for the token and keeps it in this browser.
- **#42 — zod audit**: confirmed `zod` 4.4.3 is pinned by all DSH 0.2.2-rc.1 packages; GHSA-mrhx-c7xc-m3w5 affects `<4.6.6`. No DSH release with the fix exists, this plugin does not bundle zod, and no forced override was added. Residual exposure is documented and must be re-audited after the upstream update.
- 145 tests.

## 0.5.32 — release 9: proxy auth and route switches

- **#71 — authenticated proxy**: `proxyUsername` plus a password stored in the credential service enable Basic auth for HTTP/HTTPS and SOCKS5 proxies. The authenticated URL exists only in memory; `/state` returns the credential-free address and a `configured` flag, never the password.
- **#80 — route switches**: `goEnabled` and `consoleEnabled` are exposed in Settings. Disabling a route removes it from the provider directory, the picker and request handling at runtime; at least one route stays enabled.
- 144 tests.

## 0.5.31 — release 8: command localization

- **#48 — `/opencode` localization**: new `commandLocale` setting (`en` default, `zh`) localizes status, usage, accounts, models, rules and errors. Exposed in Settings → OpenCode.
- **#72 — thinking budgets**: DSH exposes selectable `reasoningEffort` ids only; there is no numeric per-model token-budget seam, and the Anthropic transport uses `output_config.effort`. No synthetic mapping is added; limitation recorded in DESIGN and the issue is closed with evidence.
- 140 tests.

## 0.5.30 — release 7: pricing accuracy

- **#74 — peak/off-peak multipliers**: analytics now reads live gateway `cost.multipliers` and evaluates UTC weekday/hour/date conditions at the session timestamp.
- **#84 — tiered pricing**: live gateway context overrides are normalized into tiers and selected from billed input (`input + cacheRead`) before multipliers. Malformed pricing metadata fails open to the generated flat cost.
- 139 tests.

## 0.5.29 — release 6: catalog refresh and Free-lane decision

- **#77 — catalog refresh**: `catalogRefreshMinutes` (1–10,080, default 10) controls the live `/models` cache; explicit `/models/refresh` still bypasses it. Exposed in Settings.
- **#76 — Free-lane decision**: re-probed keyless `big-pickle` on 2026-11-05; HTTP 429 `FreeUsageLimitError`. No keyless route or header-spoofing lane is added; the keyed Console/Zen path remains supported. Evidence recorded in DESIGN/README.
- 137 tests.

## 0.5.28 — release 5: image policy and preparation timeout

- **#73 — image policy**: `maxImages`, `maxRequestImageBytes`, `requestImagePixelBudget` and `requestImageMaxBytes` are configurable in Settings; defaults preserve the previous 50 images / 24 MiB / 1568px / 1 MiB behavior. Count and pixel policies are covered by tests.
- **#78 — preparation timeout**: `requestPreparationTimeoutMs` (default 60s) bounds image resolution before dispatch, independently of the response-header timeout; caller aborts still win, and timeouts surface as `TIMEOUT`.
- 136 tests.

## 0.5.27 — release 4: catalog freshness

- **#86 — new-model badge**: the live catalog now keeps `release_date` (or `created`) metadata; Settings marks models released within the last seven UTC days with a NEW badge and date tooltip. Dates are dropped safely when the gateway omits or malforms them.
- **#85 — output ceiling**: the default generated-output cap is 65,536 tokens (was 32,768), matching the reference plugin while still respecting each model's own `maxTokens` and explicit caller limits.
- 133 tests.

## 0.5.26 — release 3: quota display and switch notices

- **#75 — quota display modes**: new `usageDisplay` setting with `auto`/`always`/`off` (legacy `showSidebarQuota` maps to `always`); `auto` shows the sidebar card when a Go usage report exists. Exposed in Settings and TUI.
- **#79 — account-switch notice**: routing trace entries now carry the opaque DSH session id; a `conversation.composer.dock` notice shows a non-blocking switch message for the current conversation after rotation or quota fallback. No prompt content or keys are exposed.
- 130 tests.

## 0.5.25 — release 2: stale data

- **#87 — stale usage**: a failed usage refresh now returns the last successful report with `stale: true` and `lastSuccessAt` instead of discarding it. The quota sidebar/panel and Settings label the stale snapshot; an explicit refresh no longer loses the previous reading.
- **#88 — stale analytics**: a failed analytics rescan keeps the previous report and heatmap visible with a stale notice and a retry button instead of blanking the panel; successful rescans clear the stale flag.
- 127 tests.

## 0.5.24 — release 1: account safety

- **#89 — managed credential cleanup**: keys saved through Settings or imported from `auth.json` are recorded in `~/.dsh/storages/dsh-opencode/managed-credentials.json` (refs only, never secrets). Removing an account asks for confirmation and deletes only plugin-managed credentials after the settings save succeeds; external environment/`auth.json` references are left intact. Cleanup failures are reported separately from the account removal.
- **#83 — autoSwitch**: new `autoSwitch` setting (default `true`, preserving prior behavior). When off, the selected/first usable account serves alone; quota/credential failures do not rotate and quota fallback is disabled. Exposed in Settings and TUI.
- 126 tests.

## 0.5.23

- **DSH 0.2.2 support**: compatibility now accepts every `0.2.2` prerelease and final release with `>=0.2.1-rc.2 <0.2.3-0`; `0.2.2-rc.1` is recorded as verified. Dev/typecheck dependencies moved to `@deepseek-ai/*@0.2.2-rc.1`, Cordis 4.1.0 and Schemastery 3.19.0; peer ranges admit both the 0.2.1 and 0.2.2 lines.
- **Host webserver compatibility**: route registration now types handlers against `WebRoute` instead of indexing the new `WebRoute | WebResourceRoute` union, preserving 0.2.1 behavior while compiling on 0.2.2.
- **Verification**: isolated DSH 0.2.2-rc.1 web profile activated both routes, discovered 29 models and completed a real `deepseek-v4.1-flash` request (`OK`); 0.2.1-rc.4 and 0.2.1-rc.2 activation regressions also pass. `npm run check`: 124/124 tests.

## 0.5.22

- **Proxy transport**: one live `proxyUrl` setting (HTTP, HTTPS or SOCKS5) now covers inference, catalog discovery and usage checks. Dispatchers are shared by address and released when the plugin unloads; proxy credentials are rejected so the settings API never returns a secret.
- **Account pool parity**: up to 20 accounts, drag-and-drop priority in Settings, promotion of the account that served the last request (persisted alongside sticky state), and a 5-minute invalid-credential cooldown matching the reference plugin.
- **Per-model overrides**: per-model context window and output caps are now editable per model; `0` omits the output cap. The output override also applies to request construction, not only the model descriptor.
- **Tool-call validation**: numeric/null ids and names from OpenAI Chat, Anthropic, Responses and Google streams are normalized to string fallbacks before emitting `tool-call-delta`; a repeated `id:null` no longer overwrites the id from the first fragment. Six regression tests cover streaming, continuation, non-SSE and all transports (GitHub #2).
- **Docs/TUI**: README/RU/ZH mirrors and the TUI connection section expose the same fields; 124 tests.
- **Not added**: a separate keyless Free route. A live probe returned HTTP 429 `FreeUsageLimitError`; the existing keyed Console/Zen route remains the reliable path.

## 0.5.21

- **Analytics completeness**: projection scans above 5000 files now select the newest files by metadata instead of an arbitrary readdir page; file-limit and unreadable-projection cases set `AnalyticsReport.partial`, surfaced in the dashboard.
- 113 tests.

## 0.5.20

- **CI/reproducibility**: regenerated `package-lock.json` with the normal npm resolver; clean `npm ci --ignore-scripts` now succeeds and `npm run check` passes.
- **Streaming correctness**: SSE parsing now normalizes CRLF/CR across chunk boundaries; all four transports reject streams that end without their protocol terminal event. Pre-aborted caller signals are rejected before provider dispatch.
- **Concurrent settings**: settings saves carry the draft revision and use the settings compare-and-swap; revision conflicts return 409 instead of overwriting another page's changes.
- **UI safety**: removing an account clears unsaved per-row key drafts; clearing a credential asks for confirmation; update checks distinguish registry failure from “up to date”; service status never reports healthy before a successful check.
- **Images**: request budget counts repeated image occurrences and base64 overhead; offloaded images no longer require the attachment service.
- **Docs/tests**: added project `AGENTS.md`; removed the unsafe local engine-matrix script pending the approved DSH test contour (`#55`).

## 0.5.19

- **Per-model soft cooldown**: quota/free-tier/rate-limit rejections now cool only that key+model (`quota` 5m, `rate-limit` 60s); other models on the same account remain usable. Invalid credentials still cool the account. If every key is cooling, the request degrades to the normal candidate list instead of failing before dispatch.
- **Service status**: `/state` exposes the usage check time, latency and error, plus catalog source (`live`/`snapshot`), count and fetch time. Settings shows a compact Service status card.
- 105 tests; engine matrix/install matrix remain green.

## 0.5.18

- **Compatibility range**: `engines.dsh`, DSH peer ranges and `dsh.compatibility.dsh` now use `>=0.2.1-rc.2 <0.2.2-0`; `dshReleases` keeps the tested rc.2/rc.3/rc.4 records. Future `0.2.1` RCs are admitted automatically; the next minor remains excluded.
- **Engine matrix**: added `test:engine` and `test:install`, which install the packed plugin into isolated web profiles for every `dshReleases` version, then boot the host and assert provider activation and a non-empty live catalog.
- **Key status**: `/state` now reports `keyStatus` per account (`ok`, `expired`, `invalid`, `missing`, `unavailable`, `unchecked`); usage 401/403 bodies are classified as expired/invalid. Settings shows the badge and adds a per-account **Check key** action backed by the new `/dsh-opencode/accounts/check` route. A check only reads the usage endpoint and does not send a model request.
- 104 tests.

## 0.5.17

- **DSH 0.2.1-rc.4 compatibility**: added rc.4 to `engines.dsh`, peer ranges and `dsh.compatibility.dshReleases`; rc.2 and rc.3 remain supported. Development/typecheck dependencies moved to `@deepseek-ai/*@0.2.1-rc.4`.
- Verified plugin activation, provider catalog and a real request on an isolated DSH 0.2.1-rc.4 web runtime.
- 102 tests.

## 0.5.16

- **Current DSH core compatibility**: added `0.2.1-rc.3` (the current Desktop runtime) to `engines.dsh`, peer ranges and `dsh.compatibility.dshReleases`, while retaining `0.2.0-rc.2` and `0.2.1-rc.2` for DSH Web 111.
- Development/typecheck dependencies moved to `@deepseek-ai/*@0.2.1-rc.3`; typecheck, build, and 102 tests pass against rc.3.
- 102 tests.

## 0.5.15

- **Write security**: all write endpoints now require a same-origin `Origin` or `Referer` whose host matches `Host`; a request with neither is rejected with 403 instead of being treated as local. Regression tests cover missing headers, Referer fallback and the DSH LAN bridge path.
- **Release tooling**: `prepare` sends tsdown output to stderr, so `npm pack --json` emits parseable JSON for preflight.
- 102 tests.

## 0.5.14

- **DSH WEB compatibility**: same-origin requests from a literal local interface address (for example `192.0.2.10`) are accepted alongside loopback. DNS-rebinding hostnames are still rejected. This restores Settings, sidebar quota, analytics and update status on DSH Web accessed at its trusted LAN URL.
- Config/key writes from that trusted same-origin host are enabled; `Origin` must match `Host`, and cross-site fetch metadata is rejected. Auto-update POST remains loopback-only.
- **UI lifecycle**: the injected style tag now uses the canonical `data-dsh-plugin` marker and lookup.
- 101 tests.

## 0.5.13

- Removed the unused `LEGACY_CONSOLE_PROVIDER` constant and the dead `settings.models.provider-card` slot declaration left by the custom provider-card removal.
- Removed a stray zero-byte `$null` file from the repository root.
- No runtime behavior change; 100 tests, typecheck and build pass.

## 0.5.12

- **Security**: read routes now require a literal loopback Host; `/state` is GET-only, `/health` and `/analytics` reject DNS-rebinding hosts, and updater status GET uses a loopback read guard. Added regression tests.
- **Routing correctness**: sticky selection and the success trace are recorded only after the stream completes; a mid-stream failure now records a failed trace, not a false success.
- **Onboarding**: auth-entry credential refs use injective hex encoding, so entries differing only by punctuation cannot overwrite each other. Added a collision test.
- **Client tests**: added React server-render smoke tests for analytics, heatmap, settings and quota panel; 100 tests.
- Read routes now work only from the local machine; a LAN-exposed web profile can no longer read plugin state (write routes were already loopback-only).

## 0.5.11

- **Usage fetch retry**: the quota reader retries one transient Node/undici network failure before caching `fetch failed`, so a brief connect timeout no longer leaves the quota panel without usage data.
- 91 tests.

## 0.5.10

- **Migration hint**: Settings → OpenCode explains the 0.5.7 provider-id split and why legacy `opencode`/`opencode-go` sessions stay on the built-in pi-ai routes. The analytics hint/empty state also distinguishes plugin routes from legacy traffic.
- 90 tests.

## 0.5.9

- **Analytics provider filter**: after the provider-id split, session model analytics includes only `opencode-direct`/`opencode-go-direct`. Legacy `opencode`/`opencode-go` sessions now belong to the built-in pi-ai catalog and are intentionally excluded, so the plugin no longer mixes built-in traffic into its model analytics.
- 90 tests.

## 0.5.8

- **Free-tier error cooldown**: a `FreeTierError` (free model used with a free/anonymous key) is now a short `RATE_LIMIT`, not `INVALID_CREDENTIAL`. The account rotates to the next key and is cooled for 60s instead of 24h; the key itself is not invalid. Added an adapter regression test.
- 90 tests.

## 0.5.7

- **Provider-id conflict fix**: the plugin now registers `opencode-direct` and `opencode-go-direct` instead of `opencode`/`opencode-go`. The built-in `llm-pi-ai` catalog owns those ids; reusing them triggered `DUPLICATE_DIRECTORY`, dropped the built-in catalog, hid other providers and disabled the add button. Existing sessions recorded under the old ids stay on the built-in routes; select **OpenCode (plugin)** or **OpenCode Go (plugin)** for this plugin's features.
- 89 tests.

## 0.5.6

- **Persistent sticky routing**: the last successful account/model per conversation survives adapter and Desktop restarts. `~/.dsh/storages/dsh-opencode/sticky.json` stores hashed session ids and key fingerprints only (no keys or prompt text), keeps 500 entries for 14 days.
- 88 tests.

## 0.5.5

- **Per-account request stats**: every upstream attempt now records its outcome, latency and TTFT in the local request log; the heatmap adds a per-account table with requests, errors and average latency/TTFT. No prompt or response content is stored.
- 87 tests.

## 0.5.4

- **Sidebar settings**: the quota-card switch moved out of Connection into its own **Sidebar** section in Settings → OpenCode and into the TUI; saving now refreshes the sidebar card immediately instead of waiting for the 60-second poll.
- 85 tests.

## 0.5.3

- **Per-account runway**: the quota panel estimates time to exhaustion for each account from the 5-hour, weekly and monthly burn rate and flags the first window projected to run out before its reset. The estimate is intentionally approximate; only the current percentage and reset time are exposed by the usage endpoint.
- 84 tests.

## 0.5.2

- **Quota fallback**: choose a free model in Settings → OpenCode. A Go quota rejection retries the same request once on Console/Zen with that model; failures surface the original quota error.
- **Sticky account**: the last successful account is preferred for the same conversation; explicit model rules, pinned accounts, and quota fallback still win.
- **Routing trace**: the quota panel shows recent account/model choices (`rule`, `sticky`, `rotation`, `quota-fallback`) without prompts or keys.
- **Per-account heatmap**: the request log records the account label, and the heatmap can be filtered by account.
- **File attachments** are projected to DSH handle text instead of failing; **tool-result images** are inline on Anthropic, OpenAI Responses and Google (OpenAI Chat keeps a placeholder).
- **Account onboarding**: import every OpenCode `auth.json` key into its own credential ref and add matching accounts; **Check all accounts** refreshes quota and health per account.
- TUI exposes `quotaFallbackModel` and `stickySession`; 82 tests.

## 0.5.1

- Remove the non-standard inline key card from Settings → Models. Provider cards stay standard; the key is edited only through **Изменить** on the OpenCode settings page.

## 0.5.0

- **Parity release**: TUI settings section, plan-aware Go picker, request-wide image budget and tool-schema normalization.
- Package identity is now scoped: `@goodandready/dsh-opencode-provider` (unscoped npm name belongs to an unrelated package).
- Custom composer cost pill and custom analytics cost columns removed; cost is shown only by DSH's native display.
- One-click plugin update in Settings → OpenCode: registry status, badge, exact `dsh plugin add`, restart notice, loopback/same-origin POST guard.
- English, Chinese and Russian READMEs and a visual-verification asset ship in the package and GitHub tree.
- **Usage analytics dashboard** in the quota panel: KPI grid, 7/30/90 window, and Models / Days / Sessions tables; success/errors show `—` because the local projection does not expose failed attempts. Cost is not duplicated: DSH's native display is the only cost surface.
- **Tool limit fix**: tools are deduplicated by name and capped at OpenCode's 128-item maximum before every transport, fixing `HTTP 400: maximum number of items is 128` in tool-heavy profiles.
- **Test connection** button in the key card: pick a model, run a minimal real request, see latency and the reply.
- `POST /dsh-opencode/test` Host route with a 60-second budget.
- Sidebar quota bars now change color at 75% (warning) and 90% (critical).
- Write routes require a literal loopback `Host` (not just a loopback socket) in addition to same-origin and JSON checks, closing DNS-rebinding key exfiltration.
- Analytics no longer fabricates `100%` success / `0` errors; the local projection returns `null` and the UI shows `—`.
- Go plan filtering now fails open for models that exist only in the live catalog; known Console models stay hidden.
- Tool truncation at the 128-item provider limit logs a one-time warning instead of failing silently.
- TUI settings refresh after `/config` account changes; analytics requests have an error state and a generation guard against the 7/30/90 race.
- Projection analytics reads run with bounded parallelism; `.commandcode/` is ignored; provider registration logs at boot.
- Tool-result images are replaced with an offload placeholder instead of failing the whole request in every transport.
- Core harness tools (`read`, `write`, `edit`, `bash`, `glob`, `grep`, …) survive the 128-tool cap even when a large MCP set is present.
- `GET /dsh-opencode/health` reports provider registration, account count and model count for startup diagnostics.
- The TUI settings section polls live config, so accounts/allowlist changes made from the terminal refresh without a restart.
- Client colors moved to DSH theme variables; the `zh` dictionary is a real translation; draft/route/widget helpers moved to `settings-draft.ts`, `settings-widgets.tsx`, `routes-public.ts` and `routes-values.ts`; quota triggers expose real `aria-expanded` panel state.
- Tests grew to 84, including TUI polling, health, core-tool preservation and tool-result image placeholders.
- Rotation now also triggers on quota/usage-limit bodies (400/402/403/429), with a 10-minute or `Retry-After` cooldown for quota rejections.
- The last account is marked on rejection as well; account rows expose `mark`/`coolingUntil`, show a cooldown badge, and the active marker follows the first non-cooling key.
- Per-account quota reads: `/state.accounts[].usage` is fetched for each distinct key (`UsageReader` caches per key), the active account drives the sidebar and quota panel, Accounts rows show 5h/week/month chips, and the panel has an accounts table. Verified live: `default` 1/5/2 and `Go #2` 9/4/100 with `rate-limited` monthly until 22 Oct 08:21.
- Request heatmap (Monday-first weekday × local hour) in the quota panel. The adapter appends `{at, provider, model, purpose?}` to `~/.dsh/storages/dsh-opencode/requests.jsonl` and `/analytics` merges the aggregate; prompts, responses and keys are never stored. Live: two `/test` calls produced `Tue 13:00 = 2`.
- Heatmap accuracy: `session-title` / `compaction` calls are excluded and exact duplicate records collapse. Live after two real chat messages: analytics shows 2 OpenCode sessions (`deepseek-v4.1-flash` ≈$0.00079, `beam-free` Free), while the heatmap counts 6 main requests instead of 8 raw records.
- A 24-hour aggregate strip under the heatmap sums the selected window by hour across all days; its bars use the same intensity scale and tooltips.
- Per-model heatmap: `/analytics` returns a `models[]` series (provider/model, total, hours, grid), and the panel offers an **All models / model** selector when more than one model has traffic. Live: `deepseek-v4.1-flash` 2, `minimax-m3.1-flash-free` 1.
- Account cooldowns persist across restarts in `~/.dsh/storages/dsh-opencode/cooldowns.json`, keyed by a SHA-256 fingerprint (raw keys are never written). Expired entries are dropped and the file is capped at 50. Live: after a restart, `Go #2` kept its `quota` mark until 22 Oct 08:21 while the restored default key was active.
- Model → account rules: first matching glob (case-insensitive `*`/`?`) pins a preferred account for that model, with the other accounts kept as fallbacks. Config is normalized and exposed through `/state`; Settings has an editor. Live: `*free* → Go #2` round-tripped through `/config` and `/state`, then cleared.
- Sidebar quota card redesigned to match the clinebot meter: theme-native ring, active account name, highest-window percent, and 5-hour / weekly / monthly rows with remaining quota, reset countdown and thin bars. Uses DSH CSS variables and has a narrow rail variant. The header percentage is right-aligned with the row values.
- Quota panel now has its own vertical scroll (`height: 100%`, viewport max-height, `overflow-y: auto`), so content below the fold is reachable; verified in Desktop by opening the panel and scrolling to **Usage by model**.
- Quota panel polish: the badge now says **Active account** (not "Pinned account" when `activeAccount` is empty), Accounts rows show persisted cooldown / provider rate-limit badges (for example `Quota cooldown · 2d`), and the 5-hour/weekly/monthly bars show date+time with a relative reset (`1% · 20.10, 17:11 (2h)`).
- `/opencode` gained `accounts`, `models`, `rules` and `test [model]`; `status` now includes per-account quotas and rules.
- Request log compaction at 2 MB (newest 5000 lines) and a `npm run check` / `npm run release` workflow plus GitHub Actions CI (`typecheck`, tests, build, pack).
- Live-verified two-account rotation in DSH Desktop: with an invalid default key, `/test` switched to `Go #2` and returned `OK`. A later run found `Go #2` at its monthly limit (98% before the tests) and showed `quota` with the provider's reset.
- `GET /dsh-opencode/analytics` and the **Usage by model** table in the quota panel (7/30/90 days). It aggregates only numeric metadata from the local session projection cache; a session is attributed to its last-used model.
- Verified live in DSH Desktop 0.2.1-rc.2; install there from the packed tarball (a directory path triggers the Desktop CLI's `dsh-desktop-runtime` alias bug).

## 0.4.1

- Accounts card can set each account's key from the page; unconfigured accounts are listed with a missing-key badge.
- Live catalog refresh button (`POST /dsh-opencode/models/refresh`).
- Quota warning banners at 80% and 95% in the settings page.
- Expandable subscription-limits table: per model, Go and Go Plus monthly allowance plus 5h/week/month request estimates.

## 0.4.0

- Per-model OpenCode Go subscription limits: monthly dollar allowance and estimated requests for the 5-hour, weekly and monthly windows, for Go and Go Plus.
- Limits appear in the model picker description and as a badge in the settings model list; hovering shows both plans.
- Added `src/subscription-limits.ts` with the official table and formatting helpers.
- Tests: limits table integrity, formatting, and route-gated model descriptions.

## 0.3.1

- Composer session-cost estimate (`≈`/`≥`/`Free`) from the generated price snapshot and the `tokenUsage`/`modelSelection` projections.
- Model price badges in the settings page; model picker descriptions now include per-1M input/output rates.
- OpenCode auth-entry autocomplete from the entries actually present in `auth.json`.
- Broadened live tool-loop coverage (Grok, Muse, Qwen).

## 0.3.0

- Browser settings page (`Settings → OpenCode`): key management, quota bars, accounts, model allowlist, per-model transport overrides, connection settings.
- Sidebar quota card (opt-in) and the center-column quota panel.
- Host HTTP routes under `/dsh-opencode/*` with same-origin enforcement.
- Key import from OpenCode's `auth.json` through the credentials seam.
- Client bundle built as a `window.__ModuleLoader__` module with React externalized.

## 0.2.0

- Native Anthropic Messages transport (thinking blocks, signatures, tool use).
- Native OpenAI Responses transport.
- Native Google Generative AI transport with `thoughtSignature` replay.
- Image input on every transport, through `ctx.attachments.readImageRequest`.
- Multi-account pool with pre-stream 401/403/429 rotation and per-key cooldowns.
- `/opencode` command with status and quota windows.
- Reasoning-effort mapping and output caps.
- Expanded unit tests and live smoke scripts.

## 0.1.0

- Initial P1 skeleton.
- Registers `opencode` and `opencode-go` routes on the dsh `llm` service.
- OpenAI Chat transport over the Go unified gateway.
- Stable `x-opencode-session` derived from the durable session id.
- Key resolution from config, the credential seam, OpenCode `auth.json`, and the launch environment.
- Live model catalog with a generated `models.dev` fallback.
- Text, reasoning, streamed tool calls, usage, and classified provider errors.
