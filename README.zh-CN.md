# dsh-research-first

[English](README.md) | 简体中文

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件：让 Agent 先调研，再动手，并证明调研确实被用上了。

每个新的用户任务，插件都会用当前选中的模型做一次很小的分类判断。若判断为“需要调研”，它会在当前步骤加入一条提示，并拦截动手类工具，直到 Agent 收集到合格证据：

- 成功的 `web_search`，且返回来源 URL；
- 成功搜索中至少包含 `minSearchQueries` 个不同的查询（默认 `2`）；
- 成功 `web_fetch` 至少一个返回的来源 URL（默认要求；Agent 没有 `web_fetch` 工具或 `requireFetch` 为 `false` 时跳过）。

轮次结束时，插件还会检查最终回答：

- 必须引用本轮证据中的一个来源 URL（引用检查）；
- 接地评审调用必须认同回答确实反映并使用了证据，而不只是附上链接。

门禁、引用检查或接地检查失败时，插件会在同一轮次内引导 Agent 修改，最多重试 `maxRetries` 次。失败或空的搜索不会打开门禁。分类和评审的基础设施失败（超时、缺少路由、模型报错）采用失败放行。

本 bundle 只挂载门禁插件，不修改任何 Agent 预设或系统提示。

## 环境要求

- DSH `0.4.0-rc.2` 或兼容的 `0.4.x` 版本（`engines.dsh` 允许 `^0.4.0-rc.2`）。DSH `0.3.x` 请使用 V1.1.1。
- Node.js 20.3 及以上
- Agent 需要提供 `web_search` 工具；默认的抓取门禁还需要 `web_fetch`
- 没有 `web_search` 的 Agent 不会被门禁拦截；没有 `web_fetch` 的 Agent 会跳过抓取要求

## 安装

### 发布包（V1.2.0，推荐）

下载 **[dsh-research-first-1.2.0.tgz](https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.2.0/dsh-research-first-1.2.0.tgz)**，然后用下面任一方式安装：

```sh
# 命令行：直接从发布包的 URL 安装
dsh plugin --profile <profile> add https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.2.0/dsh-research-first-1.2.0.tgz

# 命令行：或者安装已下载的文件
dsh plugin --profile <profile> add ./dsh-research-first-1.2.0.tgz
```

在 **DSH Desktop** 中打开 **Plugins → Add plugin**，粘贴发布包 URL（或选择下载好的 `.tgz`）。

这个发布包是自包含的 npm tarball，带 bundle manifest 和全部运行文件，不需要构建，也没有依赖。

### 从源码安装

```sh
dsh plugin --profile <profile> add github:jhdjdbdjzbjdns/dsh-research-first
```

或者克隆后安装本地目录：

```sh
git clone https://github.com/jhdjdbdjzbjdns/dsh-research-first
dsh plugin --profile <profile> add ./dsh-research-first
```

包是纯 JavaScript，没有构建或安装脚本。安装后新开一个会话（或让 DSH 重新组合 profile）即可；插件挂在 Host 层，对之后接收的新用户任务生效。

## 配置

插入的插件行 id 为 `research-first-gate`，其 `config` 支持：

| 键 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 设为 `false` 可关闭动态门禁 |
| `blockedTools` | 下方列表 | 门禁开启时拦截的工具名列表，会替换默认列表 |
| `minSearchQueries` | `2` | 成功搜索中需要出现的不同查询字符串数量 |
| `requireFetch` | `true` | 门禁打开前必须成功 `web_fetch` 一个返回的来源 |
| `verifyCitations` | `true` | 轮次结束时要求最终回答引用一个证据 URL |
| `verifyGrounding` | `true` | 轮次结束时运行接地评审 |
| `maxRetries` | `2` | 每一类失败检查（门禁、引用、接地）的最大引导重试次数 |
| `classifierTimeoutMs` | `15000` | 分类模型调用的最长等待时间 |
| `judgeTimeoutMs` | `20000` | 接地评审调用的最长等待时间 |
| `maxTaskChars` | `4000` | 分类和评审保留的新用户消息最大字符数 |
| `maxPreviousChars` | `1000` | 为了延续性保留的上一条用户消息最大字符数 |
| `maxFetchChars` | `2500` | 每页抓取正文保留给评审的最大字符数 |
| `maxEvidenceChars` | `8000` | 发给评审的全部证据最大字符数 |
| `maxJudgeAnswerChars` | `6000` | 发给评审的最终回答最大字符数 |

