# Enable MCP on-demand loading

DSH's `mcp-client` defaults to `toolLoading: eager`. Eager mode keeps every discovered tool description and input schema in each model request. That is acceptable for a small server but can crowd the context once several MCP servers are enabled.

Set `toolLoading: on-demand` for each server that has a large or infrequently used tool catalog.

## Manager-based configuration

When using `@deepseek-ai/dsh-mcp-manager`, add the field to each server entry:

```yaml
- id: mcp
  config:
    servers:
      github:
        transport: stdio
        command: npx
        args: ['-y', '@modelcontextprotocol/server-github']
        toolLoading: on-demand
```

Existing configured servers inherit `eager` unless explicitly overridden. Keep credentials in DSH's credential provider; do not inline secrets in this file.

## Direct MCP client configuration

When a server is mounted directly with `@deepseek-ai/dsh-mcp-client`, add the same field to that server's row:

```yaml
- id: mcp-github
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: github
    transport: stdio
    command: npx
    args: ['-y', '@modelcontextprotocol/server-github']
    toolLoading: on-demand
```

With on-demand loading, the model receives a compact catalog and a server-specific `load_tools` tool. It loads only the tools needed for the current task before calling them.

## Verify

Dump the effective profile and confirm the server row contains:

```yaml
toolLoading: on-demand
```

Then start a new session and confirm the initial tool list contains the MCP loader and catalog rather than every server tool schema.
