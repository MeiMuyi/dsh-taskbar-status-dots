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
 *
 * The plugin page can hide individual elements. Those switches live in the
 * plugin's profile config and are also exposed through the local settings route
 * the browser half uses.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'

/** Native helper shipped beside this module. */
const HELPER = fileURLToPath(new URL('./bin/TaskbarDots.exe', import.meta.url))

/** Tool whose calls block on a human answer. */
const ASK_TOOL = 'ask_user_question'

/** Coalesce bursts of events into one helper update. */
const PUSH_DELAY_MS = 80

/** How often an expired hold is re-evaluated. */
const EXPIRY_TICK_MS = 1000

/** How often an unexpectedly missing helper is restarted. */
const RESTART_TICK_MS = 5000

/** Display switches and their helper --show mask bits. */
const DISPLAY_FIELDS = {
  showRunning: 1,
  showDone: 2,
  showWaiting: 4,
  showError: 8,
  showVpn: 16,
}

/** Every capsule element is visible unless the profile turns it off. */
const DEFAULT_DISPLAY = {
  showRunning: true,
  showDone: true,
  showWaiting: true,
  showError: true,
  showVpn: true,
}

/** Validated plugin configuration; display switches update in place. */
export const Config = Schema.object({
  leftMargin: Schema.number().default(10),
  errorHoldMinutes: Schema.number().default(30),
  doneHoldSeconds: Schema.number().default(20),
  showRunning: Schema.boolean().default(true).volatile(),
  showDone: Schema.boolean().default(true).volatile(),
  showWaiting: Schema.boolean().default(true).volatile(),
  showError: Schema.boolean().default(true).volatile(),
  showVpn: Schema.boolean().default(true).volatile(),
})

/**
 * Merge valid boolean display switches over a base.
 * @param value - raw config or request body.
 * @param base - values retained for missing or invalid fields.
 * @returns a complete display-switch object.
 */
function readDisplay(value, base = DEFAULT_DISPLAY) {
  const result = { ...base }
  for (const key of Object.keys(DISPLAY_FIELDS)) {
    const raw = value?.[key]
    const current = raw !== null && typeof raw === 'object' && typeof raw.get === 'function'
      ? raw.get()
      : raw
    if (typeof current === 'boolean') result[key] = current
  }
  return result
}

/**
 * Encode display switches for the native helper's --show flag.
 * @param display - complete display-switch object.
 * @returns a bitmask from 0 to 31.
 */
function displayMask(display) {
  let mask = 0
  for (const [key, bit] of Object.entries(DISPLAY_FIELDS)) {
    if (display[key]) mask |= bit
  }
  return mask
}

/**
 * Build the local route's structured error response.
 * @param code - stable error code.
 * @param message - human-readable detail.
 * @returns a JSON response the browser half can inspect.
 */
function routeError(code, message) {
  return Response.json({ ok: false, error: { code, message, details: {} } })
}

export const name = 'taskbar-status-dots'

export const inject = ['agents', 'connection']

/**
 * Wire the three lamps to the live host state and keep the helper alive.
 * @param ctx - Host plugin context carrying the live agent registry.
 * @param config - Optional `leftMargin` (physical pixels), `errorHoldMinutes`,
 *   `doneHoldSeconds`, and the five `show*` display switches.
 */
