# Mission Control

A Claude Code mod with a live pane beside the chat and an automatic model/effort router.

Pane (`/mc`):
- USAGE: cost so far, context window fill, rate-limit windows, subagent tokens, prompt cache state.
- THREADS: the main thread plus every subagent/background agent with status, model, effort, tokens, cost and run time.
- PROGRESS: overall bar plus each part of the project, from the task list (TaskCreate/TaskUpdate) or TodoWrite.
- ROUTER: mode, how many requests went to each tier, and the last decisions with reasons.

Router (`/route auto | full | off | status`):
- light → haiku / low, standard → sonnet / medium, heavy → opus / high.
- auto (default): sets effort per prompt on the main thread, and model + effort per subagent.
- full: also switches the main thread's model. A model change loses the prompt cache, so on long chats it can cost more.
- Force a tier by starting a prompt with `!fast`, `!std`, `!deep` or `!max`.
- "continue" / "yes" / "go on" keep the previous route.

## Install

At the prompt of a Claude Code terminal session (replace `YOUR-GITHUB-USERNAME`):

```
/plugin install mission-control --marketplace YOUR-GITHUB-USERNAME/claude-mods
```

Answer `y` to add the marketplace, then pick the user scope. From a shell:

```bash
claude plugin install mission-control --marketplace YOUR-GITHUB-USERNAME/claude-mods
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `YOUR-GITHUB-USERNAME/claude-mods`, then Add plugin.

This repository is private: installing needs a GitHub credential on the machine (an SSH key, or `gh auth login` then `gh auth setup-git`).
