<script setup lang="ts">
/**
 * 第三方集成 Demo：验证 @mirror/canvas 双向调用
 *  1. 外部 → 画布：通过 CanvasManager 公开方法操作画布内容
 *  2. 画布 → 外部：通过 manager.model 注入的 adapter，把调用转发给第三方后端
 */
import { ref, shallowRef } from 'vue'
import { ElMessage } from 'element-plus'
import {
  HbCanvasCoreView,
  HbCanvasCoreToolbar,
  HbCanvasPlugTemplatePanel,
  HbCanvasPlugAssetPanel,
  HbCanvasPlugDraw,
  HbCanvasPlugVideoClip,
  HbCanvasPlugDirectorConsole,
  HbCanvasDlgToolSettings,
  generatedSceneToNode,
  registerModel,
  resetModelConfigs,
  setNodeToolRunHandler,
  UNIFIED_CARD_SIZE,
  type CanvasManager,
  type CanvasSnapshot,
  type CanvasState,
  type SerializedCanvas
} from '@mirror/canvas'

const log = ref<string[]>([])
// 序列化 / 快照数据查看弹窗
const dataDialogVisible = ref(false)
const dataDialogTitle = ref('')
const dataDialogContent = ref('')
function showDataDialog(title: string, content: string) {
  dataDialogTitle.value = title
  dataDialogContent.value = content
  dataDialogVisible.value = true
}
// shallowRef：模板解包时直接取实例类型（避免 UnwrapRef 递归展开类实例丢私有成员，导致无法赋给 CanvasManager 类型 prop）
const canvasManager = shallowRef<CanvasManager | null>(null)
// Preview mode switch: read-only display of nodes & edges, editing disabled
const previewMode = ref(false)
function handlePreviewModeChange(v: boolean | string | number) {
  canvasManager.value?.setPreviewMode(Boolean(v))
}

/** One-click test: create all node types (incl. extension nodes start/skill and group), wire them and auto-fit */
function handleRunTest() {
  const m = canvasManager.value
  if (!m) return
  const W = 480
  const gap = 40
  const y = -100
  const x0 = -700
  const nStart = m.addNode(m.createNode('start', { x: x0, y, width: W, height: 300, name: '开始' }), { record: false })
  const nText = m.addNode(m.createNode('text', { x: x0 + (W + gap) * 1, y, width: W, height: 300 }), { record: false })
  const nImg = m.addNode(
    m.createNode('image', { x: x0 + (W + gap) * 2, y, width: W, height: 300, mediaUrl: 'https://picsum.photos/seed/preview/960/600' }),
    { record: false }
  )
  const nVideo = m.addNode(
    m.createNode('video', { x: x0 + (W + gap) * 3, y, width: W, height: 300, mediaUrl: 'https://www.w3schools.com/html/mov_bbb.mp4' }),
    { record: false }
  )
  const nAudio = m.addNode(
    m.createNode('audio', { x: x0 + (W + gap) * 4, y, width: W, height: 300, mediaUrl: 'https://www.w3schools.com/html/horse.mp3' }),
    { record: false }
  )
  // 扩展节点2：Skill（输入/输出不受限制）
  const nSkill = m.addNode(m.createNode('skill', { x: x0 + (W + gap) * 5, y, width: W, height: 300, name: 'Skill' }), { record: false })
  // 分组容器：展示分组样式
  m.addNode(m.createNode('group', { x: x0, y: y + 360, width: W + 200, height: 240, name: '分组' }), { record: false })
  // 流程连线：start → image（开始节点输出只能连 1 个，且只能是图片/视频）→ video → audio；
  // text 作为输入源连入 image；Skill 输入/输出均不受限制：audio → skill → video
  m.connectNodes(nStart.id, nImg.id)
  m.connectNodes(nText.id, nImg.id)
  m.connectNodes(nImg.id, nVideo.id)
  m.connectNodes(nVideo.id, nAudio.id)
  m.connectNodes(nAudio.id, nSkill.id)
  m.connectNodes(nSkill.id, nVideo.id)
  // 内容自适应居中缩放
  m.fitToContent(60)
  previewMode.value = false
  m.setPreviewMode(false)
}
let lastNodeIds: string[] = []
let seq = 0

function push(msg: string, ok = true) {
  const flag = ok ? '✅' : '❌'
  log.value.unshift(`[${new Date().toLocaleTimeString()}] ${flag} ${msg}`)
}

function nextPos() {
  // 以当前画布视口中央为基准放置（而非固定绝对坐标）：
  // 取视口中心世界坐标，首个节点落在视口中心，后续按卡片尺寸向右/向下阶梯错开
  const center = canvasManager.value?.operations.getViewportCenter()
  // 按卡片尺寸阶梯错开（每行 4 个，超出换行），避免连续导入时与已有节点重叠
  const col = seq % 4
  const row = Math.floor(seq / 4)
  seq += 1
  if (!center) {
    return { x: 160 + col * (UNIFIED_CARD_SIZE.width + 40), y: 180 + row * (UNIFIED_CARD_SIZE.height + 40) }
  }
  const baseX = center.x - UNIFIED_CARD_SIZE.width / 2
  const baseY = center.y - UNIFIED_CARD_SIZE.height / 2
  return { x: baseX + col * (UNIFIED_CARD_SIZE.width + 40), y: baseY + row * (UNIFIED_CARD_SIZE.height + 40) }
}

