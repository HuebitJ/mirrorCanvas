# Mirror Creator

AI 原生自由画布，支持图像视频自由编排，互动影游与多分支创作工具的前端框架。

## 技术栈

- Vue 3 + TypeScript + Vite
- Element Plus / Pinia / Vue Router 4 / vue-i18n
- 画布渲染：LeaferJS（leafer-ui + @leafer-in/editor）
- 视频剪辑：WebCut（内置于画布包）
- 3D 导演台：three.js（内置于画布包）

## 项目结构

```
src/                  # 主应用（演示宿主）
  views/editor/       # 编辑器页面（工具栏/性能面板/缩略图等宿主 UI）
  core/agent/         # Agent 模块
  stores/             # Pinia 状态管理
packages/canvas/      # 画布服务包 @mirror/canvas（可独立发布给第三方）
  src/
    core/             # 画布核心（CanvasManager 及模块）
    core/tools/       # 节点工具逻辑（裁剪/切分/字幕/音视频分离…）
    plugins/webcut/   # 视频剪辑库源码
    components/       # 组件统一按 hbcanvas-<内容类型>-<节点类型>-<功能> 命名
    styles/           # 主题变量（浅色/深色）
```

## 启动

```bash
npm install
npm run dev
```

> 主应用通过 vite alias `@mirror/canvas` 直接引用 `packages/canvas/src`，修改包代码即时热更新，无需先构建。

## 构建

```bash
npm run build        # 构建主应用
cd packages/canvas && npm run build   # 构建画布包（ESM + UMD + .d.ts）
```

---

# 画布服务包 @mirror/canvas（第三方快速上手）

画布已打包为独立包 `@mirror/canvas`，支持两种使用方式，并可与外部 API 双向调用。

## 安装

> 当前 `@mirror/canvas` 尚未发布到 npm 公共仓库，请从 GitHub 仓库本地构建后安装；后续发布到 npm 后即可直接 `npm install @mirror/canvas`。

```bash
# 1. 获取源码并构建画布包
git clone https://github.com/HuebitJ/mirrorCanvas.git
cd mirrorCanvas/packages/canvas
npm install
npm run build   # 生成 dist（ESM + UMD + 类型声明）
npm pack        # 可选：生成 mirror-canvas-x.y.z.tgz

# 2. 在宿主项目中安装（任选其一）
cd your-project
npm install <仓库路径>/packages/canvas                  # file: 引用包目录
npm install <仓库路径>/packages/canvas/mirror-canvas-x.y.z.tgz  # 安装 tgz
```

peer 依赖需宿主自行安装：`vue`、`element-plus`、`leafer-ui`、`@element-plus/icons-vue`。

## 本地联调（npm link）

### 方式 A：npm link（推荐，与线上 npm 包行为一致）

```bash
# 1. 在画布包目录建立全局链接（需先构建出 dist）
cd packages/canvas
npm run build
npm link

# 2. 在任意第三方项目中引入
cd your-project
npm link @mirror/canvas
```

- `node_modules/@mirror/canvas` 是一个符号链接，直接指向包目录，运行时按 `package.json` 的 `main/module/types` 解析到 `dist/` 产物；
- 修改包源码后需重新 `npm run build` 才会生效（入口指向 dist，不是源码热更新）；
- 调试画布包自身时建议配合项目内 `vite alias` 直接指向包 `src`（见主应用与 `demo-third-party`），边改边调、即时 HMR；
- 卸载链接：`npm unlink @mirror/canvas`（全局链接用 `npm rm -g @mirror/canvas`）。

### 方式 B：file: 协议安装（适合局域网/本机共享）

```bash
cd your-project
npm install <本地仓库路径>/packages/canvas
```

npm 会用 junction 实时指向包目录，与 npm link 效果类似。

## 方式一：Vue 组件（推荐，开箱即用）

```vue
<script setup lang="ts">
import { ref } from 'vue'
import { HbCanvasCoreView, type CanvasState } from '@mirror/canvas'
import '@mirror/canvas/style.css'

const state = ref<CanvasState | null>(null) // 已有画布数据可传入；null = 空白画布

function onChange(e: { type: string; state: CanvasState }) {
  // 每次画布变更都会通知，宿主自行持久化
  localStorage.setItem('draft', JSON.stringify(e.state))
}
</script>

<template>
  <HbCanvasCoreView :initial-data="state" @change="onChange" />
</template>
```

