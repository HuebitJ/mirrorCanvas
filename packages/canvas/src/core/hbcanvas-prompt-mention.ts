/**
 * 提示词 @ 引用插件（hbcanvas-prompt-mention）
 *
 * 为节点属性面板的提示词输入框（contenteditable）提供 @ 绑定能力：
 *  - 输入 @ 弹出候选列表，分两组：「参考」（连线接入的源节点）与「画布内节点」（其他未接入节点）
 *  - 引用按类型顺序编号命名：文本1、文本2、图像1、图像2、音频1…
 *  - 选择条目后在输入框中插入一个不可编辑的 chip 标签（图标 + 名称）
 *  - chip 内部以 data-token 保存结构化引用标记：@[图像|图像1|nodeId]
 *  - 选择「画布内节点」时先由宿主建立连线（该节点随即转为参考节点），再按参考命名插入 chip
 *  - buildPrompt() 序列化整个输入框，产出含素材引用的完整提示词文本
 *
 * 独立于面板 UI，可复用/单独测试；参考列表数据由宿主通过 setRefs() 注入并随时更新。
 */
import { CANVAS_Z_INDEX } from './hbcanvas-z-index'

/** 引用库分类（如：角色 / 场景 / 道具） */
export interface MentionCategory {
  /** 分类标识（如 'image'） */
  key: string
  /** 分类显示名（如 '图像'），同时用作引用标记中的类别段 */
  label: string
  /** 该分类下的条目 */
  items: MentionItem[]
}

/** 引用库条目 */
export interface MentionItem {
  id: string
  name: string
  /** 可选描述（候选列表副标题） */
  desc?: string
  /** 可选封面 / 素材 URL */
  mediaUrl?: string
  /** 可选附加业务数据 */
  extra?: Record<string, unknown>
}

/** 参考节点（当前节点连线接入的源节点，@ 引用候选的数据来源） */
export interface MentionRefNode {
  id: string
  /** 节点类型：text / image / audio / video */
  kind: string
  /** 节点名称（候选列表副标题展示） */
  name?: string
  /** 附加描述（如文本节点内容） */
  desc?: string
  /** 媒体地址（图像/视频/音频） */
  mediaUrl?: string
}

/** 解析出的引用信息 */
export interface MentionRef {
  /** 分类标识 */
  categoryKey: string
  /** 分类显示名 */
  categoryLabel: string
  /** 条目 id（未匹配到库内条目时取标记内已有的 id 或空） */
  itemId: string
  /** 条目名称 */
  name: string
  /** 序列化文本中实际存在的标记（@[类别|名称] 或 @[类别|名称|id]） */
  token: string
  /** buildPrompt 输出用的补全标记（@[类别|名称|id]；无条目时与 token 一致） */
  fullToken: string
  /** 命中的库条目（未命中时为 undefined） */
  item?: MentionItem
}

/** 匹配文本中的引用标记：@[类别|名称] 或 @[类别|名称|id] */
const TOKEN_RE = /@\[([^\]|]+)\|([^\]]+)\]/g

/**
 * 块级元素：序列化时按段落补换行。
 * contenteditable 中回车会生成 <div> / <p>，若只取文本节点会把分段吞掉。
 */
const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR'])

/**
 * 光标前最近的 @ 触发词（@ 后到第一个空白/标点为止）。
 * 必须排除 [ , ]：已插入的引用 chip 序列化后是 `@[图像|图像1|id]`，
 * 若不排除会被误判成"正在输入的触发词"，导致插入 chip 后继续同行输入时弹层一直显示
 * （且弹"没有匹配的条目"），要按空格/符号/换行才消失。
 */
const TRIGGER_RE = /@([^\s@，。！？！,.[\]]*)$/

/** chip 类名（样式在 theme.scss） */
const CHIP_CLASS = 'mc-mention-chip'

/** 「画布内节点」候选分组标识与显示名（与「参考」分组区分开） */
const CANVAS_CATEGORY_KEY = 'canvas'
const CANVAS_CATEGORY_LABEL = '画布内节点'