/** 解析媒体文件（视频）的宽高 */
function getMediaSize(file: File): Promise<{ width: number; height: number }> {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.preload = 'auto'
    video.muted = true
    video.onloadedmetadata = () => {
      const { videoWidth: w, videoHeight: h } = video
      URL.revokeObjectURL(url)
      resolve({ width: w || 800, height: h || 450 })
    }
    video.onerror = () => {
      URL.revokeObjectURL(url)
      resolve({ width: 800, height: 450 })
    }
    video.src = url
  })
}

/** 异步任务模拟：adapter 实现 submitTask/queryTask 后，模型能力调用自动走"提交 → 轮询" */
let taskSeq = 0
const taskStates = new Map<string, { queries: number; kind: string; params: unknown }>()
/** 模拟视频生成结果（可播放的公开测试视频） */
const DEMO_VIDEO_URL =
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4'

/** 根据任务类型返回最终结果（接入真实后端后请删除此函数并改用真实 result） */
function mockTaskResult(kind: string, params: unknown): unknown {
  // ⚠️ Demo 模式：所有图片/视频类生成都不再返回 mock URL，避免自动注入干扰用户
  if (kind === 'text-to-image' || kind === 'image-to-image') {
    throw new Error('Demo 模式：未配置图片生成真实接口')
  }
  if (kind === 'text-to-video' || kind === 'image-to-video') {
    throw new Error('Demo 模式：未配置视频生成真实接口')
  }
  if (kind === 'generate-scenes') {
    const count = (params as { count?: number })?.count ?? 3
    return Array.from({ length: count }, (_, i) => ({
      name: `异步场景 ${i + 1}`,
      description: '由第三方后端轮询获得'
    }))
  }
  if (kind === 'generate-branches') return [{ label: '异步分支', condition: '选择 A', description: '轮询获得' }]
  if (kind === 'refine-text') return `[润色] ${(params as { text?: string })?.text ?? ''}`
  // 视频快捷工具：模拟第三方后端处理并返回处理后的视频
  if (kind.startsWith('video:')) {
    throw new Error('Demo 模式：未配置视频处理真实接口')
  }
  return null
}

