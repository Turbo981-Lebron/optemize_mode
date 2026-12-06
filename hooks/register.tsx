import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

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

const level = (pct: number) => (pct >= 85 ? 'error' : pct >= 60 ? 'warning' : 'text')
const LIMIT_NAME: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'Weekly limit' }
const STATUS_COLOR: Record<string, string> = {
  running: 'claude', pending: 'subtle', waiting: 'warning', idle: 'subtle',
  completed: 'success', failed: 'error', killed: 'error', paused: 'warning',
}
const TIER_COLOR: Record<RouteTier, string> = { light: 'success', standard: 'suggestion', heavy: 'warning' }
const BARS = '▁▂▃▄▅▆▇█'
function spark(samples: readonly number[]): string {
  if (samples.length < 2) return ''
  const lo = Math.min(...samples)
  const span = Math.max(...samples) - lo || 1
  return samples.slice(-10).map(v => BARS[Math.round(((v - lo) / span) * 7)]).join('')
}
// The person's clock runs this many hours ahead of UTC.
const UTC_OFFSET_HOURS = 2
function clock(iso: string, now: number): string {
  const t = new Date(iso).getTime()
  if (isNaN(t)) return iso
  const local = new Date(t + UTC_OFFSET_HOURS * 3_600_000)
  const h24 = local.getUTCHours()
  const h = h24 % 12 === 0 ? 12 : h24 % 12
  const mm = String(local.getUTCMinutes()).padStart(2, '0')
  const left = Math.max(0, Math.round((t - now) / 60_000))
  const inText = left >= 60 ? `${Math.floor(left / 60)}h ${left % 60}m` : `${left}m`
  return `${h}:${mm} ${h24 < 12 ? 'AM' : 'PM'} (in ${inText})`
}

const ACTIVE = 'main:active'
const MODEL_RANK: Record<string, number> = { haiku: 0, sonnet: 1, opus: 2, fable: 2 }
const rank = (model: string) => MODEL_RANK[shortModel(model)] ?? 1
const MODE_HELP: Record<RouterMode, string> = {
  auto: 'Picks model + effort per message. Steps up anytime; steps down only when it costs nothing extra.',
  full: 'Switches model on every message, even mid-chat. Can cost more on long chats (cache resets).',
  off: 'Router paused: everything runs on your own model and effort.',
}
const EFFORT_LABEL: Record<Effort, string> = {
  low: 'Low effort', medium: 'Medium effort', high: 'High effort', xhigh: 'Extra-high effort', max: 'Max effort',
}

