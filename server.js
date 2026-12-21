import { createServer } from 'node:http'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { check, loadPlugins, MAX_ATTACHMENT_BYTES, openStore, token } from './store.js'
import { seed } from './demo.js'
import { createReminderPlugin } from './reminder-plugin.js'

const assets = new Map(Object.entries({
  '/': 'text/html', '/app.js': 'text/javascript', '/markdown.js': 'text/javascript', '/style.css': 'text/css',
  '/logo.svg': 'image/svg+xml', '/landscape.svg': 'image/svg+xml',
  '/manifest.webmanifest': 'application/manifest+json', '/sw.js': 'text/javascript'
}))

async function readBody(request) {
  check(request.headers['content-type'] === 'application/json', '需要 JSON 请求', 415)
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    check(size <= 1024 * 1024, '内容过长', 413)
    chunks.push(chunk)
  }
  let data
  try {
    data = JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    check(false, 'JSON 无效')
  }
  check(data && typeof data === 'object' && !Array.isArray(data))
  return data
}

async function readBinary(request, limit) {
  check(request.headers['content-type'] === 'application/octet-stream', '需要二进制流上传', 415)
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared)) check(declared <= limit, '附件大小不能超过 20 MB', 413)
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    check(size <= limit, '附件大小不能超过 20 MB', 413)
    chunks.push(chunk)
  }
  check(size > 0, '文件内容不能为空', 400)
  return Buffer.concat(chunks)
}

function decodeFilename(header) {
  check(typeof header === 'string' && header.trim(), '缺少文件名', 400)
  try {
    return decodeURIComponent(header.trim())
  } catch {
    check(false, '文件名编码无效', 400)
  }
}