/** HbCanvasCoreView 就绪：拿到 manager，注入 adapter 建立「画布 → 外部」通道 */
function onReady(m: CanvasManager) {
  canvasManager.value = m
  // 验证钩子：暴露到 window，便于浏览器自动化直接调用 manager API 触发画布交互
  ;(window as any).__canvasManager = m
  ;(window as any).__canvasPush = push
  m.model.configure({
    adapter: {
      textToImage: async p => {
        push(`画布 → 外部：textToImage(prompt="${p.prompt}")，被第三方 adapter 接管`)
        // ⚠️ Demo 故意抛错：避免自动注入 mock 图片（picsum 等）误导用户
        // 接入真实后端后请改为 return { urls: ['真实 URL'] }
        const e: any = new Error('Demo 模式：未配置 textToImage 真实接口')
        e.code = 'NOT_IMPLEMENTED'
        e.category = 'service'
        throw e
      },
      textToVideo: async p => {
        push(`画布 → 外部：textToVideo(prompt="${p.prompt}", duration=${p.duration ?? 10})，被第三方 adapter 接管`)
        // ⚠️ Demo 故意抛错：避免自动注入 mock 视频误导用户
        // 接入真实后端后请改为 return { urls: ['真实 URL'] }
        const e: any = new Error('Demo 模式：未配置 textToVideo 真实接口')
        e.code = 'NOT_IMPLEMENTED'
        e.category = 'service'
        throw e
      },
      imageToImage: async p => {
        push(`画布 → 外部：imageToImage(prompt="${p.prompt}", referenceImages=${p.referenceImages.length}张)`)
        const e: any = new Error('Demo 模式：未配置 imageToImage 真实接口')
        e.code = 'NOT_IMPLEMENTED'
        e.category = 'service'
        throw e
      },
      imageToVideo: async p => {
        push(`画布 → 外部：imageToVideo(prompt="${p.prompt}", referenceImages=${p.referenceImages.length}张, duration=${p.duration ?? 10})`)
        const e: any = new Error('Demo 模式：未配置 imageToVideo 真实接口')
        e.code = 'NOT_IMPLEMENTED'
        e.category = 'service'
        throw e
      },
      generateScenes: async p => {
        push(`画布 → 外部：generateScenes(prompt="${p.prompt}", count=${p.count ?? 1})，被第三方 adapter 接管`)
        return Array.from({ length: p.count ?? 3 }, (_, i) => ({
          name: `生成的场景 ${i + 1}`,
          description: `由第三方后端根据「${p.prompt}」生成`
        }))
      },
      generateBranches: async p => {
        push(`画布 → 外部：generateBranches(scene="${p.sceneName}")`)
        return Array.from({ length: p.count ?? 2 }, (_, i) => ({
          label: `分支 ${i + 1}`,
          condition: i % 2 === 0 ? '选择 A' : '选择 B',
          description: '第三方生成的剧情分支'
        }))
      },
      refineText: async (text, instruction) => {
        push(`画布 → 外部：refineText("${text}", "${instruction ?? ''}")`)
        return `[润色] ${text}`
      },
      saveProject: async payload => {
        push(`画布 → 外部：saveProject(id="${payload.id}", name="${payload.name}")`)
        return { id: payload.id }
      },
      loadProject: async id => {
        push(`画布 → 外部：loadProject(id="${id}")`)
        return null
      },
      listProjects: async () => {
        push(`画布 → 外部：listProjects()`)
        return []
      },
      // 媒体文件上传：实现后文本/图像/视频/音频节点的上传入口走外部接口，返回 URL 写入节点
      uploadFile: async (file, kind) => {
        push(`画布 → 外部：uploadFile(kind="${kind}", name="${file.name}", size=${file.size})`)
        return URL.createObjectURL(file)
      },
      // 异步任务支持：实现后能力调用自动切换为「提交 → 轮询」形态
      submitTask: async (kind, params) => {
        const taskId = `task-${++taskSeq}`
        taskStates.set(taskId, { queries: 0, kind, params })
        push(`画布 → 外部：submitTask(kind="${kind}") → ${taskId}`)
        return { taskId }
      },
      queryTask: async taskId => {
        const st = taskStates.get(taskId)
        const queries = (st?.queries ?? 0) + 1
        if (st) st.queries = queries
        push(`画布 → 外部：queryTask(id="${taskId}") 第 ${queries} 次查询`)
        if (!st) return { taskId, status: 'failed', error: '未知任务' }
        if (queries >= 3) {
          push(`   → 任务 ${taskId} 完成`)
          return { taskId, status: 'succeeded', result: mockTaskResult(st.kind, st.params) }
        }
        return {
          taskId,
          status: queries === 1 ? 'pending' : 'running',
          progress: queries === 1 ? 10 : 60
        }
      },
      cancelTask: async taskId => {
        push(`画布 → 外部：cancelTask(id="${taskId}")`)
      }
    }
  })
  // 视频节点快捷菜单工具 → 宿主接管（优先级高于画布库默认的外部任务兜底）：
  // - video:cut 打开宿主视频剪辑弹窗
  // - 其余视频工具演示"绑定外部调用"：经 adapter.submitTask → 轮询 → 结果落位
  setNodeToolRunHandler((toolId, nodeId) => {
    const node = m.getState().nodes.find(n => n.id === nodeId)
    push(`快捷工具 ${toolId} 被宿主接管（node=${node?.name || nodeId}）`)
    if (toolId === 'video:cut') {
      clipEditorVisible.value = true
      return
    }
    const mediaUrl = node?.mediaUrl
    if (!mediaUrl) {
      push(`  → 节点尚无媒体，跳过外部调用`)
      return
    }
    void (async () => {
      try {
        const task = await m.model.submitTask(toolId as Parameters<typeof m.model.submitTask>[0], {
          nodeId,
          mediaUrl
        })
        push(`  → 外部任务已提交 ${task.taskId}，等待处理…`)
        const result = (await m.model.waitTask(task.taskId)) as { url?: string } | null
        push(`  → 外部任务完成：${result?.url ? '已返回媒体' : '无结果'}`)
        if (result?.url) {
          m.addNode(
            m.createNode('video', {
              ...nextPos(),
              name: `${node.name}-${toolId.split(':')[1] || '结果'}`,
              mediaUrl: result.url
            })
          )
        }
      } catch (err) {
        push(`  → 外部调用失败：${(err as Error).message}`)
      }
    })()
  })
  m.onChange(e => {
    if (e.type !== 'viewport') push(`画布事件通知：${e.type}`)
  })
  // 视频融合节点「融合」提交 → 外部接管（宿主执行实际融合流程）
  m.setOnVideoFusionSubmit(nodeId => {
    const node = m.getState().nodes.find(n => n.id === nodeId)
    const seq = ((node?.props as Record<string, unknown> | undefined)?.sequence as Array<{ id: string; url: string }>) ?? []
    if (seq.length === 0) {
      ElMessage.warning('视频融合：序列为空，请先连接视频节点')
      return
    }
    push(`视频融合提交：${node?.name || nodeId}，共 ${seq.length} 段视频，输出 URL 列表：`)
    seq.forEach((s, i) => {
      const local = s.url.startsWith('blob:') || s.url.startsWith('data:')
      push(`  ${i + 1}. ${s.url}${local ? '（本地未上传地址）' : ''}`)
    })
    // Demo 无真实拼接后端：模拟宿主融合完成，1.5s 后把结果地址写回节点（播放器播放融合结果）
    // 接入真实后端后请替换为：updateNode(nodeId, { mediaUrl: 融合产物 URL })
    setTimeout(() => {
      push(`  → 融合完成（Demo 模拟返回首段地址）`)
      m.updateNode(nodeId, { mediaUrl: seq[0].url })
      ElMessage.success(`融合完成，结果已写入节点`)
    }, 1500)
  })
  // Skill 节点生成 → 独立回调接口（外部接管，触发外部 skill 调用）
  m.setSkillGenerateHandler(async (node, ctx) => {
    push(
      `Skill 节点生成被外部回调接管（node=${node.name}，inputs=${ctx.inputs.length}，outputs=${ctx.outputs.length}）`,
      false
    )
    push(
      `  → prompt="${ctx.prompt}"，模型=${ctx.model.modelId || 'skill'}，参数=${JSON.stringify(ctx.model.params ?? {})}`
    )
    // 模拟外部 skill 执行：多阶段步骤进度条演示
    const report = ctx.reportProgress
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
    const steps = ['解析任务', '下载模型', '生成内容', '完成']
    report({ steps, percent: 0 })
    await sleep(600)
    report({ steps, percent: 33 })
    await sleep(600)
    report({ steps, percent: 67 })
    await sleep(600)
    report({ status: 'success', steps, percent: 100 })
    return { updateProps: { skillResult: `执行于 ${new Date().toLocaleTimeString()}` } }
  })
  // 画布内部日志（生成调用分支/参数等）接入右侧"调用日志"面板
  m.onLog(({ level, message, data }) => {
    const suffix = data === undefined ? '' : ` → ${JSON.stringify(data)}`
    push(`画布内部：${message}${suffix}`, level !== 'error')
  })
  push('画布就绪，双向调用通道已建立（adapter 已注入，模型调用自动走异步轮询）')
}

