import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Effort, Route, RouteLog, RouterMode, TaskRow, RouteTier } from '../types'

const P = 'mission-control'
const PANE = 'mission-control'

// Bump a shape tag when that value's fields change: an older stored value is
// then declined instead of read with the wrong shape.
const mode = atom({ plugin: 'mission-control', key: 'mode' } as const, 'auto' as RouterMode, { shape: 'mode-1' })
const routes = atom({ plugin: 'mission-control', key: 'routes' } as const, {} as Record<string, Route>, { shape: 'routes-1' })
const log = atom({ plugin: 'mission-control', key: 'log' } as const, [] as RouteLog[], { shape: 'log-1' })
const counts = atom({ plugin: 'mission-control', key: 'counts' } as const, { light: 0, standard: 0, heavy: 0 } as Record<RouteTier, number>, { shape: 'counts-1' })
const tasks = atom({ plugin: 'mission-control', key: 'tasks' } as const, [] as TaskRow[], { shape: 'tasks-1' })
const todos = atom({ plugin: 'mission-control', key: 'todos' } as const, [] as TaskRow[], { shape: 'todos-1' })
const tick = atom({ plugin: 'mission-control', key: 'tick' } as const, 0, { shape: 'tick-1' })

// ---------------------------------------------------------------- router

const TIERS: Record<RouteTier, { model: string; effort: Effort }> = {
  light: { model: 'haiku', effort: 'low' },
  standard: { model: 'sonnet', effort: 'medium' },
  heavy: { model: 'opus', effort: 'high' },
}

// Prompt prefixes that force a tier: "!fast fix the typo", "!deep why does…"
const OVERRIDES: Record<string, RouteTier | 'max'> = {
  '!fast': 'light',
  '!std': 'standard',
  '!deep': 'heavy',
  '!max': 'max',
}

