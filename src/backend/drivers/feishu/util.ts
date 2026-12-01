import {
  DriverFeishuAddition,
  FeishuFile,
  FeishuListData,
  FeishuResp,
  FeishuTokenResp,
} from "./types"
import { FEISHU_ONLINE_TYPES } from "./types"

const BASE_URL = "https://open.feishu.cn"

/** tenant_access_token 有效期 2h，提前 5 分钟刷新 */
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000

/** 列目录分页大小（官方上限 100；文件夹单层最多 1500 节点） */
const PAGE_SIZE = 100

export class ClientFeishu {
  private appId: string
  private appSecret: string
  private rootFolderToken: string
  private orderBy: string
  private orderDirection: string

  private tenantToken = ""
  private tokenExpiresAt = 0
  private tokenPromise: Promise<void> | null = null

  constructor(addition: DriverFeishuAddition) {
    this.appId = addition.app_id || ""
    this.appSecret = addition.app_secret || ""
    this.rootFolderToken = (addition.root_folder_token || "").trim()
    this.orderBy = addition.order_by || ""
    this.orderDirection = addition.order_direction || ""
  }

  async init(): Promise<void> {
    if (!this.appId || !this.appSecret) {
      throw new Error("[Feishu] app_id and app_secret are required")
    }
    await this.ensureToken()
  }

  getRootFolderToken(): string {
    return this.rootFolderToken
  }

  private async ensureToken(): Promise<void> {
    if (this.tenantToken && Date.now() < this.tokenExpiresAt) return
    // 并发请求只刷一次
    if (!this.tokenPromise) {
      this.tokenPromise = this.refreshToken()
        .catch((e) => {
          this.tokenPromise = null
          throw e
        })
        .then(() => {
          this.tokenPromise = null
        })
    }
    await this.tokenPromise
  }

