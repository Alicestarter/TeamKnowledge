// Calendar calculations live in the reminder sidecar. The core owns persistence.
const formatters = new Map()

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 })
}

function text(value, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) invalid('提醒字段格式有误')
  return value.trim()
}

function formatter(timezone) {
  if (!formatters.has(timezone)) {
    let value
    try {
      value = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      })
    } catch { invalid('时区无效') }
    if (formatters.size >= 100) formatters.clear()
    formatters.set(timezone, value)
  }
  return formatters.get(timezone)
}

export function localAt(timestamp, timezone) {
  const parts = Object.fromEntries(formatter(timezone).formatToParts(timestamp).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

function parse(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) invalid('提醒时间必须是 YYYY-MM-DDTHH:mm')
  const timestamp = Date.parse(`${value}:00Z`)
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 16) !== value
    || Number(value.slice(0, 4)) < 1970) invalid('提醒时间无效')
  return timestamp
}

// Sample both sides of timezone transitions. An ambiguous clock uses its first
// occurrence. A missing clock returns null so repeating schedules can skip it.
export function toUtc(value, timezone) {
  const naive = parse(value)
  const offsets = new Set()
  for (const delta of [-36, 0, 36]) {
    const instant = naive + delta * 3600000
    offsets.add(Date.parse(`${localAt(instant, timezone)}:00Z`) - instant)
  }
  const candidates = [...offsets].map(offset => naive - offset)
    .filter(instant => localAt(instant, timezone) === value)
  return candidates.length ? Math.min(...candidates) : null
}

function dateOffset(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
}

export function prepare(body, now) {
  const title = text(body.title, 120)
  const note = text(body.note ?? '', 2000, false)
  const timezone = text(body.timezone ?? 'Asia/Shanghai', 64)
  const at = text(body.at, 16)
  const nextAt = toUtc(at, timezone)
  if (nextAt === null) invalid('该时区不存在此本地时间，请选择其他时间')
  if (nextAt <= now) invalid('提醒时间必须晚于当前时间')
  const recurrence = body.recurrence
  if (!['once', 'daily', 'weekly'].includes(recurrence)) invalid('重复规则无效')
  if (!Array.isArray(body.weekdays ?? []) || (body.weekdays ?? []).length > 7) invalid('星期格式无效')
  const weekdays = [...new Set(body.weekdays ?? [])].sort()
  if (!weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) invalid('星期必须是 0 至 6 的整数')
  if (recurrence === 'weekly') {
    if (!weekdays.includes(new Date(`${at}:00Z`).getUTCDay())) invalid('首次提醒日期必须在选中的星期内')
  } else if (weekdays.length) invalid('非每周提醒不能设置星期')
  const endsOn = body.endsOn ? text(body.endsOn, 10) : null
  if (endsOn) {
    parse(`${endsOn}T00:00`)
    if (recurrence === 'once') invalid('一次性提醒不能设置结束日期')
    if (endsOn < at.slice(0, 10)) invalid('结束日期不能早于提醒日期')
  }
  const endsAt = endsOn ? toUtc(`${endsOn}T23:59`, timezone) : null
  return { title, note, timezone, recurrence, weekdays, localAt: at, nextAt, endsOn, endsAt }
}

export function occurrence(item, now) {
  if (item.recurrence === 'once') return { scheduled: item.next_at, next: null }
  const clock = item.local_at.slice(11)
  const today = localAt(now, item.timezone).slice(0, 10)
  const endsOn = item.ends_on || (item.ends_at ? localAt(item.ends_at, item.timezone).slice(0, 10) : null)
  const date = endsOn && endsOn < today ? endsOn : today
  const matches = day => item.recurrence === 'daily'
    || item.weekdays.includes(new Date(`${day}T00:00:00Z`).getUTCDay())
  let scheduled = item.next_at
  // At most one week back is needed to find the latest eligible calendar day.
  for (let days = 0; days <= 8; days++) {
    const day = dateOffset(date, -days)
    if (!matches(day)) continue
    const instant = toUtc(`${day}T${clock}`, item.timezone)
    if (instant !== null && instant >= item.next_at && instant <= now) {
      scheduled = instant
      break
    }
  }
  let next = null
  for (let days = 0; days <= 8; days++) {
    const day = dateOffset(today, days)
    if (endsOn && day > endsOn) break
    if (!matches(day)) continue
    const instant = toUtc(`${day}T${clock}`, item.timezone)
    if (instant !== null && instant > now) { next = instant; break }
  }
  return { scheduled, next }
}
