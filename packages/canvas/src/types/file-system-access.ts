/**
 * File System Access API 最小类型声明
 * webcut 内部使用 window.showSaveFilePicker 导出文件（Chrome/Edge 支持），
 * TS 默认 DOM lib 未收录该 API，此处补充编译期声明（运行期有特性检测兜底）。
 *
 * 注意：以 .ts + declare global 形式声明（而非 .d.ts），
 * 因为 vite-plugin-dts 的 include 只收集 .ts/.vue，.d.ts 会被排除导致声明失效。
 */
declare global {
  interface Window {
    showSaveFilePicker?: (options?: {
      suggestedName?: string
      types?: Array<{ description?: string; accept: Record<string, string[]> }>
      excludeAcceptAllOption?: boolean
    }) => Promise<{
      createWritable(): Promise<{
        write(data: Blob | ArrayBuffer | string): Promise<void>
        close(): Promise<void>
      }>
    }>
  }
}

export {}
