# Ezadev Orchestrator

A macOS app that runs the coding agents you already have as one software team. You talk to one orchestrator. It plans the work, gives each task to the right agent, and brings the result back for your sign-off.

![Live view: an analyst, an architect, a database engineer, and an implementor work at the same time, while a reviewer and a tester check finished tasks](docs/demo.gif)

*The live view, recorded with example tasks. Up to five tasks run at the same time here, and each member can use a different agent.*

## Why I am building this

- **Paid platforms offer too much.** I am tired of paying for platforms full of features when developers use only a small part of them.
- **I already pay for AI.** This app uses the AI subscriptions I have, so the orchestrator costs me nothing extra.
- **Different work needs different agents.** I want many AI agents, each with its own purpose: one plans, one builds, another reviews, another tests.
- **Software needs a real process.** The team follows the software development life cycle (SDLC): requirements, design, implementation, review, testing, and sign-off.

## How it works

1. **You describe what you want.** The orchestrator asks about what is unclear and shows you the acceptance criteria.
2. **It writes the plan.** You get a PRD, a tech spec, and tasks on a board. Work starts when you approve.
3. **The team works.** Tasks that change different files run at the same time, up to the limit you set (1 to 6).
4. **Each task is checked.** The app runs your project's own checks, such as a type check and the tests. Then the reviewer and the tester judge the task. A rejected task goes back with the reasons.
5. **You sign off.** Only you can move a task to Done. The app can commit the files you choose, and it never pushes.

The team has an orchestrator, analyst, architect, database engineer, implementor, reviewer, and tester. You choose the agent, model, and effort for each one.

## Features

- **Board and live view:** follow each task as cards on a board, or as a moving map of the team.
- **Backup agents:** another agent takes over when one fails, for example at its usage limit.
- **Permissions:** deny a request, allow it once, or always allow it in that project.
- **Changes:** see what each task changed, send files back with a comment, or undo a task.
- **Project settings:** each project has its own checks, lessons for the team, and permission rules.
- **Usage:** see the tokens and estimated cost of each request. The cost is calculated at API prices, so it is not what your subscription charges.
- **Git and terminal:** see the branch, uncommitted files, and latest commits next to a terminal in the project folder.
- **Your own instructions:** everything the agents are told is in Markdown files that you can replace.

## Install

There is no download yet, so you build the app from the source. You need:

- macOS. I build and use it on Apple silicon and have not tested it on Intel.
- [Node.js](https://nodejs.org) 22.13 or later, and [pnpm](https://pnpm.io). I use Node.js 22.23 and pnpm 12.29.
- At least one of these agents, installed and signed in:

| Agent | Command the app looks for |
|---|---|
| [Claude Code](https://code.claude.com/docs) | `claude` |
| [OpenCode](https://opencode.ai) 2 | `opencode` |
| [Command Code](https://commandcode.ai) | `commandcode` |

In the folder of this repository, run:

```bash
pnpm install
pnpm app:install   # tests and builds the app, then puts it in /Applications
```

To update, get the latest source and run both commands again.

Claude Code needs `node` in the PATH of your login shell.

## First steps

1. Open **Team** at the bottom of the sidebar and choose an agent for each role.
2. Add your project folder with the button next to **Projects**.
3. Start a conversation and describe what you want.
4. Answer the questions, then choose **Approve and start**.
5. Review the finished tasks and drag them to **Done**, or to **Rejected** with a reason.

## Safety and privacy

- **The permission rules are not a sandbox.** Agents work in your real project folder. The app asks before commands that it recognizes as risky, such as `git push` or `rm -rf`, but a script that an agent writes can get past this. Use version control.
- **The app has no account or server of its own.** Your agents still send prompts and code to their AI providers, as they do in the terminal.
- **Your data stays in** `~/Library/Application Support/Ezadev Orchestrator`. This includes snapshots with copies of project files, which the app uses to show and undo changes. The PRD and tech spec go to `docs/orchestrator/` in your project.

## Development

```bash
pnpm dev         # run the app in development
pnpm test        # board, engine, and permission rules, with a scripted agent
pnpm typecheck
pnpm dist        # build the app into dist/ without installing it
pnpm smoke <empty folder> [claude|opencode|cmd]   # real agents, sends one short prompt each
```

Set `EZADEV_DATA_DIR` to run with a separate database.

The app uses Electron, React, TypeScript, and SQLite, and talks to the agents over the [Agent Client Protocol](https://agentclientprotocol.com). [docs/prd.md](docs/prd.md) lists what the app does, and [docs/tech-spec.md](docs/tech-spec.md) explains how it works and why.

## License

Free and open source under the [MIT License](LICENSE).