默认即具备完整交互（`enable-tools` 默认开启）：

- 双击节点 → 内容编辑弹窗；双击标题 → 就地重命名
- 节点工具按钮（裁剪 / 宫格切分 / 视频裁剪 / 音视频分离 / 添加字幕 / 文本编辑）→ 对应弹窗自动弹出
- 空白双击 / 右键 / 从连接点拖出到空白 → 添加节点菜单（自动连线）
- 连线被规则拒绝 → 内置 toast

### 内置浮层 UI（可开关）

`HbCanvasCoreView` 内置了工作台、缩放控件、总览缩略图、性能面板，通过 `show-*` props 开启；也可用独立组件自行组合：

```vue
<HbCanvasCoreView
  show-zoom-controls   <!-- 左下角缩放控件 -->
  show-toolbar         <!-- 底部工作台（添加节点按钮） -->
  show-minimap         <!-- 左下角总览缩略图 -->
  show-performance     <!-- 右上角性能面板 -->
/>
```

独立组件：`HbCanvasCoreToolbar`（底部工作台，`#tools` 插槽追加自定义工具按钮）、`HbCanvasCoreZoomControls`（缩放控件，`#extra` 插槽）、`HbCanvasCoreMinimap`（总览缩略图，`:manager` 传入 manager）。

性能面板挂载后可由宿主动态开关：

```ts
manager.setPerformanceVisible(false) // 关闭
manager.setPerformanceVisible(true)  // 打开
manager.togglePerformanceVisible()   // 切换，返回切换后的状态
manager.onPerformanceVisibleChange(visible => console.log('性能面板', visible))
```

### 关闭内置交互，完全自定义

```vue
<HbCanvasCoreView
  :initial-data="state"
  :enable-tools="false"
  @node-double-tap="openMyEditor"
  @node-title-double-tap="openMyRename"
  @background-double-tap="openMyMenu"
  @port-drag-empty="openMyConnectMenu"
  @connect-rejected="showMyToast"
  @change="onChange"
  @ready="m => (manager = m)"
/>
```

## 方式二：程序化 API（非 Vue 场景）

```ts
import { createCanvas } from '@mirror/canvas'

const { manager, destroy } = createCanvas(document.getElementById('app')!, {
  initialData: null,
  callbacks: {
    change: e => console.log('画布变更', e.type)
  }
})

// 外部通过 manager 操作画布内容
manager.addNode(manager.createNode('image', {
  name: '封面', x: 100, y: 200, mediaUrl: '/cover.png'
}))
manager.connectNodes('a', 'b')
manager.undo()
const json = manager.serialize()
```

> 程序化方式仅提供画布能力，不渲染弹窗 UI（弹窗是 Vue 组件）。

## 双向调用

### 外部 → 画布：操作内容 API

`CanvasManager` 暴露了完整的程序化接口，`HbCanvasCoreView` 的 `ref.manager` 与之相同：

| 能力 | 方法 |
|---|---|
| 节点 | `createNode / addNode / updateNode / removeNode` |
| 连线 | `connectNodes / validateConnection` |
| 选中 | `setActiveNodeId / setActiveNodes / isNodeSelected` |
| 历史 | `undo / redo / commitHistory` |
| 序列化 | `serialize / deserialize / saveLocal / loadLocal` |
| 快照 | `getSnapshot(label) / loadSnapshot(snapshot)`（含内容 + 视口 + 历史，一次恢复） |
| 视口 | `centerView / centerOn / zoomTo / resize` |
| 主题 | `getTheme / setTheme('light'\|'dark') / getThemeColors` |
| 分组/对齐 | `createNode('group') / ungroupNode / setNodeGroupId / alignNodes` |

### 画布 → 外部：模型/业务 API

画布通过 `CanvasModelApi`（`manager.model`）调用外部能力，支持两种接入方式：

```ts
// 方式 A：只配 baseUrl，用内置 fetch 实现
manager.model.configure({ modelBaseUrl: '/api/model', apiBaseUrl: '/api' })

// 方式 B：自定义适配器，完全接管
manager.model.configure({
  adapter: {
    textToImage: p => myAi.image(p.prompt),
    textToVideo: p => myAi.video(p.prompt),
    generateScenes: p => myAi.scenes(p.prompt),
    generateBranches: p => myAi.branches(p),
    refineText: (t, i) => myAi.refine(t, i),
    saveProject: p => myApi.save(p),
    loadProject: id => myApi.load(id),
    listProjects: () => myApi.list()
  }
})

// 后端未就绪时可用 mock 兜底联调
manager.model.configure({ enableMock: true })
```

