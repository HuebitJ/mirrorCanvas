/**
 * Leafer 兼容补丁：补齐不同 leafer-ui 构建/版本缺失的 client <-> world 坐标换算方法。
 *
 * 背景：
 *  - @mirror/canvas 的 worldToClient / clientToWorld 依赖 leafer 的
 *    getClientPointByWorld / getWorldPointByClient（自动叠加 canvas 在页面中的偏移）。
 *  - leafer-ui 1.3.0 及部分构建未提供 getClientPointByWorld：worldToClient 的 fallback
 *    会返回未加偏移的坐标，导致所有跟随节点的浮层（快捷工具栏 / 输入面板 / 标题编辑框）
 *    整体上移 canvas 元素在页面中的偏移量（如编辑器顶栏高度）。
 *  - 本补丁在方法缺失时补充，换算与 leafer 内部保持一致：
 *      canvas-local = client - clientBounds 左上角
 *      client      = canvas-local + clientBounds 左上角
 *
 * 该文件为副作用模块：仅需在包入口 import 一次，不导出具名成员。
 */
import { Leafer, Platform } from 'leafer-ui'

// Leafer 全局图片加载默认 crossOrigin='anonymous'（CORS 模式）：
// 上传返回的代理地址（如 /api/Common/CosFetch）302 跳转到的 COS 直链是跨域资源，
// 若 COS 未返回 CORS 头，Leafer Image 加载必然失败 → 图片节点/视频封面空白。
// 设为 null 允许以 no-cors 模式渲染跨域图片（官方文档 Platform.image.crossOrigin = null），
// 代价是含跨域图片的画布不能导出像素（本画布导出走 JSON 序列化，不依赖 Leafer 像素导出）。
// 同源代理 302 场景仍由 resolveMediaUrl 优先转 blob（同源，无污染），此配置仅为兜底。
if (typeof Platform?.image?.crossOrigin !== 'undefined') {
  ;(Platform as { image: { crossOrigin: string | null } }).image.crossOrigin = null
}

if (typeof Leafer?.prototype?.getClientPointByWorld !== 'function') {
  Leafer.prototype.getClientPointByWorld = function (
    this: unknown,
    { x, y }: { x: number; y: number }
  ) {
    const bounds = (this as { clientBounds?: { x?: number; y?: number } }).clientBounds
    if (!bounds || typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return { x, y }
    return { x: x + bounds.x, y: y + bounds.y }
  }
}

if (typeof Leafer?.prototype?.getWorldPointByClient !== 'function') {
  Leafer.prototype.getWorldPointByClient = function (
    this: unknown,
    { clientX, clientY }: { clientX: number; clientY: number }
  ) {
    const self = this as {
      clientBounds?: { x?: number; y?: number; width?: number; height?: number }
      canvas?: { bounds?: { width?: number; height?: number } }
    }
    const bounds = self.clientBounds
    if (!bounds || typeof bounds.x !== 'number' || typeof bounds.y !== 'number') {
      return { x: clientX, y: clientY }
    }
    let x = clientX - bounds.x
    let y = clientY - bounds.y
    // 与 leafer getLocal 一致：按画布逻辑尺寸与 CSS 实际尺寸的比例修正
    const cb = self.canvas?.bounds
    if (cb && typeof cb.width === 'number' && cb.width > 0 && bounds.width && cb.width !== bounds.width) {
      x *= cb.width / bounds.width
    }
    if (cb && typeof cb.height === 'number' && cb.height > 0 && bounds.height && cb.height !== bounds.height) {
      y *= cb.height / bounds.height
    }
    return { x, y }
  }
}