// -------------------- 外部 → 画布：操作内容 --------------------

function addNode(kind: 'text' | 'image' | 'video') {
  const m = canvasManager.value
  if (!m) return
  const node = m.createNode(kind, { ...nextPos(), name: `第三方${kind}节点` })
  m.addNode(node)
  lastNodeIds.push(node.id)
  push(`外部 → 画布：addNode(kind=${kind})「${node.name}」`)
}

/** 最近一次外部指定 ID 添加的节点 id */
const extNodeId = ref('')

/** 外部调用 addExternalNode：指定 ID 添加节点，并弹窗展示该节点信息 */
function addExternalNodeWithId() {
  const m = canvasManager.value
  if (!m) return
  const id = `ext-node-${Date.now().toString(36)}`
  try {
    const node = m.addExternalNode({
      id,
      kind: 'text',
      name: '外部指定ID节点',
      ...nextPos()
    })
    extNodeId.value = id
    lastNodeIds.push(node.id)
    push(`外部 → 画布：addExternalNode(id=${id})「${node.name}」`)
    const info = m.getNodeInfo(id)
    showDataDialog(`getNodeInfo(${id})`, JSON.stringify(info, null, 2))
  } catch (err) {
    push(`addExternalNode 失败：${(err as Error).message}`, false)
  }
}

/** 外部调用 getNodeInfo：查询指定 ID 节点信息（无 ID 时查最近添加的节点） */
function queryNodeInfo() {
  const m = canvasManager.value
  if (!m) return
  const id = extNodeId.value || lastNodeIds[lastNodeIds.length - 1]
  if (!id) {
    push('请先添加节点（或外部指定 ID 添加）', false)
    return
  }
  const info = m.getNodeInfo(id)
  if (!info) {
    push(`getNodeInfo(${id})：节点不存在`, false)
    return
  }
  showDataDialog(`getNodeInfo(${id})`, JSON.stringify(info, null, 2))
  push(`getNodeInfo(${id})：${info.node.kind}「${info.node.name}」，${info.edges.length} 条连线`)
}

function connectLastTwo() {
  const m = canvasManager.value
  if (!m || lastNodeIds.length < 2) {
    push('请先添加至少 2 个节点再连线', false)
    return
  }
  const a = lastNodeIds[lastNodeIds.length - 2]
  const b = lastNodeIds[lastNodeIds.length - 1]
  const verdict = m.validateConnection(a, b)
  if (!verdict.allowed) {
    push(`连线被拒绝：${verdict.reason}`, false)
    return
  }
  m.connectNodes(a, b)
  push(`外部 → 画布：connectNodes(${a} → ${b})`)
}

function undo() {
  const m = canvasManager.value
  if (!m) return
  push(`外部 → 画布：undo() ${m.undo() ? '成功' : '无历史'}`)
}

function serialize() {
  const m = canvasManager.value
  if (!m) return
  const raw = m.serialize()
  const json = JSON.parse(raw) as SerializedCanvas
  push(`外部 → 画布：serialize() 得到 ${json.state.nodes.length} 节点 / ${json.state.edges.length} 连线`)
  showDataDialog('序列化结果', raw)
}

// -------------------- 新增 API：快照 / 主题 --------------------

let savedSnapshot: CanvasSnapshot | null = null

/** 获取画布快照（含视口）并暂存，可随时恢复 */
function takeSnapshot() {
  const m = canvasManager.value
  if (!m) return
  savedSnapshot = m.getSnapshot('第三方演示快照')
  push(`外部 → 画布：getSnapshot() 已保存 ${savedSnapshot.state.nodes.length} 节点 / ${savedSnapshot.state.edges.length} 连线（含视口 ${Math.round(savedSnapshot.viewport.scale * 100)}%）`)
  showDataDialog('画布快照', JSON.stringify(savedSnapshot, null, 2))
}

/** 恢复到最近一次快照（画布内容 + 视口 + 撤销历史） */
function restoreSnapshot() {
  const m = canvasManager.value
  if (!m || !savedSnapshot) {
    push('请先点击「获取快照」', false)
    return
  }
  m.loadSnapshot(savedSnapshot)
  push(`外部 → 画布：loadSnapshot() 已恢复「${savedSnapshot.label}」`)
}

let lightTheme = false
/** 切换画布配色主题（light / dark），画布自动重绘 */
function toggleCanvasTheme() {
  const m = canvasManager.value
  if (!m) return
  lightTheme = !lightTheme
  m.setTheme(lightTheme ? 'light' : 'dark')
  push(`外部 → 画布：setTheme('${lightTheme ? 'light' : 'dark'}') 当前主题=${m.getTheme()}`)
}

// -------------------- 大工具面板（底部工具栏 #tools 插槽触发） --------------------

const templatePanelVisible = ref(false)
const assetPanelVisible = ref(false)
const drawPlugVisible = ref(false)
const clipEditorVisible = ref(false)
const directorConsoleVisible = ref(false)
/** 画布设置弹窗（快捷键/主题/语言，宿主自行挂载） */
const settingsVisible = ref(false)

/**
 * 资产面板分类回调：打开面板/切换分类时触发，宿主按分类加载资产
 * （通过 :assets="xxx" 注入面板；此处留空作为接入示例）
 */
function handleAssetCategoryChange(category: string) {
  console.log('[demo] 加载资产分类:', category)
}

/** 底部工具栏右侧：大型工具面板入口 */
const toolPanels = [
  { name: 'template', title: '模版', icon: 'MagicStick' },
  { name: 'asset', title: '资产', icon: 'Folder' },
  { name: 'draw', title: '画板', icon: 'Brush' },
  { name: 'edit', title: '剪辑', icon: 'Film' },
  { name: 'director', title: '3D工作台', icon: 'Operation' }
]

/** 打开大型工具面板 */
function openToolPanel(name: string) {
  if (name === 'template') templatePanelVisible.value = true
  else if (name === 'asset') assetPanelVisible.value = true
  else if (name === 'draw') drawPlugVisible.value = true
  else if (name === 'edit') clipEditorVisible.value = true
  else if (name === 'director') directorConsoleVisible.value = true
}

/** 画板完成：生成的图像作为图片节点落位 */
function handleDrawComplete(dataUrl: string) {
  const m = canvasManager.value
  if (!m) return
  m.addNode(m.createNode('image', { ...nextPos(), name: '画板结果', mediaUrl: dataUrl }))
}

/** 视频剪辑完成：导出结果等比缩放到统一卡片框后作为视频节点落位 */
function handleClipEditorComplete(result: { dataUrl: string; cover?: string; width: number; height: number; duration: number }) {
  const m = canvasManager.value
  if (!m) return
  const ratio = Math.min(UNIFIED_CARD_SIZE.width / result.width, UNIFIED_CARD_SIZE.height / result.height, 1)
  m.addNode(
    m.createNode('video', {
      ...nextPos(),
      name: '剪辑结果',
      mediaUrl: result.dataUrl,
      cover: result.cover,
      width: Math.round(result.width * ratio),
      height: Math.round(result.height * ratio)
    })
  )
  clipEditorVisible.value = false
}

/** 3D 工作台导出完成：截图/GIF 作为图片节点、视频作为视频节点，经外部上传接口拿到 URL 后落位 */
async function handleDirectorComplete(result: { kind: 'image'; dataUrl: string } | { kind: 'gif' | 'video'; file: File }) {
  const m = canvasManager.value
  if (!m) return
  if (result.kind === 'image') {
    m.addNode(m.createNode('image', { ...nextPos(), name: '3D工作台截图', mediaUrl: result.dataUrl }))
  } else {
    let url = ''
    if (m.model && m.model.supportsUpload) {
      // 双向绑定：把导出文件交给外部上传接口（GIF 按图片类型上传），用返回的 URL 落位节点
      url = (await m.model.uploadFile(result.file, result.kind === 'gif' ? 'image' : 'video')) || ''
    }
    if (!url) url = URL.createObjectURL(result.file)
    if (result.kind === 'gif') {
      m.addNode(m.createNode('image', { ...nextPos(), name: '3D工作台GIF', mediaUrl: url }))
    } else {
      const size = await getMediaSize(result.file)
      const ratio = Math.min(UNIFIED_CARD_SIZE.width / size.width, UNIFIED_CARD_SIZE.height / size.height, 1)
      m.addNode(
        m.createNode('video', {
          ...nextPos(),
          name: '3D工作台视频',
          mediaUrl: url,
          cover: url,
          width: Math.round(size.width * ratio),
          height: Math.round(size.height * ratio)
        })
      )
    }
  }
  directorConsoleVisible.value = false
}

/** 模版面板选中 -> 优先解析为节点与连线添加到画布；无内容数据时回退为图片节点 */
function handleTemplatePick(tpl: { id: string; title: string; cover: string; content?: unknown }) {
  const m = canvasManager.value
  if (!m) return
  if (tpl.content) {
    const r = m.loadTemplateContent(tpl.content)
    if (r.nodes === 0) {
      m.addNode(m.createNode('image', { ...nextPos(), name: tpl.title, mediaUrl: tpl.cover }))
    }
    return
  }
  m.addNode(m.createNode('image', { ...nextPos(), name: tpl.title, mediaUrl: tpl.cover }))
}

/** 资产面板选中 -> 按资产类型创建对应媒体节点（缺省 kind 视为图片，落位后按媒体宽高比自适应高度） */
function handleAssetPick(asset: { id: string; title: string; cover: string; kind?: string; mediaUrl?: string }) {
  const m = canvasManager.value
  if (!m) return
  const kind = asset.kind && ['text', 'image', 'audio', 'video'].includes(asset.kind)
    ? (asset.kind as 'text' | 'image' | 'audio' | 'video')
    : 'image'
  const node = m.createNode(kind, { ...nextPos(), name: asset.title, mediaUrl: asset.mediaUrl || asset.cover })
  m.addNode(node)
  m.setActiveNodeId(node.id)
}

