import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'

const derive = promisify(scrypt)
export const token = () => randomBytes(32).toString('hex')
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_ATTACHMENTS_PER_RECORD = 20

const ATTACHMENT_TYPES = new Map(Object.entries({
  '.png': { mime: 'image/png', preview: 'image' },
  '.jpg': { mime: 'image/jpeg', preview: 'image' },
  '.jpeg': { mime: 'image/jpeg', preview: 'image' },
  '.gif': { mime: 'image/gif', preview: 'image' },
  '.webp': { mime: 'image/webp', preview: 'image' },
  '.bmp': { mime: 'image/bmp', preview: 'image' },
  '.pdf': { mime: 'application/pdf', preview: 'pdf' },
  '.md': { mime: 'text/markdown', preview: 'markdown' },
  '.markdown': { mime: 'text/markdown', preview: 'markdown' },
  '.txt': { mime: 'text/plain', preview: 'text' },
  '.csv': { mime: 'text/csv', preview: 'text' },
  '.json': { mime: 'application/json', preview: 'text' },
  '.yaml': { mime: 'text/plain', preview: 'text' },
  '.yml': { mime: 'text/plain', preview: 'text' },
  '.toml': { mime: 'text/plain', preview: 'text' },
  '.ini': { mime: 'text/plain', preview: 'text' },
  '.log': { mime: 'text/plain', preview: 'text' },
  '.tex': { mime: 'text/plain', preview: 'text' },
  '.sql': { mime: 'text/plain', preview: 'text' },
  '.css': { mime: 'text/plain', preview: 'text' },
  '.doc': { mime: 'application/msword', preview: null },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', preview: null },
  '.xls': { mime: 'application/vnd.ms-excel', preview: null },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', preview: null },
  '.ppt': { mime: 'application/vnd.ms-powerpoint', preview: null },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', preview: null },
  '.odt': { mime: 'application/vnd.oasis.opendocument.text', preview: null },
  '.ods': { mime: 'application/vnd.oasis.opendocument.spreadsheet', preview: null },
  '.odp': { mime: 'application/vnd.oasis.opendocument.presentation', preview: null },
  '.rtf': { mime: 'application/rtf', preview: null },
  '.epub': { mime: 'application/epub+zip', preview: null },
  '.zip': { mime: 'application/zip', preview: null },
  '.tar': { mime: 'application/x-tar', preview: null },
  '.gz': { mime: 'application/gzip', preview: null },
  '.7z': { mime: 'application/x-7z-compressed', preview: null },
  '.rar': { mime: 'application/vnd.rar', preview: null },
  '.mp3': { mime: 'audio/mpeg', preview: null },
  '.wav': { mime: 'audio/wav', preview: null },
  '.m4a': { mime: 'audio/mp4', preview: null }
}))

export function attachmentSpec(filename) {
  check(typeof filename === 'string', '文件名无效')
  check(!/[\x00-\x1f\x7f]/.test(filename), '文件名包含非法字符')
  const name = basename(filename.replaceAll('\\', '/')).trim()
  check(name && name !== '.' && name !== '..' && name.length <= 120, '文件名无效或过长')
  const ext = extname(name).toLowerCase()
  const type = ATTACHMENT_TYPES.get(ext)
  check(type, '不支持的文件类型，请上传常见文档、图片、PDF、文本或压缩包')
  return { name, mime: type.mime, preview: type.preview }
}

function previewKind(filename) {
  return ATTACHMENT_TYPES.get(extname(filename).toLowerCase())?.preview || null
}

export function check(condition, message = '输入格式有误', status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}

export function text(value, max, required = true) {
  check(typeof value === 'string' && value.length <= max && (!required || value.trim()))
  return value.trim()
}

function fieldValue(field, raw, members) {
  const required = !!field.required
  if (field.type === 'checkbox') return raw === true || raw === 'on' || raw === 'true'
  if (field.type === 'number') {
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
      check(!required, `必填字段「${field.label}」不能为空`)
      return null
    }
    const value = typeof raw === 'number' ? raw : Number(String(raw).trim())
    check(Number.isFinite(value), `字段「${field.label}」需要数字`)
    if (field.min !== undefined) check(value >= field.min, `字段「${field.label}」不能小于 ${field.min}`)
    if (field.max !== undefined) check(value <= field.max, `字段「${field.label}」不能大于 ${field.max}`)
    return value
  }
  if (field.type === 'text' || field.type === 'textarea') {
    return text(raw ?? '', field.type === 'textarea' ? 30000 : 200, required)
  }
  const value = text(raw ?? '', field.type === 'date' ? 10 : 40, required)
  if (!value) return ''
  if (field.type === 'date') {
    check(/^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
      && new Date(value).toISOString().startsWith(value), '日期无效')
  } else if (field.source === 'members') {
    check(members && members.has(value), `字段「${field.label}」需选择有效成员`)
  } else {
    check(field.options.includes(value), `字段「${field.label}」选项无效`)
  }
  return value
}

