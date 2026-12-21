const select = selector => document.querySelector(selector)
const selectAll = selector => [...document.querySelectorAll(selector)]
const app = select('#app')
const modal = select('dialog')
const paths = {
  home: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',
  star: 'm12 2 3.1 6.5 7 .9-5.1 5 1.3 7-6.3-3.3-6.3 3.3 1.3-7-5.1-5 7-.9z',
  book: 'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  users: 'M2 20v-2a6 5 0 0 1 12 0v2M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 4a3.5 3.5 0 0 1 0 7m1 3q5 0 5 6',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  plus: 'M12 4v16M4 12h16', close: 'M6 6l12 12M6 18 18 6',
  logout: 'M10 4H4v16h6M9 12h13m-5-5 5 5-5 5',
  menu: 'M3 5h18M3 12h18M3 19h18', list: 'M4 5h1m4 0h12M4 12h1m4 0h12M4 19h1m4 0h12',
  plugin: 'M9 8V5a3 3 0 1 1 6 0v3h5v5a3 3 0 1 1 0 6v2H4v-5a3 3 0 1 0 0-6V8z',
  sort: 'M7 3v18l-4-4M17 21V3l4 4', lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
  pen: 'M4 16 17 3l4 4-13 13-5 1zM14 6l4 4', bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-4 13a2 2 0 0 0 2-2'
}
const icon = name => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${Object.hasOwn(paths, name) ? paths[name] : paths.file}"/></svg>`
const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const brand = '<div class="brand"><img src="/logo.svg" alt="">TeamKnowledge</div>'
const roles = { editor: '编辑者', reader: '只读成员', admin: '管理员' }
const access = { private: '仅自己可见', view: '团队可读', edit: '团队可协作编辑' }
const scopes = { home: '团队知识库', star: '我的收藏', file: '我创建的' }
const options = (entries, selected) => Object.entries(entries).map(([key, label]) =>
  `<option value="${escape(key)}" ${key === selected ? 'selected' : ''}>${escape(label)}</option>`).join('')
const button = (action, symbol, label, className = '') =>
  `<button type="button" data-action="${action}" aria-label="${label}" title="${label}" class="${className}">${icon(symbol)}</button>`
const avatar = (name, id) => `<span class="avatar color${id % 4}">${escape([...name][0])}</span>`
const pluginFor = id => state.plugins.find(item => item.id === id)
const badge = plugin => `<span class="badge ${plugin?.icon === 'users' ? 'purple' : ''}">${icon(plugin?.icon)}${escape(plugin?.name || '插件未加载')}</span>`
let state
let scope = 'home'
let filter = ''
let search = ''
let sort = 'updated'
let list = false
let timer
let notificationTimer
let notificationPoll
let unreadCount = 0
let calendarMonth = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 7)
let calendarDate = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 10)

function notify(message) {
  clearTimeout(timer)
  const toast = select('#toast')
  toast.textContent = message
  toast.showPopover()
  timer = setTimeout(() => { toast.hidePopover(); toast.textContent = '' }, 3500)
}

function updateNotificationBadge(value) {
  unreadCount = Math.max(0, Number(value) || 0)
  const badge = select('.notification-badge')
  if (!badge) return
  badge.textContent = unreadCount > 99 ? '99+' : unreadCount
  badge.hidden = unreadCount === 0
}

function showNotificationAlert(item) {
  const alert = select('#notification-alert')
  if (!alert || !item) return
  clearTimeout(notificationTimer)
  alert.innerHTML = `<strong>${escape(item.title)}</strong><p>${escape(item.body || '有一条新的站内通知')}</p><button type="button" data-action="notifications">查看通知</button>`
  alert.showPopover()
  notificationTimer = setTimeout(() => { alert.hidePopover(); alert.replaceChildren() }, 7000)
}

