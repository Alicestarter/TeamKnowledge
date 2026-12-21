import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { check, token } from './store.js'

export function createReminderPlugin(enabled = true) {
  let child
  let starting
  let port
  let secret
  let closed = false
  let status = enabled ? 'starting' : 'disabled'

  function start() {
    check(enabled && !closed, '事件提醒插件已停用', 503)
    if (port && child?.connected) return Promise.resolve()
    if (starting) return starting
    status = 'starting'
    secret = token()
    const processChild = fork(fileURLToPath(new URL('./plugins/reminder/service.js', import.meta.url)), [], {
      env: { ...process.env, TK_REMINDER_TOKEN: secret }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: []
    })
    child = processChild
    starting = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { processChild.kill(); reject(new Error('事件提醒插件启动超时')) }, 5000)
      const fail = () => { clearTimeout(timeout); reject(new Error('事件提醒插件暂不可用')) }
      processChild.once('error', fail)
      processChild.once('exit', () => {
        if (child === processChild) { port = null; status = 'unavailable' }
        fail()
      })
      processChild.once('message', message => {
        clearTimeout(timeout)
        if (!Number.isInteger(message.port)) return fail()
        port = message.port
        status = 'healthy'
        resolve()
      })
    }).finally(() => { starting = null })
    return starting
  }

  async function call(action, input, now) {
    try {
      await start()
      const response = await fetch(`http://127.0.0.1:${port}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ input, now }), signal: AbortSignal.timeout(5000)
      })
      const result = await response.json()
      check(response.ok, result.error, response.status)
      status = 'healthy'
      return result
    } catch (error) {
      if (error.status && error.status < 500) throw error
      status = enabled ? 'unavailable' : 'disabled'
      throw Object.assign(new Error('事件提醒插件暂不可用，请稍后重试'), { status: 503 })
    }
  }

  async function close() {
    closed = true
    if (!child || child.exitCode !== null) return
    await new Promise(resolve => {
      const finish = () => { clearTimeout(force); resolve() }
      const force = setTimeout(() => { child.kill('SIGKILL'); resolve() }, 500)
      child.once('exit', finish)
      child.kill()
    })
  }

  return { start, call, close, enabled,
    state: () => ({ id: 'reminder', name: '事件提醒', kind: 'sidecar', status, enabled }) }
}
