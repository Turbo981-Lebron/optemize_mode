import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'mission-control',
  component: 'Pane',
  requestId: 'mission-control',
  props: {
    title: 'Mission Control',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

function engine(on: any, usage?: () => unknown) {
  let next = 0
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('clock.now', () => ({ value: Date.parse('2026-12-06T15:26:00Z') }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  if (usage) on('session.usage', () => ({ value: usage() }))
  else on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: 42000, window: 200000, percent: 21 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 37, resetsAt: '2026-12-06T17:40:00Z' }],
      cost: { usd: 1.234 },
    },
  }))
  on('agent.list', () => ({
    value: [
      { id: 'a1', description: 'scan repo for TODOs', type: 'Explore', status: 'running', kind: 'local_agent',
        taskStatus: 'running', label: '', startTime: 0, cwd: '/', model: 'claude-haiku-5-5', tokenCount: 5300,
        tokenSamples: [], hasRow: true, cost: { usd: 0.01 } },
    ],
  }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('tool.call', (_: any, e: any) =>
    e.tool === 'TaskCreate' ? { result: { task: { id: String(++next), subject: e.subject } } } : { result: { success: true } })
}

test('pane shows usage, threads and progress; router picks tiers', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Build the API', description: 'x' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write tests', description: 'x' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' })
  await $.prompt.submit({ text: 'refactor the auth module to use sessions' } as any)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /\$1.23/ }))?.text).toContain("$1.23")
    expect(JSON.stringify(await ui.find({ text: /7:40 PM \(in 2h 14m\)/ }))).toContain('7:40 PM (in 2h 14m)')
    expect(await ui.find({ type: 'Text', text: /scan repo for TODOs/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✓ Build the API/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /○ Write tests/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /High effort/ })).toBeDefined()
    await ui.unmount()
  }
})

test('mode buttons switch the router', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'mode-off' })
  await ui.unmount()
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await again.find({ type: 'Text', text: /Router paused/ })).toBeDefined()
  await again.unmount()
})

test('auto steps the main model up anytime, down only when the cache is cold', async ($, on) => {
  let isWarm = true
  engine(on, () => ({
    startedAt: 0, context: { tokens: 1, window: 10, percent: 10 }, rateLimits: [], promptCache: { isWarm, ttl: '5m' },
  }))
  const sent: string[] = []
  on('turn.step', async function* (_: any, e: any) {
    sent.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' } as any
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const step = async (text: string, n: number) => {
    await $.prompt.submit({ text } as any)
    const it = ($ as any).turn.step({ turnId: `t${n}`, index: 0, model: 'claude-sonnet-5-5', messageCount: 20 })
    for await (const _ of it) { /* drain */ }
  }
  await step('refactor the auth module', 1) // heavy → up to opus
  await step('thanks', 2) // light, cache warm → stays opus
  isWarm = false
  await step('thanks', 3) // light, cache cold → down to haiku
  expect(sent).toEqual(['opus', 'opus', 'haiku'])
})
