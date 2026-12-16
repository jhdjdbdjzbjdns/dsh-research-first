# dsh-research-first

[English](README.md) | 简体中文

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件：让 Agent 先调研，再动手。

每个新的用户任务，插件都会用当前选中的模型做一次很小的分类判断。若判断为“需要调研”，它会在当前步骤加入一条提示，并拦截动手类工具，直到本任务至少调用过一次 `web_search`。读取文件、文件搜索、联网工具和加载 skill 不受影响。插件采用“失败即放行”：分类失败、超时、没有 web_search 工具或没有完整模型路由时，都不会阻塞任务。

本 bundle 只挂载门禁插件，不修改任何 Agent 预设或系统提示。

## 环境要求

- DSH `0.3.0-rc.2` 或兼容的 `0.3.x` 版本
- Node.js 20.3 及以上
- Agent 需要提供 `web_search` 工具；没有该工具的 Agent 不会被门禁拦截

## 安装

### 发布包（推荐）

下载 **[dsh-research-first-1.0.0.tgz](https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.0.0/dsh-research-first-1.0.0.tgz)**，然后用下面任一方式安装：

```sh
# 命令行：直接从发布包的 URL 安装
dsh plugin --profile <profile> add https://github.com/jhdjdbdjzbjdns/dsh-research-first/releases/download/V1.0.0/dsh-research-first-1.0.0.tgz

# 命令行：或者安装已下载的文件
dsh plugin --profile <profile> add ./dsh-research-first-1.0.0.tgz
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
| `classifierTimeoutMs` | `15000` | 分类模型调用的最长等待时间 |
| `maxTaskChars` | `4000` | 发给分类器的新用户消息最大字符数 |
| `maxPreviousChars` | `1000` | 为了延续性保留的上一条用户消息最大字符数 |

默认拦截的工具：

```text
write, edit, apply_patch, pwsh, bash, plugin_manager, browser_call,
subagent, subagent_fork, workflow, schedule_create, schedule_edit, job_kill
```

不在列表中的工具，包括只读工具、联网工具和 skill 工具，均不受影响。其他插件可以通过 profile patch 往 `blockedTools` 添加自己的动手工具。

## 行为

- 监听 `agent/pre-step`，每个用户轮次最多分类一次。来源不是 `user` 的消息（如插件提醒或子代理提示）会被忽略。
- 使用当前步骤的 provider/model 路由，选择可用的最低推理档，发送小提示词，最多等待 15 秒。
- 分类器只需返回一个 JSON 对象：`{"research": true|false, "reason": "..."}`。
- 门禁打开后，提示会插入到本轮已认领的用户消息之后。同步的 `tools.guard` 只拦截配置里的动手工具，直到收到 `web_search` 的结果。
- 任意 `web_search` 结果都会解除门禁，包括错误结果；这样可以避免搜索提供方不可用时死锁。它只证明搜索被尝试过，不验证调研质量。
- 门禁按存活的 Agent 隔离。同一轮次中的 steering 会保留当前门禁；没有新用户消息的新轮次会清掉残留门禁。
- 插件自己不注册工具、不发网络请求。唯一的网络流量是发往当前已配置模型提供方的分类调用，复用 Agent 已有认证。

## 成本与隐私

每个被分类的新用户任务会增加一次模型调用。分类提示词最多包含新用户消息的前 `maxTaskChars` 个字符和同一会话上一条用户消息的前 `maxPreviousChars` 个字符，因此这些片段会被发送给当前选中的模型提供方。短超时限制最长等待时间。如果不想要这次额外调用，可在 **Plugins** 中禁用插件，或设置 `enabled: false`。

## 限制

- 分类是概率判断，可能出现误判。
- 门禁只确认调用过 `web_search`，不验证搜索次数或调研质量。
- 不在 `blockedTools` 里的工具不会被拦截，包括以后安装的插件或 MCP 工具；需要时把它们加入列表。
- 只对直接用户消息触发；由其他插件、定时任务或子代理提示创建的任务不经过本门禁。
- 上一条消息提示只存在于当前 Host 进程的内存中，重启后不保留。
- 不提供图形化设置页。

## 开发

```sh
node --test
```

测试只依赖 Node 自带测试运行器和伪造的 DSH 上下文，覆盖门禁生命周期、失败放行、Agent 隔离、每个用户轮次的行为和配置覆盖。

## 许可证

[MIT](LICENSE)
