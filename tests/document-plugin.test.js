import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.js'
import { loadPlugins, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_RECORD } from '../store.js'
import { markdownToPlainText, renderMarkdown, safeUrl } from '../public/markdown.js'

const password = 'temporary test password'
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex'
)
const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8')

function temporary(context) {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-doc-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

async function start(context, settings = {}) {
  const { server, setupKey } = createApp(settings)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const stop = () => new Promise(resolve => server.close(resolve))
  context.after(() => server.listening && stop())

  function client() {
    let cookie = ''
    async function json(path = 'state', method = 'GET', body, status = 200) {
      const response = await fetch(`${baseUrl}/api/${path}`, {
        method,
        headers: { cookie, 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body)
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
      const data = await response.json()
      assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(data)}`)
      return data
    }
    async function upload(recordId, filename, buffer, { status = 200, contentType = 'application/octet-stream' } = {}) {
      const headers = { cookie }
      if (contentType) headers['Content-Type'] = contentType
      if (filename !== null) headers['X-Filename'] = encodeURIComponent(filename)
      const response = await fetch(`${baseUrl}/api/records/${recordId}/attachments`, {
        method: 'POST', headers, body: buffer
      })
      const data = await response.json()
      assert.equal(response.status, status, `POST upload ${filename} ${JSON.stringify(data)}`)
      return data
    }
    async function raw(path, status = 200) {
      const response = await fetch(`${baseUrl}/api/${path}`, { headers: { cookie } })
      assert.equal(response.status, status, `GET ${path} status ${response.status}`)
      return response
    }
    return { json, upload, raw }
  }

  const admin = client()
  if (setupKey) await admin.json('setup', 'POST', { name: '管理', password, key: setupKey })
  return { admin, client, stop, baseUrl }
}

test('Markdown 渲染器支持常用语法并拦截 XSS', () => {
  const md = [
    '# 主标题',
    '',
    '普通段落包含 **加粗**、*斜体*、~~删除线~~、`code_var` 与 snake_case_name。',
    '',
    '- [x] 已完成任务',
    '- [ ] 未完成任务',
    '',
    '> 引用段落',
    '',
    '| 列A | 列B | 列C |',
    '| :--- | :---: | ---: |',
    '| 左 | 中 | 右 |',
    '',
    '```js',
    'const x = "<script>alert(1)</script>"',
    '```',
    '',
    '[安全链接](https://example.com/a_b) [危险链接](javascript:alert(1))',
    '![附图](/api/attachments/3?preview=1) ![危险图](data:text/html,<script>)',
    '<script>alert("xss")</script><img src=x onerror=alert(1)>'
  ].join('\n')

  const html = renderMarkdown(md)
  assert.match(html, /<h1>主标题<\/h1>/)
  assert.match(html, /<strong>加粗<\/strong>/)
  assert.match(html, /<em>斜体<\/em>/)
  assert.match(html, /<del>删除线<\/del>/)
  assert.match(html, /<code>code_var<\/code>/)
  assert.ok(html.includes('snake_case_name'))
  assert.match(html, /<input type="checkbox" disabled checked>/)
  assert.match(html, /<blockquote><p>引用段落<\/p><\/blockquote>/)
  assert.match(html, /<th class="align-left">列A<\/th>/)
  assert.match(html, /<th class="align-center">列B<\/th>/)
  assert.match(html, /<th class="align-right">列C<\/th>/)
  assert.ok(!html.includes('style='), '不得生成违反 CSP 的内联 style 属性')
  assert.match(html, /<pre data-lang="js"><code>const x = &quot;&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;<\/code><\/pre>/)
  assert.match(html, /<a href="https:\/\/example\.com\/a_b" target="_blank" rel="noopener noreferrer">安全链接<\/a>/)
  assert.match(html, /<img src="\/api\/attachments\/3\?preview=1" alt="附图" loading="lazy">/)
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('<img src=x'))
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(!html.includes('href="javascript:'))
  assert.equal(safeUrl('javascript:alert(1)'), '')
  assert.equal(safeUrl('data:text/html,hi'), '')
  assert.equal(safeUrl('/api/attachments/12?preview=1'), '/api/attachments/12?preview=1')

  const plain = markdownToPlainText('## 标题\n\n**加粗** 与 [链接](https://example.com)')
  assert.equal(plain, '标题 加粗 与 链接')
})

test('插件加载校验 format 与 attachments 属性', context => {
  const dir = temporary(context)
  writeFileSync(join(dir, 'bad-format.json'), JSON.stringify({
    id: 'bad', name: '坏格式', fields: [{ key: 'notes', label: '正文', format: 'markdown' }]
  }))
  assert.throws(() => loadPlugins(dir), /multiline/)

  rmSync(join(dir, 'bad-format.json'))
  writeFileSync(join(dir, 'bad-att.json'), JSON.stringify({
    id: 'bad2', name: '坏附件', attachments: 'yes', fields: [{ key: 'notes', label: '正文' }]
  }))
  assert.throws(() => loadPlugins(dir), /附件配置无效/)

  rmSync(join(dir, 'bad-att.json'))
  writeFileSync(join(dir, 'good.json'), JSON.stringify({
    id: 'good', name: '好插件', attachments: true,
    fields: [{ key: 'notes', label: '正文', multiline: true, format: 'markdown', required: true }]
  }))
  const loaded = loadPlugins(dir)
  assert.equal(loaded.get('good').attachments, true)
  assert.equal(loaded.get('good').fields[0].format, 'markdown')
})

test('文档管理插件：附件上传、预览、下载、类型拦截、数量上限与权限隔离', async context => {
  const { admin, client } = await start(context)
  const editor = client()
  const reader = client()
  const anon = client()

  await admin.json('members', 'POST', { name: '编辑', password, role: 'editor' })
  await admin.json('members', 'POST', { name: '读者', password, role: 'reader' })
  await editor.json('login', 'POST', { name: '编辑', password })
  await reader.json('login', 'POST', { name: '读者', password })

  // 确认 document 插件已加载且 course/meeting 未开启附件
  const initialState = await admin.json('state')
  const docPlugin = initialState.plugins.find(p => p.id === 'document')
  assert.ok(docPlugin)
  assert.equal(docPlugin.attachments, true)
  assert.equal(docPlugin.fields.find(f => f.key === 'notes').format, 'markdown')
  assert.equal(initialState.plugins.find(p => p.id === 'course').attachments, undefined)

  // 不支持附件的插件禁止上传
  const { id: courseId } = await admin.json('records', 'POST', {
    plugin: 'course', title: '普通课程', date: '2026-12-15', tags: [], access: 'edit',
    fields: { notes: '课程内容' }
  })
  await admin.upload(courseId, 'note.txt', Buffer.from('hi'), { status: 400 })

  // 创建私有文档并上传多种类型附件
  const { id: docId } = await admin.json('records', 'POST', {
    plugin: 'document', title: '架构设计文档', date: '2026-12-15', tags: ['设计'], access: 'private',
    fields: { summary: '系统架构说明', notes: '# 架构\n\n内容详情' }
  })

  // 非法类型、空文件、错误请求头拦截
  for (const bad of ['virus.exe', 'run.sh', 'page.html', 'pic.svg', 'evil.js', 'noext']) {
    await admin.upload(docId, bad, Buffer.from('payload'), { status: 400 })
  }
  await admin.upload(docId, 'empty.txt', Buffer.alloc(0), { status: 400 })
  await admin.upload(docId, null, Buffer.from('abc'), { status: 400 })
  await admin.upload(docId, 'note.txt', Buffer.from('abc'), { status: 415, contentType: 'application/json' })

  // 合法上传：Markdown、PNG、PDF、DOCX
  const mdAtt = await admin.upload(docId, '说明.md', Buffer.from('# 你好\n**正文**', 'utf8'))
  const pngAtt = await admin.upload(docId, '截图.png', TINY_PNG)
  const pdfAtt = await admin.upload(docId, '报告.pdf', TINY_PDF)
  const docxAtt = await admin.upload(docId, '需求.docx', Buffer.from('PK\x03\x04fake-docx'))
  assert.equal(mdAtt.preview, 'markdown')
  assert.equal(pngAtt.preview, 'image')
  assert.equal(pdfAtt.preview, 'pdf')
  assert.equal(docxAtt.preview, null)

  // 下载与预览响应头检查
  const dl = await admin.raw(`attachments/${mdAtt.id}`)
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream')
  assert.match(dl.headers.get('content-disposition'), /^attachment;/)
  assert.equal(await dl.text(), '# 你好\n**正文**')

  const mdPrev = await admin.raw(`attachments/${mdAtt.id}?preview=1`)
  assert.equal(mdPrev.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.match(mdPrev.headers.get('content-disposition'), /^inline;/)

  const pngPrev = await admin.raw(`attachments/${pngAtt.id}?preview=1`)
  assert.equal(pngPrev.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await pngPrev.arrayBuffer()), TINY_PNG)

  const pdfPrev = await admin.raw(`attachments/${pdfAtt.id}?preview=1`)
  assert.equal(pdfPrev.headers.get('content-type'), 'application/pdf')
  assert.match(pdfPrev.headers.get('content-security-policy'), /frame-ancestors 'self'/)

  await admin.raw(`attachments/${docxAtt.id}?preview=1`, 400)

  // 权限隔离：未登录 401；私有文档对他人 404
  await anon.raw(`attachments/${mdAtt.id}`, 401)
  await editor.raw(`attachments/${mdAtt.id}`, 404)
  await reader.raw(`attachments/${mdAtt.id}`, 404)
  await editor.upload(docId, 'x.txt', Buffer.from('x'), { status: 404 })
  await editor.json(`attachments/${mdAtt.id}`, 'DELETE', {}, 404)

  // 调整为团队可读（view）：editor/reader 可查看下载，不可上传或删除
  await admin.json(`records/${docId}`, 'PUT', {
    plugin: 'document', title: '架构设计文档', date: '2026-12-15', tags: ['设计'], access: 'view',
    version: 1, fields: { summary: '系统架构说明', notes: '# 架构\n\n内容详情' }
  })
  await editor.raw(`attachments/${pngAtt.id}?preview=1`, 200)
  await reader.raw(`attachments/${mdAtt.id}`, 200)
  await editor.upload(docId, 'x.txt', Buffer.from('x'), { status: 403 })
  await reader.upload(docId, 'x.txt', Buffer.from('x'), { status: 403 })
  await editor.json(`attachments/${mdAtt.id}`, 'DELETE', {}, 403)

  // 调整为团队可协作编辑（edit）：editor 可上传和删除，reader 仍 403
  await admin.json(`records/${docId}`, 'PUT', {
    plugin: 'document', title: '架构设计文档', date: '2026-12-15', tags: ['设计'], access: 'edit',
    version: 2, fields: { summary: '系统架构说明', notes: '# 架构\n\n内容详情' }
  })
  const editorAtt = await editor.upload(docId, '补充.txt', Buffer.from('editor note'))
  await reader.upload(docId, 'r.txt', Buffer.from('nope'), { status: 403 })
  await reader.json(`attachments/${editorAtt.id}`, 'DELETE', {}, 403)
  await editor.json(`attachments/${editorAtt.id}`, 'DELETE', {}, 200)
  await editor.raw(`attachments/${editorAtt.id}`, 404)

  // 达到 20 个附件上限后拦截第 21 个（当前已有 4 个）
  for (let i = 5; i <= MAX_ATTACHMENTS_PER_RECORD; i++) {
    await admin.upload(docId, `file-${i}.txt`, Buffer.from(`content ${i}`))
  }
  await admin.upload(docId, 'overflow.txt', Buffer.from('too many'), { status: 400 })
})

test('附件磁盘跨重启持久化、大小限制与级联清理', async context => {
  const dir = temporary(context)
  const filename = join(dir, 'team.db')
  const uploadsDir = join(dir, 'uploads')

  const first = await start(context, { filename })
  const { id: docId } = await first.admin.json('records', 'POST', {
    plugin: 'document', title: '持久化测试', date: '2026-12-15', tags: [], access: 'private',
    fields: { summary: '', notes: '正文' }
  })

  // 超过 20 MB 拒绝 (413)
  const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1)
  await first.admin.upload(docId, 'huge.zip', oversized, { status: 413 })

  const att1 = await first.admin.upload(docId, 'keep.txt', Buffer.from('persist-me'))
  const att2 = await first.admin.upload(docId, 'remove.txt', Buffer.from('delete-me'))
  assert.equal(readdirSync(uploadsDir).length, 2)

  // 删除单个附件会同步清理磁盘文件
  await first.admin.json(`attachments/${att2.id}`, 'DELETE', {}, 200)
  assert.equal(readdirSync(uploadsDir).length, 1)
  await first.stop()

  // 重启服务后附件仍在且可读取
  const second = await start(context, { filename })
  await second.admin.json('login', 'POST', { name: '管理', password })
  const state = await second.admin.json('state')
  assert.equal(state.records[0].attachments.length, 1)
  assert.equal(state.records[0].attachments[0].name, 'keep.txt')
  const res = await second.admin.raw(`attachments/${att1.id}`)
  assert.equal(await res.text(), 'persist-me')

  // 删除整条记录时级联清理磁盘上所有附件文件
  await second.admin.json(`records/${docId}`, 'DELETE', { version: 1 }, 200)
  assert.equal(readdirSync(uploadsDir).length, 0)
})

test('演示模式内置文档示例与内存附件可正常预览下载', async context => {
  const { client } = await start(context, { demo: true })
  const user = client()
  await user.json('login', 'POST', { demo: true })
  const state = await user.json('state')
  const doc = state.records.find(r => r.plugin === 'document')
  assert.ok(doc, '演示模式应包含文档管理示例记录')
  assert.ok(doc.attachments.length >= 2, '示例文档应包含演示附件')
  const preview = await user.raw(`attachments/${doc.attachments[0].id}?preview=1`)
  assert.match(await preview.text(), /快速上手清单/)
})