/** 构建引用标记文本：@[类别|名称|id] */
function buildToken(label: string, name: string, id?: string): string {
  return `@[${label}|${name}${id ? `|${id}` : ''}]`
}

/** 参考节点类型 → 引用类别显示名（候选分组与引用命名前缀） */
const KIND_LABELS: Record<string, string> = {
  text: '文本',
  image: '图像',
  audio: '音频',
  video: '视频'
}

/** 分类图标（feather 风格 SVG path，fill none + stroke currentColor），按分类 key 映射 */
const MENTION_ICONS: Record<string, string> = {
  '@': '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/>',
  role: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  scene: '<path d="M3 20l5-6 4 5 4-7 5 8H3z"/><circle cx="10" cy="8" r="2"/>',
  prop: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05"/><path d="M12 22.08V12"/>',
  text: '<path d="M4 6h16M4 12h10M4 18h6"/>',
  audio: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  video: '<path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
  canvas: '<circle cx="5" cy="6" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M7.2 7.6l3.6 8M16.8 7.6l-3.6 8"/>'
}

/** 生成内联 SVG 图标字符串（stroke 使用 currentColor，跟随文字颜色） */
function iconSvg(key: string, size = 13): string {
  const body = MENTION_ICONS[key] ?? MENTION_ICONS['@']
  return (
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" ` +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    body +
    '</svg>'
  )
}

export class PromptMention {
  /** 绑定当前节点时由宿主注入：选择「画布内节点」时建立连线（返回是否连接成功） */
  onPickCanvasNode?: (canvasNodeId: string) => boolean
  /** 绑定的 contenteditable 输入框 */
  private editor: HTMLElement | null = null
  /** 当前节点的参考节点列表（@ 引用数据来源） */
  private refs: MentionRefNode[] = []
  /** 由参考节点按类型分组编号后构建的候选分类 */
  private categories: MentionCategory[] = []
  /** 画布内其他节点（排除当前节点与已接入的参考节点） */
  private canvasNodes: MentionRefNode[] = []
  /** 画布内节点候选分类（无候选时为 null） */
  private canvasCategory: MentionCategory | null = null
  private popup: HTMLDivElement | null = null
  /** @ 弹层的 z-index（提示词编辑弹窗内需高于其遮罩，由宿主通过 setPopupZIndex 调整） */
  private popupZIndex: number = CANVAS_Z_INDEX.MENTION_POPUP
  private hideTimer: number | null = null
  /** 点击输入框/弹层外部的关闭监听 */
  private docPointerHandler: ((e: MouseEvent) => void) | null = null
  private activeIndex = 0
  private filter = ''
  /** 扁平化候选（条目 + 所属分类） */
  private candidates: { item: MentionItem; category: MentionCategory }[] = []
  /** 候选 DOM 行元素（用于高亮切换） */
  private candidateRows: HTMLElement[] = []

  /* -------------------- 参考节点数据（当前节点参考列表） -------------------- */

  /**
   * 注入 / 更新当前节点的参考节点列表（@ 引用候选的数据来源）。
   * 按类型分组并顺序编号命名：文本1、文本2、图像1、图像2、音频1…
   */
  setRefs(nodes: MentionRefNode[]): void {
    this.refs = nodes ?? []
    this.categories = this.buildCategories()
    if (this.popup) this.rebuild()
  }

  getRefs(): MentionRefNode[] {
    return this.refs
  }

  /**
   * 注入 / 更新「画布内节点」候选（当前节点之外的、尚未接入的节点）。
   * 选中后由 onPickCanvasNode 建立连线转为参考节点，因此该分组只放未接入节点，避免重复。
   */
  setCanvasNodes(nodes: MentionRefNode[]): void {
    this.canvasNodes = nodes ?? []
    this.canvasCategory = this.canvasNodes.length
      ? {
          key: CANVAS_CATEGORY_KEY,
          label: CANVAS_CATEGORY_LABEL,
          items: this.canvasNodes.map(n => ({
            id: n.id,
            name: n.name || (KIND_LABELS[n.kind] ?? n.kind),
            desc: n.desc || '点击引用并自动连线',
            mediaUrl: n.mediaUrl,
            extra: { kind: n.kind }
          }))
        }
      : null
    if (this.popup) this.rebuild()
  }

