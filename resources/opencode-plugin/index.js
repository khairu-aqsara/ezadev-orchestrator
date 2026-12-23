// Loaded by OpenCode 2 for the runs of this app only. It asks the app before each tool call, as the hooks of Claude Code do.
import { spawnSync } from 'node:child_process'

async function setup(ctx) {
  const { EZADEV_GUARD_URL: url, EZADEV_RTK: rtk } = process.env
  await ctx.tool.hook('execute.before', async (event) => {
    if (url) {
      const answer = await fetch(url, { method: 'POST', body: JSON.stringify({ tool_name: event.tool, tool_input: event.input }) }).then((r) => r.json()).catch(() => ({}))
      const reason = answer.hookSpecificOutput?.permissionDecisionReason
      if (reason) throw new Error(reason)
    }
    const command = event.input?.command
    if (rtk && typeof command === 'string') {
      const rewritten = spawnSync(rtk, ['rewrite', command], { encoding: 'utf8' }).stdout?.trim()
      if (rewritten) event.input = { ...event.input, command: rewritten }
    }
  })
}

export default { id: 'ezadev-tools', setup }