async function pollNotifications() {
  clearTimeout(notificationPoll)
  if (!state?.user) return
  try {
    const result = await api('notifications?unread=1')
    if (result.unread > unreadCount && result.notifications[0]) showNotificationAlert(result.notifications[0])
    updateNotificationBadge(result.unread)
  } catch { /* 页面请求失败时保留当前界面，下一轮继续检查 */ }
  notificationPoll = setTimeout(pollNotifications, 15000)
}

async function api(path, method = 'GET', body) {
  const response = await fetch(`/api/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) {
    if (response.status === 401 && state?.user) await refresh()
    throw new Error(result.error)
  }
  return result
}

const credentials = `<label>成员名<input name="name" autocomplete="username" maxlength="32" required></label>
  <label>密码<input type="password" name="password" minlength="10" maxlength="128" placeholder="至少 10 个字符" required></label>`

async function refresh() {
  state = await api('state')
  clearTimeout(notificationPoll)
  modal.close()
  modal.replaceChildren()
  if (!state.user) {
    scope = 'home'
    filter = search = ''
    app.innerHTML = `<main class="login"><form id="auth">${brand}
      <h2>${state.setup ? '创建团队管理员' : '登录团队知识库'}</h2>
      ${state.setup ? '<label>初始化密钥<input name="key" placeholder="见服务启动日志" required></label>' : ''}
      ${credentials}<button class="primary">${state.setup ? '创建并登录' : '登录'}</button>
      ${state.demo ? '<button type="button" data-action="demo">进入临时演示空间</button>' : ''}</form></main>`
    return
  }
  unreadCount = state.unread || 0
  const { user, members, plugins } = state
  app.innerHTML = `<aside>${brand}<nav>
    ${Object.entries(scopes).map(([key, label]) => `<button data-action="${key}" class="${key === scope ? 'active' : ''}">${icon(key)}${label}</button>`).join('')}
    <small>工作空间</small>
    <button data-action="reminders">${icon('bell')}事件提醒</button>
    <button data-action="members">${icon('users')}团队成员</button>
    <button data-action="plugins">${icon('plugin')}插件中心</button>
    </nav><footer>${avatar(user.name, user.id)}<div>${escape(user.name)}<small>${roles[user.role]}</small></div>
    ${button('logout', 'logout', '退出登录')}</footer></aside><div class="shade" data-action="menu"></div>
    <main><header>${button('menu', 'menu', '菜单')}<strong>工作空间</strong><span class="slash">/</span>${scopes[scope]}<button type="button" data-action="notifications" class="notification-button" aria-label="通知" title="通知">${icon('bell')}<span class="notification-badge" ${unreadCount ? '' : 'hidden'}>${unreadCount > 99 ? '99+' : unreadCount}</span></button>
    <label class="search">${icon('search')}<input type="search" value="${escape(search)}" placeholder="搜索知识、标签、作者…" aria-label="搜索知识"><kbd>Ctrl K</kbd></label></header>
    <section><div class="hero"><h1>${scopes[scope]}</h1>
    <p>${state.demo ? '临时演示空间 · ' : ''}${members.filter(member => member.role !== 'disabled').length} 位成员 · ${scoped().length} 条记录</p>
    ${user.role !== 'reader' && plugins.length ? `<button class="primary" data-action="new">${icon('plus')}新建记录</button>` : ''}</div>
    <div class="tools"><div class="tabs">${[{ id: '', name: '全部' }, ...plugins].map(plugin =>
      `<button data-action="filter" data-key="${plugin.id}" class="${filter === plugin.id ? 'selected' : ''}">${escape(plugin.name)}</button>`).join('')}</div>
    <label class="sort">${icon('sort')}<select aria-label="排序">${options({ updated: '最近更新', date: '记录日期', title: '按标题' }, sort)}</select></label>
    <div class="views">${button('grid', 'home', '卡片视图', list ? '' : 'active')}${button('list', 'list', '列表视图', list ? 'active' : '')}</div></div>
    <div id="records"></div></section></main>`
  renderRecords()
  notificationPoll = setTimeout(pollNotifications, 15000)
}

function reminderLabel(row) {
  const recurrence = { once: '一次性', daily: '每天', weekly: '每周' }[row.recurrence]
  return `${recurrence} · ${row.local_at.replace('T', ' ')}（${row.timezone}）`
}

function calendarDateText(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'short'
  })
}

function calendarMonthText(month) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long'
  })
}

function dateOffset(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
}

function reminderEndsOn(row) {
  return row.ends_at ? new Date(row.ends_at).toLocaleString('sv-SE', { timeZone: row.timezone })
    .replace(' ', 'T').slice(0, 10) : null
}

function occursOn(row, date) {
  const starts = row.local_at.slice(0, 10)
  if (date < starts || row.status === 'cancelled') return false
  const ends = reminderEndsOn(row)
  if (ends && date > ends) return false
  if (row.recurrence === 'once') return date === starts
  if (row.recurrence === 'daily') return true
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
  return row.weekdays.includes(weekday)
}

function reminderTimeSort(left, right) {
  const statusRank = { active: 0, completed: 1, cancelled: 2 }
  return (statusRank[left.status] - statusRank[right.status]) ||
    (left.next_at - right.next_at) || left.local_at.localeCompare(right.local_at) || (left.id - right.id)
}

function dayReminderSort(left, right) {
  return left.local_at.slice(11).localeCompare(right.local_at.slice(11)) || (left.id - right.id)
}

function reminderCalendar(rows) {
  const first = new Date(`${calendarMonth}-01T00:00:00Z`)
  const offset = first.getUTCDay()
  const today = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 10)
  const cells = Array.from({ length: 42 }, (_, index) => {
    const date = dateOffset(`${calendarMonth}-01`, index - offset)
    const inMonth = date.slice(0, 7) === calendarMonth
    const events = rows.filter(row => occursOn(row, date)).sort(dayReminderSort)
    return `<button type="button" data-action="calendar-day" data-date="${date}" class="calendar-day ${inMonth ? '' : 'outside'} ${date === calendarDate ? 'selected' : ''} ${date === today ? 'today' : ''}"><b>${Number(date.slice(8))}</b>${events.slice(0, 2).map(row => `<span class="calendar-event-chip" title="${escape(row.title)}">${escape(row.title)}</span>`).join('')}${events.length > 2 ? `<small class="calendar-more">+${events.length - 2} 个提醒</small>` : ''}</button>`
  }).join('')
  const selected = rows.filter(row => occursOn(row, calendarDate)).sort(dayReminderSort)
  const selectedRows = selected.map(row => `<div class="calendar-event" data-reminder="${row.id}"><span class="event-dot"></span><div><strong>${escape(row.title)}</strong><small>${row.local_at.slice(11)} · ${{ once: '一次性', daily: '每天', weekly: '每周' }[row.recurrence]}</small></div>${row.status === 'active' ? button('edit-reminder', 'pen', '编辑提醒') : ''}</div>`).join('')
  return `<div class="calendar-layout"><div class="calendar-card"><div class="calendar-head"><button type="button" data-action="calendar-prev" aria-label="上个月">‹</button><strong>${calendarMonthText(calendarMonth)}</strong><button type="button" data-action="calendar-next" aria-label="下个月">›</button><button type="button" data-action="calendar-today" class="calendar-today">今天</button></div><div class="calendar-weekdays">${['日', '一', '二', '三', '四', '五', '六'].map(day => `<span>周${day}</span>`).join('')}</div><div class="calendar-grid">${cells}</div></div><div class="calendar-detail"><small>选中日期</small><h3>${calendarDateText(calendarDate)}</h3>${selectedRows || '<p class="calendar-empty">这一天还没有提醒</p>'}${state.user.role !== 'reader' ? `<button type="button" data-action="new-reminder" data-date="${calendarDate}" class="primary calendar-add">${icon('plus')}在这天添加提醒</button>` : ''}</div></div>`
}

async function reminders() {
  const result = await api('reminders')
  const ordered = [...result.reminders].sort(reminderTimeSort)
  show('事件提醒', `<section><div class="reminder-toolbar"><div><h3>事件提醒</h3><p>像使用手机日历一样安排一次或重复提醒</p></div><div class="actions">${state.user.role !== 'reader' ? `<button class="primary" data-action="new-reminder">${icon('plus')}新建提醒</button>` : ''}</div></div>
    ${reminderCalendar(ordered)}
    <div class="reminder-list-head"><h3>全部提醒</h3><span>${ordered.length} 个</span></div>
    ${ordered.map(row => `<div class="reminder-row" data-reminder="${row.id}"><div><strong>${escape(row.title)}</strong><small>${reminderLabel(row)}${row.record_title ? ` · ${escape(row.record_title)}` : ''}</small>${row.note ? `<p>${escape(row.note)}</p>` : ''}</div>
      <span class="reminder-status">${row.status === 'active' ? '进行中' : row.status === 'completed' ? '已完成' : '已取消'}</span>
      ${row.status === 'active' ? `${button('edit-reminder', 'pen', '编辑提醒')}${button('cancel-reminder', 'close', '取消提醒')}` : ''}</div>`).join('') || '<p>暂无提醒</p>'}</section>`)
}

function shiftCalendar(amount) {
  const date = new Date(`${calendarMonth}-01T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + amount)
  calendarMonth = date.toISOString().slice(0, 7)
  if (calendarDate.slice(0, 7) !== calendarMonth) calendarDate = `${calendarMonth}-01`
}

