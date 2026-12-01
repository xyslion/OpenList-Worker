import { Hono } from "hono"
import { handleMcpJsonRpc } from "../internal/mcp/mcp"
import { timingSafeEqual, getJwtSecret } from "./middlewares"
import { checkAdminAuth } from "../pkg/utils"

export const mcpRouter = new Hono()

// MCP 端点鉴权：三选一
//   1. Authorization: Bearer <JWT>（管理员令牌，7 天过期）
//   2. X-OpenList-Key: <JWT_SECRET>（静态密钥，永不过期 —— MCP 客户端
//      无法自动续期，推荐用这个，与 cron 调度通道同一密钥来源）
//   3. 其它管理员凭据（静态 API token 等，走 checkAdminAuth）
async function mcpAuthMiddleware(c: any, next: () => Promise<void>) {
  const key = c.req.header("x-openlist-key")
  if (key) {
    const secret = await getJwtSecret(c)
    if (secret && timingSafeEqual(key, secret)) {
      await next()
      return
    }
    return c.json(
      { code: 401, message: "Unauthorized: invalid x-openlist-key", data: null },
      401,
    )
  }
  if (await checkAdminAuth(c)) {
    await next()
    return
  }
  return c.json(
    {
      code: 401,
      message: "Unauthorized admin privilege required",
      data: null,
    },
    401,
  )
}

mcpRouter.use("*", mcpAuthMiddleware)

mcpRouter.get("/sse", (c) => {
  c.header("Content-Type", "text/event-stream")
  c.header("Cache-Control", "no-cache")
  c.header("Connection", "keep-alive")

  return c.text(`event: endpoint\ndata: /api/mcp/messages\n\n`)
})

mcpRouter.post("/messages", async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const { method, id, params } = body

  if (!method) {
    return c.json(
      {
        jsonrpc: "2.0",
        error: { code: -32600, message: "Invalid Request" },
        id: id || null,
      },
      400,
    )
  }

  // JSON-RPC 通知（无 id）不该有响应体：按 MCP Streamable HTTP 规范回 202
  if (!("id" in body) || body.id === undefined || body.id === null) {
    return new Response(null, { status: 202 })
  }
  const responseRpc = await handleMcpJsonRpc(method, id, params, c.env)
  const status = responseRpc.error ? 404 : 200
  return c.json(responseRpc, status)
})
