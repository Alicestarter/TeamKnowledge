const select = selector => document.querySelector(selector)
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
  pen: 'M4 16 17 3l4 4-13 13-5 1zM14 6l4 4'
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
const roleField = (plugin, role) => plugin?.fields?.find(field => field.role === role)
const roleValue = (plugin, fields, role) => { const field = roleField(plugin, role); return field ? fields[field.key] : undefined }
const priorityClass = (plugin, value) => {
  const field = roleField(plugin, 'priority')
  const index = field?.options ? field.options.indexOf(value) : -1
  return `p${(index < 0 ? 0 : index) % 4}`
}
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
const isOverdue = (plugin, fields) => {
  const value = roleValue(plugin, fields, 'due')
  return Boolean(value) && value < today()
}
function syncConditional(form) {
  if (!form) return
  form.querySelectorAll('[data-show-when-key]').forEach(node => {
    const dependency = form.elements[`field-${node.dataset.showWhenKey}`]
    if (!dependency) return
    const current = dependency.type === 'checkbox' ? String(dependency.checked) : dependency.value
    node.hidden = current !== node.dataset.showWhenEquals
  })
}
function isHiddenField(field, form) {
  if (!field.showWhen) return false
  const dependency = form.elements[`field-${field.showWhen.key}`]
  if (!dependency) return false
  const current = dependency.type === 'checkbox' ? String(dependency.checked) : dependency.value
  return current !== String(field.showWhen.equals ?? true)
}
let state
let scope = 'home'
let filter = ''
let search = ''
let sort = 'updated'
let list = false
let timer

