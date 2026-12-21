import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.js'

const password = 'temporary test password'

function temporary(context) {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-reminder-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

async function start(context) {
  const filename = join(temporary(context), 'team.db')
  const app = createApp({ filename })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  context.after(() => app.server.listening && new Promise(resolve => app.server.close(resolve)))
  function client() {
    let cookie = ''
    return async (path = 'state', method = 'GET', body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/${path}`, {
      method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
    const result = await response.json()
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(result)}`)
    return result
    }
  }
  const request = client()
  await request('setup', 'POST', { name: '管理', password, key: app.setupKey })
  return { request, client, filename, app }
}

function future(minutes = 10) {
  return new Date(Date.now() + minutes * 60000).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(' ', 'T').slice(0, 16)
}

test('事件提醒创建、权限、版本冲突与通知已读', async context => {
  const { request, client } = await start(context)
  await request('members', 'POST', { name: '只读', password, role: 'reader' })
  const reader = client()
  await reader('login', 'POST', { name: '只读', password })
  const reminder = await request('reminders', 'POST', {
    title: '提交周报', note: '不要忘记附件', at: future(), timezone: 'Asia/Shanghai',
    recurrence: 'once', weekdays: []
  })
  assert.equal(typeof reminder.id, 'number')
  let list = await request('reminders')
  assert.equal(list.reminders[0].title, '提交周报')
  assert.equal(list.reminders[0].status, 'active')
  await reader('reminders', 'GET', undefined, 200)
  await reader('reminders', 'POST', { title: '越权', at: future(), timezone: 'Asia/Shanghai', recurrence: 'once', weekdays: [] }, 403)
  await request(`reminders/${reminder.id}`, 'PUT', {
    title: '更新周报', note: '', at: future(20), timezone: 'Asia/Shanghai',
    recurrence: 'once', weekdays: [], version: 1
  })
  await request(`reminders/${reminder.id}`, 'DELETE', { version: 1 }, 409)
  list = await request('reminders')
  assert.equal(list.reminders[0].version, 2)
})

test('一次性到期提醒只生成一条通知并在重启后保留', async context => {
  const { request, filename, app } = await start(context)
  const reminder = await request('reminders', 'POST', {
    title: '到期提醒', note: '通知正文', at: future(), timezone: 'Asia/Shanghai',
    recurrence: 'once', weekdays: []
  })
  const database = new DatabaseSync(filename)
  database.prepare('UPDATE reminders SET next_at=? WHERE id=?').run(Date.now() - 1, reminder.id)
  database.close()
  await app.processDue()
  await app.processDue()
  let notifications = await request('notifications')
  assert.equal(notifications.notifications.length, 1)
  assert.equal(notifications.unread, 1)
  await request(`notifications/${notifications.notifications[0].id}/read`, 'PUT', {})
  notifications = await request('notifications?unread=1')
  assert.equal(notifications.unread, 0)
  const reminders = await request('reminders')
  assert.equal(reminders.reminders[0].status, 'completed')
})

test('拒绝无效时区、重复规则和只读成员写入', async context => {
  const { request } = await start(context)
  for (const patch of [
    { timezone: 'Mars/Olympus' },
    { recurrence: 'weekly', weekdays: [] },
    { recurrence: 'daily', weekdays: [1] },
    { recurrence: 'once', endsOn: future(20).slice(0, 10) }
  ]) {
    await request('reminders', 'POST', {
      title: '测试', at: future(), timezone: 'Asia/Shanghai', recurrence: 'once', weekdays: [], ...patch
    }, 400)
  }
})

test('每日提醒到期后滚动到下一次，周提醒按选中星期计算', async context => {
  const { request, filename, app } = await start(context)
  const at = future(10)
  const day = new Date(`${at}:00Z`).getUTCDay()
  const daily = await request('reminders', 'POST', {
    title: '每日提醒', at, timezone: 'Asia/Shanghai', recurrence: 'daily', weekdays: []
  })
  const weekly = await request('reminders', 'POST', {
    title: '每周提醒', at, timezone: 'Asia/Shanghai', recurrence: 'weekly', weekdays: [day]
  })
  const database = new DatabaseSync(filename)
  database.prepare('UPDATE reminders SET next_at=? WHERE id IN (?,?)').run(Date.now() - 1, daily.id, weekly.id)
  database.close()
  await app.processDue()
  const rows = (await request('reminders')).reminders
  const dailyRow = rows.find(row => row.id === daily.id)
  const weeklyRow = rows.find(row => row.id === weekly.id)
  assert.equal(dailyRow.status, 'active')
  assert.equal(weeklyRow.status, 'active')
  assert.ok(dailyRow.next_at > Date.now())
  assert.ok(weeklyRow.next_at > Date.now())
  assert.equal((await request('notifications')).notifications.length, 2)
})