function reminderEditor(row, selectedDate = calendarDate) {
  const timezone = row?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
  const selected = new Set(row?.weekdays || [])
  const records = state.records.filter(item => item.owner === state.user.id || item.access !== 'private')
  const endsAt = row?.ends_at
    ? new Date(row.ends_at).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T').slice(0, 16) : ''
  const defaultAt = new Date(Date.now() + 10 * 60000).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(' ', 'T').slice(0, 16)
  const at = row?.local_at || (selectedDate === calendarDate && selectedDate === new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 10) ? defaultAt : `${selectedDate}T09:00`)
  show(row ? '编辑提醒' : '新建提醒', `<form id="reminder" data-id="${row?.id || ''}">
    <label>标题 *<input name="title" maxlength="120" value="${escape(row?.title)}" required></label>
    <label>说明<textarea name="note" maxlength="2000" rows="3">${escape(row?.note)}</textarea></label>
    <div class="pair"><label>提醒时间 *<input type="datetime-local" name="at" value="${escape(at)}" required></label>
      <label>时区<input name="timezone" value="${escape(timezone)}" maxlength="64" required></label></div>
    <label>重复<select name="recurrence">${options({ once: '一次性', daily: '每天', weekly: '每周' }, row?.recurrence || 'once')}</select></label>
    <fieldset class="weekdays" ${row?.recurrence !== 'weekly' ? 'disabled' : ''}><legend>每周重复的星期</legend>${['日', '一', '二', '三', '四', '五', '六'].map((day, index) => `<label><input type="checkbox" name="weekdays" value="${index}" ${selected.has(index) ? 'checked' : ''} ${row?.recurrence !== 'weekly' ? 'disabled' : ''}>周${day}</label>`).join('')}</fieldset>
    <label>重复结束时间（可选）<input type="datetime-local" name="endsAt" value="${escape(endsAt)}"></label>
    <label>关联条目（可选）<select name="record"><option value="">不关联</option>${records.map(item => `<option value="${item.id}" ${item.id === row?.record ? 'selected' : ''}>${escape(item.title)}</option>`).join('')}</select></label>
    <div class="actions"><button class="primary">保存提醒</button></div></form>`)
}

