// Loaded by OpenCode 2 for the runs of this app only. It asks the app before each tool call, as the hooks of Claude Code do.
import { spawnSync } from 'node:child_process'

// The user can take any time to answer, so no request has a time limit.
const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body), timeout: false }).then((r) => r.json())

async function setup(ctx) {
  const { EZADEV_GUARD_URL: url, EZADEV_PERMISSION_URL: permissions, EZADEV_RTK: rtk } = process.env
  // OpenCode allows MCP tools by default, and its own question does not name the tool.
  const mcpTools = new Map()
  if (permissions) {
    await ctx.permission.hook('evaluate', async (event) => {
      const tool = mcpTools.get(event.action)
      if (!tool || event.effect === 'deny') return
      const answer = await post(permissions, { ...tool, input: event.metadata?.input }).catch(() => null)
      event.effect = !answer ? 'ask' : answer.allow ? 'allow' : 'deny'
      if (event.effect === 'deny') event.message = 'The permission for this tool call was denied.'
    })
    // Tells the app that the hook is in place.
    await post(permissions, {})
  }
  await ctx.tool.hook('execute.before', async (event) => {
    const server = event.info?.options?.namespace
    if (server) mcpTools.set(event.tool, { server, tool: event.info.name })
    if (url) {
      const answer = await post(url, { tool_name: event.tool, tool_input: event.input }).catch(() => ({}))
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
