import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

const SOURCE_A = { url: 'https://example.com/a', title: 'Source A', summary: 'A summary' }
const SOURCE_B = { url: 'https://example.com/b', title: 'Source B', summary: 'B summary' }
const SOURCE_C = { url: 'https://example.com/c', title: 'Source C', summary: 'C summary' }

function allowed(value, agent) {
  return typeof value === 'function' ? Boolean(value(agent)) : Boolean(value)
}

function createHarness(options = {}) {
  const {
    classifier = '{"research":true,"reason":"needs prior art"}',
    judge = '{"grounded":true,"reason":"the answer uses the sources"}',
    hasWebSearch = true,
    hasWebFetch = true,
    failResolve = false,
    failClassifier = false,
    failJudge = false,
    finishKind = 'stop',
    config = {},
  } = options
  const responses = { classifier, judge }
  const handlers = new Map()
  const guards = []
  const calls = []
  const warnings = []
  const tools = {
    get(name, agent) {
      if (name === 'web_search') return allowed(hasWebSearch, agent) ? { name } : undefined
      if (name === 'web_fetch') return allowed(hasWebFetch, agent) ? { name } : undefined
      return undefined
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
      const isJudge = call.purpose === 'research-first-verify'
      if ((isJudge && failJudge) || (!isJudge && failClassifier)) throw new Error('model call failed')
      const output = isJudge ? responses.judge : responses.classifier
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: 'thinking' }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: output }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: output } }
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
  return { handlers, guards, calls, warnings, tools, responses, guard: guards[0] }
}

function createAgent({ id = 'agent-1', turn = 1 } = {}) {
  const sessionEvents = []
  const steers = []
  return {
    id,
    turn,
    sessionEvents,
    steers,
    session: {
      id: `session-${id}`,
      snapshotEvents: () => sessionEvents,
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
    },
    model: { current: () => ({ provider: 'p', model: 'm' }) },
    steer(message) {
      steers.push(message)
    },
  }
}

function addAssistant(agent, text) {
  agent.sessionEvents.push({
    type: 'assistant/message',
    data: {
      turn: agent.turn,
      step: 2,
      message: { content: [{ type: 'text', text }] },
    },
  })
}

function human(text, id = 'm1') {
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function payload(agent, messages, turn = agent.turn, modelSelection = { provider: 'p', model: 'm' }) {
  return {
    agent,
    messages,
    turn,
    step: 1,
    signal: new AbortController().signal,
    modelSelection,
  }
}

async function preStep(harness, agent, messages, options = {}) {
  const {
    turn = agent.turn,
    extraMessages = [],
    modelSelection = { provider: 'p', model: 'm' },
  } = options
  const input = payload(agent, messages, turn, modelSelection)
  const next = async () => ({ kind: 'enter', messages: [...messages, ...extraMessages] })
  return harness.handlers.get('agent/pre-step')(input, next)
}

function searchExec(agent, queries) {
  return { agent, name: 'web_search', arguments: { queries } }
}

function fetchExec(agent, url) {
  return { agent, name: 'web_fetch', arguments: { url } }
}

function searchResult(sources, { isError = false } = {}) {
  return {
    isError,
    value: isError ? undefined : { sources, truncated: false },
    content: [{ type: 'text', text: isError ? 'search failed' : 'search results' }],
  }
}

function fetchResult(url, { statusCode = 200, content = 'Fetched page content', isError = false } = {}) {
  return {
    isError,
    value: isError ? undefined : {
      url,
      statusCode,
      body: { kind: 'text', content },
      truncated: false,
    },
    content: [{ type: 'text', text: `Fetched ${url} (HTTP ${statusCode})\n\n${content}` }],
  }
}

function fireSearch(harness, agent, queries, sources, options) {
  harness.handlers.get('tools/result')(searchExec(agent, queries), searchResult(sources, options))
}

function fireFetch(harness, agent, url, options) {
  harness.handlers.get('tools/result')(fetchExec(agent, url), fetchResult(url, options))
}

function completeResearch(harness, agent, options = {}) {
  const {
    queries = ['q1', 'q2'],
    sources = [SOURCE_A, SOURCE_B],
    fetchUrl = sources[0].url,
  } = options
  fireSearch(harness, agent, queries, sources)
  if (fetchUrl !== null) fireFetch(harness, agent, fetchUrl)
}

async function startResearch(harness, agent, text = '帮我做一个 Live2D 模型') {
  return preStep(harness, agent, [human(text)])
}

async function turnStopping(harness, agent) {
  await harness.handlers.get('agent/turn-stopping')({
    agent,
    turn: agent.turn,
    signal: new AbortController().signal,
  })
}

function verifyCalls(harness) {
  return harness.calls.filter(call => call.purpose === 'research-first-verify')
}

function classifierCalls(harness) {
  return harness.calls.filter(call => call.purpose === 'research-first')
}

test('research=true injects a detailed notice and blocks action tools', async () => {
  const harness = createHarness()
  const agent = createAgent()
  const message = human('帮我做一个 Live2D 模型')
  const decision = await preStep(harness, agent, [message])

  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[0], message)
  const notice = decision.messages[1]
  assert.equal(notice.role, 'user')
  assert.equal(notice.source.kind, 'research-first')
  assert.equal(notice.source.form, 'notice')
  assert.match(notice.content[0].text, /at least 2 distinct queries/)
  assert.match(notice.content[0].text, /web_fetch on at least one/)
  assert.match(notice.content[0].text, /final answer must cite/)

  const calls = classifierCalls(harness)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'p')
  assert.equal(calls[0].model, 'm')
  assert.equal(calls[0].reasoningEffort, 'low')
  assert.match(calls[0].messages[0].content[0].text, /Live2D/)

  assert.ok(harness.guard({ agent, name: 'write' }))
  assert.ok(harness.guard({ agent, name: 'pwsh' }))
  for (const tool of ['read', 'glob', 'grep', 'web_search', 'web_fetch', 'todo_write', 'skill']) {
    assert.equal(harness.guard({ agent, name: tool }), undefined, `${tool} should remain allowed`)
  }
})

