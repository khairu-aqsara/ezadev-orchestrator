# Tech spec

Electron, React, TypeScript, and the SQLite that is built into Electron's Node.

```
renderer (React) --IPC--> main process
                            Engine      starts agent runs from the state of the board
                            Board       tasks, status rules, documents
                            BoardServer MCP over HTTP on 127.0.0.1, one secret URL per agent run
                            LocalAgents one process per run, ACP over stdio
                            Policy      allows, denies, or asks for each tool call
```

## Decisions
| Decision | Reason |
|---|---|
| ACP for all agents. Claude Code uses the adapter `@agentclientprotocol/claude-agent-acp` with the installed `claude` | One protocol for all |
| Only a real MCP call changes the board | In tests, a model claimed a tool call that it never made |
| After a turn without a call, the app reminds the agent twice, then blocks the task | A silent agent must not look like a finished one |
| The app returns a rejected task to the assignee and the orchestrator is not woken | It saves one model run per rejection |
| The third rejection blocks the task and wakes the orchestrator | It stops endless loops |
| The assignee resumes its session. A gate starts an empty one | The assignee keeps its context. The gate judges files, not memory |
| An agent is stuck after 10 minutes without an update, or after 30 minutes when a tool call runs (`src/main/watchdog.ts`). Waiting for the user and the sleep of the computer do not count | A build reports nothing until its end. A stuck agent keeps its files and its place |
| A failed run starts once more in the same session, with the error in the prompt. The second failure blocks the task. The orchestrator gets the same second try | Most crashes are temporary. The error tells the agent not to repeat a command that hangs |
| Each task declares its files. Tasks of a project run together only when those do not overlap. A task without files runs alone | All members share one working tree |
| An edit outside the declared files reserves the file, or is refused when another task has it. The refused task waits, then resumes | The plan can be wrong about files |
| A gate can postpone its check until no other task runs (`retry_alone`) | Unfinished work of another task can break a build or a test |
| The app runs the check commands of the project after `submit_work` (`src/main/checks.ts`). A failure counts as a rejection. The orchestrator can switch the checks off for a task (`run_checks`) | A measured result costs no model run, and a gate does not have to trust the handover. Some tasks leave the project broken until a later task |
| The orchestrator sets the checks once (`set_checks`). After that only the user changes them, and a list that the user emptied stays empty | The user does not have to configure a project, and keeps the last word |
| Checks that fail while another task runs start again when no other task runs | Unfinished work of the other task can be the cause |
| With CodeGraph on, a hook (Claude Code) or a plugin (OpenCode, `resources/opencode-plugin`, for OpenCode 2) asks the app before each tool call, and the app refuses a code search until the agent used CodeGraph (`src/main/guard.ts`). The board refuses `create_tasks`, a handover, and a review without it | In 640 tool calls no agent used CodeGraph because of CLAUDE.md alone. Command Code reads hooks only from its settings files, so there only the board can refuse |
| RTK rewrites commands through its own Claude hook, or through the plugin for OpenCode. Command Code gets an instruction | The app does not change the settings files of an agent |
| `get_changes` gives an agent the recorded diff of a task | The file list in a handover is only a claim |
| A snapshot before and after each run, as git trees in a store of the app (`src/main/changes.ts`) | The project can hold older edits and several tasks run at once, so `git diff` cannot tell who changed what |
| Role text is appended to Claude's prompt. Other agents get it in the first message | The default system prompt stays in force |
| Images go to the agent inside the message, PDFs as links, and every attachment also as a path in the text | Command Code ignores a PDF inside the message. OpenCode guessed the content when it only had the path. Members get the path in a task |
| A resumed session gets its model set again, also for the default | All three agents keep the last model of a session |
| Claude and Command Code run in mode `default`. OpenCode gets `ask` for edits and commands | A profile in mode `auto` pushed to a remote without a question |

## Status rules
```
todo -> in_progress -> in_review -> done
            ^              | reject
            +-- rejected <-+     third rejection -> blocked
in_review starts with the project checks. Without gates, passed checks lead to done.
in_progress or in_review -> needs_discussion -> back to the member who asked
```

## Permissions
`src/main/policy.ts` decides. Workers edit inside the project. Gates edit nothing. The orchestrator edits Markdown in the project and in the journal vault. Commands that publish or destroy ask the user. This is a text match on the command and not a sandbox: a script that an agent writes can pass it, and a gate can still change files through the shell. The check commands run without a question. `set_checks` refuses the commands that would ask the user. File reservations have the same limit: they cover the edit tools, not shell commands.

## Data
`~/Library/Application Support/Ezadev Orchestrator/orchestrator.db`. Chat attachments are in `attachments/<conversation>/` next to it, and are removed with the conversation. Snapshots are in `snapshots/`. They hold copies of project files that `.gitignore` does not exclude. For a git project they read existing objects from the user's repository, so an aggressive `git gc` there can remove the base of an old diff. PRD, tech spec, and decisions of a request go to `docs/orchestrator/<date>-<id>-<title>/` in the user's project.
