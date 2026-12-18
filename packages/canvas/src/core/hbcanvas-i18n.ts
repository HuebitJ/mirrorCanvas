/**
 * 画布库轻量多语言：词表独立放在 src/locales/ 目录（zh-CN.ts / en.ts）
 * - locale 为 Vue 响应式 ref，切换后依赖它的 computed/模板自动刷新
 * - t(key) 取当前语言文案；缺 key 时回退中文，再回退 key 本身
 * - 切换语言用 setLocale()（写回设置中心并持久化）
 */
import { ref, computed } from 'vue'
import type { CanvasLocale } from './hbcanvas-settings'
import { getSettings, updateSettings, subscribeSettings } from './hbcanvas-settings'
import { messages, type MessageDict } from '../locales'

export type I18nKey = keyof MessageDict

/** 当前语言（响应式；初始值取设置中心持久化值） */
export const locale = ref<CanvasLocale>(getSettings().locale)

/** 取文案：缺 key 回退中文，再回退 key 本身；支持 {name} 等占位符插值 */
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const currentDict = messages[locale.value] as Record<string, string>
  const fallbackDict = messages['zh-CN'] as Record<string, string>
  let text: string = currentDict[key] ?? fallbackDict[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, String(v))
    }
  }
  return text
}

/** 切换语言并持久化（设置中心订阅会把 locale ref 同步回来） */
export function setLocale(l: CanvasLocale): void {
  updateSettings({ locale: l })
}

/** 设置中心变更（如恢复默认）时反向同步 locale ref */
subscribeSettings(s => {
  if (s.locale !== locale.value) locale.value = s.locale
})

/** 供模板/外部使用的响应式文案函数集合（computed 包装保证响应） */
export function useI18n() {
  const tr = computed(() => (key: I18nKey, params?: Record<string, string | number>) => t(key, params))
  return { t: tr, locale }
}
