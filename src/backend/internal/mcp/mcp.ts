export interface McpTool {
  name: string
  description: string
  inputSchema: any
}

export interface McpResource {
  uri: string
  name: string
  mimeType: string
  description: string
}

export interface McpPrompt {
  name: string
  description: string
  arguments: Array<{ name: string; description: string; required: boolean }>
}

export function listMcpTools(): McpTool[] {  return [
    {
      name: "list_files",
      description: "List files and directories in OpenList storage",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Storage mount path" },
        },
      },
    },
    {
      name: "get_system_info",
      description: "Fetch server hardware and storage metrics",
      inputSchema: { type: "object", properties: {} },
    },
  ]
}

export function listMcpResources(): McpResource[] {
  return [
    {
      uri: "openlist://storage/metrics",
      name: "Storage Metrics",
      mimeType: "application/json",
      description: "Current storage metrics of OpenList",
    },
  ]
}

export function listMcpPrompts(): McpPrompt[] {
  return [
    {
      name: "summarize_directory",
      description: "Prompt to summarize contents of a folder",
      arguments: [
        { name: "path", description: "The folder path", required: true },
      ],
    },
  ]
}

/** 实际执行 MCP 工具调用（与 Go server/mcp 对齐，聚焦 list_files / get_system_info） */
async function handleToolCall(
  id: any,
  name: string,
  args: Record<string, any>,
  env?: any,
): Promise<any> {
  try {
    if (name === "list_files") {
      const { listItems } = await import("../op/storage")
      const path = (args?.path || "/") as string
      const { content, provider } = await listItems(path)
      const files = content.map((f) => ({
        name: f.name,
        size: f.size,
        is_dir: f.is_dir,
        modified: f.modified,
      }))
      return {
        jsonrpc: "2.0",
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({ path, provider, files }, null, 2),
            },
          ],
          isError: false,
        },
        id,
      }
    }
    if (name === "get_system_info") {
      const { getDb } = await import("../model/db")
      const db = await getDb(env)
      return {
        jsonrpc: "2.0",
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  storages: db?.storages?.length ?? 0,
                  users: db?.users?.length ?? 0,
                  metas: db?.metas?.length ?? 0,
                  shares: db?.shares?.length ?? 0,
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        },
        id,
      }
    }
    return {
      jsonrpc: "2.0",
      error: { code: -32602, message: `Unknown tool: ${name}` },
      id,
    }
  } catch (e: any) {
    return {
      jsonrpc: "2.0",
      result: {
        content: [{ type: "text", text: String(e?.message || e) }],
        isError: true,
      },
      id,
    }
  }
}

export async function handleMcpJsonRpc(
  method: string,
  id: any,
  params: any,
  env?: any,
): Promise<any> {
  switch (method) {
    case "server/discover":
      // MCP 2026-07-28 协议（opencode 2.4+ 等 effect-ai 客户端用）：连接探针。
      // 之前没实现，opencode 直接报 "Version negotiation failed"。
      return {
        jsonrpc: "2.0",
        result: {
          supportedVersions: ["2026-07-28", "2025-06-18", "2025-03-26"],
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
          },
          ttlMs: 300000,
          cacheScope: "public",
          instructions:
            "OpenList file storage. Tools: list_files(path) lists a directory; get_system_info() returns storage/user/share counts.",
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "openlist",
              version: "4.2.3",
            },
          },
          resultType: "complete",
        },
        id,
      }
    case "initialize":
      // 标准 MCP 握手（Streamable HTTP / SSE 客户端都会先发 initialize）：
      // 之前缺这个方法，opencode / Claude 等标准客户端连接时直接 404
      // "Method not found"，导致 mcp connect failed。按协议回显能力即可。
      return {
        jsonrpc: "2.0",
        result: {
          protocolVersion: params?.protocolVersion || "2025-03-26",
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: { name: "openlist", version: "4.2.3" },
        },
        id,
      }
    case "ping":
      return { jsonrpc: "2.0", result: {}, id }
    case "notifications/initialized":
    case "notifications/cancelled":
      // 通知无需响应；返回 202 语义的空结果，避免客户端把 404 当错误
      return { jsonrpc: "2.0", result: {}, id }
    case "tools/list":
      return {
        jsonrpc: "2.0",
        result: {
          tools: listMcpTools(),
          ttlMs: 60000,
          cacheScope: "public",
          resultType: "complete",
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "openlist",
              version: "4.2.3",
            },
          },
        },
        id,
      }
    case "tools/call": {
      const name = params?.name as string
      const args = (params?.arguments || {}) as Record<string, any>
      if (!name) {
        return {
          jsonrpc: "2.0",
          error: { code: -32602, message: "Missing tool name" },
          id,
        }
      }
      return handleToolCall(id, name, args, env).then((r: any) => ({
        ...r,
        result:
          r.result && !r.error
            ? {
                ...r.result,
                ttlMs: 0,
                cacheScope: "public",
                resultType: "complete",
                _meta: {
                  "io.modelcontextprotocol/serverInfo": {
                    name: "openlist",
                    version: "4.2.3",
                  },
                },
              }
            : r.result,
      }))
    }
    case "resources/list":
      return {
        jsonrpc: "2.0",
        result: {
          resources: listMcpResources(),
          ttlMs: 60000,
          cacheScope: "public",
          resultType: "complete",
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "openlist",
              version: "4.2.3",
            },
          },
        },
        id,
      }
    case "prompts/list":
      return {
        jsonrpc: "2.0",
        result: {
          prompts: listMcpPrompts(),
          ttlMs: 60000,
          cacheScope: "public",
          resultType: "complete",
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "openlist",
              version: "4.2.3",
            },
          },
        },
        id,
      }
    default:
      return {
        jsonrpc: "2.0",
        error: { code: -32601, message: "Method not found" },
        id,
      }
  }
}