function notify(message) {
  clearTimeout(timer)
  const toast = select('#toast')
  toast.textContent = message
  toast.showPopover()
  timer = setTimeout(() => { toast.hidePopover(); toast.textContent = '' }, 3500)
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
  const { user, members, plugins } = state
  app.innerHTML = `<aside>${brand}<nav>
    ${Object.entries(scopes).map(([key, label]) => `<button data-action="${key}" class="${key === scope ? 'active' : ''}">${icon(key)}${label}</button>`).join('')}
    <small>工作空间</small>
    <button data-action="members">${icon('users')}团队成员</button>
    <button data-action="plugins">${icon('plugin')}插件中心</button>
    </nav><footer>${avatar(user.name, user.id)}<div>${escape(user.name)}<small>${roles[user.role]}</small></div>
    ${button('logout', 'logout', '退出登录')}</footer></aside><div class="shade" data-action="menu"></div>
    <main><header>${button('menu', 'menu', '菜单')}<strong>工作空间</strong><span class="slash">/</span>${scopes[scope]}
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
}

function scoped() {
  return state.records.filter(row => scope === 'star' ? row.favorite : scope === 'file' ? row.owner === state.user.id : true)
}

function renderRecords() {
  const records = scoped().filter(row => (!filter || row.plugin === filter) &&
    [row.title, row.author, ...row.tags, ...Object.values(row.fields).filter(value =>
      value !== null && value !== false && value !== '').map(String)].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  if (sort === 'date') records.sort((left, right) => right.date.localeCompare(left.date))
  if (sort === 'title') records.sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'))
  const container = select('#records')
  container.className = list ? 'list' : ''
  container.innerHTML = records.map(row => {
    const summary = row.fields.notes || Object.values(row.fields).find(value => typeof value === 'string' && value)
    const plugin = pluginFor(row.plugin)
    const priority = roleValue(plugin, row.fields, 'priority')
    const overdue = isOverdue(plugin, row.fields)
    return `<article data-id="${row.id}"><div class="top">${badge(plugin)}
      ${row.access === 'private' ? icon('lock') : ''}
      ${button('favorite', 'star', row.favorite ? '取消收藏' : '收藏', row.favorite ? 'gold' : '')}</div>
      <h3><button data-action="open">${escape(row.title)}</button></h3>
      <p>${escape(summary?.slice(0, 160))}</p>
      <div class="tags">${priority ? `<span class="prio ${priorityClass(plugin, priority)}">${escape(priority)}</span>` : ''}${overdue ? '<span class="overdue-chip">已超期</span>' : ''}${row.tags.map(tag => `<span>${escape(tag)}</span>`).join('')}</div>
      <footer>${avatar(row.author, row.owner)}<span>${escape(row.author)}</span><time>${row.date}</time></footer></article>`
  }).join('') || `<div class="empty">${icon('book')} ${search ? '没有匹配的记录，请更换关键词' : scope === 'star' ? '点击记录上的星标即可收藏' : '暂无记录'}</div>`
}

function show(title, content) {
  modal.innerHTML = `<header><h2>${escape(title)}</h2>${button('close', 'close', '关闭')}</header>${content}`
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
}

function details(row) {
  const plugin = pluginFor(row.plugin)
  const fields = plugin?.fields || Object.keys(row.fields).map(key => ({ key, label: key }))
  show(row.title, `<section data-id="${row.id}">${badge(plugin)}<p>${escape(row.author)} · ${row.date} · ${access[row.access]}</p>
    ${fields.map(field => {
      const value = row.fields[field.key]
      if (field.type === 'checkbox') return `<h4>${escape(field.label)}</h4><div class="notes">${value ? '是' : '否'}</div>`
      if (value === null || value === undefined || value === '') return ''

      if (field.role === 'priority') return `<h4>${escape(field.label)}</h4><div><span class="prio ${priorityClass(plugin, value)}">${escape(value)}</span></div>`
      if (field.role === 'due' && value < today()) return `<h4>${escape(field.label)}</h4><div class="notes overdue">${escape(value)}（已超期）</div>`
      return `<h4>${escape(field.label)}</h4><div class="notes">${escape(value)}</div>`
    }).join('')}
    <p>${row.tags.map(escape).join(' · ')}</p>
    <div class="actions">${row.editable && row.owner === state.user.id ? '<button class="danger" data-action="delete">删除</button>' : ''}
    ${row.editable && plugin ? `<button class="primary" data-action="edit">${icon('pen')}编辑记录</button>` : ''}</div></section>`)
}

function fieldsFor(plugin, row) {
  return plugin.fields.map(field => {
    const name = `field-${field.key}`
    const attrs = `name="${name}" ${field.required ? 'required' : ''}`
    const label = `${escape(field.label)}${field.required ? ' *' : ''}`
    const value = row?.fields[field.key]
    let html
    if (field.type === 'textarea') {
      html = `<label>${label}<textarea ${attrs} maxlength="30000" rows="${field.required ? 5 : 2}">${escape(value)}</textarea></label>`
    } else if (field.type === 'checkbox') {
      html = `<label class="check"><input type="checkbox" name="${name}" ${value ? 'checked' : ''}>${escape(field.label)}</label>`
    } else if (field.type === 'select') {
      const list = field.source === 'members'
        ? state.members.filter(member => member.role !== 'disabled').map(member => member.name)
        : field.options || []
      if (field.source === 'members' && value && !list.includes(value)) list.unshift(value)
      const entries = Object.fromEntries(list.map(option => [option, option]))
      html = `<label>${label}<select ${attrs}>${field.required ? '' : '<option value="">（未选择）</option>'}${options(entries, value)}</select></label>`
    } else if (field.type === 'number' || field.type === 'date') {
      const bounds = field.type === 'number'
        ? `${field.step !== undefined ? ` step="${escape(field.step)}"` : ''}${field.min !== undefined ? ` min="${escape(field.min)}"` : ''}${field.max !== undefined ? ` max="${escape(field.max)}"` : ''}`
        : ''
      html = `<label>${label}<input type="${field.type}"${bounds} ${attrs} value="${escape(value ?? '')}"></label>`
    } else {
      html = `<label>${label}<input ${attrs} value="${escape(value ?? '')}" maxlength="200"></label>`
    }
    if (!field.showWhen) return html
    const equals = String(field.showWhen.equals ?? true)
    return `<div class="conditional" data-show-when-key="${escape(field.showWhen.key)}" data-show-when-equals="${escape(equals)}">${html}</div>`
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
  syncConditional(select('#record'))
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
  if (action === 'members') return members()
  if (action === 'plugins') return show('插件中心', `<section>${state.plugins.map(plugin =>
    `<div>${badge(plugin)}<p>${plugin.fields.map(field => escape(field.label)).join(' · ')}</p></div>`).join('') || '尚未加载插件'}</section>`)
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
      fields: Object.fromEntries(plugin.fields.map(field => {
        const hidden = isHiddenField(field, form)
        if (field.type === 'checkbox') return [field.key, hidden ? false : form.elements[`field-${field.key}`].checked]
        return [field.key, hidden ? '' : data[`field-${field.key}`]]
      }))
    })
    if (!row) {
      scope = 'home'
      search = filter = ''
    }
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
  if (event.target.name === 'plugin') {
    select('#fields').innerHTML = fieldsFor(pluginFor(event.target.value))
    syncConditional(select('#record'))
  }
  if (event.target.form && event.target.form.id === 'record') syncConditional(event.target.form)
})
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'k' && !modal.open && state?.user) {
    event.preventDefault()
    select('.search input').focus()
  }
})
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js')
await refresh().catch(error => notify(error.message))
