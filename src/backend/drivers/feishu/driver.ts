// 飞书云空间驱动（Feishu / Lark Drive）
// 自建应用 tenant_access_token 认证；下载走服务端代理
// （raw_url_headers 携带 Authorization，isAuthBoundDownload 自动强制代理）。
import {
  StorageDriver,
  FileItem,
  calcFileType,
} from "../../internal/driver/base"
import { DriverFeishuAddition, FeishuFile } from "./types"
import { ClientFeishu } from "./util"

export class DriverFeishu implements StorageDriver {
  private client: ClientFeishu
  private pathCache = new Map<string, string>()

  constructor(addition: DriverFeishuAddition) {
    this.client = new ClientFeishu(addition)
  }

  async init(): Promise<void> {
    await this.client.init()
  }

  private fileToItem(f: FeishuFile): FileItem {
    const isDir = f.type === "folder"
    // 飞书 API 返回的 created_time/modified_time 是字符串形式的 Unix 秒；
    // 前端用 new Date(value) 解析，字符串秒会得到 Invalid Date（显示 NaN），
    // 必须转成 ISO 8601。毫秒值（13 位）也兼容处理。
    const toIso = (v?: string | number): string => {
      if (!v) return ""
      const n = Number(v)
      if (!Number.isFinite(n) || n <= 0) return ""
      const ms = n > 1e12 ? n : n * 1000
      return new Date(ms).toISOString()
    }
    return {
      name: f.name,
      size: f.size || 0,
      is_dir: isDir,
      modified: toIso(f.modified_time) || new Date().toISOString(),
      created: toIso(f.created_time) || undefined,
      sign: "",
      type: calcFileType(f.name, isDir),
      raw_url: "",
    }
  }

  async list(_virtualPath: string, physicalPath: string): Promise<FileItem[]> {
    const dirToken = await this.resolveDirToken(physicalPath)
    const files = await this.client.listFiles(dirToken)
    return files.map((f) => this.fileToItem(f))
  }

  async get(_virtualPath: string, physicalPath: string): Promise<FileItem> {
    const entry = await this.resolveEntry(physicalPath)
    if (!entry) return this.unknownItem(physicalPath)
    const item = this.fileToItem(entry.file)
    if (item.is_dir) return item
    if (this.client.isOnlineDoc(entry.file)) {
      // 在线文档（docx/sheet/bitable/slides）无 download 端点，需 export API，首版不支持
      item.raw_url_error = `[Feishu] online document '${entry.file.type}' requires the export API (not supported yet)`
      return item
    }
    item.raw_url = this.client.downloadUrl(entry.file.token)
    item.raw_url_headers = this.client.downloadHeaders()
    return item
  }

  async mkdir(_virtualPath: string, physicalPath: string): Promise<void> {
    const parts = physicalPath.split("/").filter(Boolean)
    const name = parts.pop() || "new_folder"
    const parentPath = "/" + parts.join("/")
    const parentToken = await this.resolveDirToken(parentPath)
    await this.client.createFolder(parentToken, name)
    this.pathCache.clear()
  }

  async rename(
    _virtualPath: string,
    physicalPath: string,
    newName: string,
  ): Promise<void> {
    const entry = await this.resolveEntry(physicalPath)
    if (!entry) throw new Error(`[Feishu] '${physicalPath}' not found`)
    await this.client.rename(
      entry.file.token,
      newName,
      entry.file.type === "folder" ? "folder" : "file",
    )
    this.pathCache.clear()
  }

  async remove(
    _virtualPath: string,
    physicalPath: string,
    _names: string[],
  ): Promise<void> {
    const entry = await this.resolveEntry(physicalPath)
    if (!entry) throw new Error(`[Feishu] '${physicalPath}' not found`)
    await this.client.remove(entry.file.token, entry.file.type === "folder" ? "folder" : "file")
    this.pathCache.clear()
  }

  async move(
    _srcDir: string,
    _dstDir: string,
    _names: string[],
    srcPhysical: string,
    dstPhysical: string,
  ): Promise<void> {
    const entry = await this.resolveEntry(srcPhysical)
    if (!entry) throw new Error(`[Feishu] '${srcPhysical}' not found`)
    const parentPath =
      dstPhysical.split("/").filter(Boolean).slice(0, -1).join("/") || "/"
    const dstToken = await this.resolveDirToken(parentPath)
    await this.client.move(
      entry.file.token,
      entry.file.type === "folder" ? "folder" : "file",
      dstToken,
    )
    this.pathCache.clear()
  }

  async copy(
    _srcDir: string,
    _dstDir: string,
    _names: string[],
    srcPhysical: string,
    dstPhysical: string,
  ): Promise<void> {
    const entry = await this.resolveEntry(srcPhysical)
    if (!entry) throw new Error(`[Feishu] '${srcPhysical}' not found`)
    if (entry.file.type === "folder") {
      throw new Error("[Feishu] folder copy is not supported by the API")
    }
    const parentPath =
      dstPhysical.split("/").filter(Boolean).slice(0, -1).join("/") || "/"
    const dstToken = await this.resolveDirToken(parentPath)
    const newName = dstPhysical.split("/").filter(Boolean).pop() || entry.file.name
    await this.client.copy(entry.file.token, dstToken, newName)
  }

  async put(virtualPath: string, physicalPath: string, content: Uint8Array): Promise<void> {
    const parts = physicalPath.split("/").filter(Boolean)
    const name = parts.pop()
    if (!name) throw new Error("[Feishu] invalid upload path")
    const parentPath = "/" + parts.join("/")
    const parentToken = await this.resolveDirToken(parentPath)
    if (content.length <= 20 * 1024 * 1024) {
      await this.client.uploadSmall(parentToken, name, content)
    } else {
      await this.client.uploadChunked(parentToken, name, content)
    }
    this.pathCache.clear()
  }

  /** 物理路径 → folder_token（逐级解析 + 缓存） */
  private async resolveDirToken(physicalPath: string): Promise<string> {
    const clean = physicalPath.split("/").filter(Boolean).join("/")
    if (!clean) return this.client.getRootFolderToken()
    if (this.pathCache.has(clean)) return this.pathCache.get(clean)!

    const parts = clean.split("/")
    let currentToken = this.client.getRootFolderToken()
    for (let i = 0; i < parts.length; i++) {
      const files = await this.client.listFiles(currentToken)
      const target = files.find((f) => f.type === "folder" && f.name === parts[i])
      if (!target) throw new Error(`[Feishu] Directory '${parts[i]}' not found`)
      currentToken = target.token
      const subPath = "/" + parts.slice(0, i + 1).join("/")
      this.pathCache.set(subPath, currentToken)
    }
    return currentToken
  }

  /** 物理路径 → 条目（任意类型）；找不到返回 null */
  private async resolveEntry(
    physicalPath: string,
  ): Promise<{ file: FeishuFile; parentToken: string } | null> {
    const parts = physicalPath.split("/").filter(Boolean)
    const name = parts[parts.length - 1]
    const parentPath = "/" + parts.slice(0, -1).join("/")
    const parentToken = await this.resolveDirToken(parentPath)
    const files = await this.client.listFiles(parentToken)
    const file = files.find((f) => f.name === name)
    if (!file) return null
    return { file, parentToken }
  }

  private unknownItem(physicalPath: string): FileItem {
    const name = physicalPath.split("/").filter(Boolean).pop() || "root"
    return {
      name,
      size: 0,
      is_dir: false,
      modified: new Date().toISOString(),
      sign: "",
      type: 0,
      raw_url: "",
      raw_url_error: "[Feishu] entry not found",
    }
  }
}