test('failed and empty searches, duplicate queries, and missing fetch do not open the gate', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)

  fireSearch(harness, agent, ['q1', 'q2'], [SOURCE_A], { isError: true })
  assert.ok(harness.guard({ agent, name: 'write' }))
  fireSearch(harness, agent, ['q1', 'q2'], [])
  assert.ok(harness.guard({ agent, name: 'write' }))

  fireSearch(harness, agent, ['q1'], [SOURCE_A])
  assert.ok(harness.guard({ agent, name: 'write' }), 'one distinct query is not enough')
  fireSearch(harness, agent, ['q1'], [SOURCE_B])
  assert.ok(harness.guard({ agent, name: 'write' }), 'duplicate queries do not count twice')
  fireSearch(harness, agent, ['q2'], [SOURCE_C])
  assert.ok(harness.guard({ agent, name: 'write' }), 'fetch is still missing')

  fireFetch(harness, agent, SOURCE_A.url)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a successful search plus a successful fetch of a returned source opens the gate', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('failed, non-2xx, and non-source fetches do not satisfy the fetch requirement', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  fireSearch(harness, agent, ['q1', 'q2'], [SOURCE_A, SOURCE_B])

  fireFetch(harness, agent, 'https://unrelated.example/page')
  assert.ok(harness.guard({ agent, name: 'write' }))
  fireFetch(harness, agent, SOURCE_A.url, { statusCode: 404 })
  assert.ok(harness.guard({ agent, name: 'write' }))
  fireFetch(harness, agent, SOURCE_A.url, { isError: true })
  assert.ok(harness.guard({ agent, name: 'write' }))
  fireFetch(harness, agent, SOURCE_A.url)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('requireFetch:false allows the gate to open after successful searches', async () => {
  const harness = createHarness({ config: { requireFetch: false } })
  const agent = createAgent()
  await startResearch(harness, agent)
  fireSearch(harness, agent, ['q1', 'q2'], [SOURCE_A])
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a missing web_fetch tool disables the fetch requirement for that agent', async () => {
  const harness = createHarness({ hasWebFetch: false })
  const agent = createAgent()
  const decision = await startResearch(harness, agent)
  assert.doesNotMatch(decision.messages[1].content[0].text, /web_fetch on at least one/)
  fireSearch(harness, agent, ['q1', 'q2'], [SOURCE_A])
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('research=false leaves the decision unchanged and does not gate', async () => {
  const harness = createHarness({ classifier: '{"research":false,"reason":"explanation"}' })
  const agent = createAgent()
  const decision = await startResearch(harness, agent, '解释一下这段代码')
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a missing web_search tool skips classification and the gate', async () => {
  const harness = createHarness({ hasWebSearch: false })
  const agent = createAgent()
  await startResearch(harness, agent)
  assert.equal(harness.calls.length, 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('classifier errors fail open', async () => {
  const harness = createHarness({ failClassifier: true })
  const agent = createAgent()
  const decision = await startResearch(harness, agent)
  assert.equal(decision.messages.length, 1)
  assert.ok(harness.warnings.length > 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('an invalid classifier response fails open', async () => {
  const harness = createHarness({ classifier: 'not json' })
  const agent = createAgent()
  const decision = await startResearch(harness, agent)
  assert.equal(decision.messages.length, 1)
  assert.ok(harness.warnings.length > 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a missing classifier model route fails open', async () => {
  const harness = createHarness()
  const agent = createAgent()
  const decision = await preStep(harness, agent, [human('帮我做点东西')], { modelSelection: {} })
  assert.equal(decision.messages.length, 1)
  assert.ok(harness.warnings.length > 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('a new trivial turn clears an unsettled gate from the previous turn', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  assert.ok(harness.guard({ agent, name: 'write' }))

  agent.turn = 2
  const decision = await preStep(harness, agent, [human('你好', 'm2')])
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.calls.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('one classification per turn; steering in the same turn keeps the gate', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  const second = await preStep(harness, agent, [human('继续', 'm2')])
  assert.equal(classifierCalls(harness).length, 1)
  assert.equal(second.messages.length, 1)
  assert.ok(harness.guard({ agent, name: 'write' }))
})

test('a new turn with no human messages clears a stale gate and research state', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  assert.ok(harness.guard({ agent, name: 'write' }))
  agent.turn = 2
  const decision = await preStep(harness, agent, [])
  assert.equal(decision.kind, 'enter')
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('gates are isolated per agent', async () => {
  const harness = createHarness()
  const a = createAgent({ id: 'a' })
  const b = createAgent({ id: 'b' })
  await startResearch(harness, a)
  assert.ok(harness.guard({ agent: a, name: 'write' }))
  assert.equal(harness.guard({ agent: b, name: 'write' }), undefined)
})

test('config.enabled=false disables the plugin', async () => {
  const harness = createHarness({ config: { enabled: false } })
  const agent = createAgent()
  await startResearch(harness, agent)
  assert.equal(harness.calls.length, 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('config.blockedTools replaces the default list', async () => {
  const harness = createHarness({ config: { blockedTools: ['write'] } })
  const agent = createAgent()
  await startResearch(harness, agent)
  assert.ok(harness.guard({ agent, name: 'write' }))
  assert.equal(harness.guard({ agent, name: 'pwsh' }), undefined)
})

test('tools.get failure skips the gate', async () => {
  const harness = createHarness()
  harness.tools.get = () => { throw new Error('no registry') }
  const agent = createAgent()
  await startResearch(harness, agent)
  assert.equal(harness.calls.length, 0)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('an incomplete research gate at turn end steers without calling the judge', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  addAssistant(agent, 'Done.')
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 1)
  assert.match(agent.steers[0].content[0].text, /Research gate is still incomplete/)
  assert.equal(verifyCalls(harness).length, 0)
})

test('maxRetries=0 prevents repeated gate steering', async () => {
  const harness = createHarness({ config: { maxRetries: 0 } })
  const agent = createAgent()
  await startResearch(harness, agent)
  addAssistant(agent, 'Done.')
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)
  assert.ok(harness.warnings.length > 0)
})

test('a final answer without an evidence citation is steered, then accepted after it cites a real source', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, 'I finished without any links.')
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 1)
  assert.match(agent.steers[0].content[0].text, /Research citation check failed/)
  assert.equal(verifyCalls(harness).length, 0)

  addAssistant(agent, `Done. Sources: [Source A](${SOURCE_A.url})`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 1)
  const judgeCalls = verifyCalls(harness)
  assert.equal(judgeCalls.length, 1)
  assert.equal(judgeCalls[0].purpose, 'research-first-verify')
  assert.equal(judgeCalls[0].provider, 'p')
  assert.equal(judgeCalls[0].model, 'm')
  assert.equal(judgeCalls[0].reasoningEffort, 'low')
  const judgeInput = judgeCalls[0].messages[0].content[0].text
  assert.match(judgeInput, /https:\/\/example\.com\/a/)
  assert.match(judgeInput, /I finished without any links|Done\. Sources/)
})

test('a URL that did not come from this turn evidence does not satisfy the citation check', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, 'See https://unrelated.example/not-evidence')
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 1)
  assert.match(agent.steers[0].content[0].text, /Research citation check failed/)
  assert.equal(verifyCalls(harness).length, 0)
})

test('verifyCitations:false skips citation enforcement but still runs the judge', async () => {
  const harness = createHarness({ config: { verifyCitations: false } })
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, 'No links here.')
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)
  assert.equal(verifyCalls(harness).length, 1)
})

test('a failed grounding check steers; a subsequent passed check closes the turn', async () => {
  const harness = createHarness({
    judge: '{"grounded":false,"reason":"the answer ignores the fetched facts"}',
  })
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, `Done. See ${SOURCE_A.url}`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 1)
  assert.match(agent.steers[0].content[0].text, /Grounding check failed/)
  assert.match(agent.steers[0].content[0].text, /ignores the fetched facts/)
  assert.equal(verifyCalls(harness).length, 1)

  harness.responses.judge = '{"grounded":true,"reason":"now grounded"}'
  addAssistant(agent, `Done with [Source A](${SOURCE_A.url}) and its concrete facts.`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 1)
  assert.equal(verifyCalls(harness).length, 2)
})

test('verifyGrounding:false skips the judge and accepts a cited answer', async () => {
  const harness = createHarness({ config: { verifyGrounding: false } })
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, `Done. [Source A](${SOURCE_A.url})`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)
  assert.equal(verifyCalls(harness).length, 0)
})

test('judge failures and invalid judge output fail open', async () => {
  const failing = createHarness({ failJudge: true })
  const failingAgent = createAgent()
  await startResearch(failing, failingAgent)
  completeResearch(failing, failingAgent)
  addAssistant(failingAgent, `Done. [Source A](${SOURCE_A.url})`)
  await turnStopping(failing, failingAgent)
  assert.equal(failingAgent.steers.length, 0)
  assert.ok(failing.warnings.length > 0)

  const invalid = createHarness({ judge: 'not json' })
  const invalidAgent = createAgent()
  await startResearch(invalid, invalidAgent)
  completeResearch(invalid, invalidAgent)
  addAssistant(invalidAgent, `Done. [Source A](${SOURCE_A.url})`)
  await turnStopping(invalid, invalidAgent)
  assert.equal(invalidAgent.steers.length, 0)
  assert.ok(invalid.warnings.length > 0)
})

test('a missing judge model route fails open', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  agent.session.requestHeader = () => undefined
  agent.model.current = () => undefined
  addAssistant(agent, `Done. [Source A](${SOURCE_A.url})`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)
  assert.equal(verifyCalls(harness).length, 0)
  assert.ok(harness.warnings.length > 0)
})

test('research state is cleared before a new non-trivial task is classified', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, `Done. [Source A](${SOURCE_A.url})`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)

  agent.turn = 2
  harness.responses.classifier = '{"research":false,"reason":"follow-up"}'
  const decision = await preStep(harness, agent, [human('按刚才的做', 'm2')])
  assert.equal(decision.messages.length, 1)
  assert.equal(harness.guard({ agent, name: 'write' }), undefined)
})

test('the judge receives fetched evidence and the final answer', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  completeResearch(harness, agent)
  addAssistant(agent, `Final answer cites [Source A](${SOURCE_A.url})`)
  await turnStopping(harness, agent)
  const judgeCall = verifyCalls(harness)[0]
  assert.ok(judgeCall)
  assert.match(judgeCall.system, /Format requirements never make an answer grounded/)
  assert.match(judgeCall.system, /only reports completion or a status/)
  const input = judgeCall.messages[0].content[0].text
  assert.match(input, /Fetched pages:/)
  assert.match(input, /Fetched page content/)
  assert.match(input, /Final answer cites/)
  assert.match(input, /https:\/\/example\.com\/a/)
})

test('the final-answer citation check accepts a URL from an intermediate fetched page', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  fireSearch(harness, agent, ['q1', 'q2'], [SOURCE_A, SOURCE_B])
  fireFetch(harness, agent, SOURCE_A.url, { statusCode: 200, content: 'The fetched page says useful things.' })
  addAssistant(agent, `Used the details from ${SOURCE_A.url}.`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)
  assert.equal(verifyCalls(harness).length, 1)
})