// -------------------- 画布 → 外部：触发画布内部调用外部 API --------------------

async function callTextToImage() {
  const m = canvasManager.value
  if (!m) return
  const res = await m.model.textToImage({ prompt: '一只猫在星空下', width: 480, height: 300 })
  if (res.urls[0]) {
    m.addNode(m.createNode('image', { ...nextPos(), name: 'AI 生成图', mediaUrl: res.urls[0] }))
    push(`外部拿到 adapter 结果 → 落位图片节点`)
  }
}

async function callGenerateScenes() {
  const m = canvasManager.value
  if (!m) return
  const scenes = await m.model.generateScenes({ prompt: '图书馆的深夜', count: 3 })
  for (const s of scenes) {
    m.addNode(generatedSceneToNode(s, nextPos()))
  }
  push(`外部拿到 ${scenes.length} 个场景 → 通过 generatedSceneToNode 落位`)
}

async function callSaveProject() {
  const m = canvasManager.value
  if (!m) return
  await m.model.saveProject({
    id: 'proj-demo',
    name: '第三方演示工程',
    description: '双向调用验证',
    state: m.getState()
  })
  push('画布 → 外部：saveProject 全链路打通')
}

// -------------------- 模型配置动态注册（按项目注入） --------------------

/** 向图片节点注册一个自定义模型（置顶并设为默认），面板下次渲染即时生效 */
function handleRegisterModel() {
  registerModel(
    'image',
    {
      id: 'demo-custom',
      name: 'Demo 定制模型',
      description: '由第三方宿主按项目注入的模型',
      cost: '30s',
      tag: '项目定制',
      params: [
        {
          key: 'style',
          label: '风格',
          kind: 'chip-grid',
          options: [
            { label: '写实', value: 'real' },
            { label: '卡通', value: 'cartoon' },
            { label: '油画', value: 'oil' }
          ],
          defaultValue: 'real'
        }
      ]
    },
    { prepend: true, setDefault: true }
  )
  push('已注册模型 demo-custom（置顶并设为图片默认模型）→ 双击图片节点查看面板')
}

/** 恢复出厂默认模型配置（切换项目前调用） */
function handleResetModelConfig() {
  resetModelConfigs()
  push('已恢复默认模型配置（demo-custom 已被移除）')
}

// -------------------- 生成能力测试（图生图 / 图生视频 / 时长 / 参考素材） --------------------

type TestGenMode = 'text-to-image' | 'image-to-image' | 'text-to-video' | 'image-to-video'

interface TestGenRefs {
  images?: string[]
  audios?: string[]
  videos?: string[]
}

/**
 * 生成能力测试：组装参数并弹窗展示 → 触发真实调用。
 * 目标节点按生成类型自动匹配：文生图/图生图 → 最近添加的图片节点；文生视频/图生视频 → 最近添加的视频节点。
 * 参考素材自动收集画布中带内容的图片/音频/视频节点。
 */
async function runGenTest(
  mode: TestGenMode,
  prompt: string,
  extraRefs?: TestGenRefs
) {
  const m = canvasManager.value
  if (!m) {
    push('画布尚未就绪，请等待 onReady', false)
    return
  }
  const state = m.getState()
  const targetKind = mode === 'text-to-image' || mode === 'image-to-image' ? 'image' : 'video'
  const targetNode = [...state.nodes].reverse().find(n => n.kind === targetKind)
  if (!targetNode) {
    push(`请先添加${targetKind === 'image' ? '图片' : '视频'}节点`, false)
    return
  }
  const nodeId = targetNode.id
  const isVideoGen = mode === 'text-to-video' || mode === 'image-to-video'
  // 参考素材：图片节点 → 参考图；音频/视频节点 → 音频/视频参考（仅取有 mediaUrl 的）
  const allImages = state.nodes.filter(n => n.kind === 'image' && n.mediaUrl).map(n => n.mediaUrl as string)
  const allAudios = state.nodes.filter(n => n.kind === 'audio' && n.mediaUrl).map(n => n.mediaUrl as string)
  const allVideos = state.nodes.filter(n => n.kind === 'video' && n.mediaUrl).map(n => n.mediaUrl as string)

  const references: TestGenRefs = {
    images: extraRefs?.images ?? (mode.startsWith('image-to') ? allImages : []),
    audios: extraRefs?.audios ?? (isVideoGen ? allAudios : []),
    videos: extraRefs?.videos ?? (isVideoGen ? allVideos : [])
  }

  try {
    // 1) 组装参数并展示：触发时的完整参数列表（宽高/时长/参考素材/面板参数/模型）
    const built = m.buildGenerationParams(nodeId, prompt, { mode, references })
    showDataDialog(`${mode} 触发参数`, JSON.stringify(built, null, 2))
    const refCount = (built.apiParams.referenceImages as string[] | undefined)?.length ?? 0
    push(`触发 ${mode}：prompt="${prompt}"，${refCount} 张参考图，时长 ${built.apiParams.duration ?? '-'}s`)
    // 2) 真实调用：节点卡片显示 loading 动效，结果写回节点
    await m.invokeNodeGeneration(nodeId, prompt, { mode, references })
    push(`${mode} 生成完成，结果已写回节点（可在画布上查看）`)
  } catch (err) {
    const e = err as { message?: string; code?: string }
    const codeStr = e?.code ? `[${e.code}] ` : ''
    const msg = `${codeStr}${e?.message || '未知错误'}`
    push(`${mode} 失败：${msg}`, false)
    ElMessage.error(`${mode} 失败：${msg}`)
  }
}

