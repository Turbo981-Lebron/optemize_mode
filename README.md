# Mission Control

A Claude Code mod with a live pane beside the chat and an automatic model/effort router.

Pane (`/mc`):
- USAGE: cost so far, context window fill, rate-limit windows, subagent tokens, prompt cache state.
- THREADS: the main thread plus every subagent/background agent with status, model, effort, tokens, cost and run time.
- PROGRESS: overall bar plus each part of the project, from the task list (TaskCreate/TaskUpdate) or TodoWrite.
- ROUTER: mode, how many requests went to each tier, and the last decisions with reasons.

Router (`/route auto | full | off | status`):
- light → haiku / low, standard → sonnet / medium, heavy → opus / high.
- auto (default): model + effort per message. Steps up to a stronger model anytime; steps down to a cheaper one only at the start of a chat or once the prompt cache has expired.
- full: switches model on every message, even mid-chat (can cost more on long chats).
- Force a tier by starting a prompt with `!fast`, `!std`, `!deep` or `!max`.
- "continue" / "yes" / "go on" keep the previous route.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install mission-control --marketplace Turbo981-Lebron/optemize_mode
```

Answer `y` to add the marketplace, then pick the user scope. From a shell:

```bash
claude plugin install mission-control --marketplace Turbo981-Lebron/optemize_mode
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `Turbo981-Lebron/optemize_mode`, then Add plugin.

This repository is public: anyone can install the mod with the lines above.
