/**
 * 脚本节点单元格编辑器（HTML overlay）
 * 单击/双击表格单元格后浮层定位到对应单元格（世界坐标→客户端坐标换算），
 * - 文本列（时长/景别/运镜/描述/对白/音效）：与单元格同尺寸的输入框；时长仅允许数字，Enter/失焦提交、Esc 取消
 * - 图像列（角色/场景/道具）：图像编辑器，支持上传（外挂优先）/从画布选择/删除单张，确定写回数组
 * 视口平移/缩放时由 manager 关闭避免错位。
 * 定位规范与 PanelUI 一致：卡片真实位置读 getCardBounds（__.x/__.y），
 * 禁用 getWorldPoint（boxBounds 含标题/感应区偏移）。
 */
import type { CanvasNodeData, ScriptTableRow } from './hbcanvas-types'
import {
  SCRIPT_COLUMNS,
  SCRIPT_HEADER_H,
  SCRIPT_ROW_H,
  SCRIPT_IMAGE_COLUMNS,
  SCRIPT_AUDIO_COLUMNS,
  SCRIPT_CELL_PLACEHOLDER,
  scriptImageList,
  scriptImageNameList,
  getScriptTable
} from './hbcanvas-node-definitions'
import { ensurePanelScrollbarStyle } from './hbcanvas-panel-ui'

/** 画布媒体候选（「从画布选择」来源） */
export interface ScriptCanvasMediaOption {
  url: string
  name: string
}

/** 空图/坏图占位图标（灰色山形图片，与画布空态一致），size 为渲染像素 */
const BROKEN_IMAGE_SVG = (size: number) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#5a5f66" stroke-width="1.6" ` +
  'stroke-linecap="round" stroke-linejoin="round">' +
  '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/>' +
  '<path d="M5 18l5-5 3 3 3-3 3 3"/></svg>'

export interface ScriptCellEditorConfig {
  getContainer: () => HTMLElement | null
  /** 世界坐标 → 客户端坐标（复用 operations 换算，含缩放/平移） */
  worldToClient: (x: number, y: number) => { x: number; y: number } | null
  /** 当前视口缩放（单元格尺寸换算用） */
  getWorldScale: () => number
  /** 节点卡片世界坐标包围盒 */
  getCardBounds: (id: string) => { x: number; y: number; width: number; height: number } | null
  /** 节点数据读取（行内容/行 id 定位） */
  getNode: (id: string) => CanvasNodeData | undefined
  /** 提交（文本列：Enter/失焦；图像列：保存按钮）：上层写回 props 并重渲染；names 为图像列每张图片的名称（平行数组） */
  onCommit: (nodeId: string, rowId: string, col: string, value: string | string[], names?: string[]) => void
  /**
   * 图像列：把「同列同名」的全部图像一次性替换为新地址，返回实际替换处数。
   * 名称判定与画布展示名一致（名称数组优先，其次 URL 文件名）。
   */
  onReplaceAllSameName?: (nodeId: string, col: string, name: string, url: string) => number
  /** 图像列：统计同列同名图像的出现次数（用于「替换全部同名」的影响范围提示） */
  countSameName?: (nodeId: string, col: string, name: string) => number
  /** 编辑器关闭（无论是否提交）：上层恢复端子 hover 检测 */
  onClose: () => void
  /** 图像列上传：优先外部上传，未配置回退本地 dataURL，返回图片 URL（失败返回空串） */
  uploadImage?: (file: File) => Promise<string>
  /** 图像列「从画布选择」：导出色画布内 image 节点的媒体列表 */
  getCanvasImages?: () => ScriptCanvasMediaOption[]
  /** 音频列（音效/音频）上传：优先外部上传，未配置回退本地 dataURL */
  uploadAudio?: (file: File) => Promise<string>
  /** 音频列「从画布选择」：导出画布内 audio 节点的媒体列表 */
  getCanvasAudios?: () => ScriptCanvasMediaOption[]
}

export class ScriptCellEditor {
  private config: ScriptCellEditorConfig
  private el: HTMLTextAreaElement | null = null
  private active: { nodeId: string; rowId: string; col: string } | null = null