test('grounding evidence prioritizes sources cited in the final answer', async () => {
  const harness = createHarness()
  const agent = createAgent()
  await startResearch(harness, agent)
  const sources = Array.from({ length: 13 }, (_, index) => ({
    url: `https://example.com/s${index}`,
    title: `Source ${index}`,
    summary: `Summary ${index}`,
  }))
  fireSearch(harness, agent, ['q1', 'q2'], sources)
  fireFetch(harness, agent, sources[0].url)
  addAssistant(agent, `Done. [Source 12](${sources[12].url})`)
  await turnStopping(harness, agent)
  assert.equal(agent.steers.length, 0)
  const judgeInput = verifyCalls(harness)[0].messages[0].content[0].text
  assert.match(judgeInput, /https:\/\/example\.com\/s12/)
})

test("a tool result from a different agent cannot open another agent's gate", async () => {
  const harness = createHarness()
  const a = createAgent({ id: 'a' })
  const b = createAgent({ id: 'b' })
  await startResearch(harness, a)
  await startResearch(harness, b)
  fireSearch(harness, a, ['q1', 'q2'], [SOURCE_A])
  fireFetch(harness, a, SOURCE_A.url)
  assert.equal(harness.guard({ agent: a, name: 'write' }), undefined)
  assert.ok(harness.guard({ agent: b, name: 'write' }))
})
