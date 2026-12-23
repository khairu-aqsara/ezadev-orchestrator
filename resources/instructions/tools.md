Rules for tools. The app adds a part only when it applies. Keep the "##" lines, because the app finds each part by its name.

## reading
Read a file with your read tool and a line range, not with cat or sed, so that you load only what you need.

## rtk
The user requires RTK. Prefix each shell command that it supports with rtk, for example: rtk git status, rtk grep, rtk read.

## codegraph
The user requires CodeGraph. Before you search or open code, call codegraph_explore on the MCP server "codegraph" with symbol and file names. It returns the source, the callers, and what a change affects. Treat that source as already read. Use a text search only for plain text, such as a message or a config key. The app refuses a code search before that call, and a handover or review without it.

## codegraph-missing
The user requires CodeGraph, and this project has no index yet. Before you plan, ask the user whether you may create it. After a yes, run "codegraph init -y --local-only" in the project folder, and use the command: codegraph explore "<names>". After a no, call skip_index. create_tasks is closed until then.
