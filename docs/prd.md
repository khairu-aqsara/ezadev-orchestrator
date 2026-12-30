# PRD: Ezadev Orchestrator

## Goal
One desktop app in which the user talks to a single orchestrator. The orchestrator plans software work in SDLC order and delegates it to a team of coding agents that are already installed on the computer.

## Requirements
1. The user chooses the agent, model, and effort for each role. Supported: Claude Code with all its profiles, OpenCode, Command Code, Codex.
2. The window has three sections: sidebar (menu, projects, conversations), orchestrator chat, and kanban board.
3. The orchestrator clarifies the request, writes a PRD and a tech spec, and creates the tasks. It first shows the acceptance criteria in the chat, and the app refuses criteria that the user has not answered to. A task has one to three, only about the request.
4. A gate (reviewer, tester) approves or rejects a task. A rejected task returns to its assignee with the reasons.
5. Members can be different agents and still share context through the board.
6. The user follows each member live, sees which agent and model do each run, and cannot chat with members. Images that an agent reads are shown, and a click enlarges them.
7. Each agent keeps its own default system prompt and CLAUDE.md or AGENTS.md.
8. Tasks that change different files run at the same time. The user sets the highest number.
9. The user hides the sidebar or drags its edge to change its width, and sets the team, the theme (light, dark, or that of the system), the fonts, and the chat text size in a settings window. The window also shows the version, the author, and a short description of the app.
10. The user sees the changes of each task and of the request, sends files back with a comment, and commits chosen files. The app never pushes.
11. The app notifies the user when an agent needs permission, a plan is ready, a task is blocked, or the work is finished.
12. In the chat, the user attaches files of any type up to 20 MB, also with drag and drop, and chooses the agent, model, and effort of the orchestrator for one conversation.
13. Each project has check commands, such as a type check and the tests. The orchestrator sets them once when the project has none, and the user can change them. The app runs them after each handover, and a failure goes back to the member. A task that changed only Markdown files in `docs/` needs no checks. A gate sees the changes that the app recorded.
14. The app stops an agent that is stuck, and tries a failed run once more before it blocks the task.
15. CodeGraph and RTK are optional tools with a switch in the settings, which also shows whether they are installed. When CodeGraph is on, every agent must use it, and the orchestrator asks the user before it indexes a project. When RTK is on, shell commands run through it where the agent allows that.
16. Each role except the orchestrator can have several agents that share its tasks. Each role can also have a backup agent. It takes over when an agent fails, for example at its usage limit.
17. The user can undo a task. The app refuses when a file holds later work.
18. Each project has a short list of lessons that every member reads. The orchestrator adds to it, and the user can change it.
19. The user sees the tokens of each run, and the cost and tokens of the request by member and model. The sidebar shows the cost and tokens of today and of the last 7 days in all projects, and the plan limits that an agent reports.
20. The user sees each command that an agent runs in the background: in the chat for the orchestrator, and on the card and in the task for a member. The user can stop those of the orchestrator. A member can end its turn and wait for its command. The board then shows that it waits, and it goes on when the command ends.
21. An approval does not count when the files of the task change during the review.
22. A task that passed its gates waits for the sign-off of the user. The user drags it to Done, or to Rejected with a reason, and then it goes back to the assignee. No agent can sign off. The user can also select lines of the changes and object to them. The orchestrator checks the objection, and rejects the task or explains in the chat why it does not.
23. The activity of a task reads from top to bottom. The latest response is at the end, and a line with the time separates the responses.
24. A right sidebar shows the git state of the project (branch, distance to the remote branch, uncommitted files, latest commits) and a terminal in the project folder. The user collapses each part or hides the sidebar. The message field shows the branch.
25. The user stops one task while the others go on, and resumes it later. It keeps its files, its agent, and its session.
26. The orchestrator controls the members who work. It interrupts one with a new instruction, and it stops, changes, resumes, or cancels a started task.
27. The team tests each thing once. The app runs the check commands, the tester proves the criteria, and the assignee tries its change once. Without a tester, the assignee proves the criteria. A gate checks only the change and the code that uses it, and after a rejection only the fix.
28. All instructions for agents are Markdown files. The user can replace each one, and an update of the app keeps that version.
29. The user switches the board to a live view of the open conversation. It shows the whole team, who works on what with which agent and model, and each task as it moves between members. A sentence tells the latest move.
30. When an agent asks for permission, the user denies it, allows it once, or always allows it in this project. "Always allow" covers only the exact command, the tool, or the folder that the card names. The settings of the project list these rules, and the user can remove them.
31. Projects in the sidebar are collapsed when the app starts. Each project has its own settings page with its checks, lessons, and rules. It opens from the project in the sidebar.
32. The orchestrator knows the decisions of earlier requests in the project. When a new request contradicts one, it asks the user which one holds.
33. Each role that does work can have a stronger agent (agent, model, and effort). It takes over a task after the second rejection or failed check. Without one, the same agent tries again.
34. A gate that rejects a task says whether the work is wrong or the task is unclear. An unclear task goes to the orchestrator, who corrects it.
35. A page shows the cost and usage of all projects by week, month, year, or all time: the cost by project, by provider and model, and by task, and the tokens by team member and by agent. The user can limit it to one project. It opens from the cost box in the sidebar. The cost of a deleted conversation or project stays, without its titles.

## Not included
Grok (excluded by the user), git worktrees, cloud, mobile, pull requests.

## Weakest assumption
Members write enough into their handover. What a member does not write to the board is lost for the next one.
