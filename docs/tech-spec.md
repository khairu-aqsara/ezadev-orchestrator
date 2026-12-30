# Tech spec

Electron, React, TypeScript, and the SQLite that is built into Electron's Node.

```
renderer (React) --IPC--> main process
                            Engine      starts agent runs from the state of the board
                            Board       tasks, status rules, documents
                            BoardServer MCP over HTTP on 127.0.0.1, one secret URL per agent run
                            LocalAgents one process per run, ACP over stdio
                            Terminals   one login shell per project, for the user only
                            Policy      allows, denies, or asks for each tool call
```

## Decisions
| Decision | Reason |
|---|---|
| ACP for all agents. Claude Code uses the adapter `@agentclientprotocol/claude-agent-acp` with the installed `claude`, and Codex uses `@agentclientprotocol/codex-acp` with the installed `codex` | One protocol for all. An override in `pnpm-workspace.yaml` leaves out the copy of Codex that its adapter brings, because it has 378 MB |
| Only a real MCP call changes the board | In tests, a model claimed a tool call that it never made |
| After a turn without a call, the app reminds the agent twice, then blocks the task | A silent agent must not look like a finished one |
| The app returns a rejected task to the assignee and the orchestrator is not woken | It saves one model run per rejection |
| The third rejection blocks the task and wakes the orchestrator | It stops endless loops |
| After the second rejection, the `stronger` agent of the role gets the task in a new session and keeps it (`escalated`, `reject` in `src/main/board.ts`, `assign` in `src/main/engine.ts`). A crash does not count. The backup handles that | A model does not know its own limits and reports success for wrong work, so only failed checks and rejections count. The old session holds the wrong idea. The stronger agent gets one try before the limit |
| `reject_task` needs a `cause`. An `unclear_task` blocks the task and wakes the orchestrator at once, and does not count as a rejection of the work (`returnUnclear`) | A stronger model would only guess better at a task with two meanings |
| The assignee resumes its session. A gate starts an empty one | The assignee keeps its context. The gate judges files, not memory |
| An agent is stuck after 10 minutes without an update, or after 30 minutes when a tool call runs (`src/main/watchdog.ts`). Waiting for the user and the sleep of the computer do not count | A build reports nothing until its end. A stuck agent keeps its files and its place |
| A failed run starts once more in the same session, with the error in the prompt. The second failure blocks the task. The orchestrator gets the same second try | Most crashes are temporary. The error tells the agent not to repeat a command that hangs |
| With a backup or several agents, the second try uses another agent, the backup first. The switch holds for one task and role, or for one conversation, until the user chooses another agent, a failure of the backup, or a restart of the app | A usage limit or a lost login fails again with the same agent. The backup keeps its session after a rejection. New tasks try the first agent again |
| A role can have several agents (`assign` in `src/main/engine.ts`). A task gets its agent when it starts: the agent with the fewest running tasks of the role, then the one unused for the longest time. A worker keeps its task after a rejection, and each review goes to whoever is free | Round robin alone gives a task to a busy agent while another is free. Equal agents still take turns, which spreads the usage |
| An agent that failed comes last for new tasks of all roles for 10 minutes, or until a run of it succeeds | It is free again at once, so it would take each new task and fail again |
| An agent with a backup or a second agent that ends three turns without a board call counts as failed | It could have answered with a text about its limit. No agent was seen at its limit, so this is a precaution |
| An approval does not count when files of the task changed during the review, by the gate, a command, or the user. The checks and all gates start again. The second time blocks the task | The approved files are not the ones that were handed over. A test command that always rewrites a file would loop. Other changed files are only noted in the thread |
| Undo compares the recorded content of each file before, between, and after the runs of the task, and refuses on any difference. It writes only to the working tree | Work of others in the same file would be lost. The index and the commits belong to the user |
| Snapshots skip files over 50 MB, so the app shows and undoes no changes in them (`MAX_FILE` in `src/main/changes.ts`) | A project with a log of 17 GB held up the first prompt for minutes, because git copied the whole file |
| Stop ends the wait for the first snapshot and for the start of the agent. An agent that ignores the cancel for 5 seconds is closed | The user must be able to step in at any moment |
| The chat shows commands that the orchestrator left running (`src/main/background.ts`). The end comes from the process id, or for Claude Code from the last line of its output file | The agents report only the start. The adapter of Claude Code reports both to a client that declares itself as JetBrains AIR, but then permission requests have no `kind`, and the policy needs it |
| When Claude Code or OpenCode goes on by itself after such a command, the app makes a run of it (`wake` in `src/main/engine.ts`). It ends with the cost report, or after 10 seconds of silence | Nobody sent a prompt, so no answer marks the end |
| An idle orchestrator stays open while a command runs. Closing an agent also ends the process groups that its children lead | The command would end with it. Command Code left its commands running |
| A member that ends its turn while its command runs gets no reminder. The app waits (`src/main/member-commands.ts`) until the agent goes on by itself, or tells it 14 seconds after the end. After 60 minutes it gets a reminder that names the command | The reminders would block the task while a build runs. A server never ends, so the wait has a limit |
| A member that runs `sleep` next to a background command counts as waiting | It does nothing else, and the board would show only the `sleep` |
| A task that the user stopped has a mark (`held`) and keeps its status. Its files stay reserved | Without the mark, the engine starts it again at once. Its files are half finished, so another task must not build on them |
| `instruct_member` stops the run and starts the next one in the same session with the instruction. Until then the board refuses calls of the interrupted member. A resumed member also gets the new comments | A member reads the board only when it wants to, so a comment did not reach one that worked. A late handover would hide the instruction |
| What agents are told is in `resources/instructions/*.md`. A file with the same name in `instructions/` of the data folder replaces it. The app uses the default when a placeholder, a part, or a needed call is missing. Tool descriptions and error replies stay in the code | The user can read and change them, and an update does not overwrite the changes. A description of a tool has to match its code |
| `create_tasks` and `update_task` compare each new criterion with the chat before the last message of the user, without punctuation and case | A rule in a text did not stop long lists that nobody asked for |
| Lessons: at most 15 lines of 300 characters, in the brief of each task | Every member pays for them in each task, and a wrong one misleads all |
| A new orchestrator session gets the paths of the `decisions.md` files of the other requests, newest first (`earlierDecisions` in `src/main/board.ts`). The other members do not get them | A new request could contradict an old decision without notice. Paths cost little, and the orchestrator puts what applies into the task |
| Tokens come from the answer to `session/prompt`. Shown as new tokens (total minus cache reads) | Command Code counts the cache inside the input, the others outside it. Failed runs report nothing. |
| The cost of a run is the reported session total minus the last total of that session (`session_costs`). An old session without a record starts to count at its next report | Measured: all three agents report the total of the session, and it goes on after a resume in a new process. It is an estimate at API prices |
| Plan limits come from `usage_update` of Claude Code, and the sidebar drops a number after its reset time | Only Claude Code reports them |
| The cost and usage page gets one row per run with usage (`usageRuns` in `src/main/db.ts`), and the window groups them (`src/renderer/src/usage.ts`). A run counts on the day it started. The runs of the orchestrator are a row of their own among the tasks. The provider is the one that serves the model: the prefix that OpenCode reports, Anthropic for Claude Code, else the agent | The rows are few, and one list gives every group and period. Without the row of the orchestrator, the tasks would not add up to the total |
| A delete first copies the cost and tokens of its runs to `deleted_usage` (`keepUsage` in `src/main/db.ts`), with the name of the project but without the titles of the conversation and its tasks. The copies have negative ids | The total of a past month must not change. SQLite gives the id of a deleted row to a new one, so an old cost could show under a new conversation |
| Tasks that depend on a task start when it reaches `signoff`, and it no longer holds its files | One absent user would stop the whole team. The price: a late rejection can touch work that later tasks used, as with `sendBack` before |
| An objection of the user goes to the orchestrator as a message of the user, and the task stays in `signoff` until `reopen_task` (`object` in `src/main/board.ts`). Such a rejection counts toward the limit, and one with `sendBack` does not | The orchestrator answers also during a pause, and the user gets a notice. A confirmed fault is a fault of the work, a direct rejection can be a new wish |
| Each task declares its files. Tasks of a project run together only when those do not overlap. A task without files runs alone | All members share one working tree |
| An edit outside the declared files reserves the file, or is refused when another task has it. The refused task waits, then resumes | The plan can be wrong about files |
| A gate can postpone its check until no other task runs (`retry_alone`) | Unfinished work of another task can break a build or a test |
| The app runs the check commands of the project after `submit_work` (`src/main/checks.ts`). A failure counts as a rejection. The orchestrator can switch the checks off for a task (`run_checks`) | A measured result costs no model run, and a gate does not have to trust the handover. Some tasks leave the project broken until a later task |
| The orchestrator sets the checks once (`set_checks`). After that only the user changes them, and a list that the user emptied stays empty | The user does not have to configure a project, and keeps the last word |
| One check run at a time in a project. Checks that fail while another task runs start again at once, and after a second failure when no other task runs | Measured: `php artisan test` failed 3 times next to another run of the same tests and passed alone. Each wait for a quiet project stopped the team for about 7 minutes |
| No checks for a task whose recorded changes are all Markdown files in `docs/` | They cannot break the build. Markdown in other folders can be content that a test reads |
| The terminal is `node-pty` in the main process and `ghostty-web` in the window (`src/main/terminals.ts`, `src/renderer/src/Terminal.tsx`). The shell goes on when the window does not show it, and the window gets the last output back | A command must not stop because the user opens another conversation. The full library of Ghostty has no stable interface for other apps |
| `ghostty-web` is fixed to the pre-release `0.4.0-next.42.gd38d376` | Version 0.4.0 sends no mouse events to programs and cuts lines off at the right edge |
| On Windows, `taskkill` ends an agent or a check with all that it started (`src/main/processes.ts`). A `.cmd` file starts in a shell, checks run in `cmd.exe`, and the terminal is PowerShell. A process whose parent already ended keeps running | Windows has no process groups that a signal reaches, and Node.js starts a `.cmd` file only in a shell |
| On Windows and Linux, the window has the normal title bar and menu bar, an opaque sidebar, and no Window menu (`src/main/index.ts`, `html:not(.mac)` in `styles.css`) | The hidden title bar and the see-through sidebar are macOS features. The Window menu closes the app with Ctrl+W, which deletes a word in a terminal |
| Fonts come from AppKit on macOS and from PowerShell on Windows, which measures two letters to find a fixed width (`src/main/fonts.ts`) | Windows does not tell which fonts have a fixed width |
| Project paths of edits and tasks always have a `/`, also on Windows | Git and the agents write them so, and a `\` would hide that two tasks share a file |
| `postinstall` makes `spawn-helper` of `node-pty` executable | The package has it without that permission, and then no shell starts |
| A commit message comes from an empty session of the orchestrator's agent, outside the project and without tools (`ask` in `src/main/agents.ts`). Claude Code and OpenCode get no tools, and the app refuses each question of the others. The run counts as one of the orchestrator | The diff is all it needs. The chat session would remember each diff, and could be busy |
| The diff for the message comes from a temporary git index (`commitPreview` in `src/main/changes.ts`) | It must hold new files too, and the index belongs to the user |
| A push goes to the branch of the same name, without force (`push` in `src/main/changes.ts`). The commits to push are those that no branch of the remote has | A plain `git push` follows the settings of the user, which can send a new branch to `main`. A new branch has no remote branch to count from |
| The window reads the git state every 5 seconds, and when the terminal goes quiet | Agents, the terminal, and other apps all change it |
| Endless animations move only `transform` | Measured with 4 texts and 5 rings: an animated gradient made the window paint each frame, and a mask over a turning part cost 23% GPU |
| The live view compares each snapshot with the one before and turns the difference into moves (`src/renderer/src/story.ts`). Moves of one task play in order, and moves of different tasks play together. While the window is hidden, and when it is far behind, it goes to the present state | The board stays the only source of the state. The engine needs no code for the animation |
| The dots and tasks of the live view move with keyframes of `transform`, calculated from the wires | Measured with three members at work, in turns with the board: about 3 points more GPU use |
| With CodeGraph on, a hook (Claude Code) or a plugin (OpenCode, `resources/opencode-plugin`, for OpenCode 2) asks the app before each tool call, and the app refuses a code search until the agent used CodeGraph (`src/main/guard.ts`). The board refuses `create_tasks`, a handover, and a review without it | In 640 tool calls no agent used CodeGraph because of CLAUDE.md alone. Command Code reads hooks only from its settings files, so there only the board can refuse. The same holds for Codex, for which the app sets no hook |
| RTK rewrites commands through its own Claude hook, or through the plugin for OpenCode. Command Code and Codex get an instruction | The app does not change the settings files of an agent |
| `get_changes` gives an agent the recorded diff of a task | The file list in a handover is only a claim |
| A snapshot before and after each run, as git trees in a store of the app (`src/main/changes.ts`) | The project can hold older edits and several tasks run at once, so `git diff` cannot tell who changed what |
| Role text is appended to the prompt of Claude Code and Codex. Other agents get it in the first message | The default system prompt stays in force |
| PNG, JPEG, GIF, and WebP images go to the agent inside the message, other files as links, and every attachment also as a path in the text | Command Code ignores a PDF inside the message. OpenCode guessed the content when it only had the path. Members get the path in a task |
| An agent gets the path of the user's own file, not a copy. The app copies only a file without a lasting place, such as a pasted screenshot, and keeps a smaller JPEG of a large image for the model | The user chose this. The agent sees the current file, and cannot read it after the user moves it |
| A click on an image enlarges it in the app, and a click on a PDF opens it. Any other file is shown in Finder | macOS runs a script that it opens |
| An image that an agent reads is shown under the step of a member, and in the chat for the orchestrator. The rule for paths and copies is the one of attachments | Claude Code and OpenCode send the image, Command Code sends only its path, and a browser tool has no path |
| A resumed session gets its model set again, also for the default | All three agents keep the last model of a session |
| Claude and Command Code run in mode `default`. OpenCode gets `ask` for edits and commands | A profile in mode `auto` pushed to a remote without a question |
| Codex runs in its mode `external-sandbox`, and does not start without it | Measured with Codex 0.180: only this mode asks before each command and edit. In `workspace-write` it edited the project and ran `git push` with no question, which passes the file reservations and the gates. The mode is meant for a program that has a sandbox of its own. This app has none, so Codex is as free here as the other agents |
| `src/main/codex.ts` rewrites the tool calls of Codex before the rules see them | Codex wraps commands in `/bin/zsh -lc '...'`, asks about an MCP tool without its name, and calls a delete an edit |
| After a refusal, the app tells Codex to go on without that action (`refused` in `messages.md`), up to 10 times in a turn | Codex ends its turn when a command or an edit is refused. The orchestrator would stop without a word |
| Subagents of Codex are off (`agents.enabled` in `CODEX_CONFIG`) | The team does that work, as for the other agents |

## Status rules
```
todo -> in_progress -> in_review -> signoff -> done (only the user)
            ^              | reject     | user rejects
            +-- rejected <-+------------+     third rejection of a gate -> blocked
