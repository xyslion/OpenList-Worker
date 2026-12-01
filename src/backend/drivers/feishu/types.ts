// 飞书云空间（Feishu / Lark Drive）驱动类型定义
// API: https://open.feishu.cn/document/server-docs/docs/drive-v1/overview
// 认证: 自建应用 tenant_access_token（app_id + app_secret）

export interface DriverFeishuAddition {
  /** 自建应用 app_id（cli_xxx） */
  app_id: string
  /** 自建应用 app_secret */
  app_secret: string
  /** 根目录 folder_token（空 = 我的空间根目录） */
  root_folder_token?: string
  /** 列表排序字段 */
  order_by?: string
  /** asc | desc */
  order_direction?: string
}

export interface FeishuFile {
  /** 文件/文件夹 token */
  token: string
  name: string
  /** 字节；在线文档（docx/sheet 等）为 0 */
  size: number
  /** "file" | "folder" | "docx" | "sheet" | "bitable" | "slides" | ... */
  type: string
  url?: string
  created_time?: string
  modified_time?: string
  owner_id?: string
}

export interface FeishuListData {
  files?: FeishuFile[]
  has_more?: boolean
  next_page_token?: string
}

export interface FeishuTokenResp {
  code: number
  msg?: string
  tenant_access_token?: string
  expire?: number
}

/** 飞书业务错误统一包裹在 code/msg（HTTP 仍 200） */
export interface FeishuResp<T = any> {
  code: number
  msg?: string
  data?: T
}

/** 在线文档类型：files 列表里可见，但 download 端点不可用（需走 export） */
export const FEISHU_ONLINE_TYPES = new Set([
  "doc",
  "docx",
  "sheet",
  "bitable",
  "slides",
  "mindnote",
  "docx_block",
])
