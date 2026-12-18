import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'
import 'element-plus/dist/index.css'
import App from './App.vue'

// 模拟第三方宿主：只安装 @mirror/canvas，独立挂载
// 画布包内的图标组件依赖 @element-plus/icons-vue，需宿主全局注册（或按需导入）
const app = createApp(App)
app.use(ElementPlus)
for (const [name, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(name, component)
}
app.mount('#app')