const SMALL_TALK = /^(hi|hey|hello|thanks|thank you|thx|cool|nice|great|ok|okay|got it)\b[\s.!]*$/i
const CONTINUE = /^(continue|go on|go ahead|proceed|keep going|yes|y|sure|do it|next)\b[\s.!]*$/i
const HEAVY = /\b(architect\w*|design|refactor\w*|debug\w*|root cause|security|vulnerab\w*|optimi[sz]\w*|performance|migrat\w*|algorithm\w*|concurren\w*|race condition|deadlock|prove|complex|from scratch|build (a|an|the|me)|implement\w*|create (a|an) (app|mod|system|service|api|plugin)|investigate|why (does|is|did))\b/i
const LIGHT_WORK = /\b(typo|rename|format|lint|list|ls|show me|what is|what's|status|commit|push|grep|find the file|which file|spell)\b/i

function tierOf(text: string, agentType?: string): { tier: RouteTier; reason: string } {
  const t = text.trim()
  if (agentType === 'Explore') return { tier: 'light', reason: 'Explore agent: search only' }
  if (agentType === 'Plan') return { tier: 'heavy', reason: 'Plan agent: architecture' }
  if (SMALL_TALK.test(t)) return { tier: 'light', reason: 'small talk' }
  const codeBlocks = (t.match(/```/g) ?? []).length / 2
  if (HEAVY.test(t)) return { tier: 'heavy', reason: `keyword "${t.match(HEAVY)![0]}"` }
  if (t.length > 900 || codeBlocks >= 2) return { tier: 'heavy', reason: 'long / multi-part request' }
  if (LIGHT_WORK.test(t) && t.length < 160) return { tier: 'light', reason: `quick task "${t.match(LIGHT_WORK)![0]}"` }
  return { tier: 'standard', reason: 'general task' }
}

function routeFor(text: string, previous?: Route, agentType?: string): { route: Route; text: string } {
  const first = text.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  const forced = OVERRIDES[first]
  if (forced) {
    const rest = text.trim().slice(first.length).trimStart()
    if (forced === 'max') {
      return { route: { tier: 'heavy', model: 'opus', effort: 'max', reason: 'forced !max' }, text: rest }
    }
    return { route: { tier: forced, ...TIERS[forced], reason: `forced ${first}` }, text: rest }
  }
  if (previous && CONTINUE.test(text.trim())) {
    return { route: { ...previous, reason: `continues: ${previous.reason}` }, text }
  }
  const { tier, reason } = tierOf(text, agentType)
  return { route: { tier, ...TIERS[tier], reason }, text }
}

async function remember($: EngineInterface, who: string, route: Route) {
  await update($, routes, r => ({ ...r, [who]: route }))
  await update($, counts, c => ({ ...c, [route.tier]: c[route.tier] + 1 }))
  const at = await $.clock.now()
  await update($, log, l => [...l, { at, who, route }].slice(-8))
}

async function bump($: EngineInterface) {
  await update($, tick, n => n + 1)
}

// ---------------------------------------------------------------- helpers

const money = (usd?: number) => (usd === undefined ? '—' : `$${usd.toFixed(usd < 1 ? 3 : 2)}`)
const kTok = (n?: number) => (n === undefined ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`)
const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${s % 60}s` : `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`
}
const shortModel = (m?: string) =>
  !m ? '—' : /haiku/i.test(m) ? 'haiku' : /sonnet/i.test(m) ? 'sonnet' : /opus/i.test(m) ? 'opus' : /fable/i.test(m) ? 'fable' : m
const STATUS_MARK: Record<string, string> = {
  running: '▶', pending: '○', waiting: '…', idle: '◌', completed: '✓', failed: '✗', killed: '■', paused: '‖',
}

// ---------------------------------------------------------------- module

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'mc', description: 'Open the Mission Control pane (usage, threads, progress, router)' })
    await $.command.register({
      name: 'route',
      description: 'Model/effort router: /route auto | full | off | status',
    })
    void $.ui.open({ id: PANE, title: 'Mission Control' })
    return next(e)
  })

  on('command.run', { command: 'mc' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Mission Control' })
    return { text: 'Mission Control pane opened.' }
  })

  on('command.run', { command: 'route' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'auto' || arg === 'full' || arg === 'off') {
      await update($, mode, () => arg as RouterMode)
      $.ui.status(arg === 'off' ? undefined : `router: ${arg}`)
      return {
        text:
          arg === 'auto'
            ? 'Router on (auto): effort per prompt on the main thread; model + effort per subagent.'
            : arg === 'full'
              ? 'Router on (full): also switches the main thread model per prompt. Note: a model change re-reads the whole conversation without cache, so it can cost more on long chats.'
              : 'Router off: everything runs on the session model and effort.',
      }
    }
    const m = await read($, mode)
    const r = await read($, routes)
    const c = await read($, counts)
    const main = r.main ? `${shortModel(r.main.model)} / ${r.main.effort} (${r.main.reason})` : 'none yet'
    return {
      text: `Router mode: ${m}. Main thread: ${main}. Routed so far: light ${c.light}, standard ${c.standard}, heavy ${c.heavy}.\nPrefix a prompt with !fast, !std, !deep or !max to force a tier.`,
    }
  })

  // Main thread: pick a route from what the person typed.
  on('prompt.submit', async ($, e, next) => {
    const m = await read($, mode)
    if (m === 'off' || !e.text) return next(e)
    const prev = (await read($, routes)).main
    const { route, text } = routeFor(e.text, prev)
    await remember($, 'main', route)
    $.ui.status(`→ ${m === 'full' ? shortModel(route.model) + ' / ' : ''}${route.effort} · ${route.reason}`)
    return next(text === e.text ? e : { ...e, text })
  })

  // Subagents: pick a model when the caller named none.
  on('agent.spawn', async ($, e, next) => {
    const m = await read($, mode)
    if (m === 'off' || e.fork || e.model) return next(e)
    const { route } = routeFor(e.prompt, undefined, e.subagentType)
    const ran = await next({ ...e, model: route.model })
    const id = (ran as { agentId?: string }).agentId
    if (id) await remember($, id, route)
    await bump($)
    return ran
  })

  // Every model request: apply the loop's effort (and main's model in full mode).
  on('turn.step', async function* ($, e, next) {
    const m = await read($, mode)
    let step = e
    if (m !== 'off') {
      const r = (await read($, routes))[e.agentId ?? 'main']
      if (r) {
        step = { ...e, effort: r.effort }
        if (m === 'full' && e.agentId === undefined) step = { ...step, model: r.model }
      }
    }
    const result = yield* next(step)
    await bump($)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    await bump($)
    return ran
  })

  // Project progress: follow the task list tools.
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    const task = (ran as { result?: { task?: { id: string; subject: string } } }).result?.task
    if (task) await update($, tasks, l => [...l.filter(t => t.id !== task.id), { id: task.id, subject: task.subject, status: 'pending' as const }])
    return ran
  })

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (!('deny' in ran && ran.deny) && !(ran as { isError?: boolean }).isError) {
      await update($, tasks, l =>
        e.status === 'deleted'
          ? l.filter(t => t.id !== e.taskId)
          : l.map(t =>
              t.id === e.taskId
                ? { ...t, subject: e.subject ?? t.subject, status: (e.status as TaskRow['status']) ?? t.status }
                : t,
            ),
      )
    }
    return ran
  })

  on('tool.call', { tool: 'TaskList' }, async ($, e, next) => {
    const ran = await next(e)
    const list = (ran as { result?: { tasks?: { id: string; subject: string; status: TaskRow['status'] }[] } }).result?.tasks
    if (list) await update($, tasks, () => list.map(t => ({ id: t.id, subject: t.subject, status: t.status })))
    return ran
  })

  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    await update($, todos, () => e.todos.map((t, i) => ({ id: `todo-${i}`, subject: t.content, status: t.status as TaskRow['status'] })))
    return ran
  })

  // ---------------------------------------------------------------- pane

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress } = $.ui.resolve(e)
    await read($, tick) // redraw whenever something moved
    const [usage, agents, now, m, r, c, lg, tk, td] = await Promise.all([
      $.session.usage(),
      $.agent.list(),
      $.clock.now(),
      read($, mode),
      read($, routes),
      read($, counts),
      read($, log),
      read($, tasks),
      read($, todos),
    ])

    const parts = tk.length > 0 ? tk : td
    const done = parts.filter(p => p.status === 'completed').length
    const ctx = usage.context
    const live = agents.filter(a => a.status === 'running' || a.status === 'pending' || a.status === 'waiting')
    const recent = agents.filter(a => !live.includes(a)).slice(-5)
    const agentTokens = agents.reduce((n, a) => n + a.tokenCount, 0)

    return (
      <Box flexDirection="column" gap={1}>
        {/* ---------------- usage */}
        <Box flexDirection="column">
          <Text bold>USAGE</Text>
          <Text>
            Cost so far: <Text bold>{money(usage.cost?.usd)}</Text>
            {usage.cost?.hasUnknownPrice ? <Text dimColor> (some models unpriced)</Text> : ''}
            {'   '}Session: {ago(now - usage.startedAt)}
          </Text>
          <Progress
            label="Context"
            value={ctx.tokens ?? 0}
            max={ctx.window}
            valueText={`${kTok(ctx.tokens)} / ${kTok(ctx.window)} (${Math.round(ctx.percent ?? 0)}%)`}
          />
          {usage.rateLimits.map(l => (
            <Progress
              label={`Limit ${l.kind.replace('_', ' ')}`}
              value={l.percentUsed}
              max={100}
              valueText={`${Math.round(l.percentUsed)}%${l.resetsAt ? ` · resets ${l.resetsAt.slice(11, 16)}` : ''}`}
            />
          ))}
          <Text dimColor>
            Subagent tokens: {kTok(agentTokens)}
            {usage.promptCache ? `   Prompt cache: ${usage.promptCache.isWarm ? 'warm' : 'cold'}` : ''}
          </Text>
        </Box>

        {/* ---------------- threads */}
        <Box flexDirection="column">
          <Text bold>THREADS ({live.length + 1} live)</Text>
          <Text>
            ▶ main · {r.main ? `${m === 'full' ? shortModel(r.main.model) : 'session model'} / ${r.main.effort}` : 'session default'}
          </Text>
          {live.map(a => (
            <Text>
              {STATUS_MARK[a.status] ?? '?'} {a.name ?? a.type} · {a.description.slice(0, 40)}
              <Text dimColor>
                {'  '}
                {shortModel(a.model)}
                {r[a.id] ? ` / ${r[a.id]?.effort}` : a.effort ? ` / ${a.effort}` : ''} · {kTok(a.tokenCount)} tok ·{' '}
                {money(a.cost?.usd)} · {ago(now - a.startTime)}
              </Text>
            </Text>
          ))}
          {recent.map(a => (
            <Text dimColor>
              {STATUS_MARK[a.status] ?? '?'} {a.name ?? a.type} · {a.description.slice(0, 40)} · {kTok(a.tokenCount)} tok ·{' '}
              {money(a.cost?.usd)}
            </Text>
          ))}
        </Box>

        {/* ---------------- progress */}
        <Box flexDirection="column">
          <Text bold>PROGRESS</Text>
          {parts.length === 0 ? (
            <Text dimColor>No parts yet. They appear when the work is split into tasks.</Text>
          ) : (
            <Box flexDirection="column">
              <Progress label="Project" value={done} max={parts.length} valueText={`${done}/${parts.length} parts`} />
              {parts.map(p => (
                <Text dimColor={p.status === 'completed'} bold={p.status === 'in_progress'}>
                  {p.status === 'completed' ? '✓' : p.status === 'in_progress' ? '▶' : '○'} {p.subject}
                </Text>
              ))}
            </Box>
          )}
        </Box>

        {/* ---------------- router */}
        <Box flexDirection="column">
          <Text bold>ROUTER · {m}</Text>
          <Text dimColor>
            light {c.light} · standard {c.standard} · heavy {c.heavy}   (prefix !fast !std !deep !max to force)
          </Text>
          {lg.slice(-4).map(l => (
            <Text dimColor>
              {l.who === 'main' ? 'main' : 'agent'} →{' '}
              {l.who === 'main' && m !== 'full' ? 'session model' : shortModel(l.route.model)}/{l.route.effort} ·{' '}
              {l.route.reason}
            </Text>
          ))}
        </Box>
      </Box>
    )
  })
}