  /** 参考节点按类型分组编号，构建候选分类 */
  private buildCategories(): MentionCategory[] {
    const cats: MentionCategory[] = []
    const order = ['text', 'image', 'audio', 'video']
    const known = new Set(order)
    const kinds = [
      ...order,
      ...Array.from(new Set(this.refs.map(r => r.kind))).filter(k => !known.has(k))
    ]
    for (const kind of kinds) {
      const label = KIND_LABELS[kind] ?? kind
      const nodes = this.refs.filter(r => r.kind === kind)
      if (nodes.length === 0) continue
      cats.push({
        key: kind,
        label,
        items: nodes.map((n, i) => ({
          id: n.id,
          name: `${label}${i + 1}`,
          desc: n.desc || n.name || (n.mediaUrl ? '媒体素材' : ''),
          mediaUrl: n.mediaUrl,
          extra: { kind }
        }))
      })
    }
    return cats
  }

  /* -------------------- 生命周期绑定 -------------------- */

  /** 绑定输入框（面板显示当前节点时调用，会先解绑旧输入框） */
  attach(editor: HTMLElement): void {
    this.detach()
    this.editor = editor
    editor.addEventListener('input', this.handleInput)
    editor.addEventListener('keydown', this.handleKeyDown)
    editor.addEventListener('click', this.handleClick)
    editor.addEventListener('scroll', this.handleScroll)
    editor.addEventListener('focus', this.handleFocus)
    editor.addEventListener('paste', this.handlePaste)
  }

  /** 解绑输入框（面板隐藏 / 节点移除时调用） */
  detach(): void {
    this.hide()
    const el = this.editor
    if (el) {
      el.removeEventListener('input', this.handleInput)
      el.removeEventListener('keydown', this.handleKeyDown)
      el.removeEventListener('click', this.handleClick)
      el.removeEventListener('scroll', this.handleScroll)
      el.removeEventListener('focus', this.handleFocus)
      el.removeEventListener('paste', this.handlePaste)
      this.editor = null
    }
  }

  destroy(): void {
    this.detach()
    this.refs = []
    this.categories = []
    this.canvasNodes = []
    this.canvasCategory = null
  }

  /** 调整 @ 弹层层级（提示词编辑弹窗需高于其遮罩，关闭后恢复默认值） */
  setPopupZIndex(z: number): void {
    this.popupZIndex = z
    if (this.popup) this.popup.style.zIndex = String(z)
  }

  /* -------------------- 文本序列化 -------------------- */

