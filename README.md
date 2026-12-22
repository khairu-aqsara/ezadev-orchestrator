# Ezadev Orchestrator

A desktop app that runs your installed coding agents as one software team. See [docs/prd.md](docs/prd.md) and [docs/tech-spec.md](docs/tech-spec.md).

```bash
pnpm install
pnpm dev         # development
pnpm test        # board, engine, and permission rules, with a scripted agent
pnpm typecheck
pnpm dist        # dist/mac-arm64/Ezadev Orchestrator.app
pnpm app:install # build, then install or update the copy in /Applications
pnpm smoke <empty folder> [claude|opencode|cmd]   # real agents, sends one short prompt each
```

Claude Code needs `node` in the PATH of your login shell. Set `EZADEV_DATA_DIR` to run with a separate database.
