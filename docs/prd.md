# PRD: Ezadev Orchestrator

## Goal
One desktop app in which the user talks to a single orchestrator. The orchestrator plans software work in SDLC order and delegates it to a team of coding agents that are already installed on the computer.

## Requirements
1. The user chooses the agent, model, and effort for each role. Supported: Claude Code with all its profiles, OpenCode, Command Code.
2. The window has three sections: sidebar (menu, projects, conversations), orchestrator chat, and kanban board.
3. The orchestrator clarifies the request, writes a PRD and a tech spec, and creates the tasks. Work starts only after the user approves.
4. A gate (reviewer, tester) approves or rejects a task. A rejected task returns to its assignee with the reasons.
5. Members can be different agents and still share context through the board.
6. The user follows each member live, and cannot chat with members.
7. Each agent keeps its own default system prompt and CLAUDE.md or AGENTS.md.
8. Tasks that change different files run at the same time. The user sets the highest number.
9. The user hides the sidebar, and sets the team, the fonts, and the chat text size in a settings window.

## Not included
Grok (excluded by the user), git worktrees, cloud, mobile, pull requests.

## Weakest assumption
Members write enough into their handover. What a member does not write to the board is lost for the next one.