  private async refreshToken(): Promise<void> {
    const resp = await fetch(`${BASE_URL}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret }),
    })
    const data: FeishuTokenResp = await resp.json().catch(() => ({ code: -1 } as any))
    if (data.code !== 0 || !data.tenant_access_token) {
      throw new Error(`[Feishu] token refresh failed: ${data.code} ${data.msg || ""}`)
    }
    this.tenantToken = data.tenant_access_token
    const expire = data.expire || 7200
    this.tokenExpiresAt =
      Date.now() + Math.min(expire * 1000, TOKEN_TTL_MS) - TOKEN_REFRESH_MARGIN_MS
  }

  /** 飞书业务错误统一 {code, msg}；HTTP 层一般 200。401 类自动刷新重放一次 */
  private async request<T = any>(
    method: string,
    path: string,
    opts: { body?: any; raw?: boolean; retry?: boolean } = {},
  ): Promise<T> {
    await this.ensureToken()
    const { body, raw, retry = true } = opts
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.tenantToken}`,
    }
    let payload: string | undefined
    if (body !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8"
      payload = JSON.stringify(body)
    }
    const resp = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: payload,
    })
    if (resp.status === 401 && retry) {
      this.tokenExpiresAt = 0
      await this.ensureToken()
      return this.request<T>(method, path, { ...opts, retry: false })
    }
    if (raw) return resp as unknown as T
    const data: FeishuResp<T> = await resp.json().catch(() => ({ code: -1 } as any))
    if (data.code !== 0) {
      throw new Error(`[Feishu] ${path}: ${data.code} ${data.msg || ""}`)
    }
    return data.data as T
  }

  /** 列目录（拉全部分页） */
  async listFiles(folderToken: string): Promise<FeishuFile[]> {
    const all: FeishuFile[] = []
    let pageToken = ""
    do {
      const params = new URLSearchParams()
      params.set("page_size", String(PAGE_SIZE))
      if (folderToken) params.set("folder_token", folderToken)
      if (pageToken) params.set("page_token", pageToken)
      if (this.orderBy) params.set("order_by", this.orderBy)
      if (this.orderDirection) params.set("direction", this.orderDirection)
      const data = await this.request<FeishuListData>(
        "GET",
        `/open-apis/drive/v1/files?${params.toString()}`,
      )
      if (data?.files) all.push(...data.files)
      pageToken = data?.has_more && data.next_page_token ? data.next_page_token : ""
    } while (pageToken)
    return all
  }

  /** 创建文件夹，返回新 folder_token */
  async createFolder(parentToken: string, name: string): Promise<string> {
    const data = await this.request<{ token: string }>(
      "POST",
      "/open-apis/drive/v1/files/create_folder",
      {
        body: { name, folder_token: parentToken || "" },
      },
    )
    return data.token
  }

  /** 重命名：官方字段是 new_title，query 必须带 type */
  async rename(
    fileToken: string,
    newName: string,
    type: "file" | "folder",
  ): Promise<void> {
    await this.request(
      "PATCH",
      `/open-apis/drive/v1/files/${fileToken}?type=${type}`,
      { body: { new_title: newName } },
    )
  }

  /** 移动（文件同步；文件夹异步，官方不返回 task 给 v1 该端点） */
  async move(
    fileToken: string,
    type: "file" | "folder",
    targetFolderToken: string,
  ): Promise<void> {
    await this.request(
      "POST",
      `/open-apis/drive/v1/files/${fileToken}/move`,
      {
        body: { type, folder_token: targetFolderToken || "" },
      },
    )
  }

  /** 复制（官方不支持文件夹；folder_token 必须显式存在，空串=根目录） */
  async copy(fileToken: string, targetFolderToken: string, newName?: string): Promise<void> {
    const body: Record<string, any> = { type: "file", folder_token: targetFolderToken || "" }
    if (newName) body.name = newName
    await this.request("POST", `/open-apis/drive/v1/files/${fileToken}/copy`, { body })
  }

  /** 删除（文件夹异步） */
  async remove(fileToken: string, type: "file" | "folder"): Promise<void> {
    const params = new URLSearchParams({ type })
    await this.request("DELETE", `/open-apis/drive/v1/files/${fileToken}?${params.toString()}`)
  }

  /** 下载端点（流式、支持 Range；在线文档不适用） */
  downloadUrl(fileToken: string): string {
    return `${BASE_URL}/open-apis/drive/v1/files/${fileToken}/download`
  }

  downloadHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this.tenantToken}` }
  }

  /** 在线文档类型判断 */
  isOnlineDoc(f: FeishuFile): boolean {
    return FEISHU_ONLINE_TYPES.has(f.type)
  }

  /**
   * 上传文件到云空间（parent_type=explorer）。
   * ≤20MB 走 upload_all 单请求；更大走 files/v1 三步分片协议
   * （upload_prepare → upload_part×N → upload_finish，实测 block_size=4MiB）。
   */
  async uploadSmall(
    parentToken: string,
    fileName: string,
    content: Uint8Array,
  ): Promise<void> {
    await this.ensureToken()
    const form = new FormData()
    form.append("file_name", fileName)
    form.append("parent_type", "explorer")
    form.append("parent_node", parentToken)
    form.append("size", String(content.length))
    form.append("file", new Blob([content as BlobPart]), fileName)
    const resp = await fetch(`${BASE_URL}/open-apis/drive/v1/medias/upload_all`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.tenantToken}` },
      body: form,
    })
    const data: FeishuResp = await resp.json().catch(() => ({ code: -1 } as any))
    if (data.code !== 0) {
      throw new Error(`[Feishu] upload_all: ${data.code} ${data.msg || ""}`)
    }
  }

  /** 分片上传（>20MB）：prepare → part×N → finish。分片 4MiB（以 prepare 返回为准） */
  async uploadChunked(
    parentToken: string,
    fileName: string,
    content: Uint8Array,
  ): Promise<void> {
    await this.ensureToken()
    // 1. prepare（端点是 /files/ 前缀，不是 /medias/；parent_node 空串=根）
    const prep = await this.request<{
      upload_id: string
      block_num: number
      block_size: number
    }>("POST", "/open-apis/drive/v1/files/upload_prepare", {
      body: {
        file_name: fileName,
        parent_type: "explorer",
        parent_node: parentToken || "",
        size: content.length,
      },
    })
    const uploadId = prep.upload_id
    const blockSize = prep.block_size || 4 * 1024 * 1024
    // 2. 逐片上传（官方要求 multipart form：upload_id/seq/size/file；不支持并发，5 QPS）
    for (let seq = 0; seq < prep.block_num; seq++) {
      const start = seq * blockSize
      const end = Math.min(start + blockSize, content.length)
      const blob = new Blob([content.subarray(start, end) as BlobPart])
      const form = new FormData()
      form.append("upload_id", uploadId)
      form.append("seq", String(seq))
      form.append("size", String(end - start))
      form.append("file", blob)
      const resp = await fetch(`${BASE_URL}/open-apis/drive/v1/files/upload_part`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.tenantToken}` },
        body: form,
      })
      const data: FeishuResp = await resp.json().catch(() => ({ code: -1 } as any))
      if (data.code !== 0) {
        throw new Error(`[Feishu] upload_part seq=${seq}: ${data.code} ${data.msg || ""}`)
      }
    }
    // 3. finish
    await this.request("POST", "/open-apis/drive/v1/files/upload_finish", {
      body: { upload_id: uploadId, block_num: prep.block_num },
    })
  }
}