默认拦截的工具：

```text
write, edit, apply_patch, pwsh, bash, plugin_manager, browser_call,
subagent, subagent_fork, workflow, schedule_create, schedule_edit, job_kill
```

不在列表中的工具，包括只读工具、联网工具和 skill 工具，均不受影响。其他插件可以通过 profile patch 往 `blockedTools` 添加自己的动手工具。

## 行为

- 监听 `agent/pre-step`，每个用户轮次最多分类一次。来源不是 `user` 的消息（如插件提醒或子代理提示）会被忽略。
- 分类使用当前步骤的 provider/model 路由和最低可用推理档，最多等待 15 秒。分类器返回 `{"research": true|false, "reason": "..."}`。
- 门禁打开后，提示会插入到本轮已认领的用户消息之后。同步的 `tools.guard` 只拦截配置里的动手工具。
- 门禁要求基于结构化工具结果，而不是只看工具名：成功搜索必须返回来源；不同查询字符串在所有成功搜索中累计；抓取成功要求 2xx 状态、非空内容，且 URL 属于返回的来源。
- 失败搜索、空搜索、重复查询、失败抓取、非 2xx 抓取、抓取无关 URL 都不会推进门禁。
- 本轮证据会记录来源 URL、摘要、抓取的 URL 和抓取正文节选。门禁只在要求未满足时保持开启。
- 轮次结束时，插件读取该轮最后一次带文本的 assistant 消息。若启用了引用检查且回答中没有本轮证据中的 URL，会引导回答补充真实来源链接。引用通过后，接地评审调用会把回答与收集到的证据进行对照。
- 引用检查或接地检查失败会引导 Agent 修改。每类检查各自拥有限额为 `maxRetries` 的重试预算；预算耗尽后轮次可以结束，并在 Host 日志中记录警告。
- 验证按 Agent 和轮次隔离。新的用户任务会清掉之前的门禁和研究状态；没有新用户消息的新轮次会清掉残留门禁和研究状态。同一轮次内的 steering 保留当前状态。
- 插件自己不注册工具、不发网络请求。网络流量仅限通过 DSH 发出的模型调用：分类，以及（被门禁的任务的）接地评审。

## 成本与隐私

每个被分类的新用户任务会增加一次分类模型调用。被门禁的任务在引用检查通过后会再增加一次接地评审调用；引导重试可能增加更多调用。分类提示词最多包含新用户消息的前 `maxTaskChars` 个字符和上一条用户消息的前 `maxPreviousChars` 个字符。接地评审提示词包含任务、截断后的证据（搜索来源和抓取页面）以及最多 `maxJudgeAnswerChars` 个字符的最终回答。这些片段会使用 Agent 已有认证发送给当前选中的模型提供方。超时限制最长等待时间。如果不想要这些额外调用，可在 **Plugins** 中禁用插件，或设置 `enabled: false`。

## 限制

- 分类和接地评审是概率判断，可能出现误判。
- 引用检查只确认 URL 是否出现。接地评审是语义启发式，并不能证明每个说法都真的使用了证据。
- 失败或空搜索不再会解除门禁。默认 `requireFetch: true` 时，无法抓取的来源可能导致门禁一直关闭；可以设置 `requireFetch: false` 或换用可访问的来源。
- 评审在模型/网络错误时会失败放行。插件会记警告，但不会因此阻塞轮次。
- 重试预算耗尽后，轮次可能在答案未通过验证的情况下继续结束。
- 如果找不到该轮最终 assistant 文本，引用检查和接地评审会被跳过。
- 不在 `blockedTools` 里的工具不会被拦截，包括以后安装的插件或 MCP 工具；需要时把它们加入列表。
- 只对直接用户消息触发；由其他插件、定时任务或子代理提示创建的任务不经过本门禁。
- 上一条消息提示和研究状态只存在于当前 Host 进程的内存中，重启后不保留。
- 不提供图形化设置页。

## 开发

```sh
node --test
```

32 项测试只依赖 Node 自带测试运行器和伪造的 DSH 上下文，覆盖严格门禁（成功搜索、不同查询、抓到来源）、失败/空/非来源结果、轮次结束时的引用与接地检查、引用证据优先、steering 重试、失败放行路径、Agent 隔离、轮次行为和配置覆盖。

## 许可证

[MIT](LICENSE)
