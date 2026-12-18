/**
 * 文本/文档解析工具：将上传的文档文件解析为纯文本内容。
 * 支持：
 *  - 纯文本类（.txt / .md / .html / .json / .csv / 常见代码文件）：直接按文本读取
 *  - .docx：使用 mammoth 提取纯文本
 *  - 其余格式：尝试按文本读取，失败则报错
 */

const TEXT_ACCEPT_EXT = new Set([
  'txt',
  'md',
  'markdown',
  'html',
  'htm',
  'json',
  'csv',
  'xml',
  'yml',
  'yaml',
  'ini',
  'log',
  'js',
  'jsx',
  'ts',
  'tsx',
  'vue',
  'css',
  'scss',
  'less',
  'py',
  'java',
  'c',
  'cpp',
  'h',
  'go',
  'rs',
  'php',
  'rb',
  'sql',
  'sh',
  'bat'
])

function extOf(file: File): string {
  const dot = file.name.lastIndexOf('.')
  return dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : ''
}

function readAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsText(file)
  })
}

/** 解析文档文件为纯文本 */
export async function parseDocumentFile(file: File): Promise<string> {
  const ext = extOf(file)
  if (ext === 'docx') {
    // mammoth 无独立类型定义，且解析为浏览器构建，这里转 any 使用
    const mammoth: any = await import('mammoth')
    const arrayBuffer = await file.arrayBuffer()
    const result = await mammoth.extractRawText({ arrayBuffer })
    return result.value || ''
  }
  if (TEXT_ACCEPT_EXT.has(ext) || file.type.startsWith('text/')) {
    return readAsText(file)
  }
  // 兜底：尝试按文本读取
  try {
    return await readAsText(file)
  } catch {
    throw new Error(`暂不支持解析 .${ext || '未知'} 格式的文档`)
  }
}