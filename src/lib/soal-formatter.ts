/**
 * Utility Pembersih Paste Microsoft Word & AI Auto-Formatter untuk Editor Soal CBT MUHIPO
 * - Membersihkan style/margin/spacing/numbering berantakan dari MS Word / Google Docs / Web
 * - Mencegah XSS (SAST): menghapus script, iframe, event handler on*, javascript: URL
 * - Menyediakan pengaturan manual penomoran, margin/indent, dan spasi
 * - Menyediakan AI Auto-Format otomatis untuk merapikan penomoran, margin, dan spasi soal
 */

export type NumberingStyle =
  | 'decimal'
  | 'lower-alpha'
  | 'upper-alpha'
  | 'lower-roman'
  | 'upper-roman'

export type LineSpacingPreset = '1.15' | '1.5' | '1.75' | '2'
export type ParagraphSpacingPreset = '0.25rem' | '0.6rem' | '1rem'

export interface AutoFormatResult {
  html: string
  summary: string[]
  changesCount: number
}

const DANGEROUS_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'link',
  'xml',
  'title',
  'head',
  'form',
  'input',
  'button',
  'textarea',
  'select',
])

const ALLOWED_ALIGNMENTS = new Set(['left', 'center', 'right', 'justify', 'start', 'end'])
const ALLOWED_DIRECTIONS = new Set(['ltr', 'rtl'])
const ALLOWED_LIST_STYLES = new Set([
  'decimal',
  'lower-alpha',
  'upper-alpha',
  'lower-roman',
  'upper-roman',
  'disc',
  'circle',
  'square',
])

/**
 * Deteksi apakah HTML berasal dari Apple macOS / iOS (Pages, Notes, TextEdit, Safari, Word for Mac)
 */