  // 图像编辑器（非空即媒体列编辑中）
  private imgPanel: HTMLDivElement | null = null
  private imgGrid: HTMLDivElement | null = null
  private imgImages: string[] = []
  /** 图像列每张图片对应的名称（与 imgImages 一一对应的平行数组；仅图像列维护，音频列不用） */
  private imgNames: string[] = []
  /** 当前媒体类型（图像列 / 音频列），决定缩略渲染与上传/候选来源 */
  private mediaKind: 'image' | 'audio' = 'image'
  /** 替换模式：当前生效的同名目标（空串=未开启）；开启后上传/画布选择会替换该列全部同名图像 */
  private replaceAllName = ''
  /** 替换模式命中的缩略图索引（用于把新图同步回当前单元格） */
  private replaceAllIdx = -1
  /** 提示条元素（展示替换模式影响范围与最近一次操作结果） */
  private hintBox: HTMLDivElement | null = null
  /** 提示条附加信息（最近一次操作结果） */
  private hintText = ''
  /** 媒体面板外点击关闭（document 捕获监听，openMedia 挂载 / close 移除） */
  private handleMediaDocPointerDown = (e: PointerEvent) => {
    const panel = this.imgPanel
    if (!panel || panel.contains(e.target as Node)) return
    this.close(false)
  }

  constructor(config: ScriptCellEditorConfig) {
    this.config = config
  }

  isOpen(): boolean {
    return this.active !== null
  }

  /** 打开单元格编辑器（定位到 nodeId 节点 rowId 行 col 列）；图像/音频列走媒体编辑器 */
  open(nodeId: string, rowId: string, col: string): void {
    this.close(false)
    const node = this.config.getNode(nodeId)
    const b = this.config.getCardBounds(nodeId)
    if (!node || !b) return
    const { rows } = getScriptTable(node)
    const rowIndex = rows.findIndex(r => r.id === rowId)
    if (rowIndex < 0) return

    if ((SCRIPT_IMAGE_COLUMNS as readonly string[]).includes(col)) {
      this.openMedia(nodeId, rowId, col, b, rows[rowIndex], rowIndex, 'image')
      return
    }
    if ((SCRIPT_AUDIO_COLUMNS as readonly string[]).includes(col)) {
      this.openMedia(nodeId, rowId, col, b, rows[rowIndex], rowIndex, 'audio')
      return
    }
    this.openText(nodeId, rowId, col, b, rows[rowIndex], rowIndex)
  }