  /**
   * 序列化输入框为纯文本：普通文本取内容，chip 取 data-token 标记。
   * 保留分段：<br> 记一个换行，块级元素（回车生成的 div/p）之间补换行，
   * 否则多段内容提交给模型时会被拼成一整段。
   */
  getText(el?: HTMLElement | null): string {
    const target = el ?? this.editor
    if (!target) return ''
    let out = ''
    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        out += node.nodeValue ?? ''
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const elNode = node as HTMLElement
      if (elNode.classList?.contains(CHIP_CLASS)) {
        out += elNode.dataset.token ?? ''
        return
      }
      if (elNode.tagName === 'BR') {
        out += '\n'
        return
      }
      const isBlock = BLOCK_TAGS.has(elNode.tagName)
      // 块级元素之间补换行（行首不补，已有换行不重复）
      if (isBlock && out && !out.endsWith('\n')) out += '\n'
      const before = out.length
      for (const child of Array.from(elNode.childNodes)) walk(child)
      // 空块（如 <div></div>）占一行
      if (isBlock && out.length === before) out += '\n'
    }
    for (const child of Array.from(target.childNodes)) walk(child)
    return out
  }

  /**
   * 以纯文本重建输入框内容：把文本中的 @[类别|名称(|id)] 标记转回 chip 标签。
   * 供提示词编辑弹窗写回时使用。
   */
  setText(text: string): void {
    const el = this.editor
    if (!el) return
    el.textContent = ''
    const re = new RegExp(TOKEN_RE.source, 'g')
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      if (m.index > last) this.appendPlainText(el, text.slice(last, m.index))
      const label = m[1]
      const parts = m[2].split('|')
      const name = parts[0]
      const id = parts[1] ?? ''
      const category = this.categories.find(c => c.label === label)
      const item =
        category?.items.find(i => i.name === name) ??
        (id ? category?.items.find(i => i.id === id) : undefined)
      el.appendChild(
        this.buildChip(
          label,
          item?.name ?? name,
          item?.id ?? id,
          item?.mediaUrl,
          (item?.extra?.kind as string | undefined) ?? category?.key
        )
      )
      last = m.index + m[0].length
    }
    if (last < text.length) this.appendPlainText(el, text.slice(last))
    this.moveCaretToEnd()
  }

  /**
   * 插入纯文本：把 \n 换成 <br>，保证在 contenteditable 中真实换行。
   * 直接插入含 \n 的文本节点在多数浏览器里会被折叠成空格，导致分段丢失。
   */
  private appendPlainText(parent: Node, text: string): void {
    if (!text) return
    text.split('\n').forEach((line, i) => {
      if (i > 0) parent.appendChild(document.createElement('br'))
      if (line) parent.appendChild(document.createTextNode(line))
    })
  }

  /** 光标移到输入框末尾（内容重建后） */
  private moveCaretToEnd(): void {
    const el = this.editor
    if (!el) return
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = window.getSelection()
    if (!sel) return
    sel.removeAllRanges()
    sel.addRange(range)
  }

  /* -------------------- 提示词构建 -------------------- */

  /**
   * 构建完整提示词：序列化输入框文本，把无 id 的 @[类别|名称] 标记补全为
   * @[类别|名称|id]，输出含素材引用的完整内容，外部可据此解析并定位素材。
   */
  buildPrompt(): string {
    const text = this.getText()
    if (!text) return text
    let out = text
    for (const ref of this.resolveMentions()) {
      out = out.split(ref.token).join(ref.fullToken)
    }
    return out
  }

  /**
   * 构建纯文本提示词（供模型调用时使用）：
   * 把引用标记替换为纯文本名称（如「文本1」「图像2」），
   * 素材本体由参考数组（referenceImages/Audio/Video）按同序传给模型侧解析。
   */
  buildPlainPrompt(): string {
    const text = this.getText()
    if (!text) return text
    let out = text
    for (const ref of this.resolveMentions()) {
      out = out.split(ref.token).join(ref.name)
    }
    return out
  }

  /** 解析序列化文本中的引用标记列表（匹配库内条目以补全 id） */
  resolveMentions(): MentionRef[] {
    const text = this.getText()
    if (!text) return []
    const out: MentionRef[] = []
    const re = new RegExp(TOKEN_RE.source, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const label = m[1]
      const parts = m[2].split('|')
      const name = parts[0]
      const idInToken = parts[1] ?? ''
      const category = this.categories.find(c => c.label === label)
      const item =
        category?.items.find(i => i.name === name) ??
        (idInToken ? category?.items.find(i => i.id === idInToken) : undefined)
      const fullToken = item ? buildToken(label, name, item.id) : m[0]
      out.push({
        categoryKey: category?.key ?? '',
        categoryLabel: label,
        itemId: item?.id ?? idInToken,
        name,
        token: m[0],
        fullToken,
        item
      })
    }
    return out
  }

  /* -------------------- 触发检测与候选 -------------------- */

  /** 光标前的序列化文本（普通文本 + chip 标记），用于 @ 触发检测 */
  private getTextBeforeCaret(): string {
    const el = this.editor
    const sel = window.getSelection()
    if (!el || !sel || sel.rangeCount === 0) return ''
    const range = sel.getRangeAt(0)
    if (!el.contains(range.startContainer)) return ''
    const parts: string[] = []
    // 递归收集当前节点（含光标所在文本节点的光标前部分）及其之前所有兄弟内容
    const walk = (node: Node, startContainer: Node, startOffset: number): boolean => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (child === startContainer) {
            parts.push((child.nodeValue ?? '').slice(0, startOffset))
            return true
          }
          parts.push(child.nodeValue ?? '')
        } else {
          const elChild = child as HTMLElement
          if (elChild.classList?.contains(CHIP_CLASS)) {
            parts.push(elChild.dataset.token ?? '')
          } else if (walk(child, startContainer, startOffset)) {
            return true
          }
        }
      }
      return false
    }
    walk(el, range.startContainer, range.startOffset)
    return parts.join('')
  }

  /** 光标前最近是否处于 @ 触发词：返回 '@xxx'（含 @），否则 null */
  private getTrigger(): string | null {
    const before = this.getTextBeforeCaret()
    const m = before.match(TRIGGER_RE)
    return m ? m[0] : null
  }

  private handleInput = (): void => {
    const trigger = this.getTrigger()
    if (trigger !== null) {
      this.filter = trigger.slice(1)
      this.rebuild()
    } else {
      this.hide()
    }
  }

  private handleClick = (): void => {
    const trigger = this.getTrigger()
    if (trigger !== null && !this.popup) {
      this.filter = trigger.slice(1)
      this.rebuild()
    }
  }

  /** 输入框获得焦点：若光标正处于 @ 后，恢复弹出候选 */
  private handleFocus = (): void => {
    const trigger = this.getTrigger()
    if (trigger !== null && !this.popup) {
      this.filter = trigger.slice(1)
      this.rebuild()
    }
  }

  private handleScroll = (): void => {
    if (this.popup) this.positionPopup()
  }

  /** 粘贴统一为纯文本：拦截富文本粘贴，仅保留 text/plain（去掉外部颜色/字体等样式），
   *  并把换行写成 <br> 保留分段，避免段落被折叠成一整段 */
  private handlePaste = (e: ClipboardEvent): void => {
    const el = this.editor
    if (!el) return
    const raw = e.clipboardData?.getData('text/plain')
    if (raw == null) return
    e.preventDefault()
    // 统一 CRLF / CR 为 \n，保留原文分段
    const text = raw.replace(/\r\n?/g, '\n')
    // 用 insertHTML 插入转义后的纯文本 + <br>：可保留撤销栈，且不携带任何样式
    const html = text
      .split('\n')
      .map(line => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
      .join('<br>')
    if (!document.execCommand('insertHTML', false, html)) {
      // 兜底：Range 手动插入纯文本节点与 <br>
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      if (!el.contains(range.startContainer)) return
      range.deleteContents()
      const frag = document.createDocumentFragment()
      text.split('\n').forEach((line, i) => {
        if (i > 0) frag.appendChild(document.createElement('br'))
        if (line) frag.appendChild(document.createTextNode(line))
      })
      range.insertNode(frag)
      range.collapse(false)
      sel.removeAllRanges()
      sel.addRange(range)
      // 手动插入不会触发 input，需补发以同步保存提示词与高度自适应
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }))
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.popup || this.candidates.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      this.activeIndex = (this.activeIndex + 1) % this.candidates.length
      this.highlight()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      this.activeIndex = (this.activeIndex - 1 + this.candidates.length) % this.candidates.length
      this.highlight()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      this.pick(this.activeIndex)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      this.hide()
    }
  }

  /* -------------------- 弹层渲染 -------------------- */

  private rebuild(): void {
    const el = this.editor
    if (!el) return
    const q = this.filter.trim().toLowerCase()
    const list: { item: MentionItem; category: MentionCategory }[] = []
    // 分组顺序：参考（连线接入的源节点）→ 画布内节点（未接入的其他节点）
    const sources = this.canvasCategory
      ? [...this.categories, this.canvasCategory]
      : this.categories
    for (const category of sources) {
      for (const item of category.items) {
        if (!q || item.name.toLowerCase().includes(q) || (item.desc ?? '').toLowerCase().includes(q)) {
          list.push({ item, category })
        }
      }
    }
    this.candidates = list
    this.activeIndex = 0
    this.ensurePopup()
    if (list.length === 0) {
      // 空态也显示面板：@ 功能有可见反馈（未注入库 / 无匹配条目）
      this.renderEmpty()
    } else {
      this.renderList()
    }
    this.positionPopup()
    this.highlight()
  }

  private ensurePopup(): void {
    if (this.popup) return
    const el = this.editor
    if (!el) return
    const popup = document.createElement('div')
    popup.className = 'mc-mention-popup'
    Object.assign(popup.style, {
      position: 'fixed',
      zIndex: String(this.popupZIndex),
      boxSizing: 'border-box',
      maxHeight: '220px',
      overflow: 'auto',
      borderRadius: '8px',
      border: '1px solid var(--mc-card-stroke, #3a3a3a)',
      background: 'var(--mc-card-bg, #262626)',
      boxShadow: '0 6px 18px rgba(0,0,0,0.35)',
      padding: '4px'
    } as Partial<CSSStyleDeclaration>)
    // 点击弹层内不触发输入框失焦（阻止焦点转移）
    popup.addEventListener('pointerdown', e => e.preventDefault())
    popup.addEventListener('click', e => {
      const row = (e.target as HTMLElement).closest('[data-index]') as HTMLElement | null
      if (row) this.pick(Number(row.dataset.index))
    })
    // 点击输入框/弹层外部关闭
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (this.popup?.contains(t) || el.contains(t)) return
      this.hide()
    }
    document.addEventListener('pointerdown', onDoc)
    this.popup = popup
    this.docPointerHandler = onDoc
    document.body.appendChild(popup)
  }

  /** 空态渲染：未注入库 / 无匹配条目时给出提示，保证 @ 功能可见 */
  private renderEmpty(): void {
    const popup = this.popup
    if (!popup) return
    popup.innerHTML = ''
    this.candidateRows = []
    const empty = document.createElement('div')
    empty.textContent =
      this.categories.length === 0 && !this.canvasCategory
        ? '暂无可引用的内容'
        : '没有匹配的条目'
    Object.assign(empty.style, {
      padding: '10px 12px',
      color: 'var(--mc-text-secondary, #9ca3af)',
      fontSize: '12px',
      textAlign: 'center',
      whiteSpace: 'nowrap'
    } as Partial<CSSStyleDeclaration>)
    popup.appendChild(empty)
  }

  private renderList(): void {
    const popup = this.popup
    if (!popup) return
    popup.innerHTML = ''
    this.candidateRows = []
    // 按分类分组渲染，避免重复渲染同分类标题
    let lastKey: string | null = null
    this.candidates.forEach(({ item, category }, index) => {
      if (category.key !== lastKey) {
        lastKey = category.key
        const head = document.createElement('div')
        head.textContent = category.label
        Object.assign(head.style, {
          padding: '2px 8px',
          color: 'var(--mc-text-secondary, #9ca3af)',
          fontSize: '11px'
        } as Partial<CSSStyleDeclaration>)
        popup.appendChild(head)
      }
      const row = document.createElement('div')
      row.dataset.index = String(index)
      Object.assign(row.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '6px 8px',
        borderRadius: '6px',
        cursor: 'pointer',
        color: 'var(--mc-text-primary, #e5e7eb)'
      } as Partial<CSSStyleDeclaration>)
      // 左侧：缩略图（图像/视频封面）或分类图标
      const mediaBox = document.createElement('div')
      Object.assign(mediaBox.style, {
        width: '36px',
        height: '36px',
        flexShrink: '0',
        borderRadius: '6px',
        overflow: 'hidden',
        border: '1px solid var(--mc-card-stroke, #3a3a3a)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(255,255,255,0.06)'
      } as Partial<CSSStyleDeclaration>)
      if (item.mediaUrl) {
        const img = document.createElement('img')
        img.src = item.mediaUrl
        img.style.width = '100%'
        img.style.height = '100%'
        img.style.objectFit = 'cover'
        mediaBox.appendChild(img)
      } else {
        const icon = document.createElement('span')
        icon.style.display = 'inline-flex'
        icon.style.color = 'var(--mc-text-secondary, #9ca3af)'
        icon.innerHTML = iconSvg(category.key, 18)
        mediaBox.appendChild(icon)
      }
      row.appendChild(mediaBox)
      // 右侧：名称 + 描述
      const infoCol = document.createElement('div')
      Object.assign(infoCol.style, {
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        minWidth: '0'
      } as Partial<CSSStyleDeclaration>)
      const name = document.createElement('div')
      name.textContent = item.name
      Object.assign(name.style, {
        fontSize: '12px',
        lineHeight: '1.4',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis'
      } as Partial<CSSStyleDeclaration>)
      infoCol.appendChild(name)
      if (item.desc) {
        const desc = document.createElement('div')
        desc.textContent = item.desc
        Object.assign(desc.style, {
          color: 'var(--mc-text-secondary, #9ca3af)',
          fontSize: '11px',
          lineHeight: '1.3',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          maxWidth: '280px'
        } as Partial<CSSStyleDeclaration>)
        infoCol.appendChild(desc)
      }
      row.appendChild(infoCol)
      popup.appendChild(row)
      this.candidateRows.push(row)
    })
  }

  private highlight(): void {
    this.candidateRows.forEach((row, i) => {
      Object.assign(row.style, {
        background: i === this.activeIndex ? 'var(--mc-card-stroke-active, #5b8ff9)' : 'transparent',
        color: i === this.activeIndex ? '#fff' : 'var(--mc-text-primary, #e5e7eb)'
      } as Partial<CSSStyleDeclaration>)
    })
    const active = this.candidateRows[this.activeIndex]
    active?.scrollIntoView({ block: 'nearest' })
  }

  /** 计算光标在视口中的坐标（镜像 div 法），供 @ 弹层跟随输入文字位置 */
  private getCaretPosition(): { left: number; bottom: number } | null {
    const el = this.editor
    const sel = window.getSelection()
    if (!el || !sel || sel.rangeCount === 0) return null
    const range = sel.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) {
      // 无区域（如光标在文本行末）：退化为输入框底部
      const er = el.getBoundingClientRect()
      return { left: er.left, bottom: er.bottom }
    }
    return { left: rect.left, bottom: rect.bottom }
  }

  private positionPopup(): void {
    const popup = this.popup
    const el = this.editor
    if (!popup || !el) return
    const caret = this.getCaretPosition()
    const r = el.getBoundingClientRect()
    Object.assign(popup.style, {
      left: `${Math.max(8, caret?.left ?? r.left)}px`,
      top: `${(caret?.bottom ?? r.bottom) + 4}px`,
      minWidth: '200px',
      maxWidth: `${Math.max(200, r.width)}px`
    } as Partial<CSSStyleDeclaration>)
  }

  private hide(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer)
      this.hideTimer = null
    }
    if (this.popup) {
      this.popup.remove()
      this.popup = null
    }
    if (this.docPointerHandler) {
      document.removeEventListener('pointerdown', this.docPointerHandler)
      this.docPointerHandler = null
    }
    this.candidates = []
    this.candidateRows = []
  }

  /* -------------------- 选择插入（chip 标签） -------------------- */

  private pick(index: number): void {
    const c = this.candidates[index]
    if (!c) return
    // 画布内节点：需先建立连线（转为参考节点），再按参考命名插入 chip
    if (c.category.key === CANVAS_CATEGORY_KEY) {
      this.pickCanvasNode(c.item)
      return
    }
    this.insertChip(
      c.category.label,
      c.item.name,
      c.item.id,
      c.item.mediaUrl,
      c.category.key
    )
  }

  /**
   * 选择画布内节点：先回调宿主建立连线（该节点随即成为参考节点），
   * 连接成功后按参考编号命名（图像1 / 文本2…）插入 chip，
   * 保证 chip 名称与生成时下发的参考数组顺序一致。
   */
  private pickCanvasNode(item: MentionItem): void {
    const connect = this.onPickCanvasNode
    if (!connect) return
    // 连线会触发参考列表刷新，先收起弹层并记住光标位置，稍后还原以便插入 chip
    const sel = window.getSelection()
    const saved = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null
    this.hide()
    if (!connect(item.id)) {
      // 连接被拒（连接规则不允许，宿主已提示原因）：不插入引用
      return
    }
    if (saved && sel) {
      sel.removeAllRanges()
      sel.addRange(saved)
    }
    const kind = (item.extra?.kind as string | undefined) ?? ''
    const label = KIND_LABELS[kind] ?? CANVAS_CATEGORY_LABEL
    const sameKind = this.refs.filter(r => r.kind === kind)
    const idx = sameKind.findIndex(r => r.id === item.id)
    const name = idx >= 0 ? `${label}${idx + 1}` : `${label}${sameKind.length + 1}`
    const mediaUrl = (idx >= 0 && sameKind[idx].mediaUrl) || item.mediaUrl
    this.insertChip(label, name, item.id, mediaUrl, kind)
  }

  /** 在光标处插入 chip 标签（替换正在输入的 @ 触发词） */
  private insertChip(label: string, name: string, id: string, mediaUrl?: string, kind?: string): void {
    const el = this.editor
    const sel = window.getSelection()
    if (!el || !sel || sel.rangeCount === 0) return
    const range = sel.getRangeAt(0)
    if (!el.contains(range.startContainer)) return

    // 1. 删除光标前正在输入的 @ 触发词（@xxx 位于同一文本节点时）
    const startContainer = range.startContainer
    if (startContainer.nodeType === Node.TEXT_NODE) {
      const textNode = startContainer as Text
      const text = textNode.nodeValue ?? ''
      const before = text.slice(0, range.startOffset)
      const m = before.match(TRIGGER_RE)
      if (m) {
        const delStart = range.startOffset - m[0].length
        textNode.nodeValue = text.slice(0, delStart) + text.slice(range.startOffset)
        range.setStart(textNode, delStart)
        range.collapse(true)
      }
    }

    // 2. 插入 chip 标签 + 尾部空格
    const chip = this.buildChip(label, name, id, mediaUrl, kind)
    range.insertNode(chip)
    const space = document.createTextNode(' ')
    range.setStartAfter(chip)
    range.insertNode(space)

    // 3. 光标移到空格之后
    range.setStartAfter(space)
    range.collapse(true)
    sel.removeAllRanges()
    sel.addRange(range)

    this.hide()
    el.focus()
  }

  /** 构建 chip 标签元素（缩略图/类型图标 + 名称，data-token 存结构化标记） */
  private buildChip(
    label: string,
    name: string,
    id: string,
    mediaUrl?: string,
    kind?: string
  ): HTMLElement {
    const chip = document.createElement('span')
    chip.className = CHIP_CLASS
    chip.contentEditable = 'false'
    chip.dataset.token = buildToken(label, name, id)
    chip.title = `${label}：${name}`
    Object.assign(chip.style, {
      display: 'inline-flex',
      alignItems: 'center',
      verticalAlign: 'baseline',
      gap: '4px',
      margin: '0 1px',
      padding: '0 7px',
      borderRadius: '5px',
      background: 'var(--mc-accent-light, rgba(91,143,249,0.14))',
      border: '1px solid var(--mc-card-stroke-active, rgba(91,143,249,0.45))',
      color: 'var(--mc-text-primary, #e5e7eb)',
      fontSize: '12px',
      lineHeight: '1.7',
      whiteSpace: 'nowrap',
      cursor: 'default',
      userSelect: 'none'
    } as Partial<CSSStyleDeclaration>)
    // 左侧：缩略图（图像/视频封面）或类型图标（文本/音频等无图用图标）
    const thumb = document.createElement('span')
    Object.assign(thumb.style, {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '16px',
      height: '16px',
      flexShrink: '0',
      borderRadius: '3px',
      overflow: 'hidden'
    } as Partial<CSSStyleDeclaration>)
    if (mediaUrl) {
      const img = document.createElement('img')
      img.src = mediaUrl
      img.style.width = '100%'
      img.style.height = '100%'
      img.style.objectFit = 'cover'
      thumb.appendChild(img)
    } else {
      const iconKey = kind && MENTION_ICONS[kind] ? kind : '@'
      thumb.style.color = 'var(--mc-card-stroke-active, #5b8ff9)'
      thumb.innerHTML = iconSvg(iconKey, 11)
    }
    chip.appendChild(thumb)
    const labelNode = document.createElement('span')
    labelNode.textContent = name
    labelNode.style.fontWeight = '500'
    chip.appendChild(labelNode)
    return chip
  }
}