export function isAppleMacOrPagesHtml(html: string): boolean {
  if (!html) return false
  return (
    /Cocoa HTML Writer/i.test(html) ||
    /name=["']CocoaVersion["']/i.test(html) ||
    /Apple-interchange-newline|Apple-converted-space|Apple-tab-span/i.test(html) ||
    /class=["'](?:p1|p2|s1|li1|ul1|ol1)["']/i.test(html) ||
    /-webkit-text-stroke|-apple-system/i.test(html)
  )
}

/**
 * Deteksi sumber rich-text paste (Windows Word, Apple macOS/Pages/Notes, Google Docs, dll.)
 */
export function detectRichPasteSource(
  html: string
): 'windows-word' | 'apple-macos' | 'google-docs' | 'rich-text' | 'plain' {
  if (!html || !html.trim()) return 'plain'
  if (
    /class=["']?Mso/i.test(html) ||
    /mso-[a-z-]+:/i.test(html) ||
    /<o:p[\s>]/i.test(html) ||
    /xmlns:w=|xmlns:o=|urn:schemas-microsoft-com/i.test(html) ||
    /<!--\[if\s+!supportLists\]-->/i.test(html)
  ) {
    return 'windows-word'
  }
  if (isAppleMacOrPagesHtml(html)) {
    return 'apple-macos'
  }
  if (/id=["']docs-internal-guid-/i.test(html)) {
    return 'google-docs'
  }
  return 'rich-text'
}

/**
 * Deteksi apakah HTML berasal dari Microsoft Word / Office / Apple macOS / Google Docs
 */
export function isWordOrRichOfficeHtml(html: string): boolean {
  const source = detectRichPasteSource(html)
  return source === 'windows-word' || source === 'apple-macos' || source === 'google-docs'
}

/**
 * Cek apakah URL aman (anti javascript: / vbscript: / data:text/html)
 */
function isSafeUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase()
  if (!trimmed) return false
  if (
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('vbscript:') ||
    trimmed.startsWith('data:text/html')
  ) {
    return false
  }
  return true
}

/**
 * Konversi satuan CSS (pt, px, cm, in, em, rem) menjadi nilai rem yang bersih & aman (0..4rem)
 * agar indentasi/margin dari Word/macOS mengikuti sumber secara dinamis tanpa merusak layout
 */
function normalizeCssLengthToRem(rawVal: string, maxRem = 4): string | null {
  const match = rawVal.trim().match(/^(-?\d+(?:\.\d+)?)\s*(pt|px|cm|mm|in|em|rem)?$/i)
  if (!match) return null
  const num = parseFloat(match[1])
  if (Number.isNaN(num) || num <= 0) return null
  const unit = (match[2] || 'px').toLowerCase()
  let px = num
  if (unit === 'pt') px = num * (4 / 3)
  else if (unit === 'cm') px = num * 37.795
  else if (unit === 'mm') px = num * 3.7795
  else if (unit === 'in') px = num * 96
  else if (unit === 'em' || unit === 'rem') px = num * 16

  const rem = Math.min(maxRem, Math.max(0, Math.round((px / 16) * 4) / 4))
  if (rem <= 0) return null
  return `${rem}rem`
}

/**
 * Normalisasi line-height dari sumber (mis. 115%, 1.5, 24pt) menjadi rasio bersih (1.15 .. 2.2)
 */
function normalizeLineHeightValue(rawVal: string): string | null {
  const val = rawVal.trim().toLowerCase()
  if (!val || val === 'normal') return null
  if (val.endsWith('%')) {
    const pct = parseFloat(val)
    if (!Number.isNaN(pct) && pct >= 100 && pct <= 250) {
      return String(Math.round((pct / 100) * 100) / 100)
    }
    return null
  }
  const num = parseFloat(val)
  if (!Number.isNaN(num) && /^\d+(?:\.\d+)?$/.test(val) && num >= 1.0 && num <= 2.5) {
    return String(Math.round(num * 100) / 100)
  }
  return null
}

/**
 * Bersihkan atribut style inline agar mengikuti format sumber secara dinamis namun tetap rapi & aman
 */
function sanitizeInlineStyle(
  styleValue: string,
  tagName: string,
  preserveSpacing = false
): string {
  if (!styleValue) return ''
  const declarations = styleValue
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)

  const kept: string[] = []
  for (const decl of declarations) {
    const colonIdx = decl.indexOf(':')
    if (colonIdx === -1) continue
    const prop = decl.slice(0, colonIdx).trim().toLowerCase()
    const val = decl.slice(colonIdx + 1).trim()
    if (!val) continue

    // Abaikan semua properti proprietary MS Word / WebKit / Moz
    if (prop.startsWith('mso-') || prop.startsWith('-webkit-') || prop.startsWith('-moz-')) {
      continue
    }

    // Pertahankan text-align secara dinamis jika valid
    if (prop === 'text-align' && ALLOWED_ALIGNMENTS.has(val.toLowerCase())) {
      kept.push(`text-align: ${val.toLowerCase()}`)
      continue
    }

    // Pertahankan arah teks (RTL untuk Bahasa Arab / LTR untuk Latin)
    if (prop === 'direction' && ALLOWED_DIRECTIONS.has(val.toLowerCase())) {
      kept.push(`direction: ${val.toLowerCase()}`)
      continue
    }

    // Pertahankan warna teks, highlight, ketebalan, gaya, font & dekorasi teks dari sumber (anti url()/expression())
    if (
      (prop === 'color' ||
        prop === 'background-color' ||
        prop === 'font-weight' ||
        prop === 'font-style' ||
        prop === 'font-family' ||
        prop === 'font-size' ||
        prop === 'text-decoration' ||
        prop === 'vertical-align') &&
      !/url\s*\(|expression\s*\(|javascript:/i.test(val)
    ) {
      kept.push(`${prop}: ${val}`)
      continue
    }

    // Pertahankan list-style-type pada ol/ul secara dinamis
    if (
      (tagName === 'ol' || tagName === 'ul') &&
      prop === 'list-style-type' &&
      ALLOWED_LIST_STYLES.has(val.toLowerCase())
    ) {
      kept.push(`list-style-type: ${val.toLowerCase()}`)
      continue
    }

    // Pertahankan indentasi & margin (termasuk kanan untuk RTL Arab & atas/bawah untuk spasi paragraf) dalam batas rapi (0..4rem)
    if (
      (prop === 'margin-left' ||
        prop === 'margin-right' ||
        prop === 'padding-left' ||
        prop === 'padding-right' ||
        prop === 'text-indent') &&
      (tagName === 'p' || tagName === 'div' || tagName === 'blockquote' || tagName === 'ol' || tagName === 'ul' || tagName === 'li')
    ) {
      const rem = normalizeCssLengthToRem(val, 4)
      if (rem) {
        kept.push(`${prop}: ${rem}`)
      }
      continue
    }

    if (
      (prop === 'margin-top' || prop === 'margin-bottom') &&
      (tagName === 'p' || tagName === 'div' || tagName === 'blockquote' || tagName === 'ol' || tagName === 'ul' || tagName === 'li')
    ) {
      const rem = normalizeCssLengthToRem(val, 2.5)
      if (rem) {
        kept.push(`${prop}: ${rem}`)
      }
      continue
    }

    // Pertahankan line-height dari sumber secara dinamis jika valid & rapi
    if (prop === 'line-height') {
      const lh = normalizeLineHeightValue(val)
      if (lh) {
        kept.push(`line-height: ${lh}`)
      }
      continue
    }

    // Pertahankan style tabel yang aman
    if (tagName === 'table' || tagName === 'td' || tagName === 'th') {
      if (
        prop === 'border-collapse' ||
        prop === 'border' ||
        prop === 'padding' ||
        prop === 'vertical-align'
      ) {
        kept.push(`${prop}: ${val}`)
        continue
      }
    }

    // Pertahankan style gambar yang aman
    if (tagName === 'img') {
      if (prop === 'max-width' || prop === 'height' || prop === 'border-radius') {
        kept.push(`${prop}: ${val}`)
        continue
      }
    }

    // Jika mode preserveSpacing (misal saat user mengatur manual di toolbar)
    if (preserveSpacing) {
      if (prop === 'margin-bottom' || prop === 'margin-top') {
        const rem = normalizeCssLengthToRem(val, 2.5)
        if (rem) kept.push(`${prop}: ${rem}`)
      }
    }
  }

  return kept.join('; ')
}

/**
 * Ekstrak metadata format dominan dari HTML yang baru ditempel untuk sinkronisasi dinamis dengan toolbar
 */
export function extractDynamicFormatMeta(html: string): {
  numberingStyle?: NumberingStyle
  lineSpacing?: LineSpacingPreset
} {
  if (!html || typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return {}
  }
  const parser = new DOMParser()
  const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html')
  const container = doc.body.firstElementChild as HTMLElement | null
  if (!container) return {}

  let numberingStyle: NumberingStyle | undefined
  const firstOl = container.querySelector('ol') as HTMLElement | null
  const olStyle = firstOl?.style?.listStyleType as NumberingStyle | undefined
  if (
    olStyle &&
    ['decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman'].includes(olStyle)
  ) {
    numberingStyle = olStyle
  }

  let lineSpacing: LineSpacingPreset | undefined
  const styledBlock = container.querySelector('[style*="line-height"]') as HTMLElement | null
  const lhNum = parseFloat(styledBlock?.style?.lineHeight || '')
  if (!Number.isNaN(lhNum)) {
    if (lhNum <= 1.25) lineSpacing = '1.15'
    else if (lhNum <= 1.62) lineSpacing = '1.5'
    else if (lhNum <= 1.88) lineSpacing = '1.75'
    else lineSpacing = '2'
  }

  return { numberingStyle, lineSpacing }
}

/**
 * Deteksi pola penomoran / bullet manual di awal teks paragraf (sering terjadi saat paste dari Word)
 */
function detectListPrefix(text: string): {
  type: 'ol' | 'ul'
  listStyle: string
  stripRegex: RegExp
} | null {
  const trimmed = text.replace(/^[\u00A0\s]+/, '')
  if (!trimmed) return null

  // Bullet simbol Word/Unicode: •, ·, ▪, , –, -, *
  if (/^(?:[•·▪●○■□▸▹–—]|[-*])\s+/.test(trimmed)) {
    return {
      type: 'ul',
      listStyle: 'disc',
      stripRegex: /^[\u00A0\s]*(?:[•·▪●○■□▸▹–—]|[-*])[\u00A0\s]+/,
    }
  }

  // Angka: "1. ", "1) ", "(1) "
  if (/^(?:\(\d{1,3}\)|\d{1,3}[.)])\s+/.test(trimmed)) {
    return {
      type: 'ol',
      listStyle: 'decimal',
      stripRegex: /^[\u00A0\s]*(?:\(\d{1,3}\)|\d{1,3}[.)])[\u00A0\s]+/,
    }
  }

  // Huruf kecil: "a. ", "a) ", "(a) "
  if (/^(?:\([a-z]\)|[a-z][.)])\s+/.test(trimmed)) {
    return {
      type: 'ol',
      listStyle: 'lower-alpha',
      stripRegex: /^[\u00A0\s]*(?:\([a-z]\)|[a-z][.)])[\u00A0\s]+/,
    }
  }

  // Huruf besar: "A. ", "A) ", "(A) "
  if (/^(?:\([A-Z]\)|[A-Z][.)])\s+/.test(trimmed)) {
    return {
      type: 'ol',
      listStyle: 'upper-alpha',
      stripRegex: /^[\u00A0\s]*(?:\([A-Z]\)|[A-Z][.)])[\u00A0\s]+/,
    }
  }

  // Romawi kecil: "i. ", "ii. ", "iii. ", "iv. "
  if (/^(?:\((?:i|ii|iii|iv|v|vi|vii|viii|ix|x)\)|(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)[.)])\s+/.test(trimmed)) {
    return {
      type: 'ol',
      listStyle: 'lower-roman',
      stripRegex: /^[\u00A0\s]*(?:\((?:i|ii|iii|iv|v|vi|vii|viii|ix|x)\)|(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)[.)])[\u00A0\s]+/,
    }
  }

  return null
}

