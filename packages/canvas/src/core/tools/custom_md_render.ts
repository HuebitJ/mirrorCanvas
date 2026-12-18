/**
 * Markdown 渲染工具：将 Markdown 源文本渲染为带样式的、已做安全过滤的 HTML。
 * 供文本节点画布内容展示（TextContentUI）与文本编辑弹窗预览共用，保证渲染一致。
 */
import { marked } from 'marked'

/** 基础 HTML 安全过滤：移除脚本/样式/内联事件等危险标签与属性 */
export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const dangerous = ['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'form']
  doc.querySelectorAll(dangerous.join(',')).forEach(el => el.remove())
  doc.querySelectorAll('*').forEach(el => {
    ;[...el.attributes].forEach(attr => {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on') || name.startsWith('javascript:')) el.removeAttribute(attr.name)
    })
  })
  return doc.body.innerHTML
}

/** 渲染 Markdown 为安全 HTML；失败时返回提示占位 */
export function renderMarkdown(md: string): string {
  try {
    return sanitizeHtml(marked.parse(md, { async: false }) as string)
  } catch {
    return '<p style="color:#999">渲染失败</p>'
  }
}