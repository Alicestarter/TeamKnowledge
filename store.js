import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const derive = promisify(scrypt)
export const token = () => randomBytes(32).toString('hex')

export function check(condition, message = '输入格式有误', status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}

export function text(value, max, required = true) {
  check(typeof value === 'string' && value.length <= max && (!required || value.trim()))
  return value.trim()
}

export function loadPlugins(directory) {
  const plugins = new Map()
  const validKey = key => typeof key === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(key)
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.json')) continue
    const plugin = JSON.parse(readFileSync(join(directory, file), 'utf8'))
    check(validKey(plugin.id) && !plugins.has(plugin.id), `插件 ID 无效或重复 ${file}`)
    text(plugin.name, 24)
    check(Array.isArray(plugin.fields) && plugin.fields.length && plugin.fields.length <= 20)
    const keys = new Set()
    for (const field of plugin.fields) {
      check(validKey(field.key) && !keys.has(field.key), `字段无效或重复 ${file}`)
      keys.add(field.key)
      text(field.label, 40)
      for (const flag of ['required', 'multiline']) check([undefined, true, false].includes(field[flag]))
    }
    plugins.set(plugin.id, plugin)
  }
  return plugins
}

export function openStore(filename) {
  const database = new DatabaseSync(filename)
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
  `)
  const run = (sql, ...args) => database.prepare(sql).run(...args)
  const get = (sql, ...args) => database.prepare(sql).get(...args)
  const all = (sql, ...args) => database.prepare(sql).all(...args)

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
    return all(`SELECT records.*, users.name AS author, favorites.user IS NOT NULL AS favorite
      FROM records JOIN users ON users.id=records.owner
      LEFT JOIN favorites ON favorites.record=records.id AND favorites.user=?
      WHERE records.owner=? OR access!='private' ORDER BY updated DESC,records.id DESC`, user.id, user.id)
      .map(row => ({
        ...row, fields: JSON.parse(row.fields), tags: JSON.parse(row.tags),
        editable: user.role !== 'reader' && (row.owner === user.id || row.access === 'edit')
      }))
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
        run('DELETE FROM records WHERE id=?', id)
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
    const fields = Object.fromEntries(plugin.fields.map(field => [
      field.key, text(body.fields[field.key] ?? '', field.multiline ? 30000 : 200, !!field.required)
    ]))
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
  return { run, get, all, addUser, authenticate, list, change, close: () => database.close() }
}
