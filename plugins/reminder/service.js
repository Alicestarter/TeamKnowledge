import { createServer } from 'node:http'
import { prepare, occurrence } from './schedule.js'

const secret = process.env.TK_REMINDER_TOKEN
if (!secret || !process.send) throw new Error('事件提醒服务须由主服务启动')
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-store')
  try {
    if (request.headers.authorization !== `Bearer ${secret}`)
      throw Object.assign(new Error('插件身份无效'), { status: 403 })
    if (request.method === 'GET' && request.url === '/health') return response.end('{"ok":true}')
    if (request.method !== 'POST' || !['/prepare', '/occurrence'].includes(request.url))
      throw Object.assign(new Error('插件接口不存在'), { status: 404 })
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 16384) throw Object.assign(new Error('插件请求过长'), { status: 413 })
      chunks.push(chunk)
    }
    let data
    try { data = JSON.parse(Buffer.concat(chunks).toString()) }
    catch { throw Object.assign(new Error('插件请求格式无效'), { status: 400 }) }
    if (!data || !Number.isFinite(data.now) || !data.input || typeof data.input !== 'object')
      throw Object.assign(new Error('插件请求格式无效'), { status: 400 })
    const result = request.url === '/prepare' ? prepare(data.input, data.now) : occurrence(data.input, data.now)
    response.end(JSON.stringify(result))
  } catch (error) {
    response.statusCode = error.status || 500
    response.end(JSON.stringify({ error: error.status ? error.message : '提醒插件计算失败' }))
  }
})
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }))
process.on('disconnect', () => {
  server.closeAllConnections?.()
  server.close(() => process.exit(0))
})
