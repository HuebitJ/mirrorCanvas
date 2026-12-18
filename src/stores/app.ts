import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import i18n from '@/plugins/i18n'

export type Theme = 'light' | 'dark'
export type Locale = 'zh-CN' | 'en-US'

export const useAppStore = defineStore('app', () => {
  const theme = ref<Theme>((localStorage.getItem('mc-theme') as Theme) || 'light')
  const locale = ref<Locale>((localStorage.getItem('mc-lang') as Locale) || 'zh-CN')
  const sidebarCollapsed = ref(false)

  function toggleTheme() {
    theme.value = theme.value === 'light' ? 'dark' : 'light'
  }

  function setTheme(value: Theme) {
    theme.value = value
  }

  function setLocale(value: Locale) {
    locale.value = value
    i18n.global.locale.value = value
    localStorage.setItem('mc-lang', value)
  }

  function toggleSidebar() {
    sidebarCollapsed.value = !sidebarCollapsed.value
  }

  watch(
    theme,
    value => {
      document.documentElement.setAttribute('data-theme', value)
      localStorage.setItem('mc-theme', value)
    },
    { immediate: true }
  )

  return {
    theme,
    locale,
    sidebarCollapsed,
    toggleTheme,
    setTheme,
    setLocale,
    toggleSidebar
  }
})
