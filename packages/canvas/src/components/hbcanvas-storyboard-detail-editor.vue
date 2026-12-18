<script setup lang="ts">
/**
 * 超级故事板 详情（B 模式）内容区 HTML 覆盖编辑器。
 *
 * 详情模式节点放大后，Leafer 画布内仅渲染 标题/总览按钮/tab 栏/内容区底盘；
 * 内容区（tab 下方整块）由本组件以 position:fixed 覆盖其上，负责各环节内容的
 * 展示与编辑：
 * - 大纲：标题 + 正文
 * - 脚本：视觉风格（风格/色彩/运镜/画幅）+ 故事概要 + 人物概要 + 场次简述
 * - 资产：按分类（角色/场景/道具）分块，每条 介绍属性 + 生图提示词 + 生图/上传
 * - 分镜视频：按场次排布，每场一卡（镜头表 + 资产表 + 视频生成提示词 + 视频）
 * - 合成：清单列表
 *
 * 编辑在本地草稿（draft）上进行，变更防抖 400ms 自动 emit save 写回节点 props（内存），
 * 不逐次记历史，由画布统一序列化持久化；草稿仅在切换节点/环节时重新初始化，避免丢焦点。
 */
import { ref, computed, watch, nextTick, onBeforeUnmount, reactive } from 'vue'
import type { Ref } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  CanvasNodeData,
  StoryStageData,
  StoryStageKey,
  StoryAssetItem,
  StorySceneItem
} from '../core/hbcanvas-types'
import { STORYBOARD_STAGE_ORDER, getStoryboardStageMap } from '../core/hbcanvas-node-definitions'
import { sbMediaBegin, sbMediaEnd, sbMediaLabel } from '../core/hbcanvas-storyboard-media-store'

const props = defineProps<{
  /** 内容区屏幕矩形（position:fixed 定位用）；null 时隐藏 */
  rect: { x: number; y: number; width: number; height: number } | null
  /** 处于详情模式的节点 */
  node: CanvasNodeData | null
  /** 预览模式：仅展示，不可编辑 */
  previewMode: boolean
  /** 画布缩放比例：面板按世界尺寸布局后整体 scale，内容跟随画布缩放不挤压 */
  zoom?: number
}>()

const emit = defineEmits<{
  /** 保存当前环节：写回节点 storyboard.stages[key] */
  (e: 'save', stageKey: StoryStageKey, stage: StoryStageData): void
  /** 面板内媒体拖出到画布落点：请求在画布对应位置创建副本节点（新 id） */
  (
    e: 'drop-media',
    payload: { kind: 'image' | 'video'; url: string; name: string; clientX: number; clientY: number }
  ): void
  /** 资产「生成生图」：宿主调用模型，生成完成后回调写回图片 URL */
  (
    e: 'generate-image',
    payload: {
      prompt: string
      name: string
      nodeId: string
      stageKey: StoryStageKey
      itemKey: string
      field: 'image'
      /** 故事板选用的生成模型 id（透传宿主选择 API） */
      modelId: string
      /** 生成图像宽高比例（如 1:1 / 16:9 / 9:16） */
      ratio?: string
      /** 条目在环节数组中的下标（宿主兜底定位用） */
      itemIndex?: number
    },
    done: (url: string) => void
  ): void
  /** 分镜「生成视频」：宿主调用模型，生成完成后回调写回视频 URL */
  (
    e: 'generate-video',
    payload: {
      prompt: string
      name: string
      nodeId: string
      stageKey: StoryStageKey
      itemKey: string
      field: 'video'
      /** 故事板选用的生成模型 id（透传宿主选择 API） */
      modelId: string
      /** 视频生成时长（秒） */
      duration: number
      /** 场次涉及角色的配音 URL（视频提交时作为音频参考带上） */
      audio?: string[]
      /** 场次涉及资产绑定的参考图 URL（视频提交时作为图生视频的图像参考带上） */
      image?: string[]
      /** 视频生成分辨率（480P / 720P / 1080P），默认 480P */
      resolution?: string
      /** 条目在环节数组中的下标（宿主兜底定位用） */
      itemIndex?: number
    },
    done: (url: string) => void
  ): void
  /** 向宿主索取故事板可选生成模型列表（宿主动态提供，区分图像/视频两组） */
  (
    e: 'request-models',
    done: (models: { image: Array<{ id: string; name: string }>; video: Array<{ id: string; name: string }> }) => void
  ): void
  /** 变更故事板某类生成模型（写回节点 props.storyboard.{imageModelId,videoModelId}） */
  (e: 'model-change', kind: 'image' | 'video', modelId: string): void
  /** 变更故事板视频生成分辨率（写回节点 props.storyboard.videoResolution） */
  (e: 'resolution-change', resolution: string): void
  /** 变更故事板资产生成图像比例（写回节点 props.storyboard.imageRatio） */
  (e: 'image-ratio-change', ratio: string): void
  /** 媒体上传（点选/拖入）：宿主优先走外部上传，未配置则回退本地，回调写回 URL */
  (
    e: 'upload',
    payload: {
      kind: 'image' | 'video' | 'audio'
      file: File
      name: string
      nodeId: string
      stageKey: StoryStageKey
      itemKey: string
      field: 'image' | 'video' | 'audio'
      /** 条目在环节数组中的下标（宿主兜底定位用） */
      itemIndex?: number
    },
    done: (url: string) => void
  ): void
  /** 问宿主索取画布内指定类型的图像/视频/音频节点列表（用于「从画布选择」按钮） */
  (
    e: 'pick-canvas-media',
    payload: { kind: 'image' | 'video' | 'audio' },
    done: (list: Array<{ kind: 'image' | 'video' | 'audio'; url: string; name: string; nodeId: string }>) => void
  ): void
  /** 合成：请求宿主执行最终的合成 */
  (e: 'composite'): void
  /** 提示词润色：调用宿主模型改写提示词并回填（资产/分镜通用） */
  (
    e: 'refine',
    payload: { nodeId: string; prompt: string; instruction?: string },
    done: (text: string) => void
  ): void
}>()

const sb = computed(() => getStoryboardStageMap(props.node))
const activeKey = computed<StoryStageKey>(() => (props.node?.props?.activeStage as StoryStageKey) ?? 'script')
const stage = computed<StoryStageData>(() => (sb.value[activeKey.value] ?? {}) as StoryStageData)
const order = computed(() => STORYBOARD_STAGE_ORDER.find(o => o.key === activeKey.value))

/** 本地编辑草稿：从节点当前环节数据初始化（board 旧 shots 结构自动迁移为场次卡） */
const draft = ref<StoryStageData>({})

/** 草稿归一化：board 旧 shots 迁移为场次卡 + 字段兜底，保证模板可直接绑定 */
/** 稳定条目 ID 生成：优先 crypto.randomUUID，缺失时回退随机串（保证唯一即可） */
function genKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch { /* ignore */ }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
function normalizeDraft(clone: StoryStageData, key: StoryStageKey): StoryStageData {
  if (key === 'board' && !clone.scenes?.length && clone.shots?.length) {
    // 旧结构迁移：按 scene 分组生成场次卡
    const byScene = new Map<string, StorySceneItem>()
    for (const s of clone.shots) {
      const key = s.scene ?? '场1'
      if (!byScene.has(key)) {
        byScene.set(key, {
          name: key.startsWith('场') ? key : `场${byScene.size + 1}`,
          shot: s.name ?? `第${byScene.size + 1}镜`,
          place: s.scene ?? '',
          desc: '',
          shots: [],
          assets: [],
          prompt: s.prompt ?? '',
          video: s.video ?? '',
          _k: genKey()
        })
      }
      const sc = byScene.get(key)!
      sc.shots!.push({ size: '', camera: '', seconds: s.seconds ?? 0, content: s.desc ?? '' })
    }
    clone.scenes = [...byScene.values()]
  }
  // 字段归一化：保证模板可直接绑定（视觉风格/人物/场次/资产属性/镜头表/资产表）
  clone.visual ??= {}
  clone.persons ??= []
  clone.episodes ??= []
  clone.scenes ??= []
  for (const a of clone.assets ?? []) {
    a.attrs ??= {}
    a._k ??= genKey()
  }
  for (const sc of clone.scenes) {
    sc.shots ??= []
    sc.assets ??= []
    sc._k ??= genKey()
  }
  return clone
}

/** 草稿仅在切换节点/环节时重新初始化（不依赖 stage 内容本身，避免自动写回→节点重建→丢焦点的回环） */
const nodeId = computed(() => props.node?.id ?? '')
const suppressAutoSave = ref(false)
watch([activeKey, nodeId], () => {
  suppressAutoSave.value = true
  draft.value = normalizeDraft(JSON.parse(JSON.stringify(stage.value ?? {})), activeKey.value)
  nextTick(() => { suppressAutoSave.value = false })
}, { immediate: true })

