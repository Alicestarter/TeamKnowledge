export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function decodeBasicEntities(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
}

export function safeUrl(raw) {
  const value = decodeBasicEntities(String(raw ?? '').trim())
  if (!value || /[\x00-\x1f\x7f\s]/.test(value)) return ''
  if (/^\/api\/attachments\/[1-9]\d*(\?preview=1)?$/.test(value)) return value
  if (/^(https?:\/\/|mailto:)/i.test(value)) {
    try {
      const parsed = new URL(value)
      if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return parsed.href
    } catch {
      return ''
    }
  }
  return ''
}

function renderInline(raw) {
  const tokens = []
  const stash = html => {
    const id = tokens.length
    tokens.push(html)
    return `\u0000T${id}\u0000`
  }

  // 1. Protect inline code spans first
  let text = String(raw ?? '').replace(/`([^`\n]+)`/g, (_, code) =>
    stash(`<code>${escapeHtml(code)}</code>`)
  )

  // 2. Escape all raw HTML before applying any Markdown formatting
  text = escapeHtml(text)

  // 3. Images ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (full, alt, url) => {
    const clean = safeUrl(url)
    if (!clean) return full
    return stash(`<img src="${escapeHtml(clean)}" alt="${alt}" loading="lazy">`)
  })

  // 4. Links [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (full, label, url) => {
    const clean = safeUrl(url)
    if (!clean) return full
    return stash(`<a href="${escapeHtml(clean)}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  })

  // 5. Strong / Emphasis / Strikethrough
  text = text.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/(^|[^\w])__([^_\n]+)__(?=[^\w]|$)/g, '$1<strong>$2</strong>')
  text = text.replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<em>$2</em>')
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')

  // 6. Restore stashed inline HTML tokens
  return text.replace(/\u0000T(\d+)\u0000/g, (_, index) => tokens[Number(index)])
}

function parseTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map(cell => cell.trim())
}

function parseTableAlignments(line) {
  const cells = parseTableRow(line)
  if (!cells.length || !cells.every(cell => /^:?-{3,}:?$/.test(cell))) return null
  return cells.map(cell => {
    if (cell.startsWith(':') && cell.endsWith(':')) return 'center'
    if (cell.endsWith(':')) return 'right'
    return 'left'
  })
}

function isBlockStart(lines, index) {
  const line = lines[index]
  if (!line.trim()) return true
  if (/^```/.test(line.trim())) return true
  if (/^#{1,6}\s+/.test(line)) return true
  if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) return true
  if (/^\s*>\s?/.test(line)) return true
  if (/^\s*[-*+]\s+/.test(line)) return true
  if (/^\s*\d+\.\s+/.test(line)) return true
  if (line.includes('|') && index + 1 < lines.length && parseTableAlignments(lines[index + 1])) return true
  return false
}

export function renderMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
  const html = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block
    const fence = trimmed.match(/^```([a-zA-Z0-9_-]*)\s*$/)
    if (fence) {
      const lang = fence[1]
      const codeLines = []
      i++
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const attr = lang ? ` data-lang="${escapeHtml(lang)}"` : ''
      html.push(`<pre${attr}><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // Heading
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      const level = heading[1].length
      html.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      i++
      continue
    }

    // Horizontal rule
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      html.push('<hr>')
      i++
      continue
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      html.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`)
      continue
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length) {
      const aligns = parseTableAlignments(lines[i + 1])
      if (aligns) {
        const headers = parseTableRow(line)
        i += 2
        const rows = []
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(parseTableRow(lines[i]))
          i++
        }
        const ths = aligns.map((align, col) =>
          `<th class="align-${align}">${renderInline(headers[col] ?? '')}</th>`
        ).join('')
        const trs = rows.map(cells => `<tr>${aligns.map((align, col) =>
          `<td class="align-${align}">${renderInline(cells[col] ?? '')}</td>`
        ).join('')}</tr>`).join('')
        html.push(`<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`)
        continue
      }
    }

    // Unordered list (including GFM task list)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, '')
        const task = content.match(/^\[([ xX])\]\s+(.*)$/)
        if (task) {
          const checked = task[1].toLowerCase() === 'x' ? ' checked' : ''
          items.push(`<li class="task"><input type="checkbox" disabled${checked}><span>${renderInline(task[2])}</span></li>`)
        } else {
          items.push(`<li>${renderInline(content)}</li>`)
        }
        i++
      }
      html.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, '')
        items.push(`<li>${renderInline(content)}</li>`)
        i++
      }
      html.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Paragraph
    const para = [line]
    i++
    while (i < lines.length && !isBlockStart(lines, i)) {
      para.push(lines[i])
      i++
    }
    html.push(`<p>${para.map(renderInline).join('<br>')}</p>`)
  }

  return html.join('')
}

export function markdownToPlainText(source) {
  return String(source ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