export const fieldTypes = ['text', 'textarea', 'number', 'date', 'select', 'checkbox']
export const fieldRoles = { due: 'date', priority: 'select', status: 'select' }

export function loadPlugins(directory) {
  const plugins = new Map()
  const validKey = key => typeof key === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(key)
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.json')) continue
    const plugin = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    check(validKey(plugin.id) && !plugins.has(plugin.id), `插件 ID 无效或重复 ${file}`)
    text(plugin.name, 24)
    check([undefined, true, false].includes(plugin.attachments), `插件附件配置无效 ${file}`)
    check(Array.isArray(plugin.fields) && plugin.fields.length && plugin.fields.length <= 20)
    const keys = new Set()
    for (const field of plugin.fields) {
      check(validKey(field.key) && !keys.has(field.key), `字段无效或重复 ${file}`)
      keys.add(field.key)
      text(field.label, 40)
      for (const flag of ['required', 'multiline']) check([undefined, true, false].includes(field[flag]))
      check([undefined, 'text', 'markdown'].includes(field.format), `字段格式无效 ${file}`)
      check(field.format !== 'markdown' || field.multiline === true, `Markdown 字段必须开启 multiline ${file}`)
      check(field.type === undefined || fieldTypes.includes(field.type), `字段类型无效 ${file}`)
      field.type = field.type || (field.multiline ? 'textarea' : 'text')
      check(field.source === undefined || (field.source === 'members' && field.type === 'select'),
        `字段来源无效 ${file}`)
      check(field.role === undefined || Object.hasOwn(fieldRoles, field.role), `字段角色无效 ${file}`)
      if (field.role !== undefined) check(field.type === fieldRoles[field.role], `字段角色与类型不匹配 ${file}`)
      if (field.type === 'select') {
        if (field.source === 'members') {
          check(field.options === undefined, `来源字段不得配置选项 ${file}`)
        } else {
          check(Array.isArray(field.options) && field.options.length > 0 && field.options.length <= 20,
            `下拉字段需 1–20 个选项 ${file}`)
          field.options = field.options.map(option => text(option, 40))
          check(new Set(field.options).size === field.options.length, `下拉选项重复 ${file}`)
        }
      } else {
        check(field.options === undefined, `仅下拉字段可配置选项 ${file}`)
      }
      if (field.type === 'number') {
        for (const bound of ['min', 'max']) {
          if (field[bound] !== undefined) check(Number.isFinite(field[bound]), `数值范围无效 ${file}`)
        }
        if (field.min !== undefined && field.max !== undefined) check(field.min <= field.max, `数值范围无效 ${file}`)
        if (field.step !== undefined) check(Number.isFinite(field.step) && field.step > 0, `步长无效 ${file}`)
      } else {
        check(['min', 'max', 'step'].every(key => field[key] === undefined), `仅数字字段可配置范围 ${file}`)
      }
    }
    for (const field of plugin.fields) {
      if (field.showWhen === undefined) continue
      check(field.showWhen && typeof field.showWhen === 'object' && !Array.isArray(field.showWhen),
        `联动配置无效 ${file}`)
      const reference = field.showWhen.key
      check(typeof reference === 'string' && keys.has(reference) && reference !== field.key,
        `联动字段无效 ${file}`)
      check(field.showWhen.equals === undefined
        || ['string', 'number', 'boolean'].includes(typeof field.showWhen.equals), `联动值无效 ${file}`)
      if (field.showWhen.equals === undefined) field.showWhen.equals = true
    }
    plugins.set(plugin.id, plugin)
  }
  return plugins
}

