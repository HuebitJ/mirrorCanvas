import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import dts from 'vite-plugin-dts'
import autoprefixer from 'autoprefixer'
import { resolve } from 'path'

/**
 * 画布服务包构建配置
 * - 产出 ESM（index.js）+ CJS（index.umd.cjs）+ 类型声明（index.d.ts）+ 独立样式（style.css）
 * - peerDependencies（vue / element-plus / leafer-ui / @element-plus/icons-vue）不打进包内，由宿主提供
 * - 工具类依赖（three / webcut / cropperjs 等）打进包内，第三方开箱即用
 */
const PEER_DEPS = ['vue', 'element-plus', 'leafer-ui', '@element-plus/icons-vue']

/**
 * 修复：打包进包的 CJS 依赖（如 vue3-draggable）中存在 `import Vue from 'vue'`（default import），
 * 而 vue 的 ESM 构建没有 default 导出。第三方项目对包产物重新打包时，
 * rollup 会校验失败（"default" is not exported by vue）。
 * 在 generateBundle（最终代码写盘前）将 default import 改写为 namespace import（覆盖命名导出）。
 * 说明：不用 renderChunk，因为该阶段 chunk 处于 placeholder 状态，import 语句尚未定型。
 */
const fixVueDefaultImport = {
  name: 'fix-vue-default-import',
  generateBundle(_opts: unknown, bundle: Record<string, { type: string; code: string }>) {
    for (const fileName of Object.keys(bundle)) {
      const chunk = bundle[fileName]
      if (chunk.type !== 'chunk') continue
      const out = chunk.code.replace(
        /import ([A-Za-z_$][\w$]*), \{([\s\S]*?)\} from "vue";/g,
        'import * as $1 from "vue";\nimport { $2 } from "vue";'
      )
      if (out !== chunk.code) {
        console.log(`[fix-vue-default-import] patched ${fileName}`)
        chunk.code = out
      }
    }
  }
}

export default defineConfig({
  plugins: [
    vue(),
    fixVueDefaultImport,
    dts({
      include: ['src/**/*.ts', 'src/**/*.vue'],
      exclude: ['src/**/*.d.ts'],
      rollupTypes: true
    })
  ],
  resolve: {
    alias: {
      '@canvas': resolve(__dirname, 'src')
    }
  },
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.ts'),
      name: 'MirrorCanvas',
      formats: ['es', 'umd'],
      fileName: format => (format === 'es' ? 'index.js' : 'index.umd.cjs')
    },
    rollupOptions: {
      external: PEER_DEPS,
      output: {
        globals: {
          vue: 'Vue',
          'element-plus': 'ElementPlus',
          'leafer-ui': 'LeaferUI',
          '@element-plus/icons-vue': 'ElementPlusIconsVue'
        }
      }
    },
    cssCodeSplit: true
  },
  css: {
    postcss: {
      plugins: [
        autoprefixer({})
      ]
    }
  }
})
