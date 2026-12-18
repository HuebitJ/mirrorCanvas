/**
 * 脚本节点媒体列单元格 hover 浮窗（角色/场景/道具）
 * 鼠标悬停单元格时展示该格全部已添加图像（缩略图网格，只读，pointer-events:none 不挡交互）；
 * 锚点为单元格底缘中点，空间不足时自动翻转到单元格上方；离开/拖拽/视口变化由上层调 hide()。
 */
import type { CanvasNodeData } from './hbcanvas-types'
import { getScriptTable, scriptImageList } from './hbcanvas-node-definitions'
import { ensurePanelScrollbarStyle } from './hbcanvas-panel-ui'

export interface ScriptCellHoverInfo {
  nodeId: string
  rowId: string
  col: string
  /** 单元格底缘中点（客户端坐标） */
  clientX: number
  clientY: number
}

export interface ScriptCellHoverConfig {
  getNode: (id: string) => CanvasNodeData | undefined
}

const THUMB = 64
const GAP = 6
const PANEL_PAD = 8
const MAX_H = 220

/** 空图/坏图占位图标：与画布空态一致的灰色山形图片图标 */
const PLACEHOLDER_SVG =
  '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#5a5f66" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round">' +
  '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/>' +
  '<path d="M5 18l5-5 3 3 3-3 3 3"/></svg>'

export class ScriptCellHoverCard {
  private config: ScriptCellHoverConfig
  private el: HTMLDivElement | null = null
  private key = ''

  constructor(config: ScriptCellHoverConfig) {
    this.config = config
  }

  /** 展示/更新浮窗（同一单元格仅刷新定位） */
  show(info: ScriptCellHoverInfo): void {
    const node = this.config.getNode(info.nodeId)
    if (!node) {
      this.hide()
      return
    }
    const { rows } = getScriptTable(node)
    const row = rows.find(r => r.id === info.rowId)
    const images = row ? scriptImageList(row, info.col) : []
    // 空格不弹浮窗（画布内已有「＋」虚线占位提示）
    if (!images.length) {
      this.hide()
      return
    }

    const key = `${info.nodeId}-${info.rowId}-${info.col}`
    const isNew = key !== this.key || !this.el
    this.key = key
    if (isNew) {
      this.destroyEl()
      const el = document.createElement('div')
      el.className = 'mc-thin-scrollbar'
      el.style.cssText =
        'position:fixed;z-index:5900;pointer-events:none;box-sizing:border-box;padding:' + PANEL_PAD + 'px;' +
        'background:var(--mc-card-bg, #262626);border:1px solid var(--mc-card-stroke-active, #85ce61);' +
        'border-radius:8px;box-shadow:0 6px 20px rgba(0, 0, 0, 0.4);' +
        `display:flex;flex-wrap:wrap;gap:${GAP}px;align-content:flex-start;overflow-y:auto;`
      for (const url of images) {
        // 缩略图容器：图片加载失败（坏链/空图）时回退占位图标，不显示浏览器破图
        const cell = document.createElement('div')
        cell.style.cssText =
          `width:${THUMB}px;height:${THUMB}px;flex:none;border-radius:5px;background:#18181b;` +
          'display:flex;align-items:center;justify-content:center;overflow:hidden;'
        const img = document.createElement('img')
        img.src = url
        img.referrerPolicy = 'no-referrer'
        img.style.cssText =
          `width:${THUMB}px;height:${THUMB}px;object-fit:contain;display:block;`
        img.onerror = () => {
          img.style.display = 'none'
          cell.innerHTML = PLACEHOLDER_SVG
        }
        cell.appendChild(img)
        el.appendChild(cell)
      }
      document.body.appendChild(el)
      this.el = el
      ensurePanelScrollbarStyle()
    }

    const el = this.el!
    // 定位：默认单元格下方 6px；下方空间不足（超出视口/浮窗高度）时翻转到上方
    const w = el.offsetWidth || THUMB * 2
    const h = el.offsetHeight || THUMB
    const maxW = window.innerWidth - 8
    let left = info.clientX - w / 2
    left = Math.max(8, Math.min(left, maxW - w))
    const belowY = info.clientY + 6
    const aboveY = info.clientY - h - 6
    const top = belowY + h > window.innerHeight - 8 ? Math.max(8, aboveY) : belowY
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }

  /** 隐藏浮窗 */
  hide(): void {
    this.key = ''
    this.destroyEl()
  }

  destroy(): void {
    this.hide()
  }

  private destroyEl(): void {
    this.el?.remove()
    this.el = null
  }
}