async function notifications() {
  const result = await api('notifications')
  updateNotificationBadge(result.unread)
  show('通知', `<section><div class="actions">${result.unread ? '<button data-action="read-all-notifications">全部标为已读</button>' : '<small>没有未读通知</small>'}</div>
    ${result.notifications.map(item => `<div class="notification-row ${item.unread ? 'unread' : ''}" data-notification="${item.id}"><div><strong>${escape(item.title)}</strong><p>${escape(item.body)}</p><small>${new Date(item.created).toLocaleString()}</small></div>${item.unread ? button('mark-notification', 'bell', '标为已读') : ''}</div>`).join('') || '<p>暂无通知</p>'}</section>`)
}

function scoped() {
  return state.records.filter(row => scope === 'star' ? row.favorite : scope === 'file' ? row.owner === state.user.id : true)
}

function renderRecords() {
  const records = scoped().filter(row => (!filter || row.plugin === filter) &&
    [row.title, row.author, ...row.tags, ...Object.values(row.fields)].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  if (sort === 'date') records.sort((left, right) => right.date.localeCompare(left.date))
  if (sort === 'title') records.sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'))
  const container = select('#records')
  container.className = list ? 'list' : ''
  container.innerHTML = records.map(row => {
    const summary = row.fields.notes || Object.values(row.fields).find(Boolean)
    return `<article data-id="${row.id}"><div class="top">${badge(pluginFor(row.plugin))}
      ${row.access === 'private' ? icon('lock') : ''}
      ${button('favorite', 'star', row.favorite ? '取消收藏' : '收藏', row.favorite ? 'gold' : '')}</div>
      <h3><button data-action="open">${escape(row.title)}</button></h3>
      <p>${escape(summary?.slice(0, 160))}</p>
      <div class="tags">${row.tags.map(tag => `<span>${escape(tag)}</span>`).join('')}</div>
      <footer>${avatar(row.author, row.owner)}<span>${escape(row.author)}</span><time>${row.date}</time></footer></article>`
  }).join('') || `<div class="empty">${icon('book')} ${search ? '没有匹配的记录，请更换关键词' : scope === 'star' ? '点击记录上的星标即可收藏' : '暂无记录'}</div>`
}

function show(title, content) {
  modal.classList.toggle('wide', title === '事件提醒')
  modal.innerHTML = `<header><h2>${escape(title)}</h2>${button('close', 'close', '关闭')}</header>${content}`
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
}

function details(row) {
  const plugin = pluginFor(row.plugin)
  const fields = plugin?.fields || Object.keys(row.fields).map(key => ({ key, label: key }))
  show(row.title, `<section data-id="${row.id}">${badge(plugin)}<p>${escape(row.author)} · ${row.date} · ${access[row.access]}</p>
    ${fields.map(field => row.fields[field.key] ? `<h4>${escape(field.label)}</h4><div class="notes">${escape(row.fields[field.key])}</div>` : '').join('')}
    <p>${row.tags.map(escape).join(' · ')}</p>
    <div class="actions">${row.editable && row.owner === state.user.id ? '<button class="danger" data-action="delete">删除</button>' : ''}
    ${row.editable && plugin ? `<button class="primary" data-action="edit">${icon('pen')}编辑记录</button>` : ''}</div></section>`)
}

function fieldsFor(plugin, row) {
  return plugin.fields.map(field => {
    const attrs = `name="field-${field.key}" ${field.required ? 'required' : ''}`
    const value = escape(row?.fields[field.key])
    return `<label>${escape(field.label)}${field.required ? ' *' : ''}${field.multiline
      ? `<textarea ${attrs} maxlength="30000" rows="${field.required ? 5 : 2}">${value}</textarea>`
      : `<input ${attrs} value="${value}" maxlength="200">`}</label>`
  }).join('')
}

function editor(row) {
  const plugin = row ? pluginFor(row.plugin) : pluginFor(filter) || state.plugins[0]
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  show(row ? '编辑记录' : '新建记录', `<form id="record" data-id="${row?.id || ''}">
    <div class="pair"><label>记录类型<select name="plugin" ${row ? 'disabled' : ''}>
    ${options(Object.fromEntries(state.plugins.map(item => [item.id, item.name])), plugin.id)}</select></label>
    <label>记录日期<input type="date" name="date" value="${row?.date || today}" required></label></div>
    <label>标题 *<input name="title" value="${escape(row?.title)}" maxlength="120" required></label>
    <div id="fields">${fieldsFor(plugin, row)}</div>
    <label>标签<input name="tags" placeholder="用逗号分隔，最多 8 个" value="${escape(row?.tags.join(', '))}"></label>
    <label>共享范围<select name="access" ${row && row.owner !== state.user.id ? 'disabled' : ''}>${options(access, row?.access || 'private')}</select></label>
    <div class="actions"><button class="primary">保存记录</button></div></form>`)
}

function members() {
  const choices = { ...roles, disabled: '已停用' }
  show('团队成员', `<section>${state.members.map(member =>
    `<footer>${avatar(member.name, member.id)}${escape(member.name)}<time>${state.user.role === 'admin' && member.id !== state.user.id
      ? `<select aria-label="调整角色" data-member="${member.id}">${options(choices, member.role)}</select>`
      : choices[member.role]}</time></footer>`).join('')}</section>
    ${state.user.role === 'admin' ? `<form id="member"><h3>添加成员</h3>${credentials}
      <label>角色<select name="role">${options(roles, 'reader')}</select></label><button class="primary">添加成员</button></form>` : ''}`)
}

async function act(target) {
  const action = target.dataset.action
  const row = state.records?.find(item => item.id === Number(target.closest('[data-id]')?.dataset.id))
  if (action === 'menu') return app.classList.toggle('expanded')
  app.classList.remove('expanded')
  if (action === 'close') return refresh()
  if (action === 'reminders') return reminders()
  if (action === 'new-reminder') return reminderEditor(undefined, target.dataset.date || calendarDate)
  if (action === 'calendar-day') {
    calendarDate = target.dataset.date
    calendarMonth = calendarDate.slice(0, 7)
    return reminders()
  }
  if (action === 'calendar-prev') {
    shiftCalendar(-1)
    return reminders()
  }
  if (action === 'calendar-next') {
    shiftCalendar(1)
    return reminders()
  }
  if (action === 'calendar-today') {
    calendarDate = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 10)
    calendarMonth = calendarDate.slice(0, 7)
    return reminders()
  }
  if (action === 'notifications') return notifications()
  if (action === 'read-all-notifications') {
    await api('notifications/read-all', 'POST', {})
    return notifications()
  }
  if (action === 'mark-notification') {
    await api(`notifications/${target.closest('[data-notification]').dataset.notification}/read`, 'PUT', {})
    return notifications()
  }
  if (action === 'edit-reminder' || action === 'cancel-reminder') {
    const remindersState = await api('reminders')
    const reminder = remindersState.reminders.find(item => item.id === Number(target.closest('[data-reminder]').dataset.reminder))
    if (!reminder) throw new Error('提醒不存在')
    if (action === 'edit-reminder') return reminderEditor(reminder)
    if (!confirm(`确认取消「${reminder.title}」？`)) return
    await api(`reminders/${reminder.id}`, 'DELETE', { version: reminder.version })
    return reminders()
  }
  if (action === 'members') return members()
  if (action === 'plugins') return show('插件中心', `<section>${state.plugins.map(plugin =>
    `<div>${badge(plugin)}<p>${plugin.fields.map(field => escape(field.label)).join(' · ')}</p></div>`).join('')}
    ${(state.logicPlugins || []).map(plugin => `<div class="logic-plugin"><span class="badge">${icon('bell')}${escape(plugin.name)}</span><p>进程外逻辑插件 · ${plugin.status === 'healthy' ? '运行正常' : plugin.status === 'disabled' ? '已停用' : '启动中'}</p></div>`).join('') || (!state.plugins.length ? '尚未加载插件' : '')}</section>`)
  if (action === 'new') return editor()
  if (action === 'open') return details(row)
  if (action === 'edit') return editor(row)
  if (action === 'delete') {
    if (!confirm(`确认删除「${row.title}」？此操作不可撤销。`)) return
    await api(`records/${row.id}`, 'DELETE', { version: row.version })
  }
  if (action === 'favorite') await api(`records/${row.id}/favorite`, 'PUT', { favorite: !row.favorite })
  if (action === 'demo') await api('login', 'POST', { demo: true })
  if (action === 'logout') await api('logout', 'POST', {})
  if (action === 'filter') filter = target.dataset.key
  if (action === 'grid' || action === 'list') list = action === 'list'
  if (Object.hasOwn(scopes, action)) {
    scope = action
    filter = search = ''
  }
  await refresh()
}

