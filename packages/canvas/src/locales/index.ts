/**
 * 语言词表统一出口：新增语言在此目录新建 <locale>.ts 并在 messages 注册即可。
 */
import zhCN from './zh-CN'
import en from './en'

export const messages = {
  'zh-CN': zhCN,
  en
} as const

export type MessageDict = (typeof messages)['zh-CN']
export type LocaleId = keyof typeof messages