/**
 * Hapus prefix teks dari awal elemen DOM sambil mempertahankan formatting anak-anaknya (bold, italic, dll)
 */
function stripPrefixFromElement(el: HTMLElement, stripRegex: RegExp): void {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let firstTextNode: Text | null = null
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.nodeValue && node.nodeValue.trim().length > 0) {
      firstTextNode = node
      break
    }
  }
  if (firstTextNode && firstTextNode.nodeValue) {
    firstTextNode.nodeValue = firstTextNode.nodeValue.replace(stripRegex, '')
  }
}

/**
 * Konversi paragraf berurutan yang memiliki prefix penomoran/bullet menjadi <ol> / <ul> yang rapi
 */
function normalizeParagraphListsInContainer(container: HTMLElement): number {
  let convertedGroups = 0
  const children = Array.from(container.childNodes)
  let i = 0

  while (i < children.length) {
    const node = children[i]
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement
      const tag = el.tagName.toLowerCase()
      if (tag === 'p' || tag === 'div') {
        const prefix = detectListPrefix(el.textContent || '')
        if (prefix) {
          // Kumpulkan semua elemen berurutan dengan tipe list yang sama
          const group: { el: HTMLElement; stripRegex: RegExp }[] = [{ el, stripRegex: prefix.stripRegex }]
          let j = i + 1
          while (j < children.length) {
            const nextNode = children[j]
            if (nextNode.nodeType === Node.TEXT_NODE && !(nextNode.nodeValue || '').trim()) {
              j++
              continue
            }
            if (nextNode.nodeType === Node.ELEMENT_NODE) {
              const nextEl = nextNode as HTMLElement
              const nextTag = nextEl.tagName.toLowerCase()
              if (nextTag === 'p' || nextTag === 'div') {
                const nextPrefix = detectListPrefix(nextEl.textContent || '')
                if (nextPrefix && nextPrefix.type === prefix.type && nextPrefix.listStyle === prefix.listStyle) {
                  group.push({ el: nextEl, stripRegex: nextPrefix.stripRegex })
                  j++
                  continue
                }
              }
            }
            break
          }

          // Hanya konversi jika minimal 2 item berurutan, atau jika elemen memang berasal dari MsoListParagraph
          const isMsoList = el.getAttribute('data-mso-list') === '1'
          if (group.length >= 2 || isMsoList) {
            const listEl = document.createElement(prefix.type)
            listEl.style.listStyleType = prefix.listStyle
            listEl.style.paddingLeft = '1.5rem'
            listEl.style.marginBottom = '0.6rem'

            for (const item of group) {
              stripPrefixFromElement(item.el, item.stripRegex)
              const li = document.createElement('li')
              li.innerHTML = item.el.innerHTML.trim()
              listEl.appendChild(li)
            }

            container.insertBefore(listEl, group[0].el)
            for (const item of group) {
              item.el.remove()
            }
            convertedGroups++
            i = j
            continue
          }
        }
      }
    }
    i++
  }

  return convertedGroups
}