async function submit(form) {
  const data = Object.fromEntries(new FormData(form))
  if (form.id === 'auth') await api(state.setup ? 'setup' : 'login', 'POST', data)
  if (form.id === 'member') await api('members', 'POST', data)
  if (form.id === 'record') {
    const row = state.records.find(item => item.id === Number(form.dataset.id))
    const plugin = pluginFor(form.elements.plugin.value)
    await api(row ? `records/${row.id}` : 'records', row ? 'PUT' : 'POST', {
      title: data.title, date: data.date, version: row?.version, access: form.elements.access.value,
      plugin: plugin.id, tags: data.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
      fields: Object.fromEntries(plugin.fields.map(field => [field.key, data[`field-${field.key}`]]))
    })
    if (!row) {
      scope = 'home'
      search = filter = ''
    }
  }
  if (form.id === 'reminder') {
    const remindersState = form.dataset.id ? await api('reminders') : null
    const row = remindersState?.reminders.find(item => item.id === Number(form.dataset.id))
    const body = {
      title: data.title, note: data.note, at: data.at, timezone: data.timezone,
      recurrence: data.recurrence,
      weekdays: [...form.querySelectorAll('input[name=weekdays]:checked')].map(input => Number(input.value)),
      endsOn: data.endsAt ? data.endsAt.slice(0, 10) : undefined,
      record: data.record || undefined, version: row?.version
    }
    await api(row ? `reminders/${row.id}` : 'reminders', row ? 'PUT' : 'POST', body)
    await reminders()
    notify('提醒已保存')
    return
  }
  await refresh()
  if (form.id === 'member') members()
  if (form.id === 'record') notify('记录已保存')
}

