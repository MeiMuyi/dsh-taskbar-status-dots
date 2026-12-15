/**
 * Client half of the taskbar status dots bundle.
 *
 * Adds a "Display elements" section to the plugin's own page. The switches are
 * stored in the Host plugin's volatile profile config, so the Host forwards the
 * new mask to the capsule helper without restarting. The local route also lets
 * a lost save response be confirmed by reading the Host's current values.
 */
window.__ModuleLoader__.load({
  id: 'dsh-taskbar-status-dots',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useId, useState } = React

    const NS = 'taskbarStatusDots'
    const ROUTE = 'api/taskbar-status-dots'
    const KEYS = ['showRunning', 'showDone', 'showWaiting', 'showError', 'showVpn']
    const DEFAULTS = {
      showRunning: true,
      showDone: true,
      showWaiting: true,
      showError: true,
      showVpn: true,
    }
    const FIELDS = [
      { key: 'showRunning', label: 'running', hint: 'runningHint', color: '#0a84ff' },
      { key: 'showDone', label: 'done', hint: 'doneHint', color: '#30d158' },
      { key: 'showWaiting', label: 'waiting', hint: 'waitingHint', color: '#ff9f0a' },
      { key: 'showError', label: 'error', hint: 'errorHint', color: '#ff453a' },
      { key: 'showVpn', label: 'vpn', hint: 'vpnHint' },
    ]

    const zh = {
      title: '显示元素',
      description: '选择哪些元素出现在任务栏胶囊里。全部关闭后胶囊会隐藏。',
      running: '运行中',
      runningHint: '蓝点：有会话（含子代理）正在运行。',
      done: '刚完成',
      doneHint: '绿点：有会话刚刚完成一轮。',
      waiting: '等待你处理',
      waitingHint: '黄点：有会话在等你确认或回答。',
      error: '出错',
      errorHint: '红点：有会话最近一轮出错。',
      vpn: 'VPN 状态',
      vpnHint: '灰色/亮色文字：显示 VPN 是否连接。关闭后回到原来的四圆点胶囊。',
      loading: '正在加载…',
      saving: '正在保存…',
      saved: '已保存',
      loadFailed: '无法读取显示设置',
      saveFailed: '保存失败',
      retry: '重试',
      retrySave: '重试保存',
    }

    const en = {
      title: 'Display elements',
      description: 'Choose which elements appear in the taskbar capsule. Turning every element off hides it.',
      running: 'Running',
      runningHint: 'Blue dot: a session, including subagents, is working.',
      done: 'Just finished',
      doneHint: 'Green dot: a session just completed a turn.',
      waiting: 'Waiting on you',
      waitingHint: 'Amber dot: a session is waiting for your approval or answer.',
      error: 'Failed',
      errorHint: 'Red dot: a session\'s latest turn failed.',
      vpn: 'VPN status',
      vpnHint: 'Gray/bright text: shows whether the VPN is connected. Turn it off to return to the four-dot capsule.',
      loading: 'Loading…',
      saving: 'Saving…',
      saved: 'Saved',
      loadFailed: 'Couldn\'t load display settings',
      saveFailed: 'Couldn\'t save settings',
      retry: 'Retry',
      retrySave: 'Retry save',
    }

    const CSS = `
      .dsh-tsd-settings{display:flex;flex-direction:column;gap:10px;min-width:0;color:var(--dsw-alias-label-primary);}
      .dsh-tsd-head{display:flex;flex-direction:column;gap:4px;min-width:0;}
      .dsh-tsd-title{margin:0;font-size:14px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary);}
      .dsh-tsd-desc{margin:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);}
      .dsh-tsd-card{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;}
      .dsh-tsd-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 14px;}
      .dsh-tsd-row + .dsh-tsd-row{border-top:1px solid var(--dsw-alias-border-l1);}
      .dsh-tsd-copy{display:flex;flex-direction:column;gap:3px;min-width:0;}
      .dsh-tsd-label{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;line-height:1.4;color:var(--dsw-alias-label-primary);}
      .dsh-tsd-hint{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary);}
      .dsh-tsd-dot{width:9px;height:9px;border-radius:50%;corner-shape:round;flex:none;}
      .dsh-tsd-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);cursor:pointer;}
      .dsh-tsd-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary);}
      .dsh-tsd-switch:disabled{cursor:default;opacity:.5;}
      .dsh-tsd-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
      .dsh-tsd-thumb{display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-switch-thumb);transition:transform 120ms ease;}
      .dsh-tsd-switch[aria-checked='true'] .dsh-tsd-thumb{background:var(--dsw-alias-label-primary-foreground);transform:translateX(16px);}
      .dsh-tsd-note{display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary);}
      .dsh-tsd-detail{font-size:11px;color:var(--dsw-alias-label-secondary);}
      .dsh-tsd-error{color:var(--dsw-alias-state-error-primary);}
      .dsh-tsd-button{border:1px solid var(--dsw-alias-border-l2);border-radius:7px;padding:3px 9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;}
      .dsh-tsd-button:hover{background:var(--dsw-alias-interactive-bg-hover);}
      .dsh-tsd-button:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
    `

    function normalize(value) {
      const result = { ...DEFAULTS }
      if (value !== null && typeof value === 'object') {
        for (const key of KEYS) {
          if (typeof value[key] === 'boolean') result[key] = value[key]
        }
      }
      return result
    }

    function sameSettings(left, right) {
      return KEYS.every(key => left[key] === right[key])
    }

    async function hostCall(endpoint, payload, timeoutMs = 8000) {
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, timeoutMs)
      try {
        const response = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint, payload }),
          signal: controller.signal,
        })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    }

    /** A lost save response is confirmed by reading the Host's current config. */
    async function confirmSaved(expected) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 200 + attempt * 150))
        const result = await hostCall('load', null, 2000)
        if (result && result.ok && sameSettings(normalize(result.value), expected)) return true
      }
      return false
    }

    function swatch(row) {
      if (!row.color) return null
      return h('span', { className: 'dsh-tsd-dot', 'aria-hidden': 'true', style: { background: row.color } })
    }

    function SettingRow({ t, row, checked, disabled, onChange }) {
      const hintId = useId()
      return h('div', { className: 'dsh-tsd-row' },
        h('div', { className: 'dsh-tsd-copy' },
          h('div', { className: 'dsh-tsd-label' }, swatch(row), t(row.label)),
          h('p', { className: 'dsh-tsd-hint', id: hintId }, t(row.hint)),
        ),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': t(row.label),
          'aria-describedby': hintId,
          disabled,
          className: 'dsh-tsd-switch',
          onClick: () => { onChange(!checked) },
        }, h('span', { className: 'dsh-tsd-thumb' })),
      )
    }

    function DisplayElements({ t }) {
      const [settings, setSettings] = useState(null)
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [saved, setSaved] = useState(false)
      const [errorKey, setErrorKey] = useState(null)
      const [errorDetail, setErrorDetail] = useState(null)
      const [failedSave, setFailedSave] = useState(null)

      const load = useCallback(async () => {
        setLoading(true)
        setSaved(false)
        setErrorKey(null)
        setErrorDetail(null)
        setFailedSave(null)
        const result = await hostCall('load', null)
        if (result && result.ok && result.value !== undefined) {
          setSettings(normalize(result.value))
        } else {
          setErrorKey('loadFailed')
          setErrorDetail(result && result.error && typeof result.error.message === 'string'
            ? result.error.message
            : null)
        }
        setLoading(false)
      }, [])

      useEffect(() => { void load() }, [load])

      useEffect(() => {
        if (!saved) return undefined
        const timer = setTimeout(() => { setSaved(false) }, 1600)
        return () => { clearTimeout(timer) }
      }, [saved])

      const commit = useCallback(async (next, previous) => {
        if (settings === null || saving) return
        setSettings(next)
        setSaving(true)
        setSaved(false)
        setErrorKey(null)
        setErrorDetail(null)
        setFailedSave(null)
        const result = await hostCall('save', next)
        let ok = false
        let detail = null
        if (result && result.ok) {
          ok = true
        } else if (result && result.ok === false) {
          detail = result.error && typeof result.error.message === 'string'
            ? result.error.message
            : null
        } else {
          ok = await confirmSaved(next)
        }
        if (ok) {
          setSaved(true)
        } else {
          setSettings(previous)
          setErrorKey('saveFailed')
          setErrorDetail(detail)
          setFailedSave({ next, previous })
        }
        setSaving(false)
      }, [settings, saving])

      const toggle = useCallback((key, value) => {
        if (settings === null || saving) return
        const next = { ...settings, [key]: value }
        void commit(next, settings)
      }, [settings, saving, commit])

      const retry = useCallback(() => {
        if (failedSave !== null && settings !== null) {
          void commit(failedSave.next, settings)
        } else {
          void load()
        }
      }, [failedSave, settings, commit, load])

      const errorNote = errorKey === null
        ? null
        : h('div', { className: 'dsh-tsd-note dsh-tsd-error', role: 'alert' },
          t(errorKey),
          errorDetail !== null ? h('span', { className: 'dsh-tsd-detail' }, errorDetail) : null,
          h('button', { type: 'button', className: 'dsh-tsd-button', onClick: retry },
            t(failedSave !== null ? 'retrySave' : 'retry')),
        )

      const body = loading
        ? h('div', { className: 'dsh-tsd-note', role: 'status' }, t('loading'))
        : settings === null
          ? errorNote
          : h(React.Fragment, null,
            h('div', { className: 'dsh-tsd-card' },
              FIELDS.map(row => h(SettingRow, {
                key: row.key,
                t,
                row,
                checked: settings[row.key],
                disabled: saving,
                onChange: value => { toggle(row.key, value) },
              })),
            ),
            saving ? h('div', { className: 'dsh-tsd-note', role: 'status' }, t('saving')) : null,
            saved && !saving && errorKey === null
              ? h('div', { className: 'dsh-tsd-note', role: 'status' }, t('saved'))
              : null,
            errorNote,
          )

      return h('section', { className: 'dsh-tsd-settings' },
        h('div', { className: 'dsh-tsd-head' },
          h('h4', { className: 'dsh-tsd-title' }, t('title')),
          h('p', { className: 'dsh-tsd-desc' }, t('description')),
        ),
        body,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'taskbar-status-dots: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-taskbar-status-dots', '')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'taskbar-status-dots: styles')
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-taskbar-status-dots',
          locale: NS,
        }, DisplayElements))
      },
    }
  },
})
