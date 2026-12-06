export type RouteTier = 'light' | 'standard' | 'heavy'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** One decision of the router: which model and effort a loop runs on, and why. */
export type Route = {
  tier: RouteTier
  model: string
  effort: Effort
  reason: string
}

/** One routed request, kept for the pane's log. */
export type RouteLog = { at: number; who: string; route: Route }

/** auto: effort per prompt on main, model + effort for subagents.
 *  full: also switches main's model (breaks the prompt cache on a change).
 *  off: no routing. */
export type RouterMode = 'auto' | 'full' | 'off'

export type TaskRow = {
  id: string
  subject: string
  status: 'pending' | 'in_progress' | 'completed'
}

declare module 'claude-code' {
  interface PluginState {
    'mission-control': {
      mode: Shaped<RouterMode>
      routes: Shaped<Record<string, Route>>
      log: Shaped<RouteLog[]>
      counts: Shaped<Record<RouteTier, number>>
      tasks: Shaped<TaskRow[]>
      todos: Shaped<TaskRow[]>
      tick: Shaped<number>
    }
  }
}
