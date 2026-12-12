/**
 * Host half of the taskbar status dots bundle.
 *
 * Aggregates the live agent registry and committed session events into four
 * booleans, then feeds them to a tiny native helper window on the left end of
 * the Windows taskbar:
 *
 *   running - some live agent (including subagents) is working
 *   done    - some session completed a turn recently (the green lamp)
 *   waiting - some agent needs a human answer (tool approval or ask_user_question)
 *   error   - some session's latest turn ended in an error, held for a while
 *
 * The helper is a child of this process: it exits on stdin EOF, so it is present
 * exactly while Harness is running.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Native helper shipped beside this module. */
const HELPER = fileURLToPath(new URL('./bin/TaskbarDots.exe', import.meta.url))

/** Tool whose calls block on a human answer. */
const ASK_TOOL = 'ask_user_question'

/** Coalesce bursts of events into one helper update. */
const PUSH_DELAY_MS = 80

/** How often an expired hold is re-evaluated. */
const EXPIRY_TICK_MS = 1000

export const name = 'taskbar-status-dots'

export const inject = ['agents']

/**
 * Wire the three lamps to the live host state and keep the helper alive.
 * @param ctx - Host plugin context carrying the live agent registry.
 * @param config - Optional `leftMargin` (physical pixels), `errorHoldMinutes`,
 *   and `doneHoldSeconds`.
 */
export function apply(ctx, config = {}) {
  const leftMargin = Number.isFinite(config?.leftMargin) ? Math.round(config.leftMargin) : 10
  const holdMinutes = Number.isFinite(config?.errorHoldMinutes) ? config.errorHoldMinutes : 30
  const errorHoldMs = Math.max(1, Math.round(holdMinutes)) * 60000
  const doneSeconds = Number.isFinite(config?.doneHoldSeconds) ? config.doneHoldSeconds : 20
  const doneHoldMs = Math.max(5, Math.round(doneSeconds)) * 1000

  /** Per-session indicator state, keyed by session id. */
  const sessions = new Map()
  /** When any session's turn last completed; drives the green lamp without keeping the session alive. */
  let lastCompletedAt = 0
  let signature = ''
  let helper = null
  let pushTimer = null
  let expiryTimer = null

  /**
   * Read or create the state row for one session id.
   * @param id - session id.
   * @returns the mutable state row.
   */
  function row(id) {
    let state = sessions.get(id)
    if (state === undefined) {
      state = {
        running: false,
        approvals: new Set(),
        questions: new Set(),
        error: false,
        errorAt: 0,
      }
      sessions.set(id, state)
    }
    return state
  }

  /**
   * Read a live agent's session id.
   * @param agent - a live agent.
   * @returns the id, or null when the agent has no usable session.
   */
  function sessionIdOf(agent) {
    const id = agent?.session?.id
    return typeof id === 'string' && id !== '' ? id : null
  }

  /**
   * Compute the helper's state line from every tracked session.
   * @returns `"running,done,waiting,error"` using 0/1 flags.
   */
  function currentSignature() {
    let running = false
    let waiting = false
    let failing = false
    const now = Date.now()
    const done = lastCompletedAt !== 0 && now - lastCompletedAt < doneHoldMs
    for (const state of sessions.values()) {
      if (state.running) running = true
      if (state.approvals.size > 0 || state.questions.size > 0) waiting = true
      if (state.error && now - state.errorAt < errorHoldMs) failing = true
    }
    return `${running ? 1 : 0},${done ? 1 : 0},${waiting ? 1 : 0},${failing ? 1 : 0}`
  }

  /**
   * Send the current signature to the helper when it changed.
   * @param force - send even when the signature is unchanged.
   */
  function push(force) {
    const next = currentSignature()
    if (!force && next === signature) return
    signature = next
    if (helper === null || helper.stdin === null || helper.stdin.destroyed) return
    try {
      helper.stdin.write(`${next}\n`)
    } catch {
      // The helper is gone; its exit handler clears the handle.
    }
  }

  /** Schedule a debounced push after an observed change. */
  function schedule() {
    if (pushTimer !== null) return
    pushTimer = setTimeout(() => {
      pushTimer = null
      push(false)
    }, PUSH_DELAY_MS)
    pushTimer.unref?.()
  }

  /** Start the native helper once, tolerating a missing or failed launch. */
  function startHelper() {
    if (!existsSync(HELPER)) {
      ctx.logger?.warn?.(`[taskbar-status-dots] helper missing at ${HELPER}`)
      return
    }
    try {
      helper = spawn(HELPER, ['--left', String(leftMargin)], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      })
    } catch (error) {
      helper = null
      ctx.logger?.warn?.(`[taskbar-status-dots] helper launch failed: ${String(error)}`)
      return
    }
    helper.on('error', (error) => {
      ctx.logger?.warn?.(`[taskbar-status-dots] helper error: ${String(error)}`)
      helper = null
    })
    helper.on('exit', () => {
      helper = null
    })
    push(true)
  }

  /** Stop the helper so it cannot outlive the plugin. */
  function stopHelper() {
    const running = helper
    helper = null
    if (running === null) return
    try {
      running.stdin?.end()
    } catch {
      // Already closed.
    }
    try {
      running.kill()
    } catch {
      // Already exited.
    }
  }

  ctx.on('agent/created', (payload) => {
    const id = sessionIdOf(payload?.agent)
    if (id !== null) row(id).running = payload.agent.status === 'running'
    schedule()
  })

  ctx.on('agent/disposed', (payload) => {
    const id = sessionIdOf(payload?.agent)
    if (id !== null) sessions.delete(id)
    schedule()
  })

  ctx.on('agent/status', (payload) => {
    const id = sessionIdOf(payload?.agent)
    if (id === null) return
    row(id).running = payload.status === 'running'
    schedule()
  })

  ctx.on('session/event', (session, event) => {
    const id = typeof session?.id === 'string' ? session.id : null
    if (id === null || event === null || event === undefined) return
    const state = row(id)
    switch (event.type) {
      case 'approval/asked':
        state.approvals.add(event.data.id)
        break
      case 'approval/decided':
        state.approvals.delete(event.data.id)
        break
      case 'tool/call':
        if (event.data.name !== ASK_TOOL) return
        state.questions.add(event.data.callId)
        break
      case 'tool/result':
        state.questions.delete(event.data.message.toolCallId)
        break
      case 'turn/start':
        state.error = false
        break
      case 'turn/end':
        state.error = event.data.reason?.kind === 'error'
        state.errorAt = state.error ? Date.now() : 0
        if (event.data.reason?.kind === 'completed') lastCompletedAt = Date.now()
        state.approvals.clear()
        state.questions.clear()
        break
      default:
        return
    }
    schedule()
  })

  ctx.effect(() => {
    startHelper()
    expiryTimer = setInterval(schedule, EXPIRY_TICK_MS)
    return () => {
      if (expiryTimer !== null) clearInterval(expiryTimer)
      if (pushTimer !== null) clearTimeout(pushTimer)
      stopHelper()
    }
  })

  for (const agent of ctx.agents.list()) {
    const id = sessionIdOf(agent)
    if (id !== null) row(id).running = agent.status === 'running'
  }
  schedule()
}
