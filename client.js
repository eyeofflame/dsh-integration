window.__ModuleLoader__.load({
  id: 'dsh-efm-integration',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { useEffect, useState } = React
    const PANEL_ID = 'dsh-efm-integration-archive-cleaner'
    const ENDPOINT = '/plugins/dsh-efm-integration/archived-sessions'

    function ArchiveCleanerPage() {
      const [state, setState] = useState({ loading: true, count: 0, archivedCount: 0, blocked: [], error: '' })
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        const controller = new AbortController()
        fetch(ENDPOINT, { signal: controller.signal, headers: { accept: 'application/json' } })
          .then(async response => {
            const body = await response.json()
            if (!response.ok) throw new Error(body.error || '无法读取存档会话')
            setState({ loading: false, count: body.count, archivedCount: body.archivedCount, blocked: body.blocked || [], error: '' })
          })
          .catch(error => {
            if (controller.signal.aborted) return
            setState(current => ({ ...current, loading: false, error: String(error.message || error) }))
          })
        return () => controller.abort()
      }, [])

      const clear = async () => {
        if (state.count === 0) return
        const confirmed = window.confirm(
          `将永久删除 ${state.count} 个存档会话（含子会话），删除后无法恢复。\n\n共享附件和工作区文件会保留。确定继续吗？`,
        )
        if (!confirmed) return
        setBusy(true)
        setState(current => ({ ...current, error: '' }))
        try {
          const response = await fetch(ENDPOINT, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-dsh-efm-integration-confirm': 'DELETE_ALL_ARCHIVED',
            },
            body: '{}',
          })
          const body = await response.json()
          if (!response.ok || (body.failures && body.failures.length > 0)) {
            throw new Error(
              body.error
              || body.blocked?.map(reason => `暂不能删除：${reason}`).join('\n')
              || body.failures?.map(failure => `${failure.sessionId}: ${failure.message}`).join('\n')
              || '删除失败',
            )
          }
          window.location.reload()
        } catch (error) {
          setBusy(false)
          setState(current => ({ ...current, error: String(error.message || error) }))
        }
      }

      return React.createElement('main', {
        style: {
          alignItems: 'center', background: 'var(--dsh-color-bg, #111)', color: 'var(--dsh-color-text, #eee)',
          display: 'flex', minHeight: '100vh', padding: '48px 24px', boxSizing: 'border-box',
        },
      }, React.createElement('section', {
        style: { maxWidth: '640px', width: '100%', border: '1px solid #5554', borderRadius: '16px', padding: '28px' },
      },
      React.createElement('h1', { style: { margin: '0 0 12px', fontSize: '24px' } }, '清空全部存档会话'),
      React.createElement('p', { style: { color: '#aaa', lineHeight: 1.7 } },
        '永久删除所有归档会话及其子 Agent 日志。共享附件和工作区文件不会被删除，操作无法撤销。'),
      React.createElement('p', { style: { fontSize: '18px', fontWeight: 600 } },
        state.loading ? '正在统计…' : `当前共有 ${state.count} 个会话（${state.archivedCount} 个归档根会话）`),
      state.blocked.length > 0 && React.createElement('div', {
        style: { background: '#7a3d0033', border: '1px solid #e39b4c66', borderRadius: '10px', padding: '12px', marginBottom: '16px' },
      }, '暂不能删除：', React.createElement('ul', null, state.blocked.map((item, index) => React.createElement('li', { key: index }, item)))),
      state.error && React.createElement('pre', {
        style: { color: '#ff8989', whiteSpace: 'pre-wrap', background: '#f003', padding: '12px', borderRadius: '10px' },
      }, state.error),
      React.createElement('button', {
        type: 'button',
        disabled: busy || state.loading || state.count === 0 || state.blocked.length > 0,
        onClick: clear,
        style: {
          appearance: 'none', border: 0, borderRadius: '10px', background: '#d94747', color: 'white',
          cursor: 'pointer', fontSize: '15px', fontWeight: 600, opacity: busy || state.count === 0 ? 0.45 : 1,
          padding: '12px 18px', marginTop: '10px',
        },
      }, busy ? '正在永久删除…' : '永久删除全部存档会话'),
      ))
    }

    function TrashIcon({ size = 16 }) {
      return React.createElement('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      React.createElement('path', { d: 'M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5' }))
    }

    function apply(ctx) {
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
      }, ArchiveCleanerPage))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 20,
        label: '清空全部存档会话',
      }, TrashIcon))
    }

    module.exports = {
      name: 'dsh-efm-integration-archive-cleaner',
      inject: ['slots'],
      apply,
    }
    return module.exports
  },
})