  /* ---------- 文本列（与单元格同尺寸的输入框；时长仅数字） ---------- */
  private openText(
    nodeId: string,
    rowId: string,
    col: string,
    b: { x: number; y: number; width: number; height: number },
    row: ScriptTableRow,
    rowIndex: number
  ): void {
    // 列定位（列 x 自 0 累加，与浮层 DOM 行布局一致；未命中列宽直接退出）
    let colX = 0
    let colW = 0
    for (const c of SCRIPT_COLUMNS) {
      if (c.key === col) {
        colW = c.width
        break
      }
      colX += c.width
    }
    if (colW <= 0) return

    // 视口缩放：用卡片宽度在屏幕上的投影推导（与定位同源，避免 leafer.zoom 异常值）
    const origin = this.config.worldToClient(b.x, b.y)
    if (!origin) return
    const right = this.config.worldToClient(b.x + b.width, b.y)
    const scale =
      right && b.width > 1 ? Math.abs(right.x - origin.x) / b.width : this.config.getWorldScale() || 1
    const tl = this.config.worldToClient(b.x + colX, b.y + SCRIPT_HEADER_H + rowIndex * SCRIPT_ROW_H)
    if (!tl) return
    // 与单元格完全同尺寸（同起点、同宽高，随视口缩放）
    const el = document.createElement('textarea')
    el.className = 'mc-thin-scrollbar'
    el.value = ((row as unknown as Record<string, unknown>)[col] as string) ?? ''
    el.placeholder = SCRIPT_CELL_PLACEHOLDER[col] ?? '输入内容，Enter 确认'
    el.style.position = 'fixed'
    el.style.left = `${tl.x}px`
    el.style.top = `${tl.y}px`
    el.style.width = `${colW * scale}px`
    el.style.height = `${SCRIPT_ROW_H * scale}px`
    el.style.zIndex = '6000'
    el.style.boxSizing = 'border-box'
    el.style.background = '#1f1f1f'
    el.style.color = '#e5e7eb'
    el.style.border = '1px solid var(--mc-card-stroke-active, #85ce61)'
    el.style.borderRadius = '6px'
    el.style.fontSize = '13px'
    el.style.lineHeight = '1.5'
    el.style.padding = '6px 8px'
    el.style.resize = 'none'
    el.style.outline = 'none'
    el.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.35)'
    // 时长列仅允许输入数字（兼容一个小数点）
    if (col === 'duration') {
      el.addEventListener('input', () => {
        let v = el.value.replace(/[^\d.]/g, '')
        const dot = v.indexOf('.')
        if (dot > -1) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '')
        el.value = v
      })
    }
    // 阻止画布容器收到的手势冒泡（拖拽/滚轮缩放会打断编辑）
    el.addEventListener('keydown', e => {
      e.stopPropagation()
      const ke = e as KeyboardEvent
      if (ke.key === 'Enter' && !ke.shiftKey) {
        e.preventDefault()
        this.close(true)
      } else if (ke.key === 'Escape') {
        e.preventDefault()
        this.close(false)
      }
    })
    el.addEventListener('blur', () => this.close(true))
    el.addEventListener('wheel', e => e.stopPropagation())
    el.addEventListener('pointerdown', e => e.stopPropagation())
    document.body.appendChild(el)
    this.el = el
    this.active = { nodeId, rowId, col }
    requestAnimationFrame(() => {
      el.focus()
      el.select()
    })
  }

  /* ---------- 媒体列（图像 / 音频编辑器） ---------- */
  private openMedia(
    nodeId: string,
    rowId: string,
    col: string,
    b: { x: number; y: number; width: number; height: number },
    row: ScriptTableRow,
    rowIndex: number,
    kind: 'image' | 'audio'
  ): void {
    this.mediaKind = kind
    // 列定位（列 x 自 0 累加，与浮层 DOM 行布局一致）
    let colX = 0
    for (const c of SCRIPT_COLUMNS) {
      if (c.key === col) break
      colX += c.width
    }
    const colTitle = SCRIPT_COLUMNS.find(c => c.key === col)?.title ?? col
    const isAudio = kind === 'audio'
    const tl = this.config.worldToClient(b.x + colX + 4, b.y + SCRIPT_HEADER_H + rowIndex * SCRIPT_ROW_H + 4)
    if (!tl) return

    this.imgImages = scriptImageList(row, col)
    // 图像列同步初始名称数组；audio 列无名称概念，置空
    this.imgNames = isAudio ? [] : [...scriptImageNameList(row, col)]
    this.active = { nodeId, rowId, col }
    // 每次打开重置替换模式与提示（替换是「一次会话内的一次性动作」）
    this.replaceAllName = ''
    this.replaceAllIdx = -1
    this.hintText = ''

    const PANEL_W = 360
    let left = tl.x
    let top = tl.y
    if (left + PANEL_W > window.innerWidth - 8) left = Math.max(8, window.innerWidth - PANEL_W - 8)
    if (top < 8) top = 8

    const panel = document.createElement('div')
    panel.style.position = 'fixed'
    panel.style.left = `${left}px`
    panel.style.top = `${top}px`
    panel.style.width = `${PANEL_W}px`
    panel.style.zIndex = '6000'
    panel.style.boxSizing = 'border-box'
    panel.style.background = '#1f1f1f'
    panel.style.border = '1px solid var(--mc-card-stroke-active, #85ce61)'
    panel.style.borderRadius = '8px'
    panel.style.boxShadow = '0 6px 20px rgba(0, 0, 0, 0.4)'
    panel.style.fontSize = '13px'
    panel.style.color = '#e5e7eb'
    panel.style.padding = '10px'

    // 头部：标题 + 关闭
    const head = document.createElement('div')
    head.style.display = 'flex'
    head.style.alignItems = 'center'
    head.style.justifyContent = 'space-between'
    head.style.marginBottom = '8px'
    const title = document.createElement('span')
    title.textContent = isAudio ? colTitle : `${colTitle}图像`
    title.style.fontWeight = '600'
    const closeBtn = document.createElement('button')
    closeBtn.textContent = '✕'
    closeBtn.style.cssText =
      'background:none;border:none;color:#9ca3af;cursor:pointer;font-size:14px;line-height:1;padding:2px 6px'
    closeBtn.onclick = () => this.close(false)
    head.appendChild(title)
    head.appendChild(closeBtn)

    // 网格
    const grid = document.createElement('div')
    grid.style.display = 'flex'
    grid.style.flexWrap = 'wrap'
    grid.style.gap = '6px'
    grid.style.minHeight = '70px'
    grid.style.alignContent = 'flex-start'
    this.imgGrid = grid

    // 操作行
    const actions = document.createElement('div')
    actions.style.display = 'flex'
    actions.style.gap = '6px'
    actions.style.marginTop = '8px'
    const upBtn = this.makeBtn(isAudio ? '上传音频' : '上传图像', 'primary')
    const pickBtn = this.makeBtn('从画布选择', '')
    actions.appendChild(upBtn)
    actions.appendChild(pickBtn)

    // 提示条（仅图像列 + 替换模式/操作反馈时出现）
    const hintBox = document.createElement('div')
    hintBox.style.cssText =
      'display:none;margin-top:8px;padding:6px 8px;border-radius:6px;font-size:11px;line-height:1.6;' +
      'background:#1c2620;border:1px solid rgba(133,206,97,0.35);color:#cfe8c2'
    this.hintBox = hintBox

    // 从画布选择的候选列表（选中后隐藏；滚动条走全局细样式）
    const pickList = document.createElement('div')
    pickList.className = 'mc-thin-scrollbar'
    pickList.style.display = 'none'
    pickList.style.marginTop = '6px'
    pickList.style.maxHeight = '120px'
    pickList.style.overflowY = 'auto'
    pickList.style.background = '#18181b'
    pickList.style.border = '1px solid #3f3f46'
    pickList.style.borderRadius = '6px'

    // 底部按钮
    const footer = document.createElement('div')
    footer.style.display = 'flex'
    footer.style.justifyContent = 'flex-end'
    footer.style.gap = '8px'
    footer.style.marginTop = '10px'
    const saveBtn = this.makeBtn('确定', 'primary')
    footer.appendChild(saveBtn)

    panel.appendChild(head)
    panel.appendChild(grid)
    panel.appendChild(hintBox)
    panel.appendChild(actions)
    panel.appendChild(pickList)
    panel.appendChild(footer)
    document.body.appendChild(panel)
    this.imgPanel = panel
    ensurePanelScrollbarStyle()

    // 阻止手势冒泡
    panel.addEventListener('pointerdown', e => e.stopPropagation())
    panel.addEventListener('wheel', e => e.stopPropagation())
    // 面板外点击（我/空白/其他节点）立即关闭媒体编辑器（失焦即消失）
    document.addEventListener('pointerdown', this.handleMediaDocPointerDown, true)

    // 上传
    upBtn.onclick = () => this.pickAndUpload()
    // 从画布选择
    pickBtn.onclick = () => this.toggleCanvasPick(pickList)
    saveBtn.onclick = () => this.commitImage()

    this.renderImageGrid()
    requestAnimationFrame(() => panel.focus())
  }

  private makeBtn(text: string, kind: 'primary' | ''): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.textContent = text
    btn.type = 'button'
    // 按钮统一主题色：主按钮主题绿实底（hover 亮绿），次按钮 hover 边框主题绿
    const accent = 'var(--mc-card-stroke-active, #85ce61)'
    if (kind === 'primary') {
      btn.style.cssText = `border-radius:6px;cursor:pointer;font-size:12px;padding:5px 10px;border:1px solid ${accent};background:${accent};color:#08130d`
      btn.onmouseenter = () => (btn.style.background = '#35a97f')
      btn.onmouseleave = () => (btn.style.background = accent)
    } else {
      btn.style.cssText =
        'border-radius:6px;cursor:pointer;font-size:12px;padding:5px 10px;border:1px solid #3f3f46;background:#27272a;color:#e5e7eb'
      btn.onmouseenter = () => (btn.style.borderColor = accent)
      btn.onmouseleave = () => (btn.style.borderColor = '#3f3f46')
    }
    return btn
  }

  private renderImageGrid(): void {
    const grid = this.imgGrid
    if (!grid) return
    grid.innerHTML = ''
    if (!this.imgImages.length) {
      const hint = document.createElement('div')
      hint.textContent = this.mediaKind === 'audio' ? '暂无音频，点击下方按钮添加' : '暂无图像，点击下方按钮添加'
      hint.style.color = '#71717a'
      hint.style.fontSize = '12px'
      hint.style.padding = '4px 0'
      grid.appendChild(hint)
    } else {
      this.imgImages.forEach((url, i) => this.renderThumb(url, i))
    }
    this.renderHint()
  }

  /** 提示条：替换模式下说明影响范围，并展示最近一次操作结果 */
  private renderHint(): void {
    const box = this.hintBox
    if (!box) return
    const parts: string[] = []
    // 图像列常驻引导：说明「↻」入口（否则这个角标按钮没人知道是干什么的）
    if (this.mediaKind === 'image' && this.imgNames.some(n => n && n.trim())) {
      parts.push('点击缩略图左上角 ↻ 可一键替换本列全部同名图像。')
    }
    if (this.replaceAllName && this.active) {
      const count = this.config.countSameName?.(this.active.nodeId, this.active.col, this.replaceAllName) ?? 0
      parts.push(
        `已选中「${this.replaceAllName}」：上传或从画布选择将替换本列全部同名图像（共 ${count} 处），再次点击 ↻ 取消。`
      )
    }
    if (this.hintText) parts.push(this.hintText)
    if (!parts.length) {
      box.style.display = 'none'
      box.textContent = ''
      return
    }
    box.style.display = 'block'
    box.textContent = parts.join(' ')
  }

  private renderThumb(url: string, idx: number): void {
    const grid = this.imgGrid
    if (!grid) return
    const S = 92
    const wrap = document.createElement('div')
    wrap.style.position = 'relative'
    wrap.style.width = `${S}px`
    wrap.style.borderRadius = '6px'
    wrap.style.overflow = 'hidden'
    wrap.style.flex = `0 0 ${S}px`
    wrap.style.flexDirection = 'column'
    // 图像列：缩略图上一格 + 下方名称输入框（column 布局）；音频列保持单格
    const mediaBox = document.createElement('div')
    mediaBox.style.position = 'relative'
    mediaBox.style.width = `${S}px`
    mediaBox.style.height = `${S}px`
    mediaBox.style.overflow = 'hidden'
    mediaBox.style.borderRadius = '6px'
    if (this.mediaKind === 'audio') {
      // 音频项：音符图标 + 文件名（居中块），不做内联播放
      const name = decodeURIComponent(url.split('/').pop() ?? '').split('?')[0] || '音频'
      const box = document.createElement('div')
      box.title = name
      box.style.cssText =
        'width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;' +
        'background:#18181b;color:var(--mc-card-stroke-active, #85ce61)'
      box.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'
      const label = document.createElement('span')
      label.textContent = name.slice(0, 10)
      label.style.cssText =
        'max-width:86%;font-size:10px;line-height:12px;color:var(--mc-text-secondary, #9ca3af);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
      box.appendChild(label)
      mediaBox.appendChild(box)
    } else {
      // 缩略图容器：加载失败（坏链/空图）回退占位图标，不显示浏览器破图
      const box = document.createElement('div')
      box.style.cssText =
        'width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#18181b'
      const img = document.createElement('img')
      img.src = url
      img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block'
      img.referrerPolicy = 'no-referrer'
      img.onerror = () => {
        img.style.display = 'none'
        box.innerHTML = BROKEN_IMAGE_SVG(36)
      }
      box.appendChild(img)
      mediaBox.appendChild(box)
    }
    const del = document.createElement('button')
    del.textContent = '✕'
    del.type = 'button'
    del.title = this.mediaKind === 'audio' ? '删除该音频' : '删除该图'
    del.style.cssText =
      'position:absolute;top:0;right:0;width:18px;height:18px;line-height:18px;padding:0;border:none;border-radius:0 0 0 6px;background:rgba(0,0,0,0.6);color:#fff;font-size:11px;cursor:pointer;z-index:2'
    del.onclick = e => {
      e.stopPropagation()
      this.imgImages.splice(idx, 1)
      this.imgNames.splice(idx, 1)
      this.renderImageGrid()
    }
    mediaBox.appendChild(del)

    // 图像列：缩略图左上角「↻」= 一键替换本列全部同名图像（仅对有名称的条目有意义）
    let syncRep: (() => void) | null = null
    if (this.mediaKind === 'image') {
      const rep = document.createElement('button')
      rep.textContent = '↻'
      rep.type = 'button'
      const syncRepFn = () => {
        const dispName = (this.imgNames[idx] ?? '').trim()
        if (!dispName) {
          rep.style.display = 'none'
          return
        }
        rep.style.display = 'block'
        rep.title = `替换本列全部同名「${dispName}」`
        const activeMode = this.replaceAllName === dispName
        rep.style.background = activeMode ? 'var(--mc-card-stroke-active, #85ce61)' : 'rgba(0,0,0,0.6)'
        rep.style.color = activeMode ? '#08130d' : '#fff'
      }
      syncRep = syncRepFn
      rep.style.cssText =
        'position:absolute;top:0;left:0;width:18px;height:18px;line-height:17px;padding:0;border:none;' +
        'border-radius:0 0 6px 0;cursor:pointer;z-index:2;font-size:12px;background:rgba(0,0,0,0.6);color:#fff'
      rep.onclick = e => {
        e.stopPropagation()
        const dispName = (this.imgNames[idx] ?? '').trim()
        if (!dispName) return
        if (this.replaceAllName === dispName) {
          this.replaceAllName = ''
          this.replaceAllIdx = -1
          this.hintText = '已取消替换'
        } else {
          this.replaceAllName = dispName
          this.replaceAllIdx = idx
          this.hintText = ''
        }
        this.renderImageGrid()
      }
      syncRep()
      mediaBox.appendChild(rep)
    }
    wrap.appendChild(mediaBox)

    // 图像列：缩略图下方名称输入框（可编辑该图的名称，修改实时保存在 imgNames）
    if (this.mediaKind === 'image') {
      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.value = this.imgNames[idx] ?? ''
      nameInput.placeholder = '名称'
      nameInput.title = '输入该角色/场景/道具的名称'
      nameInput.style.cssText =
        'box-sizing:border-box;width:100%;margin-top:4px;padding:2px 4px;border:1px solid #3f3f46;border-radius:4px;' +
        'background:#18181b;color:#e5e7eb;font-size:11px;outline:none'
      nameInput.onfocus = () => (nameInput.style.borderColor = 'var(--mc-card-stroke-active, #85ce61)')
      nameInput.onblur = () => (nameInput.style.borderColor = '#3f3f46')
      nameInput.oninput = () => {
        this.imgNames[idx] = nameInput.value
        // 名称变化会影响「↻ 替换全部同名」的可用性与目标
        syncRep?.()
      }
      wrap.appendChild(nameInput)
    }

    grid.appendChild(wrap)
  }

  private pickAndUpload(): void {
    const isAudio = this.mediaKind === 'audio'
    const up = isAudio ? this.config.uploadAudio : this.config.uploadImage
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = isAudio ? 'audio/*' : 'image/*'
    input.onchange = async () => {
      const f = input.files?.[0]
      if (!f) return
      let url = ''
      if (up) {
        url = await up(f)
      } else {
        // 未配置上传时回退本地 dataURL
        url = await new Promise<string>(resolve => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => resolve('')
          reader.readAsDataURL(f)
        })
      }
      if (url) {
        if (this.applyReplaceMode(url)) return
        this.imgImages.push(url)
        this.imgNames.push('')
        this.renderImageGrid()
      }
    }
    input.click()
  }

  /**
   * 替换模式生效时：把新地址写入本列全部同名图像，并同步当前单元格内的缩略图。
   * 返回 true 表示已走替换分支（调用方无需再追加）。
   */
  private applyReplaceMode(url: string): boolean {
    const active = this.active
    if (!active || !this.replaceAllName) return false
    const replace = this.config.onReplaceAllSameName
    if (!replace) return false
    const name = this.replaceAllName
    const n = replace(active.nodeId, active.col, name, url)
    // 同步当前单元格的本地副本（面板内缩略图立即反映新图）
    if (this.replaceAllIdx >= 0 && this.replaceAllIdx < this.imgImages.length) {
      this.imgImages[this.replaceAllIdx] = url
      this.imgNames[this.replaceAllIdx] = name
    }
    this.hintText = n > 0 ? `已替换「${name}」共 ${n} 处` : `未找到同名「${name}」的图像`
    this.renderImageGrid()
    return true
  }

  private toggleCanvasPick(list: HTMLDivElement): void {
    const isAudio = this.mediaKind === 'audio'
    const get = isAudio ? this.config.getCanvasAudios : this.config.getCanvasImages
    const opts = get ? get() : []
    if (!opts.length) {
      list.textContent = isAudio ? '画布中暂无可用音频节点' : '画布中暂无可用图像节点'
      list.style.color = '#71717a'
      list.style.padding = '6px 8px'
      list.style.display = 'block'
      return
    }
    list.style.display = list.style.display === 'block' ? 'none' : 'block'
    if (list.childElementCount && list.style.display === 'none') return
    list.innerHTML = ''
    if (list.style.display !== 'block') return
    opts.forEach(o => {
      const row = document.createElement('div')
      row.style.display = 'flex'
      row.style.alignItems = 'center'
      row.style.gap = '6px'
      row.style.padding = '4px 6px'
      row.style.cursor = 'pointer'
      row.style.fontSize = '12px'
      row.onmouseenter = () => (row.style.background = '#27272a')
      row.onmouseleave = () => (row.style.background = 'transparent')
      row.onclick = () => {
        if (this.applyReplaceMode(o.url)) {
          list.style.display = 'none'
          return
        }
        this.imgImages.push(o.url)
        this.imgNames.push(isAudio ? '' : o.name || '')
        this.renderImageGrid()
        list.style.display = 'none'
      }
      let thumb: HTMLElement
      if (isAudio) {
        thumb = document.createElement('div')
        thumb.style.cssText =
          'width:26px;height:26px;border-radius:4px;flex:0 0 26px;display:flex;align-items:center;justify-content:center;' +
          'background:#18181b;color:var(--mc-card-stroke-active, #85ce61)'
        thumb.innerHTML =
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'
      } else {
        // 候选缩略图：加载失败（坏链/空图）回退占位图标
        const box = document.createElement('div')
        box.style.cssText =
          'width:26px;height:26px;border-radius:4px;flex:0 0 26px;display:flex;align-items:center;justify-content:center;background:#18181b'
        const img = document.createElement('img')
        img.src = o.url
        img.referrerPolicy = 'no-referrer'
        img.style.cssText = 'width:26px;height:26px;object-fit:cover;border-radius:4px'
        img.onerror = () => {
          img.style.display = 'none'
          box.innerHTML = BROKEN_IMAGE_SVG(14)
        }
        box.appendChild(img)
        thumb = box
      }
      const name = document.createElement('span')
      name.textContent = o.name || (isAudio ? '音频' : '图像')
      name.style.overflow = 'hidden'
      name.style.textOverflow = 'ellipsis'
      name.style.whiteSpace = 'nowrap'
      name.style.flex = '1'
      row.appendChild(thumb)
      row.appendChild(name)
      list.appendChild(row)
    })
  }

  private commitImage(): void {
    const active = this.active
    if (!active) return
    // 图像列：图片数组与名称数组平行写回（名称长度与图片对齐，按索引取用）
    if (this.mediaKind === 'image') {
      this.config.onCommit(active.nodeId, active.rowId, active.col, [...this.imgImages], [...this.imgNames])
    } else {
      this.config.onCommit(active.nodeId, active.rowId, active.col, [...this.imgImages])
    }
    this.close(false)
  }

  /** 关闭编辑器；commit 为 true 时文本列提交当前值（图像列由 commitImage 显式提交） */
  close(commit = true): void {
    const active = this.active
    const el = this.el
    const panel = this.imgPanel
    this.active = null
    this.el = null
    this.imgPanel = null
    this.imgGrid = null
    this.hintBox = null
    this.replaceAllName = ''
    this.replaceAllIdx = -1
    this.hintText = ''
    document.removeEventListener('pointerdown', this.handleMediaDocPointerDown, true)
    if (el) {
      // 先摘除元素（触发 blur 时 this.el 已为 null，天然防重入）
      el.remove()
      this.config.onClose()
      if (commit && active) {
        this.config.onCommit(active.nodeId, active.rowId, active.col, el.value.trim())
      }
    } else if (panel) {
      panel.remove()
      this.config.onClose()
    }
  }

  destroy(): void {
    this.close(false)
  }
}