import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.js'
import { loadPlugins } from '../store.js'

function temporary(context) {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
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
  const filename = join(temporary(context), 'team.db')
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
})

test('动态加载新插件，拒绝重复 ID，卸载后保留记录', async context => {
  const directory = temporary(context)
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
})
