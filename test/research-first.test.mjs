import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

function createHarness(options = {}) {
  const {
    classifier = '{"research":true,"reason":"needs prior art"}',
    hasWeb = true,
    failResolve = false,
    failStream = false,
    finishKind = 'stop',
    config = {},
  } = options
  const handlers = new Map()
  const guards = []
  const calls = []
  const warnings = []
  const tools = {
    get(name, agent) {
      if (name !== 'web_search') return undefined
      if (typeof hasWeb === 'function') return hasWeb(agent) ? { name } : undefined
      return hasWeb ? { name } : undefined
    },
    guard(fn) {
      guards.push(fn)
      return () => {}
    },
  }
  const llm = {
    async resolveModelInfo() {
      if (failResolve) throw new Error('metadata unavailable')
      return { reasoning: { efforts: [{ id: 'high' }, { id: 'low' }] } }
    },
    async *stream(call) {
      calls.push(call)
      if (failStream) throw new Error('classification failed')
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: 'thinking' }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: classifier }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: classifier } }
      yield { type: 'finish', reason: { kind: finishKind } }
    },
  }
  const ctx = {
    llm,
    tools,
    logger: { warn: (...args) => warnings.push(args) },
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    effect(fn) {
      const iterator = fn()
      let step = iterator.next()
      while (!step.done) step = iterator.next()
      return () => {}
    },
  }
  apply(ctx, { enabled: true, ...config })
  return { ctx, handlers, guards, calls, warnings, tools, guard: guards[0] }
}

