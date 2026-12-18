/**
 * 全局类型补充
 */

interface Window {
  /** File System Access API 实验性方法 */
  showSaveFilePicker: (options?: {
    suggestedName?: string
    types?: Array<{
      description?: string
      accept?: Record<string, string[]>
    }>
  }) => Promise<FileSystemFileHandle>
}

interface FileSystemFileHandle {
  createWritable(): Promise<FileSystemWritableFileStream>
}

interface FileSystemWritableFileStream {
  write(data: Blob | BufferSource | string): Promise<void>
  close(): Promise<void>
}
