# VizbitCanvas

> AI 原生自由画布：面向图像视频创作、互动影游与多分支叙事的前端画布框架。
> 体验地址 https://www.vizbit.cn

VizbitCanvas（画布服务包 `@mirror/canvas`）是一个面向 AI 创作场景的自由画布：把文本、图片、音频、视频等节点随意摆到无限画布上，拖一根线就能把生成、处理、编排串成流程，从灵感草稿到成片都能在画布上完成。


<img width="1805" height="1033" alt="eabb33559e73e4d9e7f7ded3d3299e9d" src="https://github.com/user-attachments/assets/b1a28cda-4b44-405d-8709-0b22e85eae09" />
<img width="1810" height="1038" alt="e5b5c4036815460f7f0e87af9c53bfaf" src="https://github.com/user-attachments/assets/76332c6b-2ae4-49fa-bdaf-ab98baaf49f5" />
<img width="1812" height="1086" alt="7f3641faa4b205ef32cf380b66997197" src="https://github.com/user-attachments/assets/06f82e73-4ad7-4172-a22c-ccd435f26e55" />




## 核心功能与能力范围

### 1. AI 原生创作
- 节点即生成入口：文本、图片、音频、视频节点均可直接发起 AI 生成。
- 支持文生图、图生图、文生视频、图生视频，以及场景/分支、文本润色等能力。
- 节点输入面板支持模型选择、芯片式参数、开关参数、音色选择等配置。
- 支持提示词 `@` 引用画布节点，生成过程带遮罩与状态反馈。
- 模型配置支持按项目动态注册与切换，不同项目可接入各自的模型列表。

### 2. 自由画布编排
- 无限画布：平移、缩放、框选、节点拖拽、分组、对齐、网格吸附。
- 连线编排：节点间自由连线，内置连接规则校验与拒绝提示。
- 编辑体验：撤销 / 重做、历史快照、自动保存、本地草稿恢复。
- 画布辅助：小地图总览、缩放控件、节点总览、性能面板。
- 数据能力：画布序列化 / 反序列化，方便宿主保存与恢复项目。

### 3. 面向互动影游与多分支叙事
- 支持开始节点、Skill 节点、分镜脚本、视频融合、视频编辑等创作型节点。
- 支持 3D 模型、角色、场景、道具等素材类节点，适合组织角色与场景资产。
- 通过分支连线组织多剧情线，适合互动影游、分支剧情、分镜推演等场景。

### 4. 内置媒体与创作工具
- 节点编辑：节点内容/属性编辑、标题就地重命名、文本编辑弹窗。
- 图像工具：图像裁剪、宫格切分。
- 视频工具：视频裁剪、音视频分离、添加字幕、时间轴视频剪辑。
- 创作面板：画板、模板面板、资产面板、3D 导演台。
- 素材上传：图片/视频/音频可上传到外部服务，未配置时自动回退本地数据。

### 5. 主题与界面
- 浅色 / 深色主题，自动跟随宿主主题切换。
- 内置中文 / 英文文案。
- 底部工作台、缩放控件、总览缩略图、性能面板均可独立开关与组合。

### 6. 可嵌入 SDK 与双向通信
- 支持 Vue 组件方式与 `createCanvas` 程序化方式接入。
- 外部 → 画布：通过 `CanvasManager` 操作节点、连线、选中、历史、视口、主题等。
- 画布 → 外部：通过适配器对接模型接口、文件上传、项目保存/加载等业务能力。
- 支持同步调用与「提交任务 → 轮询状态」异步模式自动切换。
- 提供 ESM、UMD 与 TypeScript 类型声明。

## 技术栈

- Vue 3 + TypeScript + Vite
- Element Plus / Pinia / Vue Router 4 / vue-i18n
- 画布渲染：LeaferJS（leafer-ui + @leafer-in/editor）
- 视频剪辑：WebCut（内置于画布包）
- 3D 导演台：three.js（内置于画布包）

## 快速开始

### 环境要求

- Node.js >= 18
- npm >= 9
- 推荐使用最新版 Chrome / Edge（Chromium 内核）

### 安装与启动

```bash
# 安装依赖
npm install

# 启动开发服务器
npm run dev

# 构建主应用
npm run build

# 本地预览构建产物
npm run preview
```

主应用通过 vite alias `@mirror/canvas` 直接引用 `packages/canvas/src`，修改画布包源码可即时热更新。

### 环境变量

项目使用 `.env` / `.env.development` / `.env.production` 管理配置：

| 变量 | 说明 |
| --- | --- |
| `VITE_APP_TITLE` | 应用标题 |
| `VITE_API_BASE_URL` | 后端接口基础地址 |

模型服务与业务接口也可以通过画布 SDK 的 `CanvasModelAdapter` 注入，不依赖环境变量。

## 使用 `@mirror/canvas` SDK

画布已打包为独立包 `@mirror/canvas`，支持两种使用方式，并可与外部 API 双向调用。

### 获取与安装

> 当前 `@mirror/canvas` 尚未发布到 npm 公共仓库，请从本 GitHub 仓库本地构建后安装；后续发布到 npm 后即可直接 `npm install @mirror/canvas`。

先在本地构建画布包：

```bash
git clone https://github.com/HuebitJ/mirrorCanvas.git
cd mirrorCanvas/packages/canvas
npm install
npm run build   # 生成 dist（ESM + UMD + 类型声明）
npm pack        # 可选：生成 mirror-canvas-x.y.z.tgz
```

然后在你的项目中安装（peer 依赖需宿主自行安装：`vue`、`element-plus`、`leafer-ui`、`@element-plus/icons-vue`）：

```bash
# 方式 A：直接引用包目录（需先执行上面的 npm run build）
npm install <仓库路径>/packages/canvas

# 方式 B：安装打包好的 tgz 文件
npm install <仓库路径>/packages/canvas/mirror-canvas-x.y.z.tgz

# 方式 C：npm link 本地联调
cd packages/canvas && npm link
cd your-project && npm link @mirror/canvas
```

`demo-third-party` 使用 `file:../packages/canvas` 方式接入，运行前需要先在 `packages/canvas` 下执行 `npm run build`。

### 方式一：Vue 组件接入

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

默认具备完整交互能力（`enable-tools` 默认开启）：

- 双击节点进入内容编辑，双击标题就地重命名。
- 节点工具按钮（裁剪 / 宫格切分 / 视频裁剪 / 音视频分离 / 添加字幕 / 文本编辑）自动弹出对应工具。
- 空白双击、右键或从连接点拖出到空白处，弹出添加节点菜单并自动连线。
- 连线被规则拒绝时显示内置提示。

### 内置界面组件开关

`HbCanvasCoreView` 内置了工作台、缩放控件、总览缩略图、性能面板，可通过 props 开关：

```vue
<HbCanvasCoreView
  show-zoom-controls
  show-toolbar
  show-minimap
  show-performance
/>
```

也可以使用独立组件自行组合布局：

- `HbCanvasCoreToolbar`：底部工作台，支持 `#tools` 插槽追加自定义工具按钮。
- `HbCanvasCoreZoomControls`：缩放控件，支持 `#extra` 插槽追加按钮。
- `HbCanvasCoreMinimap`：总览缩略图，传入 `:manager` 使用。

```vue
<HbCanvasCoreToolbar>
  <template #tools>
    <el-button @click="openMyTool">我的工具</el-button>
  </template>
</HbCanvasCoreToolbar>
```

性能面板可通过 `manager` 动态控制：

```ts
manager.setPerformanceVisible(false) // 关闭
manager.setPerformanceVisible(true)  // 打开
manager.togglePerformanceVisible()   // 切换并返回最新状态
manager.onPerformanceVisibleChange(visible => console.log('性能面板', visible))
```

### 自定义交互

关闭内置交互后，可以由宿主接管事件：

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

### 方式二：程序化 API

```ts
import { createCanvas } from '@mirror/canvas'
import '@mirror/canvas/style.css'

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

### 外部操作画布

`CanvasManager` 暴露了完整的程序化接口，`HbCanvasCoreView` 的 `ref.manager` 与之相同：

| 能力 | 常用方法 |
| --- | --- |
| 节点 | `createNode / addNode / updateNode / removeNode` |
| 连线 | `connectNodes / validateConnection` |
| 选中 | `setActiveNodeId / setActiveNodes / isNodeSelected` |
| 历史 | `undo / redo / commitHistory` |
| 序列化 | `serialize / deserialize / saveLocal / loadLocal` |
| 快照 | `getSnapshot(label) / loadSnapshot(snapshot)` |
| 视口 | `centerView / centerOn / zoomTo / resize` |
| 主题 | `getTheme / setTheme('light' \| 'dark') / getThemeColors` |
| 分组与对齐 | `createNode('group') / ungroupNode / setNodeGroupId / alignNodes` |

### 对接外部模型与业务接口

通过 `manager.model.configure(...)` 接入外部能力：

```ts
// 方式 A：只配 baseUrl，使用内置 HTTP 实现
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

如果模型生成耗时较长，可在 adapter 中实现 `submitTask` + `queryTask`，画布会自动切换为「提交任务 → 轮询状态 → 返回结果」：

```ts
manager.model.configure({
  adapter: {
    submitTask: async (kind, params) => {
      const { taskId } = await myBackend.createTask(kind, params)
      return { taskId }
    },
    queryTask: async taskId => myBackend.queryTask(taskId),
    cancelTask: async taskId => myBackend.cancelTask(taskId) // 可选
  }
})
```

轮询间隔与超时可通过 `configure({ pollInterval, pollTimeout })` 调整，默认 2 秒 / 10 分钟。

### 接入文件上传

节点编辑弹窗的上传入口支持外部上传接口：实现 `uploadFile(file, kind)` 后，文件会上传到外部服务并将返回地址写入节点；未实现时自动回退本地 `dataURL` / `objectURL`。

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
```

### 注册自定义模型

模型列表与参数组支持运行期动态注入：

```ts
import { registerModel, resetModelConfigs } from '@mirror/canvas'

registerModel('image', {
  id: 'my-model',
  name: '我的模型',
  description: '项目专属图像模型',
  cost: '30s',
  tag: '项目定制',
  params: [
    {
      key: 'style',
      label: '风格',
      kind: 'chip-grid',
      options: [
        { label: '写实', value: 'real' },
        { label: '卡通', value: 'cartoon' }
      ],
      defaultValue: 'real'
    }
  ]
}, { prepend: true, setDefault: true })

// 切换项目前恢复默认配置
resetModelConfigs()
```

### 主题切换

画布会自动跟随宿主 `<html data-theme="light|dark">` 主题变化；也可以通过 API 主动控制：

```ts
manager.setTheme('light') // 切换并重绘画布
manager.getTheme()        // 读取当前主题
```

## 支持的功能组件

以下组件均由 `@mirror/canvas` 导出，可按需在宿主中组合使用：

### 画布与浮层 UI

| 组件 | 用途 |
| --- | --- |
| `HbCanvasCoreView` | 画布主组件，开箱即用 |
| `HbCanvasCoreToolbar` | 底部工作台（添加节点） |
| `HbCanvasCoreZoomControls` | 缩放控件 |
| `HbCanvasCoreMinimap` | 总览缩略图 |
| `HbCanvasDlgPerformancePanel` | 性能面板 |
| `HbCanvasCoreToolHost` | 工具宿主，可单独使用 |

### 节点与文本工具

| 组件 | 用途 |
| --- | --- |
| `HbCanvasAttributetoolNodeEdit` | 节点内容/属性编辑 |
| `HbCanvasAttributetoolNodeTitle` | 节点标题就地重命名 |
| `HbCanvasDlgTextEdit` | 文本编辑弹窗 |
| `HbCanvasDlgContextMenu` | 上下文菜单 |

### 图像工具

| 组件 | 用途 |
| --- | --- |
| `HbCanvasQuicktoolImageCut` | 图像裁剪 |
| `HbCanvasQuicktoolImageSplit` | 宫格切分 |

### 视频工具

| 组件 | 用途 |
| --- | --- |
| `HbCanvasQuicktoolVideoCut` | 视频裁剪 |
| `HbCanvasQuicktoolVideoSeparate` | 音视频分离 |
| `HbCanvasQuicktoolVideoSubtitle` | 添加字幕 |
| `HbCanvasPlugVideoClip` | 时间轴视频剪辑（含 `HbCanvasPlugVideoClipHeader` / `HbCanvasPlugVideoClipSplitBtn`） |

### 创作面板与插件

| 组件 | 用途 |
| --- | --- |
| `HbCanvasPlugDraw` | 画板 |
| `HbCanvasPlugDirectorConsole` | 3D 导演台 |
| `HbCanvasPlugTemplatePanel` | 模板面板 |
| `HbCanvasPlugAssetPanel` | 资产面板 |

以上工具弹窗与面板均已集成在 `HbCanvasCoreView` 默认交互中；如需自定义工具栏或独立弹窗，可直接导入对应组件自行挂载。

## 浏览器兼容说明

- 画布基础能力支持现代浏览器。
- 视频剪辑与编解码依赖 WebCodecs，推荐使用最新版 Chrome / Edge。
- 图片支持 PNG / JPEG / WebP / BMP / GIF / SVG 等常见格式。
- GIF 动图在画布中支持循环播放与暂停/恢复。
- 无法解码的媒体素材会给出加载失败提示，不会导致画布异常。

## 目录结构

```text
src/                  # 主应用（演示宿主）
  views/editor/       # 编辑器页面（工具栏/性能面板/缩略图等宿主 UI）
  core/agent/         # Agent 模块
  stores/             # Pinia 状态管理
packages/canvas/      # 画布服务包 @mirror/canvas（可独立发布给第三方）
  src/
    core/             # 画布核心（CanvasManager 及模块）
    core/tools/       # 节点工具逻辑（裁剪/切分/字幕/音视频分离…）
    plugins/webcut/   # 视频剪辑库源码
    components/       # 画布组件与工具弹窗
    styles/           # 主题变量（浅色/深色）
docs/                 # 需求与修复文档
demo-third-party/     # 第三方接入示例
```

## 贡献指南

欢迎提交 Issue 与 Pull Request：

1. Fork 本仓库并创建分支：`git checkout -b feature/xxx`。
2. 修改后确保类型检查与构建通过：`npm run build`。
3. 提交清晰的 Commit 信息，并在 PR 中说明变更内容与验证方式。

## 开源协议

本项目基于 MIT License 开源。第三方依赖遵循各自的开源协议，使用前请自行确认合规性。
