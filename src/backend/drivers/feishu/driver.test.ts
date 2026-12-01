import test from "node:test"
import assert from "node:assert/strict"
import { DriverFeishu } from "./driver"
import { ClientFeishu } from "./util"
import type { DriverFeishuAddition, FeishuFile } from "./types"

const addition: DriverFeishuAddition = {
  app_id: "cli_test",
  app_secret: "test_secret",
}

function makeDriver() {
  const driver = new DriverFeishu(addition)
  // 替换 client 为 mock（不触网）
  const filesByFolder = new Map<string, FeishuFile[]>()
  let seq = 0
  const mk = (name: string, type: string, parent: string): FeishuFile => ({
    token: `tok-${++seq}`,
    name,
    type,
    size: type === "folder" ? 0 : 123,
    created_time: "1700000000",
    modified_time: "1700000100",
  })
  const client = {
    root: "root-token",
    getRootFolderToken: () => "root-token",
    listFiles: async (folderToken: string) => filesByFolder.get(folderToken) || [],
    createFolder: async (parentToken: string, name: string) => {
      const f = mk(name, "folder", parentToken)
      const list = filesByFolder.get(parentToken) || []
      list.push(f)
      filesByFolder.set(parentToken, list)
      return f.token
    },
    rename: async () => {},
    move: async () => {},
    copy: async () => {},
    remove: async () => {},
    downloadUrl: (t: string) => `https://open.feishu.cn/download/${t}`,
    downloadHeaders: () => ({ Authorization: "Bearer t-x" }),
    isOnlineDoc: (f: FeishuFile) => ["docx", "sheet", "bitable"].includes(f.type),
    uploadSmall: async () => {},
    uploadChunked: async () => {},
  }
  ;(driver as any).client = client
  ;(driver as any).pathCache = new Map()
  return { driver, filesByFolder, mk, client: client as unknown as ClientFeishu }
}

test("list at mount root lists files under the root folder token", async () => {
  const { driver, filesByFolder, mk } = makeDriver()
  filesByFolder.set("root-token", [mk("a.txt", "file", "root"), mk("sub", "folder", "root")])
  const items = await driver.list("/feishu", "/")
  assert.equal(items.length, 2)
  assert.deepEqual(
    items.map((i) => i.name),
    ["a.txt", "sub"],
  )
  const file = items[0]
  assert.equal(file.is_dir, false)
  assert.equal(file.size, 123)
  // 字符串秒 → ISO（NaN 回归）
  assert.equal(file.modified, new Date(1700000100 * 1000).toISOString())
})

test("resolveDirToken walks nested folders and caches", async () => {
  const { driver, filesByFolder, mk } = makeDriver()
  const sub = mk("sub", "folder", "root-token")
  filesByFolder.set("root-token", [sub])
  const deeper = mk("deep", "folder", sub.token)
  filesByFolder.set(sub.token, [deeper])

  const token1 = await (driver as any).resolveDirToken("/sub/deep")
  assert.equal(token1, deeper.token)
  // 命中缓存：清空 mock 数据后仍能解析
  const cache: Map<string, string> = (driver as any).pathCache
  assert.ok(cache.has("/sub/deep"))
  filesByFolder.clear()
  const token2 = cache.get("/sub/deep")
  assert.equal(token2, deeper.token)
})

test("resolveEntry finds files by name", async () => {
  const { driver, filesByFolder, mk } = makeDriver()
  const f = mk("hello.txt", "file", "root-token")
  filesByFolder.set("root-token", [f])
  const entry = await (driver as any).resolveEntry("/hello.txt")
  assert.ok(entry)
  assert.equal(entry.file.token, f.token)
  assert.equal((entry.file as FeishuFile).type, "file")
})

test("get on an online doc reports raw_url_error instead of a download url", async () => {
  const { driver, filesByFolder, mk } = makeDriver()
  filesByFolder.set("root-token", [mk("doc", "docx", "root")])
  const item = await driver.get("/feishu/doc", "/doc")
  assert.ok(item.raw_url_error)
  assert.equal(item.raw_url, "")
})

test("get on a regular file returns the proxied download url", async () => {
  const { driver, filesByFolder, mk } = makeDriver()
  filesByFolder.set("root-token", [mk("bin.dat", "file", "root")])
  const item = await driver.get("/feishu/bin.dat", "/bin.dat")
  assert.ok(item.raw_url?.includes("bin") || item.raw_url?.includes("download"))
  assert.ok(item.raw_url_headers?.Authorization)
})

test("put routes small uploads to upload_all and big ones to the chunked path", async () => {
  const { driver, client } = makeDriver()
  const calls: string[] = []
  ;(client as any).uploadSmall = async () => {
    calls.push("small")
  }
  ;(client as any).uploadChunked = async () => {
    calls.push("chunked")
  }
  await driver.put("/feishu/s.txt", "/s.txt", new Uint8Array(10))
  await driver.put(
    "/feishu/b.txt",
    "/b.txt",
    new Uint8Array(21 * 1024 * 1024),
  )
  assert.deepEqual(calls, ["small", "chunked"])
})

test("fileToItem maps string-epoch times to ISO (NaN regression)", async () => {
  const { driver } = makeDriver()
  const item = (driver as any).fileToItem({
    token: "t",
    name: "x",
    type: "file",
    size: 1,
    created_time: "1700000000",
    modified_time: "1700000100",
  } as FeishuFile)
  assert.equal(item.modified, new Date(1700000100 * 1000).toISOString())
  assert.ok(!item.modified.includes("NaN"))
})
