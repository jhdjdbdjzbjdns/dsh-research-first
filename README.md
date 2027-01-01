# dsh-research-first

English | [简体中文](README.zh-CN.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that makes an agent research before it acts and show that the research was used.

On each new user task the plugin asks the currently selected model one small classification question. If research is needed, it adds a notice to the step and blocks action tools until the agent has collected qualifying evidence:

- successful `web_search` results with source URLs;
- at least `minSearchQueries` distinct queries across successful searches (default `2`);
- a successful `web_fetch` of at least one returned source URL (default; skipped when the agent has no `web_fetch` tool or `requireFetch` is `false`).

At turn end the plugin checks the final answer:

- it must cite at least one source URL from the evidence collected in this turn (citation check);
- a grounding reviewer call must agree that the answer actually reflects and uses concrete evidence, not merely appends links.

A failed gate, citation check, or grounding check steers the same turn for revision, up to the configured retry budget. Failed or empty searches do not open the gate. Classification and reviewer infrastructure failures (timeouts, missing routes, model errors) fail open.

This bundle only mounts the gate plugin. It does not change any Agent preset or system prompt.

## Requirements

- DSH `0.4.0-rc.2` or a compatible `0.4.x` release (`engines.dsh` allows `^0.4.0-rc.2`). For DSH `0.3.x`, use V1.1.1.
- Node.js 20.3 or newer (for `AbortSignal.any` / `AbortSignal.timeout`)
- DSH's `web_search` tool offered to the agent; the default fetch gate also needs `web_fetch`
- Agents without `web_search` are never gated; agents without `web_fetch` skip the fetch requirement for that task

## Install

### Release package (V1.2.0, recommended)

Download **[dsh-research-first-1.2.0.tgz](https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.2.0/dsh-research-first-1.2.0.tgz)** and install it in one of these ways:

```sh
# CLI: install directly from the release asset URL
dsh plugin --profile <profile> add https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.2.0/dsh-research-first-1.2.0.tgz

# CLI: or install the downloaded file
dsh plugin --profile <profile> add ./dsh-research-first-1.2.0.tgz
```

In **DSH Desktop**, open **Plugins → Add plugin** and paste the release asset URL (or choose the downloaded `.tgz`).

The release asset is a self-contained npm tarball with the bundle manifest and all runtime files. It needs no build step and no dependencies.

### From source

```sh
dsh plugin --profile <profile> add github:jhdjdbdjzbjdns/dsh-research-first
```

Or clone and add the checkout directory:

```sh
git clone https://github.com/jhdjdbdjzbjdns/dsh-research-first
dsh plugin --profile <profile> add ./dsh-research-first
```

The package is plain JavaScript and has no build or install scripts. After installation, start a new session (or let DSH recompose the profile). The plugin is mounted at the Host level and applies to newly accepted user tasks.

## Configuration

The inserted row is `research-first-gate`. Its row `config` accepts:

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Set to `false` to disable the dynamic gate while keeping the bundle installed |
| `blockedTools` | the list below | Exact tool names denied while a gate is open. Replaces the default list |
| `minSearchQueries` | `2` | Distinct query strings required across successful searches |
| `requireFetch` | `true` | Require a successful `web_fetch` of a returned source before the gate opens |
| `verifyCitations` | `true` | Require the final answer to cite an evidence URL at turn end |
| `verifyGrounding` | `true` | Run the grounding reviewer at turn end |
| `maxRetries` | `2` | Maximum steering retries for each failing check (gate, citation, grounding) |
| `classifierTimeoutMs` | `15000` | Maximum time to wait for the classification model call |
| `judgeTimeoutMs` | `20000` | Maximum time to wait for the grounding reviewer call |
| `maxTaskChars` | `4000` | Maximum characters of the new user message kept for classification and review |
| `maxPreviousChars` | `1000` | Maximum characters of the previous user message kept for continuity |
| `maxFetchChars` | `2500` | Maximum fetched body characters kept per page for the grounding reviewer |
| `maxEvidenceChars` | `8000` | Maximum total evidence characters sent to the grounding reviewer |
| `maxJudgeAnswerChars` | `6000` | Maximum final-answer characters sent to the grounding reviewer |

Default blocked tools:

```text
write, edit, apply_patch, pwsh, bash, plugin_manager, browser_call,
subagent, subagent_fork, workflow, schedule_create, schedule_edit, job_kill
```

Tools not in the list, including read-only, web, and skill tools, are unaffected. Other plugins can add their own action tools to `blockedTools` through a profile patch.

## Behavior

- Hooks `agent/pre-step` and classifies at most once per user turn. Messages whose source is not `user` (for example plugin reminders or subagent prompts) are ignored.
- Classification uses the step's current provider/model route with the lowest available reasoning effort and a 15 second timeout. The classifier returns `{"research": true|false, "reason": "..."}`.
- When a gate opens, the notice is inserted immediately after the claimed user message. A synchronous `tools.guard` denies only the configured action tools.
- Gate requirements are based on structured tool results, not just tool names: successful searches must return sources; distinct query strings are counted across successful searches; fetch success requires a 2xx response with non-empty content whose URL matches a returned source.
- Failed searches, empty searches, duplicate queries, failed fetches, non-2xx fetches, and fetches of unrelated URLs do not advance the gate.
- Evidence for the turn records source URLs, snippets, fetched URLs, and fetched content excerpts. The gate stays active only while requirements are unmet.
- At turn end the plugin reads the last assistant text for that turn. If citations are required and no URL from the turn's evidence appears, the final answer is steered to add real source links. If citations pass, a grounding reviewer call compares the answer with the collected evidence.
- A failed citation check or grounding result steers the agent to revise. Each check has its own `maxRetries` budget; when a budget is exhausted the turn is allowed to close and a warning is logged to the Host log.
- Verification is per-agent and per-turn. A new user task clears prior gate/research state; a new turn without a human message clears a stale gate and research state. Steering inside the same turn keeps the current state.
- The plugin registers no tools and makes no web requests itself. Network traffic is limited to the model calls it makes through DSH: classification and (for gated tasks) grounding review.

## Cost and privacy

Every classified new user task triggers one classification model call. A gated task that reaches turn end with passing citations triggers one grounding reviewer call; steering retries can add more calls. The classification prompt includes up to `maxTaskChars` of the new user message and `maxPreviousChars` of the previous user message. The grounding prompt includes the task, truncated evidence (search sources and fetched pages), and up to `maxJudgeAnswerChars` of the final answer. Those snippets are sent to the currently selected model provider using the Agent's existing authentication. Timeouts limit the worst-case wait. Disable the plugin in **Plugins** or set `enabled: false` if you do not want these extra calls.

## Limitations

- Classification and grounding review are probabilistic; expect occasional false positives and false negatives.
- The citation check verifies URL presence only. The grounding reviewer is a semantic heuristic, not proof that every claim used the evidence.
- Failed or empty searches no longer unlock the gate. With the default `requireFetch: true`, sources that cannot be fetched can keep the gate closed; configure `requireFetch: false` or use a working source if that is not desired.
- The reviewer can fail open on model/network errors. The plugin logs a warning but does not block the turn in that case.
- Once a retry budget is exhausted, the turn may close with an unverified answer.
- If no final assistant text can be found for the turn, citation and grounding checks are skipped.
- Tools not listed in `blockedTools` are not intercepted, including future plugins or MCP tools. Add them to `blockedTools` or extend the default list if needed.
- The plugin triggers only for direct user messages. A task created by another plugin, a schedule, or a subagent prompt is not classified by this gate.
- The previous-message hint and research state are kept in memory for the lifetime of the current Host process; they are not persisted across a restart.
- No settings UI is provided.

## Development

```sh
node --test
```

The 32 tests use only Node's built-in test runner and a fake DSH context. They cover the strict gate (successful searches, distinct queries, fetched sources), failed/empty/non-source results, turn-end citation and grounding checks, cited-evidence prioritization, steering retries, fail-open paths, per-agent isolation, per-turn behavior, and configuration overrides.

## License

[MIT](LICENSE)