#### 同步 / 异步轮询自动切换

adapter 可选实现 `submitTask + queryTask`（模型生成通常耗时数十秒）。实现后，`textToImage` 等能力调用**自动**切换为「提交任务 → 轮询状态 → 返回结果」，无需改动业务代码；未实现时保持同步直接调用。

```ts
manager.model.configure({
  adapter: {
    textToImage: p => myAi.image(p.prompt),   // 同步形态（后端一次完成）
    // —— 或实现异步任务，画布自动走「提交 → 轮询」——
    submitTask: async (kind, params) => {
      const { taskId } = await myBackend.createTask(kind, params)
      return { taskId }
    },
    queryTask: async taskId => myBackend.queryTask(taskId), // { taskId, status: 'pending|running|succeeded|failed|cancelled', progress?, result?, error? }
    cancelTask: async taskId => myBackend.cancelTask(taskId) // 可选
  }
})
```

`CanvasModelApi` 另暴露低阶控制供 UI 渲染进度条：`submitTask(kind, params)`、`getTaskStatus(taskId)`、`waitTask(taskId)`、`cancelTask(taskId)`；轮询间隔/超时可通过 `configure({ pollInterval, pollTimeout })` 调整（默认 2s / 10min）。内置 `HttpModelAdapter`（配置 `modelBaseUrl` 时启用）也会自动识别响应中的 `{ taskId }` 并轮询 `GET {apiBaseUrl}/task/{id}`。

#### 媒体文件上传（文本 / 图像 / 视频 / 音频节点）

节点内容编辑弹窗的上传入口（上传图片、视频、音频文件）支持外部上传接口：adapter 实现 `uploadFile(file, kind)` 后，文件将上传到外部服务，返回的 URL 写入节点 `mediaUrl`；未实现时画布自动回退本地 `dataURL` / `objectURL`。

```ts
manager.model.configure({
  adapter: {
    uploadFile: async (file, kind) => {
      const form = new FormData()
      form.append('file', file)
      form.append('kind', kind) // 'text' | 'image' | 'video' | 'audio'
      const { url } = await myApi.upload('/api/upload', form)
      return url
    }
  }
})

manager.model.supportsUpload // true = 已配置外部上传
```

## 主题

画布自动跟随宿主主题（监听 `<html data-theme="light|dark">`），切换主题即可联动刷新，无需额外传参。也可通过 `darkMode` prop 手动指定部分弹窗（如视频剪辑器）的主题。

程序化控制：

```ts
manager.setTheme('light')          // 切换并自动重绘画布
manager.getTheme()                 // 读取当前主题
```

## 模型配置动态注册（按项目注入）

模型配置（节点输入面板的模型列表与参数组）支持运行期动态增删，适配不同项目的后端模型差异：

```ts
import { registerModel, unregisterModel, resetModelConfigs, getAllModelConfigs } from '@mirror/canvas'

// 1. 项目启动时按需注入定制模型（prepend 置顶 + setDefault 设为默认）
registerModel('image', {
  id: 'my-model',
  name: '我的模型',
  description: '项目专属图像模型',
  cost: '30s',
  tag: '项目定制',
  params: [
    { key: 'style', label: '风格', kind: 'chip-grid',
      options: [{ label: '写实', value: 'real' }, { label: '卡通', value: 'cartoon' }],
      defaultValue: 'real' }
  ]
}, { prepend: true, setDefault: true })

// 2. 切换项目前恢复出厂默认（清除全部注入）
resetModelConfigs()

// 其他：unregisterModel(kind, modelId) 移除单个模型
//      setModelKindConfig(kind, { defaultModelId, models }) 整体覆盖某一类节点
//      getAllModelConfigs() 读取当前生效配置（深拷贝）
```

- 面板每次渲染实时读取最新配置；已挂载的节点面板在配置变更后下次打开时自动重建（保留用户主动选择的模型，被移除/默认值回落到新默认）；
- 参数组支持 `chip-grid`（按钮网格）、`switch`（开关）、`voice-list`（音色列表，带试听）。

