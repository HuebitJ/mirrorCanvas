import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import pinia from './stores'
import i18n from './plugins/i18n'
import elementPlus from './plugins/element-plus'

import '@/assets/styles/global.scss'

const app = createApp(App)

app.use(pinia)
app.use(router)
app.use(i18n)
app.use(elementPlus)

app.mount('#app')