export function apply(ctx, config = {}) {
  const leftMargin = Number.isFinite(config?.leftMargin) ? Math.round(config.leftMargin) : 10
  const holdMinutes = Number.isFinite(config?.errorHoldMinutes) ? config.errorHoldMinutes : 30
  const errorHoldMs = Math.max(1, Math.round(holdMinutes)) * 60000
  const doneSeconds = Number.isFinite(config?.doneHoldSeconds) ? config.doneHoldSeconds : 20
  const doneHoldMs = Math.max(5, Math.round(doneSeconds)) * 1000

  /** Read the live display switches, including volatile field references. */
  function currentDisplay() {
    return readDisplay(config)
  }

  /** Encode the live display switches for the helper. */
  function currentShowMask() {
    return displayMask(currentDisplay())
  }

  /** Per-session indicator state, keyed by session id. */
  const sessions = new Map()
  /** When any session's turn last completed; drives the green lamp without keeping the session alive. */
  let lastCompletedAt = 0
  let signature = ''
  let helper = null
  let pushTimer = null
  let expiryTimer = null
  let restartTimer = null
  let missingHelperWarned = false
  let helperShowMask = -1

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
    if (helper !== null) return
    if (!existsSync(HELPER)) {
      if (!missingHelperWarned) {
        missingHelperWarned = true
        ctx.logger?.warn?.(`[taskbar-status-dots] helper missing at ${HELPER}`)
      }
      return
    }
    missingHelperWarned = false
    const showMask = currentShowMask()
    let child
    try {
      child = spawn(HELPER, ['--left', String(leftMargin), '--show', String(showMask)], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      })
    } catch (error) {
      helper = null
      ctx.logger?.warn?.(`[taskbar-status-dots] helper launch failed: ${String(error)}`)
      return
    }
    helper = child
    helperShowMask = showMask
    child.on('error', (error) => {
      ctx.logger?.warn?.(`[taskbar-status-dots] helper error: ${String(error)}`)
      if (helper === child) helper = null
    })
    child.on('exit', () => {
      if (helper === child) helper = null
    })
    push(true)
  }

  /** Send a display-mask change to the running helper. */
  function syncShowMask() {
    const next = currentShowMask()
    if (next === helperShowMask) return
    if (helper === null || helper.stdin === null || helper.stdin.destroyed) return
    try {
      helper.stdin.write(`show ${next}\n`)
      helperShowMask = next
    } catch {
      // The helper is gone; its exit handler clears the handle.
    }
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

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/taskbar-status-dots',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try {
        body = await request.json()
      } catch {
        return routeError('taskbar-status-dots/bad-request', 'body is not JSON')
      }
      if (body?.endpoint === 'load') return Response.json({ ok: true, value: currentDisplay() })
      if (body?.endpoint === 'save') {
        if (body.payload === null || typeof body.payload !== 'object' || Array.isArray(body.payload)) {
          return routeError('taskbar-status-dots/bad-request', 'payload must be an object')
        }
        const next = readDisplay(body.payload, currentDisplay())
        const entry = ctx.fiber?.entry
        const editor = ctx.get('configEditor')
        if (entry === undefined || editor === undefined) {
          return routeError('taskbar-status-dots/unavailable', 'configuration cannot be saved in this profile')
        }
        try {
          await editor.edit(entry, current => ({ ...(current ?? {}), ...next }))
          syncShowMask()
          return Response.json({ ok: true, value: currentDisplay() })
        } catch (error) {
          return routeError('taskbar-status-dots/save-failed', error instanceof Error ? error.message : String(error))
        }
      }
      return routeError('taskbar-status-dots/unknown-endpoint', String(body?.endpoint))
    },
  }), 'taskbar-status-dots: settings route')

  ctx.effect(() => {
    startHelper()
    expiryTimer = setInterval(() => {
      syncShowMask()
      schedule()
    }, EXPIRY_TICK_MS)
    restartTimer = setInterval(() => {
      if (helper === null) startHelper()
    }, RESTART_TICK_MS)
    restartTimer.unref?.()
    return () => {
      if (expiryTimer !== null) clearInterval(expiryTimer)
      if (pushTimer !== null) clearTimeout(pushTimer)
      if (restartTimer !== null) clearInterval(restartTimer)
      stopHelper()
    }
  })

  for (const agent of ctx.agents.list()) {
    const id = sessionIdOf(agent)
    if (id !== null) row(id).running = agent.status === 'running'
  }
  schedule()
}
