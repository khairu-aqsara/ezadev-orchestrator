# Ezadev Orchestrator

[![Tests](https://github.com/khairu-aqsara/ezadev-orchestrator/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/khairu-aqsara/ezadev-orchestrator/actions/workflows/ci.yml)

A desktop app that runs the coding agents you already have as one software team. You talk to one orchestrator. It plans the work, gives each task to the right agent, and brings the result back for your sign-off.

**Website:** [orchestrator.ezadev.com](https://orchestrator.ezadev.com), with a toy team you can give a task.

![Live view: an analyst, an architect, a database engineer, and an implementor work at the same time, while a reviewer and a tester check finished tasks](docs/demo.gif)

*The live view, recorded with example tasks. Up to five tasks run at the same time here, and each member can use a different agent.*

## Why I am building this

- **Paid platforms offer too much.** I am tired of paying for platforms full of features when developers use only a small part of them.
- **I already pay for AI.** This app uses the AI subscriptions I have, so the orchestrator costs me nothing extra.
- **Different work needs different agents.** I want many AI agents, each with its own purpose: one plans, one builds, another reviews, another tests.
- **Software needs a real process.** The team follows the software development life cycle (SDLC): requirements, design, implementation, review, testing, and sign-off.

## Bring your own agents

**The app does not install any AI agent or tool, and it does not sell you one.** It looks for the agents that are already on your computer and uses them as they are: your sign-in, your models, your `CLAUDE.md` or `AGENTS.md`, and your MCP servers. It works with Claude Code, OpenCode, Command Code, and Codex. One of them is enough, and you can mix them all.

The same goes for the optional tools below. If one is missing, the app shows you the command to install it, and running it is up to you.

## How it works

1. **You describe what you want.** The orchestrator asks about what is unclear and shows you the acceptance criteria.
2. **It writes the plan.** You get a PRD, a tech spec, and tasks on a board. Work starts when you approve.
3. **The team works.** Tasks that change different files run at the same time, up to the limit you set (1 to 6).
4. **Each task is checked.** The app runs your project's own checks, such as a type check and the tests. Then the reviewer and the tester judge the task. Wrong work goes back with the reasons, and an unclear task goes to the orchestrator, who corrects it.
5. **You sign off.** Only you can move a task to Done. The app can commit the files you choose, and it pushes only when you click the button for it.

The team has an orchestrator, analyst, architect, database engineer, implementor, reviewer, and tester. You choose the agent, model, and effort for each one.

## Features

- **Board and live view:** follow each task as cards on a board, or as a moving map of the team.
- **Backup agents:** another agent takes over when one fails, for example at its usage limit.
- **Stronger agents:** choose a better model for a role, and it takes over a task after the second rejection or failed check.
- **Earlier decisions:** the orchestrator knows what you decided in earlier requests of the project, and asks you when a new one contradicts it.
- **Permissions:** deny a request, allow it once, or always allow it in that project.
- **Changes:** see what each task changed, send files back with a comment, or undo a task. Before you sign off, you can also select lines and let the orchestrator check your objection.
- **Commit and push:** let an agent write the commit message from the files you choose, then commit and push. Click the branch below the message field to start a new one or switch to another.
- **Project settings:** each project has its own checks, lessons for the team, and permission rules.
- **Usage:** see the tokens and estimated cost of each request. The cost is calculated at API prices, so it is not what your subscription charges.
- **Cost and usage page:** see what all projects cost by week, month, year, or all time, split by project, provider and model, task, and team member.
- **Git and terminal:** see the branch, uncommitted files, and latest commits next to a terminal in the project folder.
- **Your own instructions:** the app's instructions for the agents are in Markdown files that you can replace.

### Works with the tools I use

All three are optional and off until you set them up.

- **[CodeGraph](https://github.com/colbymchenry/codegraph):** an index of your code. When it is on, agents must look there before they search or open files, so they spend fewer tokens wandering around. The orchestrator asks you before it indexes a project.
- **[RTK](https://github.com/rtk-ai/rtk):** shortens the output of shell commands before the agent reads it, which saves tokens. Command Code and Codex get it as an instruction only.
- **LLM wiki:** a folder of Markdown notes that your agents read and write, so they remember what happened last week. Describe your wiki or journal in your own `CLAUDE.md` or `AGENTS.md`, then choose its folder in **Settings → Tasks → Notes folder**. The orchestrator can then write there for the whole team.

## What you will not find here

- **Git worktrees.** I don't love them. They use more tokens and eat my storage, and my disk is already on a strict diet of `node_modules`. Here the whole team shares one folder, and tasks that need the same file take turns. Like a shared kitchen, but with someone who checks who is using the stove.
- **A sandbox.** I work on my own things, on my own Mac, so the only person I need protection from is me, and no sandbox is that good. If your project is not your own, or you do not trust the code in it, read [Safety and privacy](#safety-and-privacy) first.

## Install

There is no download yet, so you build the app from the source. You need:

- macOS, Linux, or Windows. I have only tested it on a Mac with Apple silicon, so read [Linux and Windows](#linux-and-windows) first if you use one of those.
- [Node.js](https://nodejs.org) 22.13 or later, and [pnpm](https://pnpm.io). I use Node.js 22.23 and pnpm 12.29.
- At least one of these agents, installed and signed in:

| Agent | Command the app looks for |
|---|---|
| [Claude Code](https://code.claude.com/docs) | `claude` |
| [OpenCode](https://opencode.ai) 2 | `opencode` |
| [Command Code](https://commandcode.ai) | `commandcode` |
| [Codex](https://github.com/openai/codex) 0.166 or later | `codex` |

On macOS, run this in the folder of the repository:

```bash
pnpm install
pnpm app:install   # tests and builds the app, then puts it in /Applications
```

To update, get the latest source and run both commands again.

Claude Code and Codex need `node` in the PATH of your login shell.

Codex support is new. I tested it with the real Codex 0.180 and a scripted model, and not yet with a real OpenAI account. Codex reports no cost, so the app shows only its tokens.

### Linux and Windows

This is an Electron app, so it is not meant to be only for macOS, and anyone can build it for their own system:

```bash
pnpm build
pnpm exec electron-builder --linux dir   # or: --win dir
```

I use a Mac, so that is the only place where I have tested it. Both builds finish, but nobody has run them yet, and some parts still expect macOS:

- **Linux:** the terminal library (`node-pty`) has no ready-made Linux version, and this repository switches off compiling it. Set `node-pty: true` in `pnpm-workspace.yaml` before `pnpm install`. The font list in the settings stays empty.
- **Windows:** the code finds, starts, and stops agents, runs the project checks in the Windows command prompt, and opens PowerShell as the terminal. The tests of these parts pass on Windows on GitHub, but nobody has used the app itself there. A server that a check leaves behind keeps running. After you install an agent or a tool, restart the app so that it finds it.
- **WSL:** not tested.

If you get it running on your system, a pull request is very welcome.

## First steps

1. Open **Team** at the bottom of the sidebar and choose an agent for each role.
2. Add your project folder with the button next to **Projects**.
3. Start a conversation and describe what you want.
4. Answer the questions, then choose **Approve and start**.
5. Review the finished tasks and drag them to **Done**, or to **Rejected** with a reason.

## Safety and privacy

- **The permission rules are not a sandbox.** Agents work in your real project folder. The app asks before commands that it recognizes as risky, such as `git push` or `rm -rf`, but a script that an agent writes can get past this. Use version control.
- **The app has no account or server of its own.** Your agents still send prompts and code to their AI providers, as they do in the terminal.
- **Your data stays on your computer,** in `~/Library/Application Support/Ezadev Orchestrator` on macOS, `~/.config/Ezadev Orchestrator` on Linux, and `%APPDATA%\Ezadev Orchestrator` on Windows. This includes snapshots with copies of project files, which the app uses to show and undo changes. The PRD and tech spec go to `docs/orchestrator/` in your project.

## Development

```bash
pnpm dev         # run the app in development
pnpm test        # all tests, with a scripted agent instead of real ones
pnpm typecheck
pnpm dist        # build the app into dist/ without installing it
pnpm smoke <empty folder> [claude|opencode|cmd|codex]   # real agents, sends one short prompt each
```

Set `EZADEV_DATA_DIR` to run with a separate database.

The website is in `site/`, as plain files without a build step. The owner publishes it with `pnpm dlx wrangler deploy` in that folder.

GitHub runs only `pnpm test`, on Linux and Windows, on each push to `main` and each pull request, so run `pnpm typecheck` and `pnpm build` yourself before you open one.

The app uses Electron, React, TypeScript, and SQLite, and talks to the agents over the [Agent Client Protocol](https://agentclientprotocol.com). [docs/prd.md](docs/prd.md) lists what the app does, and [docs/tech-spec.md](docs/tech-spec.md) explains how it works and why. [CHANGELOG.md](CHANGELOG.md) lists what is new.

## License

Free and open source under the [MIT License](LICENSE).