in_review starts with the project checks. Without gates, passed checks lead to signoff.
in_progress or in_review -> needs_discussion -> back to the member who asked
```

## Permissions
`src/main/policy.ts` decides. Workers edit inside the project. Gates edit nothing. The orchestrator edits Markdown in the project and in the notes folder that the user can choose in the settings (`notesFolder`). Commands that publish or destroy ask the user. This is a text match on the command and not a sandbox: a script that an agent writes can pass it, and a gate can still change files through the shell. The check commands run without a question. `set_checks` refuses the commands that would ask the user. File reservations have the same limit: they cover the edit tools, not shell commands.

"Always allow" saves a rule in the project (`projects.allowed`), and the settings page of the project lists the rules. A rule covers the exact text of a command, one MCP tool, or edits in one folder outside the project. It answers only a call that would ask, so a gate still edits nothing. The app does not see the folder in which a command runs, so a rule for a command with a relative path covers it in any folder. Deletes, moves, and folders that hold the project or the home folder can be allowed only once. The agent always gets the answer "allow once", so it keeps no rules of its own. OpenCode allows MCP tools by default, and its own question does not name the tool. So the plugin in `resources/opencode-plugin` sends each MCP call to the app, which answers it like any other permission request. This also covers tools that the user's OpenCode settings allow. Tools that those settings deny stay denied. The app refuses to start OpenCode when the plugin did not load.

## Data
`~/Library/Application Support/Ezadev Orchestrator/orchestrator.db`. Copies of chat attachments are in `attachments/<conversation>/` next to it, and are removed with the conversation. Snapshots are in `snapshots/`. They hold copies of project files that `.gitignore` does not exclude. For a git project they read existing objects from the user's repository, so an aggressive `git gc` there can remove the base of an old diff. PRD, tech spec, and decisions of a request go to `docs/orchestrator/<date>-<id>-<title>/` in the user's project.