const canEdit = computed(() => !props.previewMode)

/* -------- 模型选择：宿主动态提供列表（图像/视频两组），选中项写回节点 props.storyboard（仅该故事板生效） -------- */
type StoryModelOption = { id: string; name: string }
const imageModelOptions = ref<StoryModelOption[]>([])
const videoModelOptions = ref<StoryModelOption[]>([])
const sbdImageModelId = ref('')
const sbdVideoModelId = ref('')
/** 节点当前已选的生成模型 id（取自 props.storyboard） */
const nodeImageModelId = computed(() => {
  const sp = (props.node?.props?.storyboard ?? {}) as { imageModelId?: string }
  return sp.imageModelId ?? ''
})
const nodeVideoModelId = computed(() => {
  const sp = (props.node?.props?.storyboard ?? {}) as { videoModelId?: string }
  return sp.videoModelId ?? ''
})
function syncModelKind(
  kind: 'image' | 'video',
  options: StoryModelOption[],
  current: string,
  sbdModelId: Ref<string>
): void {
  const list = options ?? []
  sbdModelId.value = current || (list[0]?.id ?? '')
  // 尚无选中且列表非空：默认选第一个并写回节点
  if (!current && list.length) emit('model-change', kind, list[0].id)
}
watch([nodeId, nodeImageModelId], () => {
  emit('request-models', list => {
    const models = list ?? { image: [], video: [] }
    imageModelOptions.value = models.image ?? []
    syncModelKind('image', models.image ?? [], nodeImageModelId.value, sbdImageModelId)
  })
}, { immediate: true, flush: 'sync' })
watch([nodeId, nodeVideoModelId], () => {
  emit('request-models', list => {
    const models = list ?? { image: [], video: [] }
    videoModelOptions.value = models.video ?? []
    syncModelKind('video', models.video ?? [], nodeVideoModelId.value, sbdVideoModelId)
  })
}, { immediate: true, flush: 'sync' })
function onStoryImageModelChange(): void {
  emit('model-change', 'image', sbdImageModelId.value)
}
function onStoryVideoModelChange(): void {
  emit('model-change', 'video', sbdVideoModelId.value)
}

/* -------- 视频生成分辨率：持久化到节点 props.storyboard.videoResolution（480P/720P/1080P，默认 480P） -------- */
const videoResolutions = ['480P', '720P', '1080P']
const sbdVideoResolution = ref('480P')
const nodeVideoResolution = computed(() => {
  const sp = (props.node?.props?.storyboard ?? {}) as { videoResolution?: string }
  return sp.videoResolution ?? ''
})
watch([nodeId, nodeVideoResolution], () => {
  sbdVideoResolution.value = nodeVideoResolution.value || '480P'
}, { immediate: true })
function onStoryVideoResolutionChange(): void {
  emit('resolution-change', sbdVideoResolution.value)
}

/* -------- 资产生成图像比例：持久化到节点 props.storyboard.imageRatio（1:1/4:3/3:4/16:9/9:16，默认 1:1） -------- */
const imageRatios = ['1:1', '4:3', '3:4', '16:9', '9:16']
const sbdImageRatio = ref('1:1')
const nodeImageRatio = computed(() => {
  const sp = (props.node?.props?.storyboard ?? {}) as { imageRatio?: string }
  return sp.imageRatio ?? ''
})
watch([nodeId, nodeImageRatio], () => {
  sbdImageRatio.value = nodeImageRatio.value || '1:1'
}, { immediate: true })
function onStoryImageRatioChange(): void {
  emit('image-ratio-change', sbdImageRatio.value)
}

/* 封面勾选：选中某资产为封面时清除其余资产封面（全故事板单选） */
function toggleAssetCover(a: StoryAssetItem): void {
  const next = !a.cover
  for (const item of draft.value.assets ?? []) item.cover = false
  a.cover = next
}

/** 自动保存：草稿变更（防抖 400ms）写回节点 props（内存），由画布序列化统一持久化 */
let saveTimer: number | null = null
watch(draft, () => {
  if (suppressAutoSave.value || !canEdit.value) return
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    saveTimer = null
    const d = draft.value
    // board：场次卡已接管旧 shots 结构，置空避免重复计数
    if (activeKey.value === 'board' && d.scenes?.length) d.shots = []
    emit('save', activeKey.value, d)
  }, 400)
}, { deep: true })

onBeforeUnmount(() => {
  if (saveTimer !== null) clearTimeout(saveTimer)
  cleanupMediaDrag()
})

/* -------- 提示词润色：调用宿主模型改写提示词并回填（资产/分镜通用） -------- */
/** 正在润色的条目 key（asset:_k / scene:_k），同一时刻仅允许一个，防并发 */
const refiningKey = ref('')
function polishPrompt(key: string, prompt: string, apply: (text: string) => void): void {
  if (refiningKey.value) return
  const cur = (prompt ?? '').trim()
  if (!cur) return // 无内容不发起润色
  refiningKey.value = key
  emit('refine', { nodeId: nodeId.value, prompt: cur }, text => {
    refiningKey.value = ''
    const next = (text ?? '').trim()
    if (next) apply(next)
  })
}
function isRefining(key: string): boolean {
  return refiningKey.value === key
}

/* -------- 大纲 -------- */
function ensureDraftFields(): void {
  if (!draft.value.visual) draft.value.visual = {}
  if (!draft.value.persons) draft.value.persons = []
  if (!draft.value.episodes) draft.value.episodes = []
}
function addPerson(): void {
  ensureDraftFields()
  draft.value.persons!.push({ name: '新人物', gender: '女', age: '', desc: '' })
}
function removePerson(i: number): void {
  draft.value.persons?.splice(i, 1)
}
function addEpisode(): void {
  ensureDraftFields()
  draft.value.episodes!.push({ badge: `EP${String(draft.value.episodes!.length + 1).padStart(2, '0')}`, name: '', hook: '', desc: '' })
}
function removeEpisode(i: number): void {
  draft.value.episodes?.splice(i, 1)
}
function epBadge(i: number): string {
  return draft.value.episodes?.[i]?.badge || `EP${String(i + 1).padStart(2, '0')}`
}

/* -------- 资产：按分类分块 -------- */
const ASSET_GROUP_ORDER = ['角色', '场景', '道具']
const assetGroups = computed<{ name: string; items: StoryAssetItem[] }[]>(() => {
  const assets = draft.value.assets ?? []
  const groups: { name: string; items: StoryAssetItem[] }[] = []
  for (const name of ASSET_GROUP_ORDER) {
    const items = assets.filter(a => (a.group ?? '角色') === name)
    groups.push({ name, items })
  }
  const rest = assets.filter(a => !ASSET_GROUP_ORDER.includes(a.group ?? '角色'))
  if (rest.length) groups.push({ name: '其他', items: rest })
  return groups
})
/** 各分类的属性键（角色：人物六项；场景/道具：常用项） */
function attrKeysFor(group: string | undefined): string[] {
  if (group === '场景') return ['时间', '氛围', '光线']
  if (group === '道具') return ['类型', '材质', '状态']
  return ['性别', '年龄', '人类', '种族', '职业', '性格']
}
function addAsset(group: string): void {
  if (!draft.value.assets) draft.value.assets = []
  draft.value.assets.push({ group, name: '新资产', desc: '', attrs: {}, prompt: '', image: '', _k: genKey() })
}
function removeAsset(a: StoryAssetItem): void {
  const assets = draft.value.assets
  if (!assets) return
  const i = assets.indexOf(a)
  if (i >= 0) assets.splice(i, 1)
}

/* -------- 分镜：场次卡 -------- */
function addScene(): void {
  if (!draft.value.scenes) draft.value.scenes = []
  draft.value.scenes.push({
    name: `场${draft.value.scenes.length + 1}`,
    shot: `第${draft.value.scenes.length + 1}镜`,
    place: '',
    desc: '',
    shots: [],
    assets: [],
    prompt: '',
    video: '',
    _k: genKey()
  })
}
function removeScene(i: number): void {
  draft.value.scenes?.splice(i, 1)
}
function addShotRow(sc: StorySceneItem): void {
  if (!sc.shots) sc.shots = []
  sc.shots.push({ size: '', camera: '', seconds: 0, content: '' })
}
function removeShotRow(sc: StorySceneItem, i: number): void {
  sc.shots?.splice(i, 1)
}
/** 资产表候选：资产环节全部条目（过滤已选） */
function sceneAssetOptions(sc: StorySceneItem): StoryAssetItem[] {
  const all = sb.value.asset?.assets ?? []
  return all.filter(a => !sc.assets?.some(x => x.name === a.name && x.group === a.group))
}
function addSceneAsset(sc: StorySceneItem, ev: Event): void {
  const sel = ev.target as HTMLSelectElement
  const idx = Number(sel.value)
  const a = sceneAssetOptions(sc)[idx]
  if (a) {
    if (!sc.assets) sc.assets = []
    sc.assets.push({ group: a.group, name: a.name, image: a.image })
  }
  sel.value = ''
}
function removeSceneAsset(sc: StorySceneItem, i: number): void {
  sc.assets?.splice(i, 1)
}

