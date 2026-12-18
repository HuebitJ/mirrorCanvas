import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

/**
 * 第三方宿主项目：通过 npm 安装的 @mirror/canvas 使用。
 *
 * 开发调试：alias 将 @mirror/canvas 指向画布包源码（packages/canvas/src），
 * 修改画布组件/API 后立即热更新，无需重新构建 dist。
 * 如需真实模拟"已发布包"的集成效果，删除 alias 即可走 node_modules 的 dist 产物。
 */
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@mirror/canvas': fileURLToPath(new URL('../packages/canvas/src/index.ts', import.meta.url))
    }
  },
  server: {
    port: 8000,
    strictPort: true
  }
})