async function setMode($: EngineInterface, next: RouterMode) {
  await update($, mode, () => next)
  $.ui.status(next === 'off' ? undefined : `router: ${next}`)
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
            ? 'Router on (auto): model + effort per message. It steps up to a stronger model anytime, and down to a cheaper one only at the start of a chat or once the cache has expired.'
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
    $.ui.status(`→ ${shortModel(route.model)} / ${route.effort} · ${route.reason}`)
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
      const all = await read($, routes)
      if (e.agentId !== undefined) {
        const r = all[e.agentId]
        if (r) step = { ...e, effort: r.effort }
      } else if (all.main) {
        const r = all.main
        // Decide the main model once per message, at its first request; later
        // requests of the same reply keep it so a reply never switches midway.
        let active = all[ACTIVE]
        if (e.index === 0 || !active) {
          const current = active?.model ?? e.model
          let model = current
          let why = 'kept model'
          if (m === 'full') {
            model = r.model
            why = 'full mode'
          } else if (rank(r.model) > rank(current)) {
            model = r.model
            why = 'stepped up for a harder task'
          } else if (rank(r.model) < rank(current)) {
            const usage = await $.session.usage()
            const isCold = !usage.promptCache?.isWarm
            if (isCold || e.messageCount <= 2) {
              model = r.model
              why = isCold ? 'stepped down: cache had expired' : 'stepped down: new chat'
            } else {
              why = 'kept model: switching now would re-read the chat'
            }
          }
          active = { ...r, model, reason: why }
          const saved = active
          await update($, routes, all2 => ({ ...all2, [ACTIVE]: saved }))
        }
        step = { ...e, model: active.model }
        // Haiku takes no effort setting; send effort only where it applies.
        if (!/haiku/i.test(active.model)) step = { ...step, effort: r.effort }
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
    const { Box, Text, Progress, Button } = $.ui.resolve(e)
    await read($, tick) // redraw whenever something moved
    const [usage, agents, now, m, r, c, tk, td] = await Promise.all([
      $.session.usage(),
      $.agent.list(),
      $.clock.now(),
      read($, mode),
      read($, routes),
      read($, counts),
      read($, tasks),
      read($, todos),
    ])

    const parts = tk.length > 0 ? tk : td
    const done = parts.filter(p => p.status === 'completed').length
    const ctx = usage.context
    const live = agents.filter(a => a.status === 'running' || a.status === 'pending' || a.status === 'waiting')
    const recent = agents.filter(a => !live.includes(a)).slice(-4)
    const agentTokens = agents.reduce((n, a) => n + a.tokenCount, 0)
    const hours = Math.max((now - usage.startedAt) / 3_600_000, 1 / 60)
    const burn = usage.cost ? usage.cost.usd / hours : undefined

    const card = (title: string, right: string, body: RenderChildren) => (
      <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold color="claude">{title}</Text>
          <Text dimColor>{right}</Text>
        </Box>
        {body}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {/* ---------------- usage */}
        {card(
          'USAGE',
          ago(now - usage.startedAt),
          <Box flexDirection="column">
            <Text>
              <Text bold>{money(usage.cost?.usd)}</Text>
              <Text dimColor>
                {'  '}
                {burn === undefined ? '' : `${money(burn)}/h`}
                {usage.cost?.hasUnknownPrice ? ' · some models unpriced' : ''}
              </Text>
            </Text>
            <Progress
              label="Context"
              value={ctx.tokens ?? 0}
              max={ctx.window}
              color={level(ctx.percent ?? 0)}
              valueText={`${kTok(ctx.tokens)} / ${kTok(ctx.window)} · ${Math.round(ctx.percent ?? 0)}%`}
            />
            {usage.rateLimits.map(l => (
              <Progress
                label={LIMIT_NAME[l.kind] ?? l.kind.replace(/_/g, ' ')}
                value={l.percentUsed}
                max={100}
                color={level(l.percentUsed)}
                valueText={`${Math.round(l.percentUsed)}%${l.resetsAt ? ` · resets ${clock(l.resetsAt, now)}` : ''}`}
              />
            ))}
            <Text dimColor>
              Agents {kTok(agentTokens)} tok
              {usage.promptCache ? ` · cache ${usage.promptCache.isWarm ? 'warm' : 'cold'}` : ''}
            </Text>
          </Box>,
        )}

        {/* ---------------- threads */}
        {card(
          'THREADS',
          `${live.length + 1} live`,
          <Box flexDirection="column">
            <Text wrap="truncate-end">
              <Text color="success">● </Text>
              <Text bold>main</Text>
              <Text dimColor>
                {'  '}
                {r[ACTIVE] && m !== 'off'
                  ? `${shortModel(r[ACTIVE]?.model)} · ${r.main?.effort ?? ''}`
                  : 'your model and effort'}
              </Text>
            </Text>
            {live.map(a => (
              <Box flexDirection="column">
                <Text wrap="truncate-end">
                  <Text color={STATUS_COLOR[a.status] ?? 'subtle'}>● </Text>
                  <Text bold>{a.name ?? a.type}</Text>
                  <Text> {a.description}</Text>
                </Text>
                <Text dimColor wrap="truncate-end">
                  {'  '}
                  {spark(a.tokenSamples)} {shortModel(a.model)}
                  {r[a.id] ? ` · ${r[a.id]?.effort}` : a.effort ? ` · ${a.effort}` : ''} · {kTok(a.tokenCount)} tok ·{' '}
                  {money(a.cost?.usd)} · {ago(now - a.startTime)}
                </Text>
              </Box>
            ))}
            {recent.map(a => (
              <Text dimColor wrap="truncate-end">
                <Text color={STATUS_COLOR[a.status] ?? 'subtle'}>{STATUS_MARK[a.status] ?? '?'} </Text>
                {a.name ?? a.type} {a.description} · {money(a.cost?.usd)}
              </Text>
            ))}
          </Box>,
        )}

        {/* ---------------- progress */}
        {card(
          'PROGRESS',
          parts.length ? `${done}/${parts.length}` : '',
          parts.length === 0 ? (
            <Text dimColor>No parts yet. They appear when the work is split into tasks.</Text>
          ) : (
            <Box flexDirection="column">
              <Progress
                label="Project"
                value={done}
                max={parts.length}
                color="text"
                valueText={`${Math.round((done / parts.length) * 100)}%`}
              />
              {parts.map(p => (
                <Text wrap="truncate-end" dimColor={p.status === 'pending'}>
                  <Text color={p.status === 'completed' ? 'success' : p.status === 'in_progress' ? 'claude' : 'subtle'}>
                    {p.status === 'completed' ? '✓ ' : p.status === 'in_progress' ? '▶ ' : '○ '}
                  </Text>
                  <Text bold={p.status === 'in_progress'} strikethrough={p.status === 'completed'}>
                    {p.subject}
                  </Text>
                </Text>
              ))}
            </Box>
          ),
        )}

        {/* ---------------- router */}
        {card(
          'ROUTER',
          `${c.light + c.standard + c.heavy} routed`,
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="column">
              <Box flexDirection="row" gap={1}>
                {(['auto', 'full', 'off'] as const).map(choice => (
                  <Button
                    key={`mode-${choice}`}
                    variant={m === choice ? 'primary' : 'secondary'}
                    onPress={() => setMode($, choice)}
                  >
                    {choice}
                  </Button>
                ))}
              </Box>
              <Text dimColor wrap="wrap">{MODE_HELP[m]}</Text>
            </Box>

            {r.main && m !== 'off' ? (
              <Box flexDirection="column">
              <Text wrap="truncate-end">
                <Text dimColor>Now </Text>
                <Text bold color={TIER_COLOR[r.main.tier]}>
                  {r[ACTIVE] ? shortModel(r[ACTIVE]?.model) : shortModel(r.main.model)} ·{' '}
                  {EFFORT_LABEL[r.main.effort]}
                </Text>
                <Text dimColor> · {r.main.reason}</Text>
              </Text>
              {r[ACTIVE] && r[ACTIVE]?.model !== r.main.model ? (
                <Text dimColor wrap="wrap">Wanted {shortModel(r.main.model)}: {r[ACTIVE]?.reason}</Text>
              ) : null}
              </Box>
            ) : (
              <Text dimColor>{m === 'off' ? 'Using your own model and effort.' : 'Waiting for your next message.'}</Text>
            )}

            {(() => {
              const total = c.light + c.standard + c.heavy
              if (total === 0) return <Text dimColor>No messages routed yet.</Text>
              const width = Math.max(10, (e.props?.bodyColumns ?? 36) - 6)
              const cells = (n: number) => Math.round((n / total) * width)
              const lw = cells(c.light)
              const hw = cells(c.heavy)
              const sw = Math.max(0, width - lw - hw)
              const pct = (n: number) => `${Math.round((n / total) * 100)}%`
              return (
                <Box flexDirection="column">
                  <Text>
                    <Text color={TIER_COLOR.light}>{'█'.repeat(lw)}</Text>
                    <Text color={TIER_COLOR.standard}>{'█'.repeat(sw)}</Text>
                    <Text color={TIER_COLOR.heavy}>{'█'.repeat(hw)}</Text>
                  </Text>
                  <Text>
                    <Text color={TIER_COLOR.light}>● </Text>
                    <Text dimColor>light {c.light} ({pct(c.light)})  </Text>
                    <Text color={TIER_COLOR.standard}>● </Text>
                    <Text dimColor>std {c.standard} ({pct(c.standard)})  </Text>
                    <Text color={TIER_COLOR.heavy}>● </Text>
                    <Text dimColor>heavy {c.heavy} ({pct(c.heavy)})</Text>
                  </Text>
                </Box>
              )
            })()}

            <Text dimColor>Tip: start a message with !fast, !std, !deep or !max</Text>
          </Box>,
        )}
      </Box>
    )
  })
}