/* -------- 生图 / 视频生成 / 上传：经宿主导调模型或上传接口，回调写回草稿 -------- */
/**
 * 生成/上传运行状态：改用模块级共享存储，以「nodeId + 条目 _k」为键，
 * 组件卸载（面板收缩/切换环节）后运行态不丢失、重建后仍能展示 loading 与防重入。
 */
function runLabel(target: StoryAssetItem | StorySceneItem): '' | '生成' | '上传' {
  if (!target._k) return ''
  return sbMediaLabel(nodeId.value, target._k)
}
/**
 * 立即落盘当前草稿（跳过 400ms 防抖）。
 * 上传/生成开始前调用：把条目 _k 先写回节点，保证宿主 persistStoryboardMediaUrl 按 _k
 * 匹配必然命中；完成回调写回 URL 后再调用：URL 立即持久化，
 * 消除「完成回调到达前面板被收回/切换环节 → 草稿丢弃 → URL 丢失」的竞态窗口。
 */
function saveDraftNow(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (suppressAutoSave.value || !canEdit.value) return
  const d = draft.value
  // board：场次卡已接管旧 shots 结构，置空避免重复计数（与防抖保存逻辑一致）
  if (activeKey.value === 'board' && d.scenes?.length) d.shots = []
  emit('save', activeKey.value, d)
}
/** 弹出文件选择框并返回所选 File（取消/未选不触发） */
function pickFileObject(accept: string, onOk: (file: File) => void): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = accept
  input.onchange = () => {
    const f = input.files?.[0]
    if (f) onOk(f)
  }
  input.click()
}
/** 统一上传入口：标记运行态 → 立即落盘（_k 先行）→ emit 给宿主（优先外部上传，未配置回退本地 dataURL）→ 完成清态、回填 URL 并立即落盘 */
function emitUpload<T extends StoryAssetItem | StorySceneItem>(
  kind: 'image' | 'video' | 'audio',
  file: File,
  name: string,
  target: T,
  setUrl: (url: string) => void
): void {
  if (!target._k) target._k = genKey()
  if (!sbMediaBegin(nodeId.value, target._k, '上传')) {
    ElMessage.warning('该条目正在处理中，请稍候')
    return
  }
  saveDraftNow()
  // 条目下标一并传给宿主，_k 意外匹配失败时按「环节 + 下标」兜底写回，避免结果被丢弃
  const uploadList: Array<StoryAssetItem | StorySceneItem> = kind === 'video' ? (draft.value.scenes ?? []) : (draft.value.assets ?? [])
  emit(
    'upload',
    { kind, file, name, nodeId: nodeId.value, stageKey: activeKey.value, itemKey: target._k, field: kind, itemIndex: uploadList.indexOf(target) },
    (url: string) => {
      sbMediaEnd(nodeId.value, target._k!)
      if (url) {
        setUrl(url)
        saveDraftNow()
      }
    }
  )
}
function uploadAssetImage(a: StoryAssetItem): void {
  if (!canEdit.value) return
  pickFileObject('image/*', file => emitUpload('image', file, a.name ?? '', a, url => { a.image = url }))
}
/** 角色资产「声音上传」：复用统一上传链路，写回 assets[].audio */
function uploadAssetAudio(a: StoryAssetItem): void {
  if (!canEdit.value) return
  pickFileObject('audio/*', file => emitUpload('audio', file, `${a.name ?? ''} 配音`, a, url => { a.audio = url }))
}
function removeAssetAudio(a: StoryAssetItem): void {
  if (!canEdit.value) return
  a.audio = ''
  saveDraftNow()
}
function uploadSceneVideo(sc: StorySceneItem): void {
  if (!canEdit.value) return
  pickFileObject('video/*', file => emitUpload('video', file, sc.shot ?? '', sc, url => { sc.video = url }))
}
/** 资产「生成生图」：标记运行态 → 立即落盘（_k 先行）→ 宿主调用文生图模型 → 完成后清态、写回并立即落盘 */
function generateAssetImage(a: StoryAssetItem): void {
  if (!canEdit.value) return
  if (!a._k) a._k = genKey()
  if (!sbMediaBegin(nodeId.value, a._k, '生成')) {
    ElMessage.warning('该条目正在处理中，请稍候')
    return
  }
  saveDraftNow()
  emit(
    'generate-image',
    { prompt: a.prompt ?? '', name: a.name ?? '', nodeId: nodeId.value, stageKey: activeKey.value, itemKey: a._k, field: 'image', modelId: sbdImageModelId.value, ratio: sbdImageRatio.value || '1:1', itemIndex: (draft.value.assets ?? []).indexOf(a) },
    (url: string) => {
      sbMediaEnd(nodeId.value, a._k!)
      if (url) {
        a.image = url
        saveDraftNow()
      }
    }
  )
}
/** 场次涉及资产的配音 URL 列表（角色绑定过声音的，连同视频提交给宿主作为音频参考） */
function sceneAudioRefs(sc: StorySceneItem): string[] {
  const all = sb.value.asset?.assets ?? []
  return (sc.assets ?? [])
    .map(x => all.find(y => y.group === x.group && y.name === x.name)?.audio)
    .filter((v): v is string => !!v)
}
/** 场次涉及资产的参考图 URL 列表（角色/资产绑定过图像的，连同视频提交给宿主作为图生视频图像参考） */
function sceneImageRefs(sc: StorySceneItem): string[] {
  const all = sb.value.asset?.assets ?? []
  return (sc.assets ?? [])
    .map(x => all.find(y => y.group === x.group && y.name === x.name)?.image)
    .filter((v): v is string => !!v)
}
/** 分镜「生成视频」：标记运行态 → 立即落盘（_k 先行）→ 宿主调用文生视频模型 → 完成后清态、写回并立即落盘 */
function generateSceneVideo(sc: StorySceneItem): void {
  if (!canEdit.value) return
  if (!sc._k) sc._k = genKey()
  if (!sbMediaBegin(nodeId.value, sc._k, '生成')) {
    ElMessage.warning('该条目正在处理中，请稍候')
    return
  }
  saveDraftNow()
  emit(
    'generate-video',
    { prompt: sc.prompt ?? '', name: sc.shot ?? '', nodeId: nodeId.value, stageKey: activeKey.value, itemKey: sc._k, field: 'video', modelId: sbdVideoModelId.value, duration: sc.duration || 8, audio: sceneAudioRefs(sc), image: sceneImageRefs(sc), resolution: sbdVideoResolution.value, itemIndex: (draft.value.scenes ?? []).indexOf(sc) },
    (url: string) => {
      sbMediaEnd(nodeId.value, sc._k!)
      if (url) {
        sc.video = url
        saveDraftNow()
      }
    }
  )
}