function human(text, id = 'm1') {
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function makeAgent(id = 'agent-1') {
  return { id, session: { id: `session-${id}` } }
}

function makePayload(agent, messages, turn = 1, step = 1, modelSelection = { provider: 'p', model: 'm' }) {
  return {
    agent,
    messages,
    turn,
    step,
    signal: new AbortController().signal,
    modelSelection,
  }
}

async function runPreStep(harness, payload, extraMessages = []) {
  const next = async () => ({ kind: 'enter', messages: [...payload.messages, ...extraMessages] })
  return harness.handlers.get('agent/pre-step')(payload, next)
}

test('research=true: notice is injected, action tools are blocked, web_search unlocks', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  const message = human('帮我做一个 Live2D 模型')
  const decision = await runPreStep(harness, makePayload(agent, [message]))

  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[0], message)
  const notice = decision.messages[1]
  assert.equal(notice.role, 'user')
  assert.equal(notice.source.kind, 'research-first')
  assert.equal(notice.source.form, 'notice')
  assert.match(notice.content[0].text, /Research-first gate/)
  assert.match(notice.content[0].text, /web_search/)

  assert.equal(harness.calls.length, 1)
  assert.equal(harness.calls[0].provider, 'p')
  assert.equal(harness.calls[0].model, 'm')
  assert.equal(harness.calls[0].reasoningEffort, 'low')
  assert.equal(harness.calls[0].purpose, 'research-first')
  assert.match(harness.calls[0].messages[0].content[0].text, /Live2D/)

  for (const blocked of ['write', 'edit', 'apply_patch', 'pwsh', 'plugin_manager', 'browser_call', 'subagent', 'subagent_fork', 'workflow']) {
    assert.ok(harness.guard({ agent, name: blocked }), `${blocked} should be blocked`)
  }
  for (const allowed of ['read', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'todo_write']) {
    assert.equal(harness.guard({ agent, name: allowed }), undefined, `${allowed} should be allowed`)
  }

  harness.handlers.get('tools/result')({ agent, name: 'web_search' }, { isError: false })
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('research=false: no notice and no gate', async () => {
  const harness = createHarness({ classifier: '{"research":false,"reason":"explanation"}' })
  const agent = makeAgent()
  const decision = await runPreStep(harness, makePayload(agent, [human('解释一下这段代码')]))
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('classification failure fails open and logs a warning', async () => {
  const harness = createHarness({ failStream: true })
  const agent = makeAgent()
  const decision = await runPreStep(harness, makePayload(agent, [human('帮我写一个脚本')]))
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.warnings.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('missing web_search tool skips classification and the gate', async () => {
  const harness = createHarness({ hasWeb: false })
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我写一个脚本')]))
  assert.equal(harness.calls.length, 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('trivial greetings skip classification', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  const decision = await runPreStep(harness, makePayload(agent, [human('你好')]))
  assert.equal(harness.calls.length, 0)
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('one classification per turn; steering in the same turn keeps the gate', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  const first = await runPreStep(harness, makePayload(agent, [human('帮我做点东西', 'a')], 7))
  const second = await runPreStep(harness, makePayload(agent, [human('继续', 'b')], 7))
  assert.equal(first.messages.length, 2)
  assert.equal(harness.calls.length, 1)
  assert.ok(harness.guard({ agent, name: 'write' }))
  assert.equal(second.messages.length, 1)
  assert.equal(second.messages[0].id, 'b')
})

test('a new turn with no human message clears an unsettled gate', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  assert.ok(harness.guard({ agent, name: 'write' }))
  const decision = await runPreStep(harness, makePayload(agent, [], 2))
  assert.equal(decision.kind, 'enter')
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a web_search error still unlocks the gate', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  assert.ok(harness.guard({ agent, name: 'write' }))
  harness.handlers.get('tools/result')({ agent, name: 'web_search' }, { isError: true })
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('unrelated tool results do not unlock the gate', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  harness.handlers.get('tools/result')({ agent, name: 'read' }, { isError: false })
  assert.ok(harness.guard({ agent, name: 'write' }))
})

test('gates are isolated per agent', async () => {
  const harness = createHarness()
  const a = makeAgent('a')
  const b = makeAgent('b')
  await runPreStep(harness, makePayload(a, [human('帮我做点东西')], 1))
  assert.ok(harness.guard({ agent: a, name: 'write' }))
  assert.equal(harness.guard({ agent: b, name: 'write' }), undefined)
  harness.handlers.get('tools/result')({ agent: a, name: 'web_search' }, { isError: false })
  assert.equal(harness.guard({ agent: a, name: 'write' }), undefined)
})

test('a missing model route fails open', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1, 1, {}))
  assert.equal(harness.calls.length, 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
  assert.equal(harness.warnings.length, 1)
})

test('model metadata failure still classifies without an explicit effort', async () => {
  const harness = createHarness({ failResolve: true })
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  assert.equal(harness.calls.length, 1)
  assert.equal('reasoningEffort' in harness.calls[0], false)
  assert.ok(harness.guard({ agent, name: 'write' }))
})

test('fenced JSON with surrounding prose is parsed', async () => {
  const harness = createHarness({ classifier: '```json\n{"research":true,"reason":"prior art"}\n```' })
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做个东西')], 1))
  assert.ok(harness.guard({ agent, name: 'write' }))
})

test('invalid classifier output fails open', async () => {
  const harness = createHarness({ classifier: 'not json at all' })
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做个东西')], 1))
  assert.equal(harness.warnings.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a non-stop finish fails open', async () => {
  const harness = createHarness({ finishKind: 'max-tokens' })
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做个东西')], 1))
  assert.equal(harness.warnings.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('multiple human messages in one step are combined for classification', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('第一件事', 'a'), human('第二件事', 'b')], 1))
  assert.match(harness.calls[0].messages[0].content[0].text, /第一件事/)
  assert.match(harness.calls[0].messages[0].content[0].text, /第二件事/)
})

test('user-role messages from other sources are not treated as human tasks', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  const reminder = {
    id: 'r',
    role: 'user',
    content: [{ type: 'text', text: 'a plugin reminder' }],
    source: { kind: 'agent-instructions' },
  }
  const decision = await runPreStep(harness, makePayload(agent, [reminder], 1))
  assert.equal(harness.calls.length, 0)
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('notice is inserted right after the claimed human messages', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  const message = human('帮我做点东西')
  const extra = {
    id: 'extra',
    role: 'user',
    content: [{ type: 'text', text: 'injected after the claimed message' }],
    source: { kind: 'agent-instructions' },
  }
  const decision = await runPreStep(harness, makePayload(agent, [message]), [extra])
  assert.deepEqual(decision.messages.map(m => m.id), [message.id, decision.messages[1].id, extra.id])
  assert.equal(decision.messages[1].source.kind, 'research-first')
})

test('config.enabled=false disables the plugin', async () => {
  const harness = createHarness({ config: { enabled: false } })
  const agent = makeAgent()
  const decision = await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  assert.equal(harness.calls.length, 0)
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('config.blockedTools replaces the default list', async () => {
  const harness = createHarness({ config: { blockedTools: ['write'] } })
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  assert.ok(harness.guard({ agent, name: 'write' }))
  assert.equal(harness.guard({ agent, name: 'pwsh' }), undefined)
})

test('tools.get failure skips the gate', async () => {
  const harness = createHarness()
  harness.tools.get = () => { throw new Error('no registry') }
  const agent = makeAgent()
  await runPreStep(harness, makePayload(agent, [human('帮我做点东西')], 1))
  assert.equal(harness.calls.length, 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})