/**
 * Bersihkan elemen DOM secara rekursif
 */
function cleanDomTree(root: HTMLElement, preserveSpacing = false): void {
  const walk = (parent: Node) => {
    const children = Array.from(parent.childNodes)
    for (const child of children) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.parentNode?.removeChild(child)
        continue
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue

      const el = child as HTMLElement
      const tag = el.tagName.toLowerCase()

      // Hapus tag berbahaya atau tag khusus MS Word (<o:p>, <w:...>)
      if (DANGEROUS_TAGS.has(tag) || tag.includes(':')) {
        if (tag === 'o:p') {
          // Pertahankan isi teks di dalam <o:p> jika ada, lalu unwrap
          while (el.firstChild) {
            parent.insertBefore(el.firstChild, el)
          }
        }
        el.remove()
        continue
      }

      // Tandai paragraf list dari MS Word sebelum atribut class/style dihapus
      const cls = el.getAttribute('class') || ''
      const rawStyle = el.getAttribute('style') || ''
      const isMsoListParagraph = /MsoListParagraph/i.test(cls) || /mso-list\s*:/i.test(rawStyle)

      // Bersihkan semua atribut berbahaya (on*, class Mso*, style berantakan)
      for (const attr of Array.from(el.attributes)) {
        const attrName = attr.name.toLowerCase()
        if (attrName.startsWith('on')) {
          el.removeAttribute(attr.name)
          continue
        }
        if (attrName === 'href' || attrName === 'src') {
          if (!isSafeUrl(attr.value)) {
            el.removeAttribute(attr.name)
          }
          continue
        }
        if (attrName === 'style') {
          const cleanStyle = sanitizeInlineStyle(attr.value, tag, preserveSpacing)
          if (cleanStyle) {
            el.setAttribute('style', cleanStyle)
          } else {
            el.removeAttribute('style')
          }
          continue
        }
        if (attrName === 'class') {
          // Pertahankan hanya class internal CBT / KaTeX / arah teks RTL-LTR
          const safeClasses = attr.value
            .split(/\s+/)
            .filter((c) => /^(cbt-|katex|font-arabic|font-javanese|dir-rtl|dir-ltr|my-|max-|object-|cursor-)/.test(c))
          if (safeClasses.length > 0) {
            el.setAttribute('class', safeClasses.join(' '))
          } else {
            el.removeAttribute('class')
          }
          continue
        }
        // Konversi atribut align lawas (misal align="right" dari Word/execCommand) menjadi style text-align
        if (attrName === 'align' && tag !== 'img' && tag !== 'table') {
          const alignVal = attr.value.trim().toLowerCase()
          if (ALLOWED_ALIGNMENTS.has(alignVal) && !el.style.textAlign) {
            el.style.textAlign = alignVal
          }
          el.removeAttribute(attr.name)
          continue
        }
        // Hapus atribut lawas MS Word seperti lang, width, height, valign, bgcolor, face, size, color
        if (
          ['lang', 'face', 'size', 'color', 'bgcolor', 'width', 'height'].includes(attrName) &&
          tag !== 'img' &&
          tag !== 'table'
        ) {
          el.removeAttribute(attr.name)
        }
      }

      if (isMsoListParagraph) {
        el.setAttribute('data-mso-list', '1')
      }

      // Rekursi ke anak-anaknya
      walk(el)

      // Unwrap <font> atau <span> kosong tanpa atribut yang bermakna
      if (tag === 'font' || (tag === 'span' && el.attributes.length === 0)) {
        while (el.firstChild) {
          parent.insertBefore(el.firstChild, el)
        }
        el.remove()
      }
    }
  }

  walk(root)
}