// -------------------- 程序化 API（非 Vue 组件方式） --------------------
// 说明：createCanvas 程序化创建画布的完整示例见包 README；
// 本页聚焦组件方式集成，保持单一完整画布界面。
</script>

<template>
  <div class="demo-app">
    <!-- 顶部说明 -->
    <header class="demo-header">
      <h1>第三方集成 Demo：@mirror/canvas 双向调用验证</h1>
      <span class="sub">通过 file:/tgz 方式安装 @mirror/canvas，无任何源码引用</span>
    </header>

    <div class="demo-body">
      <!-- 左：画布 -->
      <main class="demo-canvas">
        <div class="canvas-mode-bar" style="display:flex;align-items:center;gap:8px;margin-bottom:8px;justify-content:flex-end;font-size:12px;color:var(--el-text-color-secondary)">
  <el-switch v-model="previewMode" @change="handlePreviewModeChange" size="small" />
  <el-button size="small" plain @click="handleRunTest">一键测试</el-button>
  <span>预览模式</span>
</div>
        <!-- 左下角缩放控件（含小地图开关）、左上角节点总览、右上角性能面板均由 HbCanvasCoreView 默认内置，开箱即用 -->
        <HbCanvasCoreView @ready="onReady" />

        <!-- 底部工作台（宿主组合方式）：内置添加节点 + #tools 插槽追加大型工具面板入口 -->
        <HbCanvasCoreToolbar :manager="canvasManager" v-show="!previewMode">
          <template #tools>
            <!-- 画布设置入口（快捷键/主题/语言） -->
            <el-tooltip content="画布设置" placement="top">
              <div class="tool-btn" @click="settingsVisible = true">
                <el-icon><Setting /></el-icon>
              </div>
            </el-tooltip>
            <el-tooltip
              v-for="panel in toolPanels"
              :key="panel.name"
              :content="panel.title"
              placement="top"
            >
              <div class="tool-btn panel-btn" @click="openToolPanel(panel.name)">
                <el-icon><component :is="panel.icon" /></el-icon>
                <span class="panel-label">{{ panel.title }}</span>
              </div>
            </el-tooltip>
          </template>
        </HbCanvasCoreToolbar>
      </main>

      <!-- 右：操作台 + 日志 -->
      <aside class="demo-console">
        <section class="op-group">
          <h3>外部 → 画布（通过 manager 操作内容）</h3>
          <div class="btn-row">
            <button class="btn" v-show="!previewMode" @click="addNode('text')">加文字节点</button>
            <button class="btn" v-show="!previewMode" @click="addNode('image')">加图片节点</button>
            <button class="btn" v-show="!previewMode" @click="addNode('video')">加视频节点</button>
            <button class="btn" v-show="!previewMode" @click="addExternalNodeWithId">外部指定ID添加节点</button>
            <button class="btn" @click="queryNodeInfo">查询节点信息</button>
            <button class="btn" @click="connectLastTwo">连线最近两个</button>
            <button class="btn" @click="undo">撤销</button>
            <button class="btn" @click="serialize">序列化</button>
            <button class="btn" @click="takeSnapshot">获取快照</button>
            <button class="btn" @click="restoreSnapshot">恢复快照</button>
            <button class="btn" @click="toggleCanvasTheme">切换配色</button>
          </div>
        </section>

        <section class="op-group">
          <h3>画布 → 外部（画布调用第三方 adapter，异步任务自动轮询）</h3>
          <div class="btn-row">
            <button class="btn" @click="callTextToImage">调用 textToImage（异步）</button>
            <button class="btn" @click="callGenerateScenes">调用 generateScenes</button>
            <button class="btn" @click="callSaveProject">调用 saveProject</button>
          </div>
        </section>

        <section class="op-group">
          <h3>模型配置动态注册（按项目注入）</h3>
          <div class="btn-row">
            <button class="btn" @click="handleRegisterModel">注册定制模型</button>
            <button class="btn" @click="handleResetModelConfig">恢复默认配置</button>
          </div>
        </section>

        <section class="op-group">
          <h3>生成能力测试（作用于最近添加的节点，先添加图片/视频节点）</h3>
          <div class="btn-row">
            <button class="btn" @click="runGenTest('text-to-image', '海边日出，写实风格')">文生图</button>
            <button class="btn" @click="runGenTest('image-to-image', '改造成赛博朋克风格')">图生图（画布图参考）</button>
            <button class="btn" @click="runGenTest('text-to-video', '无人机俯瞰城市全景')">文生视频</button>
            <button class="btn" @click="runGenTest('image-to-video', '人物缓慢转身，镜头推近')">图生视频（画布图参考）</button>
            <button class="btn" @click="runGenTest('image-to-video', '人物缓慢转身，镜头推近', { audios: ['https://example.com/audio-ref.mp3'], videos: [DEMO_VIDEO_URL] })">图生视频＋音/视频参考</button>
            <button class="btn" @click="runGenTest('text-to-video', '海浪拍岸，配舒缓背景音乐', { audios: ['https://example.com/audio-ref.mp3'], videos: [DEMO_VIDEO_URL] })">文生视频＋音/视频参考</button>
          </div>
          <p class="hint">点击后弹窗展示触发时的完整参数列表（宽高 / 时长 / 参考素材 / 面板参数），随后执行真实生成调用</p>
        </section>

        <section class="op-group log-group">
          <h3>调用日志</h3>
          <div class="log-box">
            <div v-for="(line, i) in log" :key="i" class="log-line">{{ line }}</div>
            <div v-if="log.length === 0" class="log-empty">操作后日志将显示在这里</div>
          </div>
        </section>
      </aside>
    </div>
  </div>

  <!-- 大工具面板（全屏弹窗）：模版 / 资产 / 画板 / 视频剪辑 / 3D 工作台 -->
  <HbCanvasPlugTemplatePanel v-model="templatePanelVisible" @pick="handleTemplatePick" />
  <HbCanvasPlugAssetPanel
    v-if="assetPanelVisible"
    v-model="assetPanelVisible"
    @category-change="handleAssetCategoryChange"
    @pick="handleAssetPick"
  />
  <HbCanvasPlugDraw v-model="drawPlugVisible" @complete="handleDrawComplete" />
  <HbCanvasPlugVideoClip v-model="clipEditorVisible" @complete="handleClipEditorComplete" />
  <HbCanvasPlugDirectorConsole v-model="directorConsoleVisible" @complete="handleDirectorComplete" />

  <!-- 画布设置弹窗（宿主自行挂载：快捷键 / 主题 / 语言，配置持久化在 localStorage；show-accent 外部开启主题色配置区） -->
  <HbCanvasDlgToolSettings v-model="settingsVisible" show-accent />

  <!-- 序列化 / 快照数据查看弹窗 -->
  <el-dialog v-model="dataDialogVisible" :title="dataDialogTitle" width="720px" top="8vh">
    <pre class="data-dialog-pre">{{ dataDialogContent }}</pre>
  </el-dialog>
