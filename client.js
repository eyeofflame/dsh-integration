window.__ModuleLoader__.load({
  id: 'dsh-efm-integration',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { useEffect, useState } = React
    const PANEL_ID = 'dsh-efm-integration-archive-cleaner'
    const ENDPOINT = '/plugins/dsh-efm-integration/archived-sessions'
    const LSP_PANEL_ID = 'dsh-efm-integration-lsp-servers'
    const LSP_ENDPOINT = '/plugins/dsh-efm-integration/lsp-servers'
    const LSP_CONFIRM_HEADER = 'x-dsh-efm-integration-confirm'
    const LSP_CONFIRM_VALUE = 'LSP_SERVER_CHANGE'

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

    function LspServersPage() {
      const [state, setState] = useState({ loading: true, servers: [], error: '' })
      const [form, setForm] = useState({ name: '', command: '', args: '', extensions: '' })
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        const controller = new AbortController()
        fetch(LSP_ENDPOINT, { signal: controller.signal, headers: { accept: 'application/json' } })
          .then(async response => {
            const body = await response.json()
            if (!response.ok) throw new Error(body.error || '无法读取 LSP 服务器')
            setState({ loading: false, servers: body.servers || [], error: '' })
          })
          .catch(error => {
            if (controller.signal.aborted) return
            setState(current => ({ ...current, loading: false, error: String(error.message || error) }))
          })
        return () => controller.abort()
      }, [])

      const update = field => event => setForm(current => ({ ...current, [field]: event.target.value }))

      const mutate = async body => {
        const response = await fetch(LSP_ENDPOINT, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            [LSP_CONFIRM_HEADER]: LSP_CONFIRM_VALUE,
          },
          body: JSON.stringify(body),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'LSP 服务器操作失败')
        setState({ loading: false, servers: data.servers || [], error: '' })
      }

      const parseExtensions = value => {
        const extensions = {}
        for (const rawLine of value.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line) continue
          const separator = line.indexOf('=')
          if (separator < 1) throw new Error('扩展名映射格式应为 .ts=typescript，每行一个')
          const extension = line.slice(0, separator).trim().toLowerCase()
          const language = line.slice(separator + 1).trim()
          if (!extension.startsWith('.') || !language) throw new Error('扩展名映射格式应为 .ts=typescript，每行一个')
          extensions[extension] = language
        }
        if (Object.keys(extensions).length === 0) throw new Error('至少填写一个扩展名映射')
        return extensions
      }

      const add = async () => {
        if (busy) return
        setBusy(true)
        setState(current => ({ ...current, error: '' }))
        try {
          const name = form.name.trim()
          const command = form.command.trim()
          const args = form.args.trim() === '' ? [] : form.args.trim().split(/\s+/)
          const extensions = parseExtensions(form.extensions)
          const confirmed = window.confirm(
            `将添加语言服务器 "${name}" 并允许 DSH 启动它。\n\n命令会以 DSH 进程权限执行，只添加可信程序。确定继续吗？`,
          )
          if (!confirmed) return
          await mutate({ action: 'add', server: { name, command, args, extensions } })
          setForm({ name: '', command: '', args: '', extensions: '' })
        } catch (error) {
          setState(current => ({ ...current, error: String(error.message || error) }))
        } finally {
          setBusy(false)
        }
      }

      const remove = async name => {
        if (busy) return
        const confirmed = window.confirm(`删除语言服务器 "${name}"？之后 lsp 工具不再使用它。`)
        if (!confirmed) return
        setBusy(true)
        setState(current => ({ ...current, error: '' }))
        try {
          await mutate({ action: 'remove', name })
        } catch (error) {
          setState(current => ({ ...current, error: String(error.message || error) }))
        } finally {
          setBusy(false)
        }
      }

      const inputStyle = {
        background: '#0000', border: '1px solid #7776', borderRadius: '8px', color: 'inherit',
        font: 'inherit', padding: '9px 10px', width: '100%', boxSizing: 'border-box',
      }

      return React.createElement('main', {
        style: {
          alignItems: 'center', background: 'var(--dsh-color-bg, #111)', color: 'var(--dsh-color-text, #eee)',
          display: 'flex', minHeight: '100vh', padding: '48px 24px', boxSizing: 'border-box',
        },
      }, React.createElement('section', {
        style: { maxWidth: '760px', width: '100%', border: '1px solid #5554', borderRadius: '16px', padding: '28px' },
      },
      React.createElement('h1', { style: { margin: '0 0 10px', fontSize: '24px' } }, 'LSP 语言服务器'),
      React.createElement('p', { style: { color: '#aaa', lineHeight: 1.7, marginTop: 0 } },
        '添加本地 stdio 语言服务器后，DSH 的 lsp 工具可以用定义、引用、实现和悬停文档导航代码。每个服务器按工作区懒启动，移除后会立即注销。'),
      React.createElement('p', {
        style: { background: '#7a3d0033', border: '1px solid #e39b4c66', borderRadius: '10px', padding: '12px', lineHeight: 1.6 },
      }, '安全提示：语言服务器命令会以 DSH 进程权限直接执行。只添加你信任的可执行文件；本页面不会通过 shell 展开参数。'),
      React.createElement('div', { style: { display: 'grid', gap: '12px', margin: '18px 0' } },
        React.createElement('label', null, '名称（小写字母、数字、连字符）',
          React.createElement('input', { value: form.name, onChange: update('name'), placeholder: 'typescript', style: inputStyle })),
        React.createElement('label', null, '命令',
          React.createElement('input', { value: form.command, onChange: update('command'), placeholder: 'typescript-language-server', style: inputStyle })),
        React.createElement('label', null, '参数（空格分隔）',
          React.createElement('input', { value: form.args, onChange: update('args'), placeholder: '--stdio', style: inputStyle })),
        React.createElement('label', null, '扩展名映射（每行 .ext=languageId）',
          React.createElement('textarea', { value: form.extensions, onChange: update('extensions'), rows: 4, placeholder: '.ts=typescript\n.tsx=typescriptreact', style: inputStyle })),
        React.createElement('button', {
          type: 'button', disabled: busy, onClick: add,
          style: {
            appearance: 'none', border: 0, borderRadius: '10px', background: '#3b82f6', color: 'white',
            cursor: busy ? 'default' : 'pointer', fontSize: '15px', fontWeight: 600,
            opacity: busy ? 0.45 : 1, padding: '12px 18px', justifySelf: 'start',
          },
        }, busy ? '正在保存…' : '添加语言服务器'),
      ),
      state.error && React.createElement('pre', {
        style: { color: '#ff8989', whiteSpace: 'pre-wrap', background: '#f003', padding: '12px', borderRadius: '10px' },
      }, state.error),
      React.createElement('h2', { style: { fontSize: '17px', margin: '24px 0 10px' } }, '已配置'),
      state.loading
        ? React.createElement('p', { style: { color: '#aaa' } }, '正在读取…')
        : state.servers.length === 0
          ? React.createElement('p', { style: { color: '#aaa' } }, '还没有配置语言服务器。')
          : React.createElement('ul', { style: { display: 'grid', gap: '10px', listStyle: 'none', margin: 0, padding: 0 } },
            state.servers.map(server => React.createElement('li', {
              key: server.name,
              style: { border: '1px solid #5554', borderRadius: '10px', padding: '12px' },
            },
            React.createElement('div', { style: { alignItems: 'center', display: 'flex', gap: '10px', justifyContent: 'space-between' } },
              React.createElement('strong', null, server.name),
              React.createElement('span', {
                style: {
                  background: server.status === 'active' ? '#1f7a3d55' : '#a33a3a55',
                  border: `1px solid ${server.status === 'active' ? '#3fa76a88' : '#d35b5b88'}`,
                  borderRadius: '999px', fontSize: '12px', padding: '2px 9px',
                },
              }, server.status === 'active' ? '运行中' : '加载失败')),
            React.createElement('div', { style: { color: '#aaa', fontFamily: 'monospace', fontSize: '13px', marginTop: '6px', overflowWrap: 'anywhere' } },
              [server.command, ...(server.args || [])].join(' ')),
            React.createElement('div', { style: { color: '#aaa', fontSize: '13px', marginTop: '4px' } },
              Object.entries(server.extensions || {}).map(([extension, language]) => `${extension} → ${language}`).join(' · ')),
            server.error && React.createElement('div', { style: { color: '#ff8989', fontSize: '13px', marginTop: '6px' } }, server.error),
            React.createElement('button', {
              type: 'button', disabled: busy, onClick: () => remove(server.name),
              style: {
                appearance: 'none', background: 'none', border: '1px solid #d35b5b88', borderRadius: '8px',
                color: '#ff8989', cursor: busy ? 'default' : 'pointer', fontSize: '13px', marginTop: '10px',
                opacity: busy ? 0.45 : 1, padding: '6px 10px',
              },
            }, '删除'),
            )),
          ),
      ))
    }

    function CodeIcon({ size = 16 }) {
      return React.createElement('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      React.createElement('path', { d: 'M8 6 3 12l5 6M16 6l5 6-5 6M14 4l-4 16' }))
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
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: LSP_PANEL_ID,
      }, LspServersPage))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: LSP_PANEL_ID,
        order: 21,
        label: 'LSP 语言服务器',
      }, CodeIcon))
    }

    module.exports = {
      name: 'dsh-efm-integration-archive-cleaner',
      inject: ['slots'],
      apply,
    }
    return module.exports
  },
})