document.addEventListener('submit', async event => {
  event.preventDefault()
  const submitter = event.submitter
  if (submitter) submitter.disabled = true
  try { await submit(event.target) } catch (error) { notify(error.message) }
  finally { if (submitter) submitter.disabled = false }
})
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]')
  if (target) act(target).catch(error => notify(error.message))
})
document.addEventListener('input', event => {
  if (event.target.type === 'search') {
    search = event.target.value
    renderRecords()
  }
})
document.addEventListener('change', event => {
  const member = event.target.dataset.member
  if (member) {
    if (!confirm('调整角色会让该成员退出登录，确定继续？')) return members()
    api(`members/${member}`, 'PUT', { role: event.target.value }).then(refresh).then(members)
      .catch(error => { if (state.user) members(); notify(error.message) })
  }
  if (event.target.matches('.sort select')) {
    sort = event.target.value
    renderRecords()
  }
  if (event.target.name === 'plugin') select('#fields').innerHTML = fieldsFor(pluginFor(event.target.value))
  if (event.target.name === 'recurrence') {
    const weekly = event.target.value === 'weekly'
    select('.weekdays').disabled = !weekly
    selectAll('.weekdays input').forEach(input => { input.disabled = !weekly })
  }
})
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'k' && !modal.open && state?.user) {
    event.preventDefault()
    select('.search input').focus()
  }
})
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js')
await refresh().catch(error => notify(error.message))
