window.__ModuleLoader__.load({
  id: 'dsh-efm-integration',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { useEffect, useState } = React
    const ARCHIVE_PANEL_ID = 'dsh-efm-integration-archive-cleaner'
    const ARCHIVE_ENDPOINT = '/plugins/dsh-efm-integration/archived-sessions'
    const LSP_PANEL_ID = 'dsh-efm-integration-lsp-servers'
    const LSP_ENDPOINT = '/plugins/dsh-efm-integration/lsp-servers'
    const LSP_CONFIRM_VALUE = 'LSP_SERVER_CHANGE'
    const SYSTEM_PROMPT_PANEL_ID = 'dsh-efm-integration-system-prompt'
    const SYSTEM_PROMPT_ENDPOINT = '/plugins/dsh-efm-integration/system-prompt'
    const SYSTEM_PROMPT_CONFIRM_VALUE = 'SYSTEM_PROMPT_CHANGE'

    // The host renders `main` panels inside a flex column with `overflow: hidden`
    // (ui-layout AppFrame: .centerCol / .mainPanel), so a page must fill the
    // panel and scroll itself; viewport units and host-level scrolling do not
    // exist here.
    const pageStyle = {
      flex: 1,
      minHeight: 0,
      width: '100%',
      overflowY: 'auto',
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'flex-start',
      padding: '32px 24px 56px',
      boxSizing: 'border-box',
      background: 'var(--dsh-color-bg, #111)',
      color: 'var(--dsh-color-text, #eee)',
    }
    const cardStyle = {
      width: '100%',
      maxWidth: '820px',
      border: '1px solid #5554',
      borderRadius: '16px',
      padding: '28px',
      boxSizing: 'border-box',
    }
    const noticeStyle = {
      background: '#7a3d0033', border: '1px solid #e39b4c66', borderRadius: '10px', padding: '12px', marginBottom: '16px',
    }

    async function lspPost(body) {
      const response = await fetch(LSP_ENDPOINT, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-dsh-efm-integration-confirm': LSP_CONFIRM_VALUE,
        },
        body: JSON.stringify(body),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || '语言服务器操作失败')
      return payload
    }

    function ArchiveCleanerPage() {
      const [state, setState] = useState({ loading: true, count: 0, archivedCount: 0, blocked: [], error: '' })
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        const controller = new AbortController()
        fetch(ARCHIVE_ENDPOINT, { signal: controller.signal, headers: { accept: 'application/json' } })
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
          const response = await fetch(ARCHIVE_ENDPOINT, {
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

      return React.createElement('main', { style: pageStyle }, React.createElement('section', {
        style: { ...cardStyle, maxWidth: '640px' },
      },
      React.createElement('h1', { style: { margin: '0 0 12px', fontSize: '24px' } }, '清空全部存档会话'),
      React.createElement('p', { style: { color: '#aaa', lineHeight: 1.7 } },
        '永久删除所有归档会话及其子 Agent 日志。共享附件和工作区文件不会被删除，操作无法撤销。'),
      React.createElement('p', { style: { fontSize: '18px', fontWeight: 600 } },
        state.loading ? '正在统计…' : `当前共有 ${state.count} 个会话（${state.archivedCount} 个归档根会话）`),
      state.blocked.length > 0 && React.createElement('div', { style: noticeStyle },
        '暂不能删除：', React.createElement('ul', null, state.blocked.map((item, index) => React.createElement('li', { key: index }, item)))),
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
      const empty = { loading: true, error: '', presets: [], servers: [], allowCustomServers: false, toolMount: 'lazy', toolMounted: false, restartHint: '' }
      const [state, setState] = useState(empty)
      const [draft, setDraft] = useState({ name: '', command: '', args: '', extensions: '' })
      const [busy, setBusy] = useState(false)

      const apply = (payload) => setState({
        loading: false,
        error: '',
        presets: payload.presets || [],
        servers: payload.servers || [],
        allowCustomServers: payload.allowCustomServers === true,
        toolMount: payload.toolMount || 'lazy',
        toolMounted: payload.toolMounted === true,
        restartHint: payload.restartHint || '',
      })

      useEffect(() => {
        const controller = new AbortController()
        fetch(LSP_ENDPOINT, { signal: controller.signal, headers: { accept: 'application/json' } })
          .then(async response => {
            const body = await response.json()
            if (!response.ok) throw new Error(body.error || '无法读取语言服务器配置')
            apply(body)
          })
          .catch(error => {
            if (controller.signal.aborted) return
            setState(current => ({ ...current, loading: false, error: String(error.message || error) }))
          })
        return () => controller.abort()
      }, [])

      const run = async (body, confirmText) => {
        if (confirmText && !window.confirm(confirmText)) return
        setBusy(true)
        setState(current => ({ ...current, error: '' }))
        try {
          apply(await lspPost(body))
        } catch (error) {
          setState(current => ({ ...current, error: String(error.message || error) }))
        }
        setBusy(false)
      }

      const addCustom = async () => {
        const extensions = {}
        draft.extensions.split(',').map(item => item.trim()).filter(Boolean).forEach((pair) => {
          const [ext, language] = pair.split('=').map(part => (part || '').trim())
          if (ext && language) extensions[ext] = language
        })
        await run({
          action: 'add',
          server: {
            name: draft.name.trim(),
            command: draft.command.trim(),
            args: draft.args.split(/\s+/).filter(Boolean),
            extensions,
          },
        })
      }

      const statusLabel = (status) => status === 'active' ? '已启用' : status === 'disabled' ? '已停用' : '启动失败'

      return React.createElement('main', { style: pageStyle }, React.createElement('section', { style: cardStyle },
      React.createElement('h1', { style: { margin: '0 0 12px', fontSize: '24px' } }, '语言服务器'),
      React.createElement('p', { style: { color: '#aaa', lineHeight: 1.7 } },
        '为 DSH 的 lsp 工具注册语义导航（定义、引用、实现、悬停）。启用或停用立即生效，无需重启；',
        '语言服务器进程要彻底回收，需要重启 DSH。'),
      state.loading && React.createElement('p', null, '正在读取配置…'),
      React.createElement('p', { style: { fontSize: '15px' } },
        `lsp 工具：${state.toolMounted ? '已挂载' : '未挂载'}（模式：${state.toolMount === 'always' ? '常驻' : '按需'}）`),
      state.restartHint && React.createElement('div', { style: noticeStyle }, state.restartHint),
      state.error && React.createElement('pre', {
        style: { color: '#ff8989', whiteSpace: 'pre-wrap', background: '#f003', padding: '12px', borderRadius: '10px' },
      }, state.error),

      React.createElement('h2', { style: { fontSize: '18px', margin: '20px 0 8px' } }, '内置语言服务器'),
      React.createElement('ul', { style: { listStyle: 'none', padding: 0, margin: 0 } },
        state.presets.map((preset) => React.createElement('li', {
          key: preset.id,
          style: { borderBottom: '1px solid #5553', padding: '12px 0', display: 'flex', gap: '12px', alignItems: 'center' },
        },
        React.createElement('div', { style: { flex: 1 } },
          React.createElement('strong', null, preset.label),
          React.createElement('div', { style: { color: '#999', fontSize: '13px' } },
            Object.keys(preset.extensions || {}).join(' ')),
          React.createElement('div', { style: { fontSize: '13px', color: preset.installed ? '#7fd08a' : '#e0a06b' } },
            preset.installed ? `已找到：${preset.source || preset.command}` : `未安装 · ${preset.installHint}`)),
        React.createElement('button', {
          type: 'button',
          disabled: busy,
          onClick: () => run(preset.enabled
            ? { action: 'disable', preset: preset.id, name: preset.name }
            : { action: 'enable', preset: preset.id, name: preset.name }),
          style: {
            appearance: 'none', border: 0, borderRadius: '8px', padding: '8px 14px', cursor: 'pointer',
            background: preset.enabled ? '#5a2626' : '#1f6f43', color: 'white',
          },
        }, preset.enabled ? '停用' : '启用'),
        )),
      ),

      React.createElement('h2', { style: { fontSize: '18px', margin: '20px 0 8px' } }, '已配置条目'),
      state.servers.length === 0
        ? React.createElement('p', { style: { color: '#888' } }, '暂无条目。')
        : React.createElement('ul', { style: { listStyle: 'none', padding: 0, margin: 0 } },
          state.servers.map((server) => React.createElement('li', {
            key: server.name,
            style: { borderBottom: '1px solid #5553', padding: '10px 0', display: 'flex', gap: '12px', alignItems: 'center' },
          },
          React.createElement('div', { style: { flex: 1 } },
            React.createElement('strong', null, server.name),
            React.createElement('span', { style: { marginLeft: '8px', fontSize: '13px', color: '#999' } },
              statusLabel(server.status)),
            server.error && React.createElement('div', { style: { fontSize: '13px', color: '#e0a06b' } }, server.error)),
          server.preset === undefined && React.createElement('button', {
            type: 'button',
            disabled: busy,
            onClick: () => run({ action: 'remove', name: server.name }, `删除自定义语言服务器 ${server.name}？`),
            style: {
              appearance: 'none', border: 0, borderRadius: '8px', padding: '8px 14px', cursor: 'pointer',
              background: '#5a2626', color: 'white',
            },
          }, '删除'),
          )),
        ),

      state.allowCustomServers && React.createElement('div', { style: { marginTop: '20px' } },
      React.createElement('h2', { style: { fontSize: '18px', margin: '0 0 8px' } }, '添加自定义语言服务器'),
      React.createElement('p', { style: { color: '#aaa', fontSize: '13px' } },
        '自定义命令会直接启动本机可执行文件，请只添加你信任的程序。'),
      ['name', 'command', 'args', 'extensions'].map((field) => React.createElement('label', {
        key: field, style: { display: 'block', marginBottom: '8px' },
      },
      React.createElement('span', { style: { fontSize: '13px', color: '#999' } }, {
        name: '名称（小写字母、数字、连字符）',
        command: '可执行文件（绝对路径或 PATH 名称）',
        args: '参数（空格分隔）',
        extensions: '扩展名映射（例：.ts=typescript,.tsx=typescriptreact）',
      }[field]),
      React.createElement('input', {
        value: draft[field],
        onChange: event => setDraft(current => ({ ...current, [field]: event.target.value })),
        style: { width: '100%', boxSizing: 'border-box', padding: '8px', borderRadius: '8px', border: '1px solid #555' },
      }),
      )),
      React.createElement('button', {
        type: 'button',
        disabled: busy || !draft.name.trim() || !draft.command.trim(),
        onClick: addCustom,
        style: {
          appearance: 'none', border: 0, borderRadius: '8px', padding: '10px 16px', cursor: 'pointer',
          background: '#1f6f43', color: 'white',
        },
      }, '添加并启用'))
      , !state.allowCustomServers && React.createElement('p', {
        style: { color: '#888', fontSize: '13px', marginTop: '16px' },
      }, '自定义命令未启用：如需添加，请在 cordis.patch.yml 的 dsh-efm-integration-lsp-servers 行设置 allowCustomServers: true 并重启 DSH。'),

      React.createElement('button', {
        type: 'button',
        disabled: busy,
        onClick: () => run({ action: 'restart' }),
        style: {
          appearance: 'none', border: '1px solid #5557', borderRadius: '8px', padding: '10px 16px',
          cursor: 'pointer', background: 'transparent', color: 'inherit', marginTop: '18px',
        },
      }, '查看重启提示'),
      ))
    }

    function SystemPromptPage() {
      const initial = {
        loading: true, source: 'default', text: '', length: 0, pureMode: false,
        lockedByConfig: false, maxPromptBytes: 0, error: '',
        presets: [], targetPreset: null, defaultPresetId: '', targetPresetAvailable: true,
      }
      const [state, setState] = useState(initial)
      const [draft, setDraft] = useState('')
      const [draftTarget, setDraftTarget] = useState('all')
      const [busy, setBusy] = useState(false)

      const apply = (payload) => {
        const target = !payload.targetPreset || payload.targetPreset === 'all' ? 'all' : payload.targetPreset
        setState({
          loading: false,
          source: payload.source || 'default',
          text: payload.text || '',
          length: payload.length || 0,
          pureMode: payload.pureMode === true,
          lockedByConfig: payload.lockedByConfig === true,
          maxPromptBytes: payload.maxPromptBytes || 0,
          error: '',
          presets: Array.isArray(payload.presets) ? payload.presets : [],
          targetPreset: target === 'all' ? null : target,
          defaultPresetId: payload.defaultPresetId || '',
          targetPresetAvailable: payload.targetPresetAvailable !== false,
        })
        if (payload.source !== 'default') setDraft(payload.text || '')
        setDraftTarget(target)
      }

      useEffect(() => {
        const controller = new AbortController()
        fetch(SYSTEM_PROMPT_ENDPOINT, { signal: controller.signal, headers: { accept: 'application/json' } })
          .then(async response => {
            const body = await response.json()
            if (!response.ok) throw new Error(body.error || '无法读取系统提示词')
            apply(body)
          })
          .catch(error => {
            if (controller.signal.aborted) return
            setState(current => ({ ...current, loading: false, error: String(error.message || error) }))
          })
        return () => controller.abort()
      }, [])

      const post = async (body, confirmText) => {
        if (confirmText && !window.confirm(confirmText)) return
        setBusy(true)
        setState(current => ({ ...current, error: '' }))
        try {
          const response = await fetch(SYSTEM_PROMPT_ENDPOINT, {
            method: 'POST',
            headers: {
              accept: 'application/json',
              'content-type': 'application/json',
              'x-dsh-efm-integration-confirm': SYSTEM_PROMPT_CONFIRM_VALUE,
            },
            body: JSON.stringify(body),
          })
          const payload = await response.json()
          if (!response.ok) throw new Error(payload.error || '系统提示词操作失败')
          apply(payload)
        } catch (error) {
          setState(current => ({ ...current, error: String(error.message || error) }))
        }
        setBusy(false)
      }

      const sourceLabel = { config: '由 cordis.patch.yml 配置', custom: '自定义（纯净模式）', default: '默认执行契约' }[state.source] || state.source
      const presetOptions = [{ value: 'all', label: '全部预设（保持原有全局行为）' }].concat(
        state.presets.map(preset => ({
          value: preset.id,
          label: `${preset.name || preset.id}${preset.isDefault ? '（默认）' : ''}`,
        })),
      )
      if (state.targetPreset && !state.presets.some(preset => preset.id === state.targetPreset)) {
        presetOptions.push({ value: state.targetPreset, label: `${state.targetPreset}（已失效）` })
      }
      const targetLabel = state.targetPreset === null
        ? '全部预设'
        : state.presets.find(preset => preset.id === state.targetPreset)?.name || state.targetPreset

      return React.createElement('main', { style: pageStyle }, React.createElement('section', { style: cardStyle },
      React.createElement('h1', { style: { margin: '0 0 12px', fontSize: '24px' } }, '系统提示词'),
      React.createElement('p', { style: { color: '#aaa', lineHeight: 1.7 } },
        '填入一段提示词并保存后，模型只会收到这段文字：技能路由、MCP/工具说明、运行时上下文快照都会被去掉，工具调用也会被关闭。可选择只对某个 agent preset 生效，其他预设不受影响；“全部预设”保持原有全局行为。点击“恢复默认”可回到当前执行契约。'),
      state.loading && React.createElement('p', null, '正在读取配置…'),
      !state.loading && React.createElement('p', { style: { fontSize: '15px' } }, `当前来源：${sourceLabel}；长度：${state.length} 字节；纯净模式：${state.pureMode ? '开启' : '关闭'}；目标预设：${targetLabel}`),
      state.source === 'custom' && !state.targetPresetAvailable && React.createElement('div', { style: noticeStyle },
        '当前目标预设已不在可用列表中，替换暂时不会生效。请重新选择预设，或恢复默认。'),
      React.createElement('label', { style: { display: 'block', marginTop: '12px' } },
        React.createElement('span', { style: { fontSize: '13px', color: '#999' } }, '替换范围（agent preset）'),
        React.createElement('select', {
          value: draftTarget,
          onChange: event => setDraftTarget(event.target.value),
          disabled: busy || state.lockedByConfig,
          style: {
            display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '8px', padding: '10px',
            borderRadius: '10px', border: '1px solid #555', background: '#0003', color: 'inherit',
          },
        }, presetOptions.map(option => React.createElement('option', {
          key: option.value, value: option.value,
        }, option.label)))),
      state.lockedByConfig && React.createElement('div', { style: noticeStyle },
        'cordis.patch.yml 已配置 prompt/promptFile，配置优先；此页面只读。'),
      state.error && React.createElement('pre', {
        style: { color: '#ff8989', whiteSpace: 'pre-wrap', background: '#f003', padding: '12px', borderRadius: '10px' },
      }, state.error),
      React.createElement('label', { style: { display: 'block', marginTop: '16px' } },
        React.createElement('span', { style: { fontSize: '13px', color: '#999' } },
          `自定义提示词（UTF-8，最多 ${state.maxPromptBytes || '—'} 字节，请勿写入密钥）`),
        React.createElement('textarea', {
          value: draft,
          onChange: event => setDraft(event.target.value),
          disabled: busy || state.lockedByConfig,
          rows: 16,
          spellCheck: false,
          style: {
            width: '100%', boxSizing: 'border-box', marginTop: '8px', padding: '12px',
            borderRadius: '10px', border: '1px solid #555', background: '#0003',
            color: 'inherit', fontFamily: 'monospace', fontSize: '13px', lineHeight: 1.5,
            resize: 'vertical',
          },
        })),
      React.createElement('div', { style: { display: 'flex', gap: '12px', marginTop: '16px', flexWrap: 'wrap' } },
        React.createElement('button', {
          type: 'button',
          disabled: busy || state.lockedByConfig || draft.trim().length === 0,
          onClick: () => post({ action: 'save', text: draft, targetPreset: draftTarget }),
          style: {
            appearance: 'none', border: 0, borderRadius: '8px', padding: '10px 16px', cursor: 'pointer',
            background: '#1f6f43', color: 'white', fontWeight: 600,
          },
        }, busy ? '正在保存…' : '保存并启用纯净模式'),
        React.createElement('button', {
          type: 'button',
          disabled: busy || state.lockedByConfig || state.source === 'default',
          onClick: () => post({ action: 'clear' }, '恢复默认执行契约并重新启用工具？'),
          style: {
            appearance: 'none', border: '1px solid #5557', borderRadius: '8px', padding: '10px 16px',
            cursor: 'pointer', background: 'transparent', color: 'inherit',
          },
        }, '恢复默认')),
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

    function CodeIcon({ size = 16 }) {
      return React.createElement('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      React.createElement('path', { d: 'M9 7l-5 5 5 5M15 7l5 5-5 5' }))
    }

    function DocumentIcon({ size = 16 }) {
      return React.createElement('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      React.createElement('path', { d: 'M7 3h7l5 5v13H7zM14 3v5h5M10 12h6M10 16h6' }))
    }

    function apply(ctx) {
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: ARCHIVE_PANEL_ID,
      }, ArchiveCleanerPage))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: ARCHIVE_PANEL_ID,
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
        label: '语言服务器',
      }, CodeIcon))
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: SYSTEM_PROMPT_PANEL_ID,
      }, SystemPromptPage))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: SYSTEM_PROMPT_PANEL_ID,
        order: 22,
        label: '系统提示词',
      }, DocumentIcon))
    }

    module.exports = {
      name: 'dsh-efm-integration-archive-cleaner',
      inject: ['slots'],
      apply,
    }
    return module.exports
  },
})