## 导出工具弹窗组件

画布包同时导出全部工具弹窗，宿主可在自己的工具栏中自行挂载：

`HbCanvasCoreView`（画布主组件）、`HbCanvasAttributetoolNodeEdit`（节点内容/属性编辑）、`HbCanvasAttributetoolNodeTitle`（标题就地重命名）、`HbCanvasQuicktoolImageCut`（图像裁剪）、`HbCanvasQuicktoolImageSplit`（宫格切分）、`HbCanvasQuicktoolVideoCut`（视频裁剪）、`HbCanvasQuicktoolVideoSeparate`（音视频分离）、`HbCanvasQuicktoolVideoSubtitle`（添加字幕）、`HbCanvasDlgTextEdit`（文本编辑弹窗）、`HbCanvasPlugDraw`（画板）、`HbCanvasPlugVideoClip`（剪辑，含子组件 `HbCanvasPlugVideoClipHeader` / `HbCanvasPlugVideoClipSplitBtn`）、`HbCanvasPlugDirectorConsole`（3D 导演台）、`HbCanvasPlugTemplatePanel`（模版面板）、`HbCanvasPlugAssetPanel`（资产面板）、`HbCanvasDlgContextMenu`（上下文菜单）、`HbCanvasDlgPerformancePanel`（性能面板）、`HbCanvasCoreToolHost`（工具宿主，可单独使用）

浮层 UI 组件（可独立组合）：`HbCanvasCoreToolbar`（底部工作台）、`HbCanvasCoreZoomControls`（缩放控件）、`HbCanvasCoreMinimap`（总览缩略图）。

### 组件文件命名规范

`packages/canvas/src/components` 下所有组件统一按 **`hbcanvas-<内容类型>-<节点类型>-<功能>.vue`** 命名（导出名 `HbCanvas<内容类型><节点类型><功能> PascalCase`），保证按文件即可看出"内容类型 → 面向哪类节点 → 什么功能"：

| 内容类型 | 含义 | 节点类型占位 | 包含组件 |
|---|---|---|---|
| `core` | 核心画布组件（无特定节点） | `tool` | `hbcanvas-core-tool-view`（画布主组件）、`hbcanvas-core-tool-host`（工具宿主）、`hbcanvas-core-tool-toolbar`（底部工作台）、`hbcanvas-core-tool-zoom-controls`（缩放控件）、`hbcanvas-core-tool-minimap`（总览缩略图） |
| `plug` | 插件面板（模版 / 资产 / 画板 / 剪辑 / 3D 工作台） | `tool` / `video` | `hbcanvas-plug-tool-template-panel`、`hbcanvas-plug-tool-asset-panel`、`hbcanvas-plug-tool-draw`、`hbcanvas-plug-video-clip`（含 `hbcanvas-plug-video-clip-header` / `hbcanvas-plug-video-clip-split-btn`）、`hbcanvas-plug-tool-director-console` |
| `quicktool` | 快捷工具弹窗（节点工具触发的剪裁 / 切分 / 分离 / 字幕） | `image` / `video` | `hbcanvas-quicktool-image-cut`、`hbcanvas-quicktool-image-split`、`hbcanvas-quicktool-video-cut`、`hbcanvas-quicktool-video-separate`、`hbcanvas-quicktool-video-subtitle` |
| `attributetool` | 节点属性菜单（节点内容/属性编辑、标题就地重命名） | `node` | `hbcanvas-attributetool-node-edit`、`hbcanvas-attributetool-node-title` |
| `dlg` | 普通弹窗 | `tool` / `text` | `hbcanvas-dlg-tool-context-menu`、`hbcanvas-dlg-tool-performance-panel`、`hbcanvas-dlg-text-edit` |

> 命名规则：文件名与导出名一一对应（`hbcanvas-quicktool-image-cut.vue` → `HbCanvasQuicktoolImageCut`）。无明确节点类型时用 `tool` 占位。

工具函数 / 类型：`createCanvas`、`generatedSceneToNode`、`generatedBranchToEdge`、`registerModel / unregisterModel / setModelKindConfig / resetModelConfigs / getAllModelConfigs / getModelConfigVersion`、`isTaskRef`、`pollUntilDone`、`CanvasManager`、`CanvasModelApi`、`HttpModelAdapter`、`createDefaultHttpClient` 及全部模型/任务/画布类型。