export function openStore(filename, { uploadsDir, reminderService, push } = {}) {
  const database = new DatabaseSync(filename)
  const memory = filename === ':memory:'
  const blobs = memory ? new Map() : null
  const storageDir = memory ? null : (uploadsDir || join(dirname(filename), 'uploads'))
  database.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users(
      id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, role TEXT NOT NULL, salt TEXT, hash BLOB
    );
    CREATE TABLE IF NOT EXISTS sessions(
      token TEXT PRIMARY KEY, user INTEGER REFERENCES users, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records(
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER REFERENCES users, plugin TEXT NOT NULL,
      title TEXT NOT NULL, date TEXT NOT NULL, tags TEXT NOT NULL, fields TEXT NOT NULL,
      access TEXT NOT NULL, version INTEGER DEFAULT 1, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS favorites(
      user INTEGER REFERENCES users, record INTEGER REFERENCES records ON DELETE CASCADE,
      PRIMARY KEY(user,record)
    );
    CREATE TABLE IF NOT EXISTS attachments(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record INTEGER NOT NULL REFERENCES records ON DELETE CASCADE,
      owner INTEGER REFERENCES users,
      name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
      storage_key TEXT NOT NULL UNIQUE, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders(
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES users,
      title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', timezone TEXT NOT NULL,
      recurrence TEXT NOT NULL, weekdays TEXT NOT NULL DEFAULT '[]', local_at TEXT NOT NULL,
      ends_at INTEGER, next_at INTEGER NOT NULL, record INTEGER REFERENCES records ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1,
      created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status,next_at);
    CREATE INDEX IF NOT EXISTS reminders_owner ON reminders(owner,status,next_at);
    CREATE TABLE IF NOT EXISTS reminder_fires(
      id INTEGER PRIMARY KEY AUTOINCREMENT, reminder INTEGER NOT NULL REFERENCES reminders ON DELETE CASCADE,
      scheduled_at INTEGER NOT NULL, fired_at INTEGER NOT NULL, notification INTEGER,
      UNIQUE(reminder,scheduled_at)
    );
    CREATE TABLE IF NOT EXISTS notifications(
      id INTEGER PRIMARY KEY AUTOINCREMENT, recipient INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
      target_type TEXT, target_id INTEGER, dedupe_key TEXT NOT NULL UNIQUE,
      created INTEGER NOT NULL, read_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS notifications_recipient ON notifications(recipient,read_at,created);
    CREATE TABLE IF NOT EXISTS notification_outbox(
      id INTEGER PRIMARY KEY AUTOINCREMENT, notification INTEGER NOT NULL REFERENCES notifications ON DELETE CASCADE,
      channel TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL, last_error_code TEXT, sent_at INTEGER,
       UNIQUE(notification,channel)
    );
  `)
  const run = (sql, ...args) => database.prepare(sql).run(...args)
  const get = (sql, ...args) => database.prepare(sql).get(...args)
  const all = (sql, ...args) => database.prepare(sql).all(...args)

  function writeBlob(key, buffer) {
    if (memory) {
      blobs.set(key, Buffer.from(buffer))
      return
    }
    mkdirSync(storageDir, { recursive: true })
    writeFileSync(join(storageDir, key), buffer)
  }

  function readBlob(key) {
    if (memory) return blobs.get(key) || null
    try {
      return readFileSync(join(storageDir, key))
    } catch {
      return null
    }
  }

  function deleteBlob(key) {
    if (memory) {
      blobs.delete(key)
      return
    }
    rmSync(join(storageDir, key), { force: true })
  }

  async function addUser({ name, password, role }, initial = false) {
    name = text(name, 32)
    check(['admin', 'editor', 'reader'].includes(role))
    check(typeof password === 'string' && password.trim().length >= 10 && password.length <= 128,
      '密码需要 10 至 128 个字符')
    const salt = token()
    const hash = await derive(password, salt, 64)
    const result = run(`INSERT INTO users(name,role,salt,hash)
      SELECT ?,?,?,? WHERE ?=0 OR NOT EXISTS(SELECT 1 FROM users)
      ON CONFLICT(name) DO NOTHING`, name, role, salt, hash, Number(initial))
    check(result.changes, initial ? '团队已经初始化' : '成员名已存在', 409)
    return result.lastInsertRowid
  }

  async function authenticate({ name, password }) {
    const user = get('SELECT * FROM users WHERE name=?', text(name, 32))
    check(typeof password === 'string' && password.length <= 128)
    const hash = await derive(password, user?.salt || token(), 64)
    check(user?.hash && user.role !== 'disabled' && timingSafeEqual(user.hash, hash), '成员名或密码错误', 401)
    return user.id
  }

  function list(user) {
    const byRecord = new Map()
    for (const item of all(`SELECT attachments.id, attachments.record, attachments.name, attachments.mime,
        attachments.size, attachments.created
      FROM attachments JOIN records ON records.id=attachments.record
      WHERE records.owner=? OR records.access!='private'
      ORDER BY attachments.created ASC, attachments.id ASC`, user.id)) {
      const items = byRecord.get(item.record) || []
      items.push({
        id: item.id, name: item.name, mime: item.mime, size: item.size,
        created: item.created, preview: previewKind(item.name)
      })
      byRecord.set(item.record, items)
    }
    return all(`SELECT records.*, users.name AS author, favorites.user IS NOT NULL AS favorite
      FROM records JOIN users ON users.id=records.owner
      LEFT JOIN favorites ON favorites.record=records.id AND favorites.user=?
      WHERE records.owner=? OR access!='private' ORDER BY updated DESC,records.id DESC`, user.id, user.id)
      .map(row => ({
        ...row, fields: JSON.parse(row.fields), tags: JSON.parse(row.tags),
        attachments: byRecord.get(row.id) || [],
        editable: user.role !== 'reader' && (row.owner === user.id || row.access === 'edit')
      }))
  }

  function reminderView(row) {
    return { ...row, weekdays: JSON.parse(row.weekdays), editable: true }
  }

  function listReminders(user, status) {
    check(!status || ['active', 'completed', 'cancelled'].includes(status), '提醒状态无效')
    const rows = all(`SELECT reminders.*, records.title AS record_title
      FROM reminders LEFT JOIN records ON records.id=reminders.record
      WHERE reminders.owner=? ${status ? 'AND reminders.status=?' : ''}
      ORDER BY reminders.next_at DESC, reminders.id DESC`, ...(status ? [user.id, status] : [user.id]))
    return rows.map(reminderView)
  }

  function reminder(user, id) {
    const row = get(`SELECT reminders.*, records.title AS record_title
      FROM reminders LEFT JOIN records ON records.id=reminders.record
      WHERE reminders.id=? AND reminders.owner=?`, id, user.id)
    check(row, '提醒不存在', 404)
    return row
  }

  function validateReminderRecord(user, recordId) {
    if (recordId === undefined || recordId === null || recordId === '') return null
    check(Number.isSafeInteger(Number(recordId)), '关联记录无效')
    const record = get('SELECT id FROM records WHERE id=? AND (owner=? OR access!=?)', Number(recordId), user.id, 'private')
    check(record, '关联记录不存在或不可见', 404)
    return record.id
  }

  async function createReminder(user, body, now = Date.now()) {
    check(user.role !== 'reader', '只读成员无法创建提醒', 403)
    const input = await reminderService.call('prepare', body, now)
    const record = validateReminderRecord(user, body.record)
    const result = run(`INSERT INTO reminders(owner,title,note,timezone,recurrence,weekdays,local_at,ends_at,next_at,record,created,updated)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, user.id, input.title, input.note, input.timezone, input.recurrence,
      JSON.stringify(input.weekdays), input.localAt, input.endsAt, input.nextAt, record, now, now)
    return result.lastInsertRowid
  }

  async function updateReminder(user, id, body, now = Date.now()) {
    check(user.role !== 'reader', '只读成员无法修改提醒', 403)
    const current = reminder(user, id)
    check(current.version === body.version, '提醒已更新，请重新打开后再操作', 409)
    const input = await reminderService.call('prepare', body, now)
    const record = validateReminderRecord(user, body.record)
    run(`UPDATE reminders SET title=?,note=?,timezone=?,recurrence=?,weekdays=?,local_at=?,ends_at=?,next_at=?,record=?,status='active',updated=?,version=version+1 WHERE id=?`,
      input.title, input.note, input.timezone, input.recurrence, JSON.stringify(input.weekdays), input.localAt,
      input.endsAt, input.nextAt, record, now, id)
    return id
  }

  function cancelReminder(user, id, version, now = Date.now()) {
    check(user.role !== 'reader', '只读成员无法取消提醒', 403)
    const current = reminder(user, id)
    check(current.version === version, '提醒已更新，请重新打开后再操作', 409)
    check(current.status === 'active', '提醒已经结束')
    run(`UPDATE reminders SET status='cancelled',updated=?,version=version+1 WHERE id=?`, now, id)
    return id
  }

  function listNotifications(user, unread = false) {
    const rows = all(`SELECT * FROM notifications WHERE recipient=? ${unread ? 'AND read_at IS NULL' : ''}
      ORDER BY created DESC,id DESC LIMIT 100`, user.id)
    return rows.map(row => ({ ...row, unread: row.read_at === null }))
  }

  function markNotification(user, id, allNotifications = false, now = Date.now()) {
    if (allNotifications) {
      run('UPDATE notifications SET read_at=? WHERE recipient=? AND read_at IS NULL', now, user.id)
      return
    }
    const result = run('UPDATE notifications SET read_at=? WHERE id=? AND recipient=? AND read_at IS NULL', now, id, user.id)
    check(result.changes || get('SELECT id FROM notifications WHERE id=? AND recipient=?', id, user.id), '通知不存在', 404)
  }

  async function processDue(now = Date.now()) {
    const due = all(`SELECT * FROM reminders WHERE status='active' AND next_at<=? ORDER BY next_at,id LIMIT 100`, now)
    for (const item of due) {
      const scheduled = item.next_at
      let next = null
      if (item.recurrence !== 'once') {
        const nextResult = await reminderService.call('occurrence', {
          ...item, weekdays: JSON.parse(item.weekdays)
        }, now)
        next = nextResult.next
      }
      const fire = run('INSERT OR IGNORE INTO reminder_fires(reminder,scheduled_at,fired_at) VALUES(?,?,?)', item.id, scheduled, now)
      if (!fire.changes) continue
      const dedupe = `reminder:${item.id}:${scheduled}`
      const notification = run(`INSERT OR IGNORE INTO notifications(recipient,type,title,body,target_type,target_id,dedupe_key,created)
        VALUES(?,?,?,?,?,?,?,?)`, item.owner, 'reminder', `提醒：${item.title}`, item.note, 'reminder', item.id, dedupe, now)
      const notificationId = notification.changes ? notification.lastInsertRowid
        : get('SELECT id FROM notifications WHERE dedupe_key=?', dedupe).id
      run(`INSERT OR IGNORE INTO notification_outbox(notification,channel,next_attempt_at)
        VALUES(?,?,?)`, notificationId, 'push', now)
      run('UPDATE reminder_fires SET notification=? WHERE reminder=? AND scheduled_at=?', notificationId, item.id, scheduled)
      if (item.recurrence === 'once') {
        run(`UPDATE reminders SET status='completed',updated=? WHERE id=?`, now, item.id)
        continue
      }
      if (!next || (item.ends_at !== null && next > item.ends_at))
        run(`UPDATE reminders SET status='completed',next_at=?,updated=? WHERE id=?`, scheduled, now, item.id)
      else run(`UPDATE reminders SET next_at=?,updated=? WHERE id=?`, next, now, item.id)
    }
    return due.length
  }

  function change(user, plugin, body, id, method) {
    const current = id && get('SELECT * FROM records WHERE id=?', id)
    if (id) {
      check(current && (current.owner === user.id || current.access !== 'private'), '记录不存在', 404)
      if (method === 'favorite') {
        check(typeof body.favorite === 'boolean')
        if (body.favorite) run('INSERT OR IGNORE INTO favorites VALUES(?,?)', user.id, id)
        else run('DELETE FROM favorites WHERE user=? AND record=?', user.id, id)
        return
      }
      check(user.role !== 'reader', '只读成员无法写入', 403)
      check(current.owner === user.id || (method === 'PUT' && current.access === 'edit'
        && current.access === body.access), '无权操作此记录', 403)
      check(current.version === body.version, '记录已更新，请重新打开后再操作', 409)
      if (method === 'DELETE') {
        const keys = all('SELECT storage_key FROM attachments WHERE record=?', id).map(row => row.storage_key)
        run('DELETE FROM records WHERE id=?', id)
        for (const key of keys) deleteBlob(key)
        return
      }
      check(current.plugin === body.plugin)
    }
    check(user.role !== 'reader', '只读成员无法写入', 403)
    check(plugin && ['private', 'view', 'edit'].includes(body.access))
    const title = text(body.title, 120)
    const date = text(body.date, 10)
    check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
      && new Date(date).toISOString().startsWith(date), '日期无效')
    check(Array.isArray(body.tags) && body.tags.length <= 8, '最多添加 8 个标签')
    const tags = [...new Set(body.tags.map(tag => text(tag, 24)))]
    check(body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields))
    const members = new Set(all("SELECT name FROM users WHERE role!='disabled'").map(member => member.name))
    const fields = Object.fromEntries(plugin.fields.map(field => [field.key,
      field.showWhen && body.fields[field.showWhen.key] !== (field.showWhen.equals ?? true)
        ? (field.type === 'checkbox' ? false : field.type === 'number' ? null : '')
        : fieldValue(field, body.fields[field.key], members)]))
    check(Object.keys(body.fields).every(key => Object.hasOwn(fields, key)))
    const values = [title, date, JSON.stringify(tags), JSON.stringify({
      ...(current ? JSON.parse(current.fields) : {}), ...fields
    }), body.access, Date.now()]
    if (current) {
      run(`UPDATE records SET title=?,date=?,tags=?,fields=?,access=?,updated=?,version=version+1
        WHERE id=?`, ...values, id)
      return id
    }
    return run(`INSERT INTO records(title,date,tags,fields,access,updated,owner,plugin)
      VALUES(?,?,?,?,?,?,?,?)`, ...values, user.id, plugin.id).lastInsertRowid
  }
  function addAttachment(user, plugins, recordId, filename, buffer) {
    const record = get('SELECT * FROM records WHERE id=?', recordId)
    check(record && (record.owner === user.id || record.access !== 'private'), '记录不存在', 404)
    check(user.role !== 'reader', '只读成员无法写入', 403)
    check(record.owner === user.id || record.access === 'edit', '无权操作此记录', 403)
    const plugin = plugins.get(record.plugin)
    check(plugin && plugin.attachments === true, '当前记录类型不支持附件', 400)
    const existing = get('SELECT COUNT(*) AS count FROM attachments WHERE record=?', recordId)
    check(existing.count < MAX_ATTACHMENTS_PER_RECORD, `每条记录最多上传 ${MAX_ATTACHMENTS_PER_RECORD} 个附件`, 400)
    const spec = attachmentSpec(filename)
    check(Buffer.isBuffer(buffer) && buffer.length > 0, '文件内容不能为空', 400)
    check(buffer.length <= MAX_ATTACHMENT_BYTES, '附件大小不能超过 20 MB', 413)
    const storageKey = token()
    const created = Date.now()
    writeBlob(storageKey, buffer)
    try {
      const result = run(`INSERT INTO attachments(record,owner,name,mime,size,storage_key,created)
        VALUES(?,?,?,?,?,?,?)`, recordId, user.id, spec.name, spec.mime, buffer.length, storageKey, created)
      return {
        id: Number(result.lastInsertRowid), name: spec.name, mime: spec.mime,
        size: buffer.length, created, preview: spec.preview
      }
    } catch (error) {
      deleteBlob(storageKey)
      throw error
    }
  }

  function getAttachment(user, attachmentId) {
    const row = get(`SELECT attachments.*, records.owner AS record_owner, records.access AS record_access
      FROM attachments JOIN records ON records.id=attachments.record
      WHERE attachments.id=?`, attachmentId)
    check(row && (row.record_owner === user.id || row.record_access !== 'private'), '附件不存在', 404)
    const buffer = readBlob(row.storage_key)
    check(buffer, '附件文件已丢失', 404)
    return {
      id: row.id, record: row.record, name: row.name, mime: row.mime,
      size: row.size, preview: previewKind(row.name), buffer
    }
  }

  function removeAttachment(user, attachmentId) {
    const row = get(`SELECT attachments.*, records.owner AS record_owner, records.access AS record_access
      FROM attachments JOIN records ON records.id=attachments.record
      WHERE attachments.id=?`, attachmentId)
    check(row && (row.record_owner === user.id || row.record_access !== 'private'), '附件不存在', 404)
    check(user.role !== 'reader', '只读成员无法写入', 403)
    check(row.record_owner === user.id || row.record_access === 'edit', '无权操作此记录', 403)
    run('DELETE FROM attachments WHERE id=?', attachmentId)
    deleteBlob(row.storage_key)
    return { id: attachmentId, record: row.record }
  }

  return { run, get, all, addUser, authenticate, list, change,
    addAttachment, getAttachment, removeAttachment,
    listReminders, createReminder, updateReminder, cancelReminder, listNotifications, markNotification, processDue,
    close: () => database.close() }
}
