import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.js'
import { loadPlugins } from '../store.js'

function temporary() {
  return mkdtempSync(join(tmpdir(), 'knowledge-'))
}

async function start(context, settings = {}) {
  const { server, setupKey } = createApp(settings)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const stop = () => new Promise(resolve => server.close(resolve))
  context.after(() => server.listening && stop())
  function client() {
    let cookie = ''
    return async (path = 'state', method = 'GET', body, status = 200) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
      const data = await response.json()
      assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(data)}`)
      return data
    }
  }
  const admin = client()
  if (setupKey) await admin('setup', 'POST', { name: '管理', password, key: setupKey })
  return { admin, client, stop }
}

const password = 'temporary test password'
const sample = {
  title: '团队培训', date: '2026-12-14', tags: ['示例'], access: 'private',
  plugin: 'course', fields: { notes: '笔记内容' }
}

test('团队权限、收藏、协作冲突与停用', async context => {
  const { admin, client } = await start(context)
  const editor = client()
  const reader = client()
  assert.equal((await editor()).records, undefined)
  await editor('records', 'POST', sample, 401)
  await editor('setup', 'POST', { key: 'bad' }, 403)
  const { id } = await admin('members', 'POST', { name: '编辑', password, role: 'editor' })
  await admin('members', 'POST', { name: '编辑', password, role: 'reader' }, 409)
  await admin('members', 'POST', { name: '读者', password, role: 'reader' })
  await editor('login', 'POST', { name: '编辑', password })
  await reader('login', 'POST', { name: '读者', password })
  await editor('members', 'POST', {}, 403)
  await reader('records', 'POST', sample, 403)
  await admin('records', 'POST', sample)
  assert.deepEqual((await editor()).records, [])
  await editor('records/1/favorite', 'PUT', { favorite: true }, 404)
  await admin('records/1', 'PUT', { ...sample, access: 'view', version: 1 })
  const view = (await editor()).records[0]
  assert.equal(view.editable, false)
  await editor('records/1', 'PUT', view, 403)
  await reader('records/1/favorite', 'PUT', { favorite: true })
  assert.equal((await reader()).records[0].favorite, 1)
  assert.equal((await admin()).records[0].favorite, 0)
  await admin('records/1', 'PUT', { ...view, access: 'edit' })
  const shared = (await editor()).records[0]
  assert.equal(shared.editable, true)
  await reader('records/1', 'PUT', shared, 403)
  await editor('records/1', 'PUT', { ...shared, access: 'private' }, 403)
  await editor('records/1', 'DELETE', shared, 403)
  await editor('records/1', 'PUT', { ...shared, title: '新标题' })
  await admin('records/1', 'PUT', shared, 409)
  await admin('records/1', 'DELETE', shared, 409)
  assert.equal((await admin()).records[0].title, '新标题')
  await admin('members/1', 'PUT', { role: 'disabled' }, 403)
  await admin(`members/${id}`, 'PUT', { role: 'disabled' })
  assert.equal((await editor()).user, undefined)
  await editor('login', 'POST', { name: '编辑', password }, 401)
  await admin('records/1', 'DELETE', { version: 4 })
  assert.deepEqual((await reader()).records, [])
})

test('拒绝无效输入，会议记录跨重启保存', async context => {
  const directory = temporary()
  const filename = join(directory, 'team.db')
  const { admin, stop } = await start(context, { filename })
  for (const patch of [{ date: '2026-02-30' }, { plugin: 'missing' }, { fields: {} },
    { fields: { notes: 'ok', extra: 'x' } }, { title: ' ' }, { tags: [''] }, { access: 'public' }]) {
    await admin('records', 'POST', { ...sample, ...patch }, 400)
  }
  await admin('records', 'POST', { ...sample, plugin: 'meeting', fields: { notes: '会议', actions: '复盘' } })
  await admin('logout', 'POST', {})
  assert.equal((await admin()).user, undefined)
  await stop()
  const next = await start(context, { filename })
  assert.equal((await next.admin()).setup, false)
  await next.admin('login', 'POST', { name: '管理', password })
  assert.equal((await next.admin()).records[0].fields.actions, '复盘')
  context.after(() => rmSync(directory, { recursive: true, force: true }))
})

test('动态加载新插件，拒绝重复 ID，卸载后保留记录', async context => {
  const directory = temporary()
  const filename = join(directory, 'team.db')
  const plugin = JSON.stringify({ id: 'idea', name: '想法', fields: [{ key: 'idea', label: '内容', required: true }] })
  writeFileSync(join(directory, 'idea.json'), plugin)
  const { admin, stop } = await start(context, { directory, filename })
  await admin('records', 'POST', { ...sample, plugin: 'idea', fields: { idea: '新点子' } })
  await stop()
  writeFileSync(join(directory, 'duplicate.json'), plugin)
  assert.throws(() => loadPlugins(directory), /重复/)
  const next = await start(context, { filename })
  await next.admin('login', 'POST', { name: '管理', password })
  assert.equal((await next.admin()).records[0].fields.idea, '新点子')
  context.after(() => rmSync(directory, { recursive: true, force: true }))
})

test('字段类型校验与任务插件往返', async context => {
  const { admin } = await start(context)
  const base = {
    title: '任务A', date: '2026-12-14', tags: ['研发'], access: 'private', plugin: 'task',
    fields: { notes: '实现导出', type: '需求', priority: '高', status: '待办', hours: 3.5, due: '2026-12-31', blocked: true }
  }
  const { id } = await admin('records', 'POST', base)
  const row = (await admin()).records.find(item => item.id === id)
  assert.equal(row.fields.hours, 3.5)
  assert.equal(row.fields.blocked, true)
  assert.equal(row.fields.priority, '高')
  const numeric = await admin('records', 'POST', { ...base, fields: { ...base.fields, hours: '2' } })
  assert.equal((await admin()).records.find(item => item.id === numeric.id).fields.hours, 2)
  const empty = await admin('records', 'POST', { ...base, fields: { ...base.fields, hours: '' } })
  assert.equal((await admin()).records.find(item => item.id === empty.id).fields.hours, null)
  const blank = await admin('records', 'POST', { ...base, fields: { ...base.fields, hours: '  ' } })
  assert.equal((await admin()).records.find(item => item.id === blank.id).fields.hours, null)
  const done = await admin('records', 'POST', { ...base, fields: { ...base.fields, assignee: '管理' } })
  const doneRow = (await admin()).records.find(item => item.id === done.id)
  assert.equal(doneRow.fields.assignee, '管理')
  for (const patch of [{ hours: 'abc' }, { priority: '超高' }, { due: '2026-02-30' }, { priority: '' },
    { type: '' }, { unknown: 'x' }, { hours: -1 }, { assignee: '外部人员' }]) {
    await admin('records', 'POST', { ...base, fields: { ...base.fields, ...patch } }, 400)
  }
})

test('拒绝非法的字段类型声明', context => {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-fields-'))
  context.after(() => { try { rmSync(directory, { recursive: true, force: true }) } catch { /* 文件占用时忽略 */ } })
  const write = (fields) => writeFileSync(join(directory, 'demo.json'),
    JSON.stringify({ id: 'demo', name: '演示', fields }))
  write([{ key: 'a', label: 'A', type: 'email' }])
  assert.throws(() => loadPlugins(directory), /类型/)
  write([{ key: 'a', label: 'A', type: 'select' }])
  assert.throws(() => loadPlugins(directory), /选项/)
  write([{ key: 'a', label: 'A', type: 'select', options: ['x', 'x'] }])
  assert.throws(() => loadPlugins(directory), /重复/)
  write([{ key: 'a', label: 'A', type: 'text', options: ['x'] }])
  assert.throws(() => loadPlugins(directory), /选项/)
  write([{ key: 'a', label: 'A', type: 'number', min: 5, max: 1 }])
  assert.throws(() => loadPlugins(directory), /范围/)
  write([{ key: 'a', label: 'A', type: 'text', min: 0 }])
  assert.throws(() => loadPlugins(directory), /范围/)
  write([{ key: 'a', label: 'A', type: 'select', source: 'members', options: ['x'] }])
  assert.throws(() => loadPlugins(directory), /选项/)
  write([{ key: 'a', label: 'A', type: 'select', source: 'bad' }])
  assert.throws(() => loadPlugins(directory), /来源/)
  write([{ key: 'a', label: 'A', type: 'number', role: 'due' }])
  assert.throws(() => loadPlugins(directory), /角色/)
  write([{ key: 'a', label: 'A', type: 'text', showWhen: { key: 'missing' } }])
  assert.throws(() => loadPlugins(directory), /联动/)
  write([{ key: 'a', label: 'A', type: 'text', showWhen: { key: 'a' } }])
  assert.throws(() => loadPlugins(directory), /联动/)
})
