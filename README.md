# dsh-research-first

English | [简体中文](README.zh-CN.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that makes an agent research before it acts.

On each new user task the plugin asks the currently selected model one small classification question. If the answer is "research is needed", it adds a notice to the step and blocks action tools until `web_search` has been called at least once. Reading files, searching files, web tools, and loading skills stay available. The plugin fails open: classifier errors, timeouts, missing web tools, and missing model routes never block a turn.

This bundle only mounts the gate plugin. It does not change any Agent preset or system prompt.

## Requirements

- DSH `0.3.0-rc.2` or a compatible `0.3.x` release (`engines.dsh` allows `^0.3.0-rc.2`)
- Node.js 20.3 or newer (for `AbortSignal.any` / `AbortSignal.timeout`)
- DSH's `web_search` tool offered to the agent (agents without it are never gated)

## Install

### Release package (recommended)

Download **[dsh-research-first-1.0.0.tgz](https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.0.0/dsh-research-first-1.0.0.tgz)** and install it in one of these ways:

```sh
# CLI: install directly from the release asset URL
dsh plugin --profile <profile> add https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.0.0/dsh-research-first-1.0.0.tgz

# CLI: or install the downloaded file
dsh plugin --profile <profile> add ./dsh-research-first-1.0.0.tgz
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
| `classifierTimeoutMs` | `15000` | Maximum time to wait for the classification model call |
| `maxTaskChars` | `4000` | Maximum characters of the new user message sent to the classifier |
| `maxPreviousChars` | `1000` | Maximum characters of the previous user message kept for continuity |

Default blocked tools:

```text
write, edit, apply_patch, pwsh, bash, plugin_manager, browser_call,
subagent, subagent_fork, workflow, schedule_create, schedule_edit, job_kill
```

Tools not in the list, including read-only, web, and skill tools, are unaffected. Other plugins can add their own action tools to `blockedTools` through a profile patch.

## Behavior

- Hooks `agent/pre-step` and classifies at most once per user turn. Messages whose source is not `user` (for example plugin reminders or subagent prompts) are ignored.
- Uses the step's current provider/model route with the lowest available reasoning effort, a small prompt, and a 15 second timeout.
- The classifier output is one JSON object: `{"research": true|false, "reason": "..."}`.
- When a gate opens, the notice is inserted immediately after the claimed user message. A synchronous `tools.guard` denies only the configured action tools until a `web_search` result arrives.
- Any `web_search` result unlocks the gate, including an error result; this avoids deadlocking when the search provider is unavailable. It proves a search was attempted, not that the research was good.
- Gates are keyed per live agent. Steering inside the same turn keeps the current gate; a new turn with no new user message clears a stale gate.
- Uses no tools and makes no network requests itself. The only network traffic is the classification request to the currently configured model provider (with the same authentication the agent already uses).

## Cost and privacy

Every classified new user task triggers one additional model call. The classification prompt includes up to `maxTaskChars` of the new user message and up to `maxPreviousChars` of the previous user message in the same session, so those snippets are sent to the currently selected model provider. A short timeout limits the worst-case wait. Disable the plugin in **Plugins** or set `enabled: false` if you do not want the extra call.

## Limitations

- Classification is probabilistic; expect occasional false positives and false negatives.
- The gate only verifies that `web_search` was called. It does not verify the quality or number of searches.
- Tools not listed in `blockedTools` are not intercepted, including future plugins or MCP tools. Add them to `blockedTools` or extend the default list if needed.
- The plugin triggers only for direct user messages. A task created by another plugin, a schedule, or a subagent prompt is not classified by this gate.
- The previous-message hint is kept in memory for the lifetime of the current Host process; it is not persisted across a restart.
- No settings UI is provided.

## Development

```sh
node --test
```

The tests use only Node's built-in test runner and a fake DSH context. They cover the gate lifecycle, fail-open paths, per-agent isolation, per-turn behavior, and configuration overrides.

## License

[MIT](LICENSE)