</template>

<style>
* {
  box-sizing: border-box;
}
html,
body,
#app {
  height: 100%;
  margin: 0;
  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
}
</style>

<style scoped>
.demo-app {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #0f1117;
  color: #e5e7eb;
}
.demo-header {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid #262b36;
}
.demo-header h1 {
  font-size: 15px;
  margin: 0;
}
.sub {
  font-size: 12px;
  color: #8b93a5;
}
.data-dialog-pre {
  max-height: 70vh;
  overflow: auto;
  margin: 0;
  padding: 12px;
  background: #0b0d12;
  border: 1px solid #262b36;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.5;
  word-break: break-word;
  white-space: pre-wrap;
}
.demo-body {
  flex: 1;
  display: flex;
  min-height: 0;
}
.demo-canvas {
  flex: 1;
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* HbCanvasCoreToolbar #tools 插槽内容：大工具面板入口按钮（图标 + 文字） */
.tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 6px;
  color: var(--mc-text-secondary, #9ca3af);
  cursor: pointer;
  font-size: 17px;
  transition: all 0.2s ease;

  &:hover {
    color: var(--mc-text-primary, #e5e7eb);
    background-color: var(--mc-bg-hover, rgba(255, 255, 255, 0.06));
  }
}

.panel-btn {
  width: auto;
  padding: 0 10px;
  gap: 5px;
  font-size: 13px;
  color: var(--mc-accent, #5b8ff9);
  background-color: var(--mc-accent-light, rgba(91, 143, 249, 0.12));

  .panel-label {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }

  &:hover {
    color: var(--mc-accent, #5b8ff9);
    background-color: var(--mc-accent-light, rgba(91, 143, 249, 0.12));
  }
}
.demo-canvas > :deep(.hb-canvas-view) {
  flex: 1;
  min-height: 0;
}
.demo-console {
  width: 400px;
  border-left: 1px solid #262b36;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
}
.op-group h3 {
  margin: 0 0 8px;
  font-size: 13px;
  color: #9aa4b8;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.btn {
  padding: 6px 12px;
  border: 1px solid #3b4456;
  border-radius: 6px;
  background: #1c2230;
  color: #e5e7eb;
  font-size: 13px;
  cursor: pointer;
}
.btn:hover {
  background: #26304a;
  border-color: #4c5b78;
}
.hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: #5b6478;
  line-height: 1.5;
}
.log-group {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.log-box {
  flex: 1;
  overflow-y: auto;
  background: #0b0d12;
  border: 1px solid #262b36;
  border-radius: 6px;
  padding: 8px;
  font-size: 12px;
  font-family: Consolas, monospace;
}
.log-line {
  padding: 3px 0;
  border-bottom: 1px dashed #1c2230;
  word-break: break-word;
}
.log-empty {
  color: #5b6478;
}

/* 移动端（手机/窄窗）：左右两栏改为上下堆叠，画布占主体，操作台下移可滚动 */
@media (max-width: 768px) {
  .demo-header h1 {
    font-size: 13px;
  }
  .sub {
    display: none;
  }
  .demo-body {
    flex-direction: column;
  }
  .demo-canvas {
    min-height: 55vh;
    flex: 1 1 auto;
  }
  .demo-console {
    width: 100%;
    flex: 0 0 auto;
    max-height: 45vh;
    border-left: none;
    border-top: 1px solid #262b36;
  }
}
</style>