function disposition(kind, filename) {
  const fallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || 'file'
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

export function createApp({ filename = ':memory:', demo = false, secure = false, setupKey = token(),
  uploadsDir, directory = fileURLToPath(new URL('./plugins/', import.meta.url)) } = {}) {
  const plugins = loadPlugins(directory)
  const reminderService = createReminderPlugin(true)
  const store = openStore(demo ? ':memory:' : filename, { uploadsDir, reminderService })
  if (demo) seed(store, plugins)
  let processing = false
  const processDue = async () => {
    if (processing) return
    processing = true
    try { await store.processDue() } catch (error) { console.error('提醒调度失败', error) }
    finally { processing = false }
  }
  processDue()
  const scheduler = setInterval(processDue, 15000)
  scheduler.unref?.()
  const empty = () => !store.get('SELECT id FROM users LIMIT 1')
  const attempts = new Map()

  function sessionUser(request) {
    const session = request.headers.cookie?.match(/(?:^|; *)tk=([a-f0-9]{64})(?:;|$)/)?.[1] || ''
    const user = store.get(`SELECT id,name,role FROM users JOIN sessions ON sessions.user=users.id
      WHERE token=? AND expires>? AND role!='disabled'`, session, Date.now())
    return { session, user }
  }

  async function route(request, response) {
    const url = new URL(request.url, 'http://localhost')
    const path = url.pathname
    const method = request.method
    const { session, user } = sessionUser(request)
    const uploadMatch = method === 'POST' && path.match(/^\/api\/records\/([1-9]\d*)\/attachments$/)
    if (uploadMatch) {
      check(user, '请重新登录', 401)
      const recordId = Number(uploadMatch[1])
      check(Number.isSafeInteger(recordId))
      const filename = decodeFilename(request.headers['x-filename'])
      const buffer = await readBinary(request, MAX_ATTACHMENT_BYTES)
      return store.addAttachment(user, plugins, recordId, filename, buffer)
    }
    const downloadMatch = method === 'GET' && path.match(/^\/api\/attachments\/([1-9]\d*)$/)
    if (downloadMatch) {
      check(user, '请重新登录', 401)
      const id = Number(downloadMatch[1])
      check(Number.isSafeInteger(id))
      const item = store.getAttachment(user, id)
      const preview = url.searchParams.get('preview') === '1'
      if (preview) {
        check(item.preview, '该文件类型不支持在线预览，请下载查看', 400)
        const contentType = item.preview === 'text' || item.preview === 'markdown'
          ? 'text/plain; charset=utf-8'
          : item.mime
        response.setHeader('Content-Type', contentType)
        response.setHeader('Content-Disposition', disposition('inline', item.name))
        response.setHeader('Content-Security-Policy', item.preview === 'pdf'
          ? "default-src 'none'; frame-ancestors 'self'"
          : "default-src 'none'; frame-ancestors 'none'")
      } else {
        response.setHeader('Content-Type', 'application/octet-stream')
        response.setHeader('Content-Disposition', disposition('attachment', item.name))
        response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
      }
      response.setHeader('Cache-Control', 'private, no-store')
      response.end(item.buffer)
      return null
    }
    const body = method === 'GET' ? {} : await readBody(request)
    const cookie = value => response.setHeader('Set-Cookie',
      `tk=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? 43200 : 0}${secure ? '; Secure' : ''}`)
    const action = `${method} ${path}`
    if (action === 'GET /api/state') {
      if (!user) return { setup: empty(), demo }
      return { user, demo, plugins: [...plugins.values()], records: store.list(user),
        members: store.all('SELECT id,name,role FROM users ORDER BY id'),
        logicPlugins: [reminderService.state()], unread: store.listNotifications(user, true).length }
    }
    if (action === 'POST /api/logout') {
      store.run('DELETE FROM sessions WHERE token=?', session)
      cookie('')
      return {}
    }
    if (action === 'POST /api/login' || action === 'POST /api/setup') {
      const address = request.socket.remoteAddress
      const now = Date.now()
      for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key)
      const rate = attempts.get(address) || { count: 0, until: now + 60000 }
      attempts.set(address, rate)
      check(++rate.count <= 20, '尝试次数过多，请稍后重试', 429)
      let id
      if (path === '/api/setup') {
        check(empty() && setupKey && body.key === setupKey, '初始化密钥错误或团队已存在', 403)
        id = await store.addUser({ ...body, role: 'admin' }, true)
      } else if (demo && body.demo === true) {
        id = 1
      } else {
        id = await store.authenticate(body)
      }
      attempts.delete(address)
      const key = token()
      store.run('DELETE FROM sessions WHERE token=? OR expires<=?', session, now)
      store.run('INSERT INTO sessions VALUES(?,?,?)', key, id, now + 43200000)
      cookie(key)
      return {}
    }
    check(user, '请重新登录', 401)
    const reminderMatch = path.match(/^\/api\/reminders(?:\/([1-9]\d*))?$/)
    if (reminderMatch) {
      const id = reminderMatch[1] ? Number(reminderMatch[1]) : null
      if (method === 'GET' && !id)
        return { reminders: store.listReminders(user, new URL(request.url, 'http://localhost').searchParams.get('status')) }
      if (method === 'POST' && !id) return { id: await store.createReminder(user, body) }
      check(id && Number.isSafeInteger(id), '提醒 ID 无效')
      if (method === 'PUT') return { id: await store.updateReminder(user, id, body) }
      if (method === 'DELETE') return { id: store.cancelReminder(user, id, body.version) }
    }
    const notificationMatch = path.match(/^\/api\/notifications(?:\/([1-9]\d*)\/read)?$/)
    if (notificationMatch) {
      const id = notificationMatch[1] ? Number(notificationMatch[1]) : null
      if (method === 'GET' && !id) {
        const query = new URL(request.url, 'http://localhost').searchParams
        const notifications = store.listNotifications(user, query.get('unread') === '1')
        return { notifications, unread: store.listNotifications(user, true).length }
      }
      if (method === 'PUT' && id) {
        store.markNotification(user, id)
        return { id }
      }
    }
    if (action === 'POST /api/notifications/read-all') {
      store.markNotification(user, null, true)
      return {}
    }
    if (action === 'POST /api/members') {
      check(user.role === 'admin', '仅管理员可添加成员', 403)
      return { id: await store.addUser(body) }
    }
    const member = path.match(/^\/api\/members\/([1-9]\d*)$/)
    if (method === 'PUT' && member) {
      const id = Number(member[1])
      check(user.role === 'admin' && id !== user.id, '只能由其他管理员调整角色', 403)
      check(['admin', 'editor', 'reader', 'disabled'].includes(body.role))
      check(Number.isSafeInteger(id) && store.get('SELECT id FROM users WHERE id=?', id), '成员不存在', 404)
      store.run('DELETE FROM sessions WHERE user=?', id)
      store.run('UPDATE users SET role=? WHERE id=?', body.role, id)
      return { id }
    }
    if (action === 'POST /api/records') {
      return { id: store.change(user, plugins.get(body.plugin), body, null, method) }
    }
    const match = path.match(/^\/api\/records\/([1-9]\d*)(\/favorite)?$/)
    if (match && (match[2] ? method === 'PUT' : ['PUT', 'DELETE'].includes(method))) {
      const id = Number(match[1])
      check(Number.isSafeInteger(id))
      store.change(user, plugins.get(body.plugin), body, id, match[2] ? 'favorite' : method)
      return { id }
    }
    const deleteAttachment = method === 'DELETE' && path.match(/^\/api\/attachments\/([1-9]\d*)$/)
    if (deleteAttachment) {
      const id = Number(deleteAttachment[1])
      check(Number.isSafeInteger(id))
      return store.removeAttachment(user, id)
    }
    check(false, '接口不存在', 404)
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    try {
      const path = request.url.split('?')[0]
      if (request.method === 'GET' && assets.has(path)) {
        const file = new URL(`./public${path === '/' ? '/index.html' : path}`, import.meta.url)
        const content = readFileSync(file)
        response.writeHead(200, { 'Content-Type': `${assets.get(path)}; charset=utf-8` })
        return response.end(content)
      }
      const result = await route(request, response)
      if (result === null) return
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.end(JSON.stringify(result))
    } catch (error) {
      if (!error.status) console.error(error)
      response.statusCode = error.status || 500
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.end(JSON.stringify({ error: error.status ? error.message : '服务器内部错误' }))
    }
  })
  server.on('close', async () => { clearInterval(scheduler); await reminderService.close(); store.close() })
  return { server, setupKey: empty() ? setupKey : null, processDue }
}

if (import.meta.main) {
  const demo = process.argv.includes('--demo')
  if (!demo) mkdirSync('data', { recursive: true })
  const { server, setupKey } = createApp({
    filename: 'data/team.db', demo, secure: process.env.SECURE_COOKIE === '1'
  })
  const host = demo ? '127.0.0.1' : process.env.HOST || '0.0.0.0'
  server.listen(Number(process.env.PORT || 18320), host, () => {
    console.log(`TeamKnowledge http://${host}:${server.address().port}/`)
    if (setupKey) console.log(`首次初始化密钥 ${setupKey}`)
    if (demo) console.log('演示模式 · 重启后清空')
  })
}