/* -------- 合成：分镜片段/合成成片 分栏 + 大预览 + 底部场次条 -------- */
/** 合成模式引用分镜环节的场次卡（只读展示，预览/选取） */
const compositeScenes = computed<StorySceneItem[]>(() => sb.value.board?.scenes ?? [])
const selectedScene = ref(0)
/** 合成面板分栏：clips=分镜片段（合成前各场次视频），output=合成成片（合成结果视频） */
const compTab = ref<'clips' | 'output'>('clips')
/** 分镜片段数：已生成视频的场次（即合成可用输入片段） */
const clipCount = computed(() => compositeScenes.value.filter(sc => !!sc.video).length)
/** 合成输出成片（「合成」成功后由宿主写回 composite 环节 video） */
const compositeOutput = computed(() => sb.value.composite?.video ?? '')
/** 切回合成页时：有成片默认展示「合成成片」页，否则停在「分镜片段」页 */
watch(activeKey, () => {
  selectedScene.value = 0
  compTab.value = compositeOutput.value ? 'output' : 'clips'
})
/** 合成结果回传：自动切到「合成成片」页展示 */
watch(compositeOutput, url => { if (url) compTab.value = 'output' })
/** 大预览地址：分镜片段页展示选中场次视频，合成成片页展示合成结果 */
const stageVideo = computed(() =>
  compTab.value === 'output'
    ? compositeOutput.value
    : (compositeScenes.value[selectedScene.value]?.video ?? '')
)
/** 大预览占位文案：按分栏区分提示 */
const stagePhText = computed(() =>
  compTab.value === 'output'
    ? '暂无合成成片，点击右上角「合成」生成成片'
    : '暂无可播放内容，请先在「视频」页生成各场次'
)
/** 场次时长：镜头表秒数求和，无数据时按 10s 兜底 */
function sceneDuration(sc: StorySceneItem): number {
  const sum = (sc.shots ?? []).reduce((acc, r) => acc + (r.seconds ?? 0), 0)
  return sum > 0 ? sum : 10
}
/** 底部场次条横向滚动隔离：滚完条内即停，不再穿透面板/外部 */
function onStripWheel(e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement
  const canScroll = el.scrollWidth > el.clientWidth
  const remaining = e.deltaY || e.deltaX
  const atEdge =
    (remaining < 0 && el.scrollLeft <= 0) ||
    (remaining > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
  if (canScroll && !atEdge) {
    e.preventDefault()
    e.stopPropagation()
    el.scrollLeft += remaining
    return
  }
  // 到边缘或无需滚动：阻断穿透，交给面板（无面板滚动时也不外传）
  e.preventDefault()
  e.stopPropagation()
}

/**
 * 面板内部滚动隔离：面板自身内容够滚时只滚面板，阻止滚动向外部页面/画布穿透。
 * 鼠标悬停在内层自身可滚元素（textarea 等）时交给其默认滚动，仅阻断冒泡。
 */
function onPanelWheel(e: WheelEvent): void {
  const el = e.currentTarget as HTMLElement
  const t = e.target as HTMLElement | null
  // 内层（textarea 等）自身可滚：不额外滚动面板，只阻断向外部穿透
  if (t && (t.closest('textarea') || (t.scrollHeight > t.clientHeight && getComputedStyle(t).overflowY !== 'hidden'))) {
    e.stopPropagation()
    return
  }
  e.preventDefault()
  e.stopPropagation()
  el.scrollTop += e.deltaY || e.deltaX
}

/* -------- 跟随画布缩放：按世界尺寸布局 + scale(zoom) -------- */
const zoom = computed(() => props.zoom ?? 1)
const rootStyle = computed(() => {
  if (!props.rect) return null
  return {
    left: `${props.rect.x}px`,
    top: `${props.rect.y}px`,
    width: `${props.rect.width / zoom.value}px`,
    height: `${props.rect.height / zoom.value}px`,
    transform: `scale(${zoom.value})`,
    transformOrigin: '0 0'
  }
})

/* -------- 媒体拖出面板 → 画布创建副本节点 -------- */
type MediaDragPayload = { kind: 'image' | 'video'; url: string; name: string }
const pendingDrag = ref<MediaDragPayload | null>(null)

function onMediaDragStart(e: DragEvent, payload: MediaDragPayload): void {
  // 无内容的占位框不可拖
  if (!payload.url) {
    e.preventDefault()
    return
  }
  e.dataTransfer?.setData('text/plain', payload.url)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy'
  pendingDrag.value = payload
  // 面板外的元素（画布）没有 dragover 放行，拖到画布上不会触发 drop → 文档级放行
  document.addEventListener('dragover', onDocDragOver)
  document.addEventListener('drop', onDocDrop)
}
function onDocDragOver(e: DragEvent): void {
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
}
function onDocDrop(e: DragEvent): void {
  e.preventDefault()
  const p = pendingDrag.value
  // 落点在面板内部：交给内部 drop 处理（文件替换），不重复外发
  const inside = (e.target as HTMLElement | null)?.closest?.('.sb-detail-editor')
  if (p && !inside) {
    emit('drop-media', { ...p, clientX: e.clientX, clientY: e.clientY })
  }
  cleanupMediaDrag()
}
function onMediaDragEnd(): void {
  cleanupMediaDrag()
}
function cleanupMediaDrag(): void {
  pendingDrag.value = null
  document.removeEventListener('dragover', onDocDragOver)
  document.removeEventListener('drop', onDocDrop)
}

/* -------- 文件拖入替换（图像框 / 视频框）：取出文件经上传回调写回草稿 -------- */
function readDropFile(e: DragEvent, type: 'image' | 'video', onOk: (file: File) => void): void {
  if (!canEdit.value) return
  const f = e.dataTransfer?.files?.[0]
  if (!f) return
  if (type === 'image' && !f.type.startsWith('image/')) return
  if (type === 'video' && !f.type.startsWith('video/')) return
  e.preventDefault()
  e.stopPropagation()
  onOk(f)
}
function onAssetImageDrop(e: DragEvent, a: StoryAssetItem): void {
  readDropFile(e, 'image', file => emitUpload('image', file, a.name ?? '', a, url => { a.image = url }))
}
function onSceneVideoDrop(e: DragEvent, sc: StorySceneItem): void {
  readDropFile(e, 'video', file => emitUpload('video', file, sc.shot ?? '', sc, url => { sc.video = url }))
}

/* -------- 从画布选择图像/视频：宿主导出节点列表，本地弹窗点选回填 -------- */
type CanvasPickTarget = {
  kind: 'image' | 'video' | 'audio'
  setUrl: (url: string) => void
}
type CanvasMediaOption = { kind: 'image' | 'video' | 'audio'; url: string; name: string; nodeId: string }
/** 当前打开的画布媒体选择弹窗（null=关闭） */
const canvasPick = ref<CanvasPickTarget | null>(null)
/** 弹窗候选项（来自宿主）与当前高亮项 */
const canvasMediaOptions = ref<CanvasMediaOption[]>([])
const canvasPickUrl = ref('')
function openCanvasPick(kind: 'image' | 'video' | 'audio', setUrl: (url: string) => void): void {
  canvasPickUrl.value = ''
  canvasMediaOptions.value = []
  emit('pick-canvas-media', { kind }, list => {
    canvasMediaOptions.value = (list ?? []).filter(x => x.url)
    if (!canvasMediaOptions.value.length) canvasPickUrl.value = ''
    canvasPick.value = { kind, setUrl }
  })
}
function closeCanvasPick(): void {
  canvasPick.value = null
  canvasMediaOptions.value = []
  canvasPickUrl.value = ''
}
function applyCanvasPick(): void {
  const t = canvasPick.value
  if (!t || !canvasPickUrl.value) return
  t.setUrl(canvasPickUrl.value)
  closeCanvasPick()
}
function pickCanvasAssetImage(a: StoryAssetItem): void {
  if (!canEdit.value) return
  openCanvasPick('image', url => { a.image = url })
}
/** 角色资产「从画布选声音」：复用画布媒体选择链路，写回 assets[].audio */
function pickCanvasAssetAudio(a: StoryAssetItem): void {
  if (!canEdit.value) return
  openCanvasPick('audio', url => { a.audio = url })
}
function pickCanvasSceneVideo(sc: StorySceneItem): void {
  if (!canEdit.value) return
  openCanvasPick('video', url => { sc.video = url })
}
</script>

<template>
  <div
    v-if="rect && node"
    class="sb-detail-editor"
    :style="rootStyle"
    @click.stop
    @mousedown.stop
    @pointerdown.stop
    @wheel="onPanelWheel"
  >
    <!-- 环节标题 + 操作 -->
    <div class="sbd-head">
      <span class="sbd-title">{{ order?.title }}</span>
      <span class="sbd-desc">{{ order?.desc }}</span>
      <div class="sbd-actions">
        <span v-if="!canEdit" class="sbd-badge">只读预览</span>
      </div>
    </div>

    <!-- 脚本：视觉风格 + 故事概要 + 人物概要 + 场次简述 -->
    <template v-if="activeKey === 'script'">
      <div class="sbd-sec"><span class="sbd-bar" />视觉风格</div>
      <div class="sbd-grid2">
        <div class="sbd-field inline">
          <label class="sbd-tag">风格</label>
          <input v-model="draft.visual!.style" class="sbd-input" placeholder="写实" :readonly="!canEdit" />
        </div>
        <div class="sbd-field inline">
          <label class="sbd-tag">色彩</label>
          <input v-model="draft.visual!.color" class="sbd-input" placeholder="如：暖黄逆光，低饱和" :readonly="!canEdit" />
        </div>
        <div class="sbd-field inline">
          <label class="sbd-tag">运镜</label>
          <input v-model="draft.visual!.camera" class="sbd-input" placeholder="压抑、希望" :readonly="!canEdit" />
        </div>
        <div class="sbd-field inline">
          <label class="sbd-tag">画幅</label>
          <select v-model="draft.visual!.aspect" class="sbd-input" :disabled="!canEdit">
            <option>16:9</option>
            <option>9:16</option>
            <option>4:3</option>
            <option>3:4</option>
          </select>
        </div>
      </div>

      <div class="sbd-sec"><span class="sbd-bar" />故事概要</div>
      <textarea v-model="draft.content" class="sbd-textarea fill" placeholder="整个故事的梗概…" :readonly="!canEdit" />

      <div class="sbd-sec">
        <span class="sbd-bar" />人物概要
        <button v-if="canEdit" class="sbd-btn text" type="button" @click="addPerson">＋ 添加人物</button>
      </div>
      <div v-for="(p, i) in draft.persons ?? []" :key="i" class="sbd-card">
        <div class="sbd-row">
          <span class="sbd-idx">{{ i + 1 }}</span>
          <input v-model="p.name" class="sbd-input sm" placeholder="姓名" :readonly="!canEdit" />
          <select v-model="p.gender" class="sbd-input xsm" :disabled="!canEdit">
            <option>女</option>
            <option>男</option>
          </select>
          <input v-model="p.age" class="sbd-input xsm" placeholder="年龄" :readonly="!canEdit" />
          <span class="sbd-grow" />
          <button v-if="canEdit" class="sbd-icon-del" type="button" title="删除" @click="removePerson(i)">🗑</button>
        </div>
        <textarea
          v-model="p.desc"
          class="sbd-textarea mini"
          placeholder="人物描述（外观 / 性格 / 服装特征，可作生图提示词）"
          :readonly="!canEdit"
        />
      </div>

      <div class="sbd-sec">
        <span class="sbd-bar" />场次简述
        <button v-if="canEdit" class="sbd-btn text" type="button" @click="addEpisode">＋ 添加场次</button>
      </div>
      <div v-for="(ep, i) in draft.episodes ?? []" :key="i" class="sbd-card">
        <div class="sbd-row">
          <span class="sbd-ep">{{ epBadge(i) }}</span>
          <input v-model="ep.name" class="sbd-input sm" placeholder="第N镜" :readonly="!canEdit" />
          <input v-model="ep.hook" class="sbd-input grow" placeholder="一句话钩子" :readonly="!canEdit" />
          <button v-if="canEdit" class="sbd-icon-del" type="button" title="删除" @click="removeEpisode(i)">🗑</button>
        </div>
        <textarea v-model="ep.desc" class="sbd-textarea mini" placeholder="场次描述" :readonly="!canEdit" />
      </div>
    </template>

    <!-- 资产：按分类分块，每条 介绍属性 + 生图提示词 + 生图/上传 -->
    <template v-else-if="activeKey === 'asset'">
      <div v-if="imageModelOptions.length" class="sbd-sec asset-model">
        <span class="sbd-bar" />图像模型
        <select v-model="sbdImageModelId" class="sbd-input sm" :disabled="!canEdit" @change="onStoryImageModelChange">
          <option v-for="m in imageModelOptions" :key="m.id" :value="m.id">{{ m.name }}</option>
        </select>
        <label class="sbd-model">
          <span>图像比例</span>
          <select v-model="sbdImageRatio" class="sbd-input sm" :disabled="!canEdit" @change="onStoryImageRatioChange">
            <option v-for="r in imageRatios" :key="r" :value="r">{{ r }}</option>
          </select>
        </label>
        <span class="sbd-desc hint">用于下方资产条目「生成生图」</span>
      </div>
      <div v-for="g in assetGroups" :key="g.name" class="sbd-group">
        <div class="sbd-sec">
          <span class="sbd-bar" />{{ g.name }}
          <span class="sbd-cnt">{{ g.items.length }} 项</span>
          <button v-if="canEdit" class="sbd-btn text" type="button" @click="addAsset(g.name)">＋ 添加{{ g.name }}</button>
        </div>
        <div v-for="(a, ai) in g.items" :key="ai" class="sbd-asset">
          <div class="sbd-asset-col">
            <span class="sbd-tag">介绍</span>
            <input v-model="a.name" class="sbd-input name" placeholder="名称" :readonly="!canEdit" />
            <div v-for="k in attrKeysFor(a.group)" :key="k" class="sbd-attr">
              <label class="sbd-tag dim">{{ k }}</label>
              <select v-if="k === '性别'" v-model="a.attrs![k]" class="sbd-input" :disabled="!canEdit">
                <option>女</option>
                <option>男</option>
              </select>
              <select v-else-if="k === '人类'" v-model="a.attrs![k]" class="sbd-input" :disabled="!canEdit">
                <option>是</option>
                <option>否</option>
              </select>
              <input v-else v-model="a.attrs![k]" class="sbd-input" :placeholder="k" :readonly="!canEdit" />
            </div>
          </div>
          <div class="sbd-asset-col">
            <div class="sbd-row between">
              <span class="sbd-tag">生图提示词</span>
              <button
                v-if="canEdit"
                class="sbd-btn text"
                type="button"
                :disabled="isRefining(`asset:${a._k}`)"
                @click="polishPrompt(`asset:${a._k}`, a.prompt ?? '', t => { a.prompt = t })"
              >{{ isRefining(`asset:${a._k}`) ? '润色中…' : '✦ 润色' }}</button>
            </div>
            <textarea
              v-model="a.prompt"
              class="sbd-textarea fill grow"
              placeholder="参考图像布局，设计一个新的角色…"
              :readonly="!canEdit"
            />
          </div>
          <div class="sbd-asset-col img">
            <span class="sbd-tag">图像</span>
            <div
              class="sbd-imgbox"
              :class="{ editable: canEdit && !runLabel(a), busy: !!runLabel(a) }"
              @click="!runLabel(a) && uploadAssetImage(a)"
              @dragover.prevent
              @drop="onAssetImageDrop($event, a)"
            >
              <button
                v-if="canEdit && !runLabel(a)"
                type="button"
                class="sbd-cover-badge"
                :class="{ on: !!a.cover }"
                :title="a.cover ? '取消设为封面' : '设为故事板封面（收起时展示）'"
                @click.stop="toggleAssetCover(a)"
              >
                <i class="sbd-cover-check">{{ a.cover ? '✓' : '' }}</i>
                <span>封面</span>
              </button>
              <span v-if="runLabel(a)" class="sbd-loading"><i class="sbd-spinner" />{{ runLabel(a) === '生成' ? '生成中…' : '上传中…' }}</span>
              <template v-else>
                <img
                  v-if="a.image"
                  :src="a.image"
                  alt=""
                  draggable="true"
                  @dragstart="onMediaDragStart($event, { kind: 'image', url: a.image || '', name: a.name || '' })"
                  @dragend="onMediaDragEnd"
                />
                <span v-else>暂无生图，点击上传</span>
              </template>
            </div>
            <div class="sbd-row">
              <button class="sbd-btn ghost grow" type="button" :disabled="!canEdit || !!runLabel(a)" @click="generateAssetImage(a)">{{ runLabel(a) === '生成' ? '生成中…' : '◌ 生成生图' }}</button>
              <button class="sbd-btn ghost grow" type="button" :disabled="!canEdit || !!runLabel(a)" @click="uploadAssetImage(a)">{{ runLabel(a) === '上传' ? '上传中…' : '↑ 上传图像' }}</button>
            </div>
            <button class="sbd-btn ghost sbd-pick" type="button" :disabled="!canEdit || !!runLabel(a)" @click="pickCanvasAssetImage(a)">◫ 从画布选图</button>
            <!-- 角色声音：上传绑定 / 从画布选 / 播放 / 移除 -->
            <div v-if="a.group === '角色'" class="sbd-audio">
              <span class="sbd-tag">声音</span>
              <template v-if="a.audio">
                <audio class="sbd-audio-player" :src="a.audio" controls @click.stop />
                <div class="sbd-row between">
                  <span class="sbd-chip-name">{{ a.name ? a.name + ' 配音' : '配音' }}</span>
                  <button v-if="canEdit" class="sbd-btn text" type="button" @click="removeAssetAudio(a)">移除</button>
                </div>
              </template>
              <div v-else class="sbd-row">
                <button class="sbd-btn ghost grow" type="button" :disabled="!canEdit || !!runLabel(a)" @click="uploadAssetAudio(a)">↑ 上传声音</button>
                <button class="sbd-btn ghost grow" type="button" :disabled="!canEdit || !!runLabel(a)" @click="pickCanvasAssetAudio(a)">◫ 从画布选声音</button>
              </div>
            </div>
          </div>
          <button v-if="canEdit" class="sbd-icon-del" type="button" title="删除" @click="removeAsset(a)">🗑</button>
        </div>
      </div>
    </template>

    <!-- 分镜视频：按场次排布，每场一卡 -->
    <template v-else-if="activeKey === 'board'">
      <div class="sbd-sec video-model">
        <label class="sbd-model">
          <span>视频模型</span>
          <select v-if="videoModelOptions.length" v-model="sbdVideoModelId" class="sbd-input sm" :disabled="!canEdit" @change="onStoryVideoModelChange">
            <option v-for="m in videoModelOptions" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
        </label>
        <label class="sbd-model">
          <span>视频分辨率</span>
          <select v-model="sbdVideoResolution" class="sbd-input sm" :disabled="!canEdit" @change="onStoryVideoResolutionChange">
            <option v-for="r in videoResolutions" :key="r" :value="r">{{ r }}</option>
          </select>
        </label>
        <span class="sbd-desc hint">用于下方各场次「生成视频」（宽高比沿用脚本画幅）</span>
      </div>
      <div class="sbd-hint">每个场次一张卡片：上方镜头表，下方生成内容</div>
      <div v-for="(sc, si) in draft.scenes ?? []" :key="si" class="sbd-scene">
        <div class="sbd-row">
          <span class="sbd-ep">场{{ si + 1 }}</span>
          <input v-model="sc.shot" class="sbd-input sm" placeholder="第N镜" :readonly="!canEdit" />
          <input v-model="sc.place" class="sbd-input sm" placeholder="场所" :readonly="!canEdit" />
          <span class="sbd-grow" />
          <button v-if="canEdit" class="sbd-icon-del" type="button" title="删除场次" @click="removeScene(si)">🗑</button>
        </div>
        <input v-model="sc.desc" class="sbd-input" placeholder="场次描述（开场钩子等）" :readonly="!canEdit" />

        <div class="sbd-sec sub">
          <span class="sbd-bar" />镜头表
          <button v-if="canEdit" class="sbd-btn text" type="button" @click="addShotRow(sc)">＋ 添加镜头</button>
        </div>
        <div class="sbd-table">
          <div class="sbd-tr head">
            <span>编号</span><span>景别</span><span>运镜</span><span>时长</span><span class="grow">画面内容</span><span />
          </div>
          <div v-for="(r, ri) in sc.shots ?? []" :key="ri" class="sbd-tr">
            <span class="sbd-idx sm">{{ ri + 1 }}</span>
            <input v-model="r.size" class="sbd-input xsm" placeholder="中景" :readonly="!canEdit" />
            <input v-model="r.camera" class="sbd-input xsm" placeholder="固定" :readonly="!canEdit" />
            <input v-model.number="r.seconds" type="number" min="0" class="sbd-input xxs" :readonly="!canEdit" />
            <input v-model="r.content" class="sbd-input grow" placeholder="画面里发生了什么" :readonly="!canEdit" />
            <button v-if="canEdit" class="sbd-icon-del" type="button" title="删除" @click="removeShotRow(sc, ri)">🗑</button>
          </div>
        </div>

        <div class="sbd-cols3">
          <div class="sbd-asset-col">
            <div class="sbd-row between">
              <span class="sbd-tag">资产表</span>
              <select
                v-if="canEdit && sceneAssetOptions(sc).length"
                class="sbd-input xsm"
                @change="addSceneAsset(sc, $event)"
              >
                <option value="">＋ 选择资产</option>
                <option v-for="(a, ai) in sceneAssetOptions(sc)" :key="ai" :value="ai">{{ a.group }} · {{ a.name }}</option>
              </select>
            </div>
            <div class="sbd-chips">
              <div v-for="(a, ai) in sc.assets ?? []" :key="ai" class="sbd-chip">
                <span class="sbd-chip-tag">{{ a.group }}</span>
                <span class="sbd-chip-name">{{ a.name }}</span>
                <img v-if="a.image" :src="a.image" alt="" @dragstart.prevent />
                <button v-if="canEdit" class="sbd-chip-x" type="button" @click="removeSceneAsset(sc, ai)">×</button>
              </div>
              <span v-if="!sc.assets?.length" class="sbd-empty">暂无资产</span>
            </div>
          </div>
          <div class="sbd-asset-col">
            <div class="sbd-row between">
              <span class="sbd-tag">视频生成提示词</span>
              <div style="display:flex;align-items:center;gap:12px">
                <button
                  v-if="canEdit"
                  class="sbd-btn text"
                  type="button"
                  :disabled="isRefining(`scene:${sc._k}`)"
                  @click="polishPrompt(`scene:${sc._k}`, sc.prompt ?? '', t => { sc.prompt = t })"
                >{{ isRefining(`scene:${sc._k}`) ? '润色中…' : '✦ 润色' }}</button>
                <select v-model.number="sc.duration" class="sbd-input dur" :disabled="!canEdit" title="视频生成时长">
                  <option v-for="n in 26" :key="n" :value="n + 4">{{ n + 4 }} 秒</option>
                </select>
              </div>
            </div>
            <textarea v-model="sc.prompt" class="sbd-textarea fill grow" placeholder="近景，角色在…，镜头…，光线…" :readonly="!canEdit" />
          </div>
          <div class="sbd-asset-col">
            <span class="sbd-tag">视频</span>
            <div
              class="sbd-videobox"
              :class="{ editable: canEdit && !runLabel(sc), busy: !!runLabel(sc) }"
              draggable="true"
              @click="!runLabel(sc) && uploadSceneVideo(sc)"
              @dragstart="onMediaDragStart($event, { kind: 'video', url: sc.video || '', name: sc.shot || '' })"
              @dragend="onMediaDragEnd"
              @dragover.prevent
              @drop="onSceneVideoDrop($event, sc)"
            >
              <span v-if="runLabel(sc)" class="sbd-loading"><i class="sbd-spinner" />{{ runLabel(sc) === '生成' ? '生成中…' : '上传中…' }}</span>
              <template v-else>
                <video v-if="sc.video" :src="sc.video" controls @click.stop />
                <span v-else class="sbd-video-ph">▶ 视频占位，点击上传</span>
              </template>
            </div>
            <div class="sbd-row">
              <button class="sbd-btn ghost grow" type="button" :disabled="!canEdit || !!runLabel(sc)" @click="generateSceneVideo(sc)">{{ runLabel(sc) === '生成' ? '生成中…' : '◌ 生成视频' }}</button>
              <button class="sbd-btn ghost grow" type="button" :disabled="!canEdit || !!runLabel(sc)" @click="uploadSceneVideo(sc)">{{ runLabel(sc) === '上传' ? '上传中…' : '↑ 上传视频' }}</button>
            </div>
            <button class="sbd-btn ghost sbd-pick" type="button" :disabled="!canEdit || !!runLabel(sc)" @click="pickCanvasSceneVideo(sc)">◫ 从画布选视频</button>
          </div>
        </div>
      </div>
      <button v-if="canEdit" class="sbd-btn add" type="button" @click="addScene">＋ 添加场次</button>
    </template>

    <!-- 合成：分镜片段/合成成片 分栏 + 大预览 + 底部场次条 -->
    <template v-else>
      <div class="sbd-comp-bar">
        <div class="sbd-seg" role="tablist">
          <button
            type="button"
            class="sbd-seg-item"
            :class="{ active: compTab === 'clips' }"
            @click="compTab = 'clips'"
          >
            分镜片段
            <span class="sbd-seg-badge">{{ clipCount }}</span>
          </button>
          <button
            type="button"
            class="sbd-seg-item"
            :class="{ active: compTab === 'output' }"
            @click="compTab = 'output'"
          >合成成片</button>
        </div>
        <span class="sbd-desc">选取场次片段，合并为最终成片</span>
        <button class="sbd-btn primary" type="button" :disabled="!canEdit" @click="emit('composite')">合成</button>
      </div>
      <div class="sbd-stage">
        <video
          v-if="stageVideo"
          :key="stageVideo"
          :src="stageVideo"
          class="sbd-stage-video"
          controls
          autoplay
          loop
        />
        <div v-else class="sbd-stage-ph">
          <span class="sbd-stage-icon">
            <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="12" cy="12" r="9.2" />
              <path d="M10 8.6v6.8l5.4-3.4z" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <span class="sbd-stage-text">{{ stagePhText }}</span>
        </div>
      </div>
      <div v-if="compTab === 'clips'" class="sbd-strip" @wheel="onStripWheel">
        <div
          v-for="(sc, si) in compositeScenes"
          :key="si"
          class="sbd-strip-card"
          :class="{ active: si === selectedScene }"
          @click="selectedScene = si"
        >
          <div class="sbd-strip-head">
            <span class="sbd-strip-no">场 {{ si + 1 }}</span>
            <span class="sbd-strip-grip">⋮⋮</span>
          </div>
          <div class="sbd-strip-thumb">
            <video
              v-if="sc.video"
              :src="sc.video"
              muted
              draggable="true"
              @dragstart="onMediaDragStart($event, { kind: 'video', url: sc.video || '', name: sc.shot || '' })"
              @dragend="onMediaDragEnd"
            />
            <template v-else>
              <span class="sbd-strip-play">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5">
                  <circle cx="12" cy="12" r="9.2" />
                  <path d="M10 8.6v6.8l5.4-3.4z" fill="currentColor" stroke="none" />
                </svg>
              </span>
              <span class="sbd-strip-todo">未生成</span>
            </template>
          </div>
          <div class="sbd-strip-foot">
            <span class="sbd-strip-name">{{ sc.shot || `第${si + 1}镜` }}</span>
            <span class="sbd-strip-dur">{{ sceneDuration(sc) }}s</span>
          </div>
        </div>
        <span v-if="!compositeScenes.length" class="sbd-empty">暂无场次，请先在「分镜视频」页添加</span>
      </div>
    </template>

    <!-- 从画布选择图像/视频 弹窗：teleport 到 body，脱离被 transform 缩放的编辑器父级，fixed 遮罩才能跟随视口居中 -->
    <Teleport to="body">
    <div v-if="canvasPick" class="sbd-pick-mask" @click.self="closeCanvasPick">
      <div class="sbd-pick-dialog">
        <div class="sbd-comp-bar">
          <span class="sbd-desc">选择画布内{{ canvasPick.kind === 'image' ? '图像' : canvasPick.kind === 'audio' ? '声音' : '视频' }}</span>
          <button class="sbd-btn text" type="button" @click="closeCanvasPick">✕ 关闭</button>
        </div>
        <div v-if="canvasMediaOptions.length" class="sbd-pick-grid">
          <div
            v-for="(m, i) in canvasMediaOptions"
            :key="i"
            class="sbd-pick-item"
            :class="{ active: m.url === canvasPickUrl }"
            @click="canvasPickUrl = m.url"
          >
            <img v-if="m.kind === 'image'" :src="m.url" alt="" />
            <video v-else-if="m.kind === 'video'" :src="m.url" muted />
            <audio v-else :src="m.url" controls @click.stop />
            <span class="sbd-pick-name">{{ m.name || '未命名' }}</span>
          </div>
        </div>
        <div v-else class="sbd-empty">画布内暂无可选择的{{ canvasPick.kind === 'image' ? '图像' : canvasPick.kind === 'audio' ? '声音' : '视频' }}。</div>
        <div class="sbd-pick-actions">
          <button class="sbd-btn ghost" type="button" @click="closeCanvasPick">取消</button>
          <button class="sbd-btn primary" type="button" :disabled="!canvasPickUrl" @click="applyCanvasPick">确定</button>
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* 主题色统一从宿主注入的 --mc-accent 读取，保证与面板主题色一致；未注入用默认 #5b8ff9 */
.sb-detail-editor {
  --accent: var(--mc-accent, #5b8ff9);
  --accent-soft: color-mix(in srgb, var(--accent) 14%, transparent);
  --accent-softer: color-mix(in srgb, var(--accent) 9%, transparent);
  --accent-dim: color-mix(in srgb, var(--accent) 80%, transparent);
  --accent-border: color-mix(in srgb, var(--accent) 35%, transparent);
  --accent-border2: color-mix(in srgb, var(--accent) 40%, transparent);
  --accent-border3: color-mix(in srgb, var(--accent) 30%, transparent);
  position: fixed;
  z-index: var(--mc-z-storyboard);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  overflow: auto;
  background: rgba(13, 17, 27, 0.92);
  border: 1px solid var(--accent-border);
  border-radius: 10px;
  color: #e6edf7;
  font-size: 12px;
  backdrop-filter: blur(6px);
}

/* 头部 */
.sbd-head { display: flex; align-items: center; gap: 8px; }
.sbd-title { color: var(--accent); font-weight: bold; font-size: 14px; }
.sbd-desc { color: #8b97ad; font-size: 11px; flex: 1; }
.sbd-actions { display: flex; gap: 14px; align-items: center; }
.sbd-model { display: inline-flex; align-items: center; gap: 6px; }
.sbd-model > span { color: #8b97ad; font-size: 12px; white-space: nowrap; }
.sbd-model select.sbd-input { min-width: 130px; }
.sbd-badge { color: #8b97ad; font-size: 11px; }

/* 区块标题：竖条 + 标题 */
.sbd-sec {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: 13px;
  font-weight: 700;
  color: #e6edf7;
}
.sbd-sec.sub { font-size: 12px; }
.asset-model select.sbd-input,
.video-model select.sbd-input { min-width: 150px; }
.asset-model .sbd-desc.hint,
.video-model .sbd-desc.hint { flex: 1; color: #8b97ad; font-size: 11px; font-weight: normal; }
.sbd-bar { width: 3px; height: 14px; background: var(--accent); border-radius: 2px; flex-shrink: 0; }
.sbd-cnt { color: #8b97ad; font-size: 11px; font-weight: normal; }
.sbd-hint { color: #8b97ad; font-size: 11px; }

/* 字段：tag 标签 + 输入 */
.sbd-field { display: flex; flex-direction: column; gap: 4px; }
.sbd-field.inline { flex-direction: row; align-items: center; gap: 8px; }
.sbd-tag {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  line-height: 18px;
}
.sbd-tag.dim { background: var(--accent-softer); color: var(--accent-dim); }
.sbd-grid2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 14px;
}

/* 输入控件 */
.sbd-input,
.sbd-textarea {
  box-sizing: border-box;
  padding: 5px 8px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  color: #e6edf7;
  font-size: 12px;
  outline: none;
  min-width: 0;
}
select.sbd-input { appearance: auto; }
select.sbd-input option { background: #171d29; color: #e6edf7; }
.sbd-input:focus,
.sbd-textarea:focus { border-color: var(--accent); }
.sbd-input[readonly],
.sbd-textarea[readonly] { background: transparent; border-color: transparent; cursor: default; }
.sbd-input.title { font-size: 14px; font-weight: 600; flex: 1; }
.sbd-input.sm { width: 110px; }
.sbd-input.xsm { width: 64px; }
.sbd-input.xxs { width: 46px; }
.sbd-input.name { font-size: 14px; font-weight: 700; }
.sbd-input.dur { width: 76px; flex-shrink: 0; }
.sbd-input.grow,
.sbd-textarea { width: 100%; }
.sbd-grow { flex: 1; }
.grow { flex: 1; min-width: 0; }
.sbd-textarea {
  min-height: 96px;
  line-height: 1.6;
  resize: vertical;
}
.sbd-textarea.mini { min-height: 44px; }
/* 填充剩余空间：故事概要撑满面板底部；资产/分镜提示词与相邻列底边对齐 */
.sbd-textarea.grow {
  flex: 1;
  min-height: 120px;
  resize: none;
}

/* 滚动条：与文本节点输入框（ensurePanelScrollbarStyle）一致的 6px 细条 */
.sb-detail-editor,
.sb-detail-editor .sbd-strip,
.sb-detail-editor textarea,
.sb-detail-editor select,
.sb-detail-editor input {
  scrollbar-width: thin;
  scrollbar-color: var(--mc-border, rgba(255, 255, 255, 0.14)) transparent;
}
.sb-detail-editor::-webkit-scrollbar,
.sb-detail-editor .sbd-strip::-webkit-scrollbar,
.sb-detail-editor textarea::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.sb-detail-editor::-webkit-scrollbar-track,
.sb-detail-editor .sbd-strip::-webkit-scrollbar-track,
.sb-detail-editor textarea::-webkit-scrollbar-track {
  background: transparent;
}
.sb-detail-editor::-webkit-scrollbar-thumb,
.sb-detail-editor .sbd-strip::-webkit-scrollbar-thumb,
.sb-detail-editor textarea::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: var(--mc-border, rgba(255, 255, 255, 0.14));
}
.sb-detail-editor::-webkit-scrollbar-thumb:hover,
.sb-detail-editor .sbd-strip::-webkit-scrollbar-thumb:hover,
.sb-detail-editor textarea::-webkit-scrollbar-thumb:hover {
  background: var(--mc-text-secondary, rgba(255, 255, 255, 0.3));
}
.sb-detail-editor::-webkit-scrollbar-corner,
.sb-detail-editor .sbd-strip::-webkit-scrollbar-corner,
.sb-detail-editor textarea::-webkit-scrollbar-corner {
  background: transparent;
}

/* 卡片 */
.sbd-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
}
.sbd-row { display: flex; gap: 6px; align-items: center; }
.sbd-row.between { justify-content: space-between; }

/* 序号 / 徽标 */
.sbd-idx {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
}
.sbd-idx.sm { width: 18px; height: 18px; font-size: 10px; }
.sbd-ep {
  flex-shrink: 0;
  padding: 2px 10px;
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
}

/* 资产块 */
.sbd-group { display: flex; flex-direction: column; gap: 8px; }
.sbd-asset {
  position: relative;
  display: grid;
  grid-template-columns: minmax(140px, 180px) minmax(0, 1fr) 155px;
  gap: 12px;
  padding: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  padding-right: 32px;
}
.sbd-asset-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.sbd-attr { display: flex; align-items: center; gap: 8px; }
.sbd-attr .sbd-input { flex: 1; }
.sbd-audio { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.sbd-audio .sbd-row { width: 100%; }
.sbd-audio .sbd-chip-name { flex: 1; font-size: 11px; }
.sbd-audio-player { width: 100%; height: 30px; }
.sbd-imgbox {
  position: relative;
  flex: 1;
  min-height: 150px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--accent-border3);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  color: #8b97ad;
  font-size: 11px;
  overflow: hidden;
  cursor: default;
}
.sbd-cover-badge {
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  background: rgba(13, 17, 27, 0.72);
  color: #8b97ad;
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
  backdrop-filter: blur(2px);
}
.sbd-cover-badge .sbd-cover-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.12);
  font-size: 10px;
  line-height: 1;
  flex: none;
}
.sbd-cover-badge.on { background: var(--accent); border-color: var(--accent); color: #fff; }
.sbd-cover-badge.on .sbd-cover-check { background: rgba(255, 255, 255, 0.28); }
.sbd-imgbox.editable { cursor: pointer; }
.sbd-imgbox img { width: 100%; height: 100%; object-fit: cover; }

/* 生成/上传运行状态：占位框遮罩 loading */
.sbd-imgbox.busy, .sbd-videobox.busy {
  cursor: default;
  position: relative;
  background: rgba(13, 17, 27, 0.72);
  pointer-events: none;
}
.sbd-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  color: var(--accent-dim);
  font-size: 12px;
  letter-spacing: 0.5px;
}
.sbd-spinner {
  width: 14px;
  height: 14px;
  box-sizing: border-box;
  border: 2px solid rgba(255, 255, 255, 0.18);
  border-top-color: var(--accent-dim);
  border-radius: 50%;
  animation: sbd-spin 0.8s linear infinite;
  flex: none;
}
@keyframes sbd-spin {
  to { transform: rotate(360deg); }
}

/* 分镜场次卡 */
.sbd-scene {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
}
.sbd-table { display: flex; flex-direction: column; gap: 4px; }
.sbd-tr { display: flex; gap: 6px; align-items: center; }
.sbd-tr.head {
  color: #8b97ad;
  font-size: 11px;
  padding: 0 2px;
}
.sbd-tr.head span { width: 64px; }
.sbd-tr.head span.grow { flex: 1; }
.sbd-tr.head span:last-child { width: 20px; }
.sbd-cols3 {
  display: grid;
  grid-template-columns: minmax(110px, 160px) minmax(0, 1fr) 150px;
  gap: 12px;
  align-items: stretch;
}
.sbd-chips { display: flex; flex-direction: column; gap: 6px; }
.sbd-chip {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
}
.sbd-chip-tag { color: var(--accent); font-size: 11px; flex-shrink: 0; }
.sbd-chip-name { flex: 1; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sbd-chip img { width: 28px; height: 28px; object-fit: cover; border-radius: 4px; flex-shrink: 0; }
.sbd-chip-x {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.1);
  color: #c6d0e0;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.sbd-empty { color: #6b7688; font-size: 11px; }
.sbd-btn.sbd-pick { flex-shrink: 0; }
.sbd-pick-mask {
  position: fixed;
  inset: 0;
  z-index: 1000;
  background: rgba(9, 13, 20, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(2px);
}
.sbd-pick-dialog {
  width: 560px;
  max-width: 90vw;
  max-height: 75vh;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--accent-border3);
  border-radius: 12px;
  background: #171d28;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}
.sbd-pick-grid {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  gap: 10px;
}
.sbd-pick-item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.15s, background 0.15s;
}
.sbd-pick-item:hover { border-color: var(--accent); }
.sbd-pick-item.active { border-color: var(--accent); background: rgba(var(--mc-accent-rgb, 91, 143, 249), 0.12); }
.sbd-pick-item img,
.sbd-pick-item video {
  width: 100%;
  height: 90px;
  object-fit: cover;
  border-radius: 6px;
  background: #000;
  pointer-events: none;
}
.sbd-pick-name {
  font-size: 11px;
  color: #aab4c4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sbd-pick-actions { display: flex; justify-content: flex-end; gap: 8px; }
.sbd-videobox {
  flex: 1;
  min-height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px dashed var(--accent-border3);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  overflow: hidden;
}
.sbd-videobox.editable { cursor: pointer; }
.sbd-videobox video { width: 100%; height: 100%; object-fit: cover; }
.sbd-video-ph { color: #8b97ad; font-size: 11px; }

/* 合成：大预览 + 底部场次条 */
.sbd-comp-bar {
  display: flex;
  align-items: center;
  gap: 10px;
}
.sbd-comp-bar .sbd-desc { flex: 1; }
/* 合成分栏 Tab：胶囊分段控件（分镜片段/合成成片），选中项 accent 高亮 */
.sbd-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: 999px;
  background: #232629;
  flex-shrink: 0;
}
.sbd-seg-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: none;
  color: #9aa3b2;
  font-size: 12px;
  line-height: 1;
  padding: 5px 14px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.sbd-seg-item:hover { color: #e6edf7; }
.sbd-seg-item.active { background: var(--accent); color: #fff; font-weight: 600; }
.sbd-seg-badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: #33363b;
  color: #9aa3b2;
  font-size: 10px;
  font-weight: 600;
}
.sbd-seg-item.active .sbd-seg-badge { background: rgba(255, 255, 255, 0.25); color: #fff; }
.sbd-stage {
  flex: 1;
  min-height: 200px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: #2b2e33;
  overflow: hidden;
}
.sbd-stage-video { width: 100%; height: 100%; object-fit: contain; }
.sbd-stage-ph {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: #9aa3b2;
  font-size: 12px;
}
.sbd-stage-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border: 1.5px solid #6b7280;
  border-radius: 50%;
  color: #9aa3b2;
}
.sbd-strip {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  overflow-y: hidden;
  flex-shrink: 0;
  padding-bottom: 4px;
}
.sbd-strip-card {
  flex-shrink: 0;
  width: 108px;
  display: flex;
  flex-direction: column;
  border-radius: 8px;
  background: #33363b;
  overflow: hidden;
  cursor: pointer;
  user-select: none;
}
.sbd-strip-card.active { outline: 1.5px solid var(--accent); outline-offset: -1.5px; }
.sbd-strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 6px;
}
.sbd-strip-no {
  color: #e6edf7;
  font-size: 11px;
  font-weight: 700;
  background: #2b2e33;
  border-radius: 4px;
  padding: 1px 6px;
}
.sbd-strip-grip { color: #6b7280; font-size: 10px; letter-spacing: -2px; }
.sbd-strip-thumb {
  height: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  color: #9aa3b2;
  background: #2b2e33;
}
.sbd-strip-thumb video { width: 100%; height: 100%; object-fit: cover; }
.sbd-strip-play { display: inline-flex; color: #9aa3b2; }
.sbd-strip-todo { font-size: 10px; color: #8b97ad; }
.sbd-strip-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 6px;
  font-size: 11px;
  color: #c6d0e0;
}
.sbd-strip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sbd-strip-dur { color: #8b97ad; flex-shrink: 0; margin-left: 6px; }

/* 按钮 */
.sbd-btn {
  padding: 5px 12px;
  border: none;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
}
.sbd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.sbd-btn.primary { background: var(--accent); color: #fff; }
.sbd-btn.sbd-gen { height: 34px; width: 100%; flex: none; }
.sbd-btn.ghost {
  background: transparent;
  color: #8b97ad;
  border: 1px solid rgba(255, 255, 255, 0.15);
}
.sbd-btn.text { background: none; color: var(--accent); padding: 2px 6px; font-weight: normal; }
.sbd-btn.add {
  align-self: flex-start;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  border: 1px dashed var(--accent-border2);
}
.sbd-icon-del {
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: #8b97ad;
  font-size: 12px;
  cursor: pointer;
  line-height: 1;
}
.sbd-icon-del:hover { background: rgba(239, 68, 68, 0.15); color: #f87171; }
</style>
