# Changelog

The features of Ezadev Orchestrator, newest first. The app has no numbered releases yet, so the entries are grouped by date.

## 2026-12-30

### Added
- **Generate a commit message:** in the Changes panel, **Generate message** lets the agent of the orchestrator write the message from the files you checked. You can edit it before you commit. This uses tokens, and the cost page counts them.
- **Push:** commit and push in one step from the Changes panel, or push commits that the remote does not have yet. The app pushes only when you click, and never by force.
- **Branches:** click the branch below the message field to create a branch or switch to another one on your computer. Your uncommitted changes stay in your files, and git refuses a switch that would overwrite them. You cannot switch while agents work in the project. The button that opens git and the terminal is now in this menu.
- **Codex:** choose OpenAI's Codex as the agent of any role, with its models and efforts. The app asks you before risky commands, as with the other agents. It was tested with the real Codex but not yet with a real OpenAI account, and it shows tokens but no cost.

### Changed
- **Commit in the Changes panel:** the planning notes of a request start without a check mark, and the commit button shows only when a file is checked. Check the notes if you want them in git.

## 2026-12-29

### Added
- **Object to a change:** while a task waits for your sign-off, select lines in its changes and write a comment. The orchestrator checks your objection. It rejects the task when you are right, and tells you why in the chat when you are not.
- **First support for Windows:** the app can be installed there. It finds, starts, and stops agents, runs project checks, opens a terminal, and accepts attached files. It also asks before risky PowerShell and command prompt commands. The window has the normal title bar and menu of Windows, the shortcuts use Ctrl, and the settings list the installed fonts and show the Windows commands to install the tools. Nobody has tried it on a real Windows computer yet, and the README lists what is still missing.

## 2026-12-28

### Added
- **Cost and usage page:** see what all projects cost by week, month, year, or all time, split by project, provider and model, task, and team member. It also shows the tokens of each agent, and opens from the cost box in the sidebar. The cost stays when you delete a conversation or project.
- **Stronger agents:** each role that does work can have a stronger agent. It takes over a task after the second rejection or failed check.
- **Cause of a rejection:** a reviewer or tester says whether the work is wrong or the task is unclear. An unclear task goes to the orchestrator, who corrects it.
- **Earlier decisions:** the orchestrator knows the decisions of earlier requests in the project, and asks you when a new request contradicts one.
- **Website:** [orchestrator.ezadev.com](https://orchestrator.ezadev.com) shows what the app does, with a toy team you can try.

### Changed
- GitHub runs only the tests on each push and pull request, without the type check and the build. They run on Linux.

## 2026-12-24

### Added
- **Live view:** switch the board to a moving map of the team.
- **Always allow:** allow a command, an MCP tool, or edits in a folder for good in one project.
- **Project settings:** each project has a page with its checks, lessons, and permission rules.
- **Any file type in the chat:** attach files up to 20 MB, also with drag and drop.
- **Images:** see the images that an agent reads, and click one to enlarge it.
- **Theme:** choose light, dark, or the theme of the system.
- **Notes folder:** choose a folder of notes where the orchestrator can write.
- A README, a demo, the MIT license, and a test run on GitHub.

### Changed
- You can drag the edge of the left sidebar to change its width.
- Projects in the sidebar are collapsed when the app starts.
- OpenCode asks before it uses an MCP tool.

## 2026-12-23

### Added
- **Project checks:** the app runs the check commands of your project after each handover. A failure goes back to the member.
- **Sign-off:** only you can move a task to Done.
- **Backup agents:** another agent takes over when one fails.
- **Several agents for one role:** they share the tasks of the role.
- **Undo:** put the files of a task back as they were.
- **Lessons:** each project keeps a short list of facts that every member reads.
- **Cost and tokens:** see them for each request, and for today and the last 7 days in the sidebar, next to your plan limits.
- **CodeGraph and RTK:** two optional tools that save tokens.
- **Git and terminal sidebar:** see the git state of the project next to a terminal.
- **Background commands:** see what agents run in the background, and stop the commands of the orchestrator.
- **Control over tasks:** stop one task and resume it later. The orchestrator can interrupt, change, or cancel a started task.
- **Your own instructions:** replace the Markdown files that tell the agents how to work.
- **Acceptance criteria:** the orchestrator agrees on them with you before the work starts.

### Changed
- The app stops an agent that is stuck, and tries a failed run once more.
- The board shows the agent and the real model of each run.
- The board stays hidden until a request has tasks.

### Fixed
- Stop works at every step, also while the app prepares a run.
- Snapshots skip files over 50 MB, because a very large log file blocked the start of a run.

## 2026-12-22

### Added
- **First version:** a chat with the orchestrator, a board, tasks that run at the same time, and settings for the team. It works with Claude Code, OpenCode, and Command Code.
- **Changes:** see what each run changed, send files back with a comment, and commit the files you choose.
- **Notifications:** know when an agent needs you or the work is finished.
- **Attachments and model choice:** add images and PDFs to a message, and choose the agent and model for one conversation.
- `pnpm app:install` builds the app and puts it in Applications.