/**
 * Bersihkan HTML hasil copy-paste dari MS Word / Google Docs / Web menjadi HTML bersih & rapi
 */
export function cleanPastedWordHtml(rawHtml: string, plainText = ''): string {
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return rawHtml || plainText
  }

  const source = rawHtml?.trim()
  if (!source) {
    if (!plainText) return ''
    // Escape HTML pada plain text (cegah XSS & lindungi tanda < > pada rumus matematika)
    const escaped = plainText
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
    const plainHtml = escaped
      .split(/\n{2,}/)
      .map((block) => `<p>${block.trim().replace(/\n/g, '<br>')}</p>`)
      .join('')
    const plainDoc = new DOMParser().parseFromString(`<div>${plainHtml}</div>`, 'text/html')
    const plainContainer = plainDoc.body.firstElementChild as HTMLElement | null
    if (plainContainer) {
      normalizeParagraphListsInContainer(plainContainer)
      return plainContainer.innerHTML.trim()
    }
    return plainHtml
  }

  // Hapus conditional comments MS Word & artefak Apple macOS (Pages/Notes/Safari) sebelum parse
  const preCleaned = source
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '')
    .replace(/<!--StartFragment-->|<!--EndFragment-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<o:p>\s*<\/o:p>/gi, '')
    .replace(/<br\s+class=["']Apple-interchange-newline["']\s*\/?>/gi, '')
    .replace(/<span\s+class=["']Apple-tab-span["'][^>]*>([\s\S]*?)<\/span>/gi, ' ')
    .replace(/<span\s+class=["']Apple-converted-space["'][^>]*>([\s\S]*?)<\/span>/gi, ' ')

  const parser = new DOMParser()
  const doc = parser.parseFromString(`<div>${preCleaned}</div>`, 'text/html')
  const container = doc.body.firstElementChild as HTMLElement | null
  if (!container) return plainText

  cleanDomTree(container, false)
  normalizeParagraphListsInContainer(container)

  // Hapus atribut sementara data-mso-list & paragraf kosong berlebih
  container.querySelectorAll('[data-mso-list]').forEach((el) => el.removeAttribute('data-mso-list'))
  container.querySelectorAll('p, div').forEach((el) => {
    const html = el.innerHTML.replace(/&nbsp;/gi, '').trim()
    if (!html && !el.querySelector('img, table, br')) {
      el.remove()
    }
  })

  return container.innerHTML.trim()
}

/**
 * AI Auto-Format di dalam sistem CBT:
 * Merapikan penomoran, margin, indentasi, dan spasi paragraf secara otomatis
 */
export function autoFormatSoalHtmlByAI(
  rawHtml: string,
  options?: {
    lineHeight?: LineSpacingPreset
    paragraphSpacing?: ParagraphSpacingPreset
  }
): AutoFormatResult {
  const lineHeight = options?.lineHeight || '1.5'
  const paragraphSpacing = options?.paragraphSpacing || '0.6rem'

  if (!rawHtml || !rawHtml.trim()) {
    return { html: '', summary: [], changesCount: 0 }
  }

  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return { html: rawHtml, summary: [], changesCount: 0 }
  }

  const summary: string[] = []
  let changesCount = 0

  const preCleaned = rawHtml
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<o:p>\s*<\/o:p>/gi, '')

  const parser = new DOMParser()
  const doc = parser.parseFromString(`<div>${preCleaned}</div>`, 'text/html')
  const container = doc.body.firstElementChild as HTMLElement | null
  if (!container) {
    return { html: rawHtml, summary: [], changesCount: 0 }
  }

  // 1. Bersihkan sisa style Word, margin aneh, dan tag kosong
  cleanDomTree(container, false)

  // 2. Konversi penomoran manual menjadi <ol> / <ul> yang rapi
  const listGroups = normalizeParagraphListsInContainer(container)
  if (listGroups > 0) {
    summary.push(`Merapikan ${listGroups} grup penomoran/daftar otomatis`)
    changesCount += listGroups
  }

  // 3. Standarisasi margin, indentasi, dan spasi baris pada paragraf & list
  const blocks = container.querySelectorAll('p, div, blockquote')
  blocks.forEach((node) => {
    const el = node as HTMLElement
    // Hapus paragraf kosong
    const textOnly = (el.textContent || '').replace(/\u00A0/g, '').trim()
    if (!textOnly && !el.querySelector('img, table')) {
      el.remove()
      changesCount++
      return
    }
    el.style.lineHeight = lineHeight
    el.style.marginBottom = paragraphSpacing
    el.style.marginTop = '0'
  })

  const lists = container.querySelectorAll('ol, ul')
  lists.forEach((node) => {
    const el = node as HTMLElement
    el.style.paddingLeft = '1.5rem'
    el.style.marginTop = '0'
    el.style.marginBottom = paragraphSpacing
    el.style.lineHeight = lineHeight
    if (el.tagName.toLowerCase() === 'ol' && !el.style.listStyleType) {
      el.style.listStyleType = 'decimal'
    }
    if (el.tagName.toLowerCase() === 'ul' && !el.style.listStyleType) {
      el.style.listStyleType = 'disc'
    }
  })

  // Hapus atribut sementara
  container.querySelectorAll('[data-mso-list]').forEach((el) => el.removeAttribute('data-mso-list'))

  const formattedHtml = container.innerHTML.trim()
  if (formattedHtml !== rawHtml.trim()) {
    summary.push(`Menyeragamkan spasi baris (${lineHeight}) & margin paragraf`)
    changesCount++
  }

  return {
    html: formattedHtml,
    summary: summary.length > 0 ? summary : ['Format penomoran, margin, dan spasi sudah rapi'],
    changesCount,
  }
}

/**
 * Terapkan spasi baris atau jarak paragraf ke seluruh konten editor (untuk kontrol manual toolbar)
 */
export function applySpacingToEditorHtml(
  rawHtml: string,
  config: {
    lineHeight?: LineSpacingPreset
    paragraphSpacing?: ParagraphSpacingPreset
  }
): string {
  if (!rawHtml || typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return rawHtml
  }
  const parser = new DOMParser()
  const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html')
  const container = doc.body.firstElementChild as HTMLElement | null
  if (!container) return rawHtml

  // Jika hanya teks polos tanpa tag blok, bungkus dengan <p>
  if (!container.querySelector('p, div, ol, ul, blockquote, table')) {
    const p = document.createElement('p')
    p.innerHTML = container.innerHTML
    container.innerHTML = ''
    container.appendChild(p)
  }

  const targets = container.querySelectorAll('p, div, li, blockquote')
  targets.forEach((node) => {
    const el = node as HTMLElement
    if (config.lineHeight) {
      el.style.lineHeight = config.lineHeight
    }
    if (config.paragraphSpacing && el.tagName.toLowerCase() !== 'li') {
      el.style.marginBottom = config.paragraphSpacing
    }
  })

  if (config.paragraphSpacing) {
    container.querySelectorAll('ol, ul').forEach((node) => {
      const el = node as HTMLElement
      el.style.marginBottom = config.paragraphSpacing!
    })
  }

  return container.innerHTML
}

