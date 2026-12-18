/**
 * 画布内调用各类模型 / 业务 API 的统一入口
 * - AI 模型调用：文本生成、文生图、文生视频、场景生成、分支推荐等
 * - 业务 API：项目保存/加载/列表、素材上传等
 *
 * 设计说明（服务包化改造）：
 *  - 不再依赖宿主项目的全局 axios 实例，改为可注入的 HttpClient + CanvasModelAdapter。
 *  - 第三方可通过 options.adapter 提供自定义适配器，完全接管"画布 → 外部 API"的调用；
 *    或仅配置 baseUrl 使用内置的 HTTP 实现（默认基于 fetch，零依赖）。
 *  - 当后端尚未就绪时，通过 mockFallback 在前端返回模拟数据，保证画布流程可联调，
 *    调用方可通过 enableMock 开关控制是否启用兜底模拟。
 */
import type { CanvasState, CanvasNodeData, CanvasEdgeData, NodeKind, VideoGenType } from './hbcanvas-types'
import { CanvasModelError, toModelError } from './hbcanvas-model-error'

/* -------------------- HTTP 客户端抽象 -------------------- */

export interface HttpRequestConfig {
  headers?: Record<string, string>
  params?: Record<string, unknown>
}

/** HTTP 客户端接口：画布 → 外部 HTTP 服务的唯一依赖 */
export interface HttpClient {
  get<T = unknown>(url: string, config?: HttpRequestConfig): Promise<T>
  post<T = unknown>(url: string, data?: unknown, config?: HttpRequestConfig): Promise<T>
}

/** 内置默认 HTTP 客户端（fetch 实现，零依赖），可被外部注入覆盖 */
export function createDefaultHttpClient(baseUrl = ''): HttpClient {
  return {
    async get<T>(url: string, config?: HttpRequestConfig): Promise<T> {
      const res = await fetch(baseUrl + url, { headers: config?.headers })
      if (!res.ok) throw new CanvasModelError(`HTTP ${res.status} ${url}`, `HTTP_${res.status}`, res.status === 401 || res.status === 403 ? 'auth' : 'service')
      return res.json() as Promise<T>
    },
    async post<T>(url: string, data?: unknown, config?: HttpRequestConfig): Promise<T> {
      const res = await fetch(baseUrl + url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...config?.headers },
        body: data === undefined ? undefined : JSON.stringify(data)
      })
      if (!res.ok) throw new CanvasModelError(`HTTP ${res.status} ${url}`, `HTTP_${res.status}`, res.status === 401 || res.status === 403 ? 'auth' : 'service')
      return res.json() as Promise<T>
    }
  }
}

/* -------------------- 业务 / 模型类型 -------------------- */

export interface TextToImageParams {
  prompt: string
  negativePrompt?: string
  width?: number
  height?: number
  count?: number
  /** 参考图（图生图/风格参考），为空时即纯文生图 */
  referenceImages?: string[]
  /** 画布面板选择的模型 id（宿主按模型分发 API 用） */
  modelId?: string
  /** 画布面板参数（quality/resolution/ratio 等）原样透传 */
  params?: Record<string, string>
}

export interface TextToImageResult {
  urls: string[]
}

export interface TextToVideoParams {
  prompt: string
  duration?: number
  width?: number
  height?: number
  /** 参考图（图生视频），为空时即纯文生视频 */
  referenceImages?: string[]
  /** 音频参考（风格/配乐参考） */
  referenceAudio?: string[]
  /** 视频参考（运动/镜头参考）；仅 reference-to-video（参考生视频）下发，首尾帧/文生视频不下发 */
  referenceVideos?: string[]
  /**
   * 扩展字段：视频生成类型，供宿主区分调用分支——
   * text-to-video 文生视频（图像/视频参考为空，可带 referenceAudio） /
   * keyframe-to-video 首尾帧（referenceImages 前两张依次为首帧、尾帧，无视频参考，可带 referenceAudio） /
   * reference-to-video 参考生视频（图像/视频/音频参考）
   */
  videoGenType?: VideoGenType
  /** 画布面板选择的模型 id（宿主按模型分发 API 用） */
  modelId?: string
  /** 画布面板参数（quality/resolution/ratio 等）原样透传 */
  params?: Record<string, string>
}

export interface TextToVideoResult {
  urls: string[]
}

/** 文本 → 音频（语音合成）参数：prompt 为朗读文本，params 携带 voice/languageType 等面板参数 */
export interface TextToAudioParams {
  prompt: string
  /** 画布面板选择的模型 id（宿主按模型分发 API 用） */
  modelId?: string
  /** 画布面板参数（voice/languageType 等）原样透传 */
  params?: Record<string, string>
}

export interface TextToAudioResult {
  urls: string[]
}

/** 图生图参数：以一张或多张参考图为基础生成新图 */
export interface ImageToImageParams {
  prompt: string
  /** 参考图（单图/多参考图） */
  referenceImages: string[]
  negativePrompt?: string
  width?: number
  height?: number
  count?: number
  /** 画布面板选择的模型 id（宿主按模型分发 API 用） */
  modelId?: string
  /** 画布面板参数（quality/resolution/ratio 等）原样透传 */
  params?: Record<string, string>
}

/** 图生视频参数：以一张或多张参考图为基础生成视频（可附加音频/视频参考） */
export interface ImageToVideoParams {
  prompt: string
  /** 参考图（单图/多参考图） */
  referenceImages: string[]
  duration?: number
  width?: number
  height?: number
  /** 音频参考 */
  referenceAudio?: string[]
  /** 视频参考（运动/镜头参考）；仅 reference-to-video（参考生视频）下发，首尾帧/文生视频不下发 */
  referenceVideos?: string[]
  /**
   * 扩展字段：视频生成类型，供宿主区分调用分支——
   * text-to-video 文生视频（图像/视频参考为空，可带 referenceAudio） /
   * keyframe-to-video 首尾帧（referenceImages 前两张依次为首帧、尾帧，无视频参考，可带 referenceAudio） /
   * reference-to-video 参考生视频（图像/视频/音频参考）
   */
  videoGenType?: VideoGenType
  /** 画布面板选择的模型 id（宿主按模型分发 API 用） */
  modelId?: string
  /** 画布面板参数（quality/resolution/ratio 等）原样透传 */
  params?: Record<string, string>
}

export interface GenerateSceneParams {
  prompt: string
  /** 期望生成的场景数量 */
  count?: number
  /** 关联的上下文场景（用于剧情连贯） */
  contextSceneIds?: string[]
}

export interface GeneratedScene {
  name: string
  description: string
  mediaUrl?: string
  cover?: string
}

export interface GenerateBranchesParams {
  sceneId: string
  sceneName: string
  sceneDescription?: string
  count?: number
}

export interface GeneratedBranch {
  label: string
  condition: string
  description: string
}

export interface SaveProjectPayload {
  id: string
  name: string
  description?: string
  state: CanvasState
}

export interface ProjectRecord {
  id: string
  name: string
  description?: string
  updatedAt: number
}

/* -------------------- 异步任务（提交 → 轮询） -------------------- */

/** 可提交为异步任务的模型能力 */
export type ModelTaskKind =
  | 'text-to-image'
  | 'image-to-image'
  | 'text-to-video'
  | 'image-to-video'
  | 'text-to-audio'
  | 'generate-scenes'
  | 'generate-branches'
  | 'refine-text'

/** 任务引用：提交成功后返回的标识 */
export interface TaskRef {
  taskId: string
}

/** 任务状态 */
export type TaskStatusType = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'

/** 任务状态查询结果 */
export interface TaskStatus {
  taskId: string
  status: TaskStatusType
  /** 进度 0~100（可选） */
  progress?: number
  /** 任务完成时的最终结果（status = succeeded） */
  result?: unknown
  /** 失败原因（status = failed） */
  error?: string
}

/** 轮询参数 */
export interface PollOptions {
  /** 轮询间隔（ms，默认 2000） */
  interval?: number
  /** 轮询超时（ms，默认 600_000，即 10 分钟） */
  timeout?: number
}

/** 判断响应是否为任务引用（{ taskId } 结构） */
export function isTaskRef(v: unknown): v is TaskRef {
  return !!v && typeof v === 'object' && typeof (v as TaskRef).taskId === 'string'
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * 轮询任务直到结束（succeeded / failed / cancelled / 超时）。
 * succeeded 时返回 result；failed / cancelled / 超时抛出 Error。
 */
export async function pollUntilDone(
  query: (taskId: string) => Promise<TaskStatus>,
  taskId: string,
  options: PollOptions = {}
): Promise<unknown> {
  const interval = options.interval ?? 2000
  const timeout = options.timeout ?? 600_000
  const start = Date.now()
  for (;;) {
    const status = await query(taskId)
    if (status.status === 'succeeded') return status.result
    if (status.status === 'failed') throw new CanvasModelError(status.error || `任务失败：${taskId}`, 'TASK_FAILED', 'service')
    if (status.status === 'cancelled') throw new CanvasModelError(`任务已取消：${taskId}`, 'TASK_CANCELLED', 'cancelled')
    if (Date.now() - start > timeout) throw new CanvasModelError(`任务轮询超时：${taskId}（>${Math.round(timeout / 1000)}s）`, 'TASK_TIMEOUT', 'service')
    await sleep(interval)
  }
}

/* -------------------- CanvasModelAdapter --------------------
 * 画布调用外部能力（AI 生成、项目存取）的统一适配器接口。
 * 第三方实现该接口即可让画布调用自己的后端 / 模型服务；
 * 也可选择不实现，使用内置的 HttpModelAdapter（基于 HttpClient + baseUrl）。
 *
 * 同步 / 异步轮询：
 *  - 默认各能力方法（textToImage 等）为"一次请求直接返回结果"的同步形态；
 *  - 若实现可选方法 submitTask + queryTask，则各能力调用自动切换为
 *    "提交任务 → 轮询状态 → 返回结果"的异步形态（模型生成通常耗时数十秒）。
 */
export interface CanvasModelAdapter {
  textToImage(params: TextToImageParams): Promise<TextToImageResult>
  textToVideo(params: TextToVideoParams): Promise<TextToVideoResult>
  /** 图生图（可选：未实现时走 mock 兜底或抛错） */
  imageToImage?(params: ImageToImageParams): Promise<TextToImageResult>
  /** 图生视频（可选：未实现时走 mock 兜底或抛错） */
  imageToVideo?(params: ImageToVideoParams): Promise<TextToVideoResult>
  /** 文本 → 音频/语音合成（可选：未实现时走 mock 兜底或抛错） */
  textToAudio?(params: TextToAudioParams): Promise<TextToAudioResult>
  generateScenes(params: GenerateSceneParams): Promise<GeneratedScene[]>
  generateBranches(params: GenerateBranchesParams): Promise<GeneratedBranch[]>
  refineText(
    text: string,
    instruction?: string,
    context?: { modelId?: string; params?: Record<string, any> }
  ): Promise<string>
  /** 视频片断按序合并为一支成片（故事板「合成」；可选：未实现时抛错提示未对接） */
  videoComposite?(params: { urls: string[] }): Promise<string>
  saveProject(payload: SaveProjectPayload): Promise<{ id: string }>
  loadProject(id: string): Promise<SaveProjectPayload | null>
  listProjects(): Promise<ProjectRecord[]>

  /** 提交异步任务，返回任务引用或直接结果（可选）。实现后能力调用自动走异步轮询 */
  submitTask?(kind: ModelTaskKind, params: unknown): Promise<TaskRef | unknown>
  /** 查询任务状态（配合 submitTask 使用） */
  queryTask?(taskId: string): Promise<TaskStatus>
  /** 取消任务（可选） */
  cancelTask?(taskId: string): Promise<void>
  /** 上传媒体文件，返回可访问 URL（可选）。未实现时画布组件回退本地 dataURL/objectURL */
  uploadFile?(file: File, kind: NodeKind): Promise<string>
}

export interface ModelApiOptions {
  /** 是否在请求失败/无后端时使用模拟数据 */
  enableMock?: boolean
  /** 模型服务基础路径（HTTP 实现使用） */
  modelBaseUrl?: string
  /** 业务 API 基础路径（HTTP 实现使用） */
  apiBaseUrl?: string
  /** 自定义 HTTP 客户端（默认 fetch 实现） */
  httpClient?: HttpClient
  /** 自定义适配器：完全接管画布 → 外部 API 调用 */
  adapter?: CanvasModelAdapter
  /** 异步任务轮询间隔（ms，默认 2000） */
  pollInterval?: number
  /** 异步任务轮询超时（ms，默认 600000） */
  pollTimeout?: number
}

/* -------------------- 内置 HTTP 适配器 -------------------- */

/**
 * 内置 HTTP 适配器（基于 HttpClient，默认 fetch）。
 * 同步/异步自适应：
 *  - 提交请求后若响应为 { taskId }，自动进入"查询任务状态 → 轮询"流程；
 *  - 若响应为最终结果则直接返回（后端一次完成）。
 * 任务状态端点约定：GET {apiBaseUrl}/task/{taskId}；取消：POST {apiBaseUrl}/task/{taskId}/cancel。
 */
export class HttpModelAdapter implements CanvasModelAdapter {
  constructor(
    private config: {
      modelBaseUrl: string
      apiBaseUrl: string
      httpClient: HttpClient
      pollInterval?: number
      pollTimeout?: number
    }
  ) {}

  /** 模型能力 → 提交端点路径（与同步能力端点一致） */
  private taskUrl(kind: ModelTaskKind): string {
    return `${this.config.modelBaseUrl}/${kind}`
  }

  /**
   * 统一请求封装：POST 提交 → 若返回 taskId 则轮询直至完成，否则直接返回结果。
   */
  private async requestWithTask<T>(url: string, params: unknown): Promise<T> {
    const res = await this.config.httpClient.post<unknown>(url, params)
    if (isTaskRef(res)) {
      return (await pollUntilDone(
        id => this.config.httpClient.get<TaskStatus>(`${this.config.apiBaseUrl}/task/${id}`),
        res.taskId,
        { interval: this.config.pollInterval, timeout: this.config.pollTimeout }
      )) as T
    }
    return res as T
  }

  textToImage(params: TextToImageParams): Promise<TextToImageResult> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/text-to-image`, params)
  }

  textToVideo(params: TextToVideoParams): Promise<TextToVideoResult> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/text-to-video`, params)
  }

  textToAudio(params: TextToAudioParams): Promise<TextToAudioResult> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/text-to-audio`, params)
  }

  imageToImage(params: ImageToImageParams): Promise<TextToImageResult> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/image-to-image`, params)
  }

  imageToVideo(params: ImageToVideoParams): Promise<TextToVideoResult> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/image-to-video`, params)
  }

  generateScenes(params: GenerateSceneParams): Promise<GeneratedScene[]> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/generate-scenes`, params)
  }

  generateBranches(params: GenerateBranchesParams): Promise<GeneratedBranch[]> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/generate-branches`, params)
  }

  refineText(
    text: string,
    instruction?: string,
    context?: { modelId?: string; params?: Record<string, any> }
  ): Promise<string> {
    return this.requestWithTask(`${this.config.modelBaseUrl}/refine-text`, {
      text,
      instruction,
      modelId: context?.modelId,
      params: context?.params
    })
  }

  saveProject(payload: SaveProjectPayload): Promise<{ id: string }> {
    return this.config.httpClient.post(`${this.config.apiBaseUrl}/project/save`, payload)
  }

  loadProject(id: string): Promise<SaveProjectPayload | null> {
    return this.config.httpClient.get(`${this.config.apiBaseUrl}/project/${id}`)
  }

  listProjects(): Promise<ProjectRecord[]> {
    return this.config.httpClient.get(`${this.config.apiBaseUrl}/project/list`)
  }

  /** 提交异步任务：返回 { taskId }（异步）或最终结果（后端同步完成） */
  submitTask(kind: ModelTaskKind, params: unknown): Promise<TaskRef | unknown> {
    return this.config.httpClient.post<unknown>(this.taskUrl(kind), params)
  }

  /** 查询任务状态 */
  queryTask(taskId: string): Promise<TaskStatus> {
    return this.config.httpClient.get<TaskStatus>(`${this.config.apiBaseUrl}/task/${taskId}`)
  }

  /** 取消任务 */
  cancelTask(taskId: string): Promise<void> {
    return this.config.httpClient.post(`${this.config.apiBaseUrl}/task/${taskId}/cancel`)
  }
}

/* -------------------- CanvasModelApi -------------------- */

const DEFAULT_OPTIONS: Required<Pick<ModelApiOptions, 'enableMock' | 'modelBaseUrl' | 'apiBaseUrl' | 'pollInterval' | 'pollTimeout'>> = {
  enableMock: false,
  modelBaseUrl: '/api/model',
  apiBaseUrl: '/api',
  pollInterval: 2000,
  pollTimeout: 600_000
}

export class CanvasModelApi {
  private options: Required<Pick<ModelApiOptions, 'enableMock' | 'modelBaseUrl' | 'apiBaseUrl' | 'pollInterval' | 'pollTimeout'>>
  private adapter: CanvasModelAdapter

  constructor(options: ModelApiOptions = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options }
    const httpClient = options.httpClient ?? createDefaultHttpClient()
    this.adapter =
      options.adapter ??
      new HttpModelAdapter({
        modelBaseUrl: this.options.modelBaseUrl,
        apiBaseUrl: this.options.apiBaseUrl,
        httpClient,
        pollInterval: this.options.pollInterval,
        pollTimeout: this.options.pollTimeout
      })
  }

  /** 运行期更新配置（可切换 adapter / baseUrl / mock 开关 / 轮询参数） */
  configure(options: ModelApiOptions) {
    this.options = { ...this.options, ...options }
    if (options.adapter) {
      this.adapter = options.adapter
    } else if (options.httpClient || options.modelBaseUrl || options.apiBaseUrl || options.pollInterval || options.pollTimeout) {
      this.adapter = new HttpModelAdapter({
        modelBaseUrl: this.options.modelBaseUrl,
        apiBaseUrl: this.options.apiBaseUrl,
        httpClient: options.httpClient ?? createDefaultHttpClient(),
        pollInterval: this.options.pollInterval,
        pollTimeout: this.options.pollTimeout
      })
    }
  }

  // -------------------- AI 模型调用 --------------------

  /** 文生图（自动同步/异步：adapter 支持 submitTask+queryTask 时走提交→轮询） */
  textToImage(params: TextToImageParams): Promise<TextToImageResult> {
    return this.call(
      () => this.runTask('text-to-image', params, () => this.adapter.textToImage(params)),
      () => this.mockTextToImage(params)
    )
  }

  /** 文生视频 */
  textToVideo(params: TextToVideoParams): Promise<TextToVideoResult> {
    return this.call(
      () => this.runTask('text-to-video', params, () => this.adapter.textToVideo(params)),
      () => this.mockTextToVideo(params)
    )
  }

  /** 文本 → 音频（语音合成；adapter 未实现 textToAudio 时走 mock 兜底或抛错） */
  textToAudio(params: TextToAudioParams): Promise<TextToAudioResult> {
    return this.call(
      () =>
        this.runTask('text-to-audio', params, () => {
          if (!this.adapter.textToAudio) throw new Error('当前适配器未实现 textToAudio')
          return this.adapter.textToAudio(params)
        }),
      () => this.mockTextToAudio(params)
    )
  }

  /** 图生图（单图/多参考图；adapter 未实现 imageToImage 时走 mock 兜底） */
  imageToImage(params: ImageToImageParams): Promise<TextToImageResult> {
    return this.call(
      () =>
        this.runTask('image-to-image', params, () => {
          if (!this.adapter.imageToImage) throw new Error('当前适配器未实现 imageToImage')
          return this.adapter.imageToImage(params)
        }),
      () => this.mockTextToImage({ ...params })
    )
  }

  /** 图生视频（单图/多参考图，可附加音频/视频参考；adapter 未实现 imageToVideo 时走 mock 兜底） */
  imageToVideo(params: ImageToVideoParams): Promise<TextToVideoResult> {
    return this.call(
      () =>
        this.runTask('image-to-video', params, () => {
          if (!this.adapter.imageToVideo) throw new Error('当前适配器未实现 imageToVideo')
          return this.adapter.imageToVideo(params)
        }),
      () => this.mockTextToVideo({ ...params })
    )
  }

  /** 根据提示生成场景描述 */
  generateScenes(params: GenerateSceneParams): Promise<GeneratedScene[]> {
    return this.call(
      () => this.runTask('generate-scenes', params, () => this.adapter.generateScenes(params)),
      () => this.mockGenerateScenes(params)
    )
  }

  /** 针对给定场景生成分支选项 */
  generateBranches(params: GenerateBranchesParams): Promise<GeneratedBranch[]> {
    return this.call(
      () => this.runTask('generate-branches', params, () => this.adapter.generateBranches(params)),
      () => this.mockGenerateBranches(params)
    )
  }

  /**
   * 文本润色/续写（用于节点描述编辑）
   */
  refineText(
    text: string,
    instruction?: string,
    context?: { modelId?: string; params?: Record<string, any> }
  ): Promise<string> {
    return this.call(
      () =>
        this.runTask(
          'refine-text',
          { text, instruction, modelId: context?.modelId, params: context?.params },
          () => this.adapter.refineText(text, instruction, context)
        ),
      () => Promise.resolve(`【已润色】${text}`)
    )
  }

  /** 视频片断按序合并为成片（故事板「合成」；adapter 未实现 videoComposite 时抛错提示未对接） */
  videoComposite(params: { urls: string[] }): Promise<string> {
    if (!this.adapter.videoComposite) throw new Error('故事板「合成」暂未在宿主对接，请先完成配置')
    return Promise.resolve(this.adapter.videoComposite(params)).then(url => {
      if (!url) throw new Error('合成失败：未返回成片地址')
      return url
    })
  }

  // -------------------- 业务 API --------------------

  /** 保存项目到服务端 */
  saveProject(payload: SaveProjectPayload): Promise<{ id: string }> {
    return this.call(() => this.adapter.saveProject(payload), () => Promise.resolve({ id: payload.id }))
  }

  /** 从服务端加载项目 */
  loadProject(id: string): Promise<SaveProjectPayload | null> {
    return this.call(() => this.adapter.loadProject(id), () => Promise.resolve(null))
  }

  /** 拉取项目列表 */
  listProjects(): Promise<ProjectRecord[]> {
    return this.call(() => this.adapter.listProjects(), () => Promise.resolve([]))
  }

  // -------------------- 异步任务控制（adapter 需实现 submitTask/queryTask） --------------------

  /** 提交异步任务：返回任务引用，不等待完成 */
  submitTask(kind: ModelTaskKind, params: unknown): Promise<TaskRef> {
    if (!this.adapter.submitTask) throw new Error('当前适配器不支持提交异步任务')
    const res = this.adapter.submitTask(kind, params)
    return Promise.resolve(res).then(r => {
      if (!isTaskRef(r)) throw new Error('异步任务提交结果缺少 taskId')
      return r
    })
  }

  /** 查询单个任务的最新状态（UI 层可据此渲染进度条） */
  getTaskStatus(taskId: string): Promise<TaskStatus> {
    if (!this.adapter.queryTask) throw new Error('当前适配器不支持查询任务状态')
    return this.adapter.queryTask(taskId)
  }

  /** 等待任务完成（内部轮询直至 succeeded / failed / 超时），返回最终结果 */
  waitTask(taskId: string): Promise<unknown> {
    if (!this.adapter.queryTask) throw new Error('当前适配器不支持查询任务状态')
    return pollUntilDone(id => this.adapter.queryTask!(id), taskId, {
      interval: this.options.pollInterval,
      timeout: this.options.pollTimeout
    })
  }

  /** 取消任务（adapter 未实现时静默忽略） */
  cancelTask(taskId: string): Promise<void> {
    const cancel = this.adapter.cancelTask
    return cancel ? cancel(taskId) : Promise.resolve()
  }

  // -------------------- 文件上传 --------------------

  /** 是否已配置外部上传接口（adapter.uploadFile） */
  get supportsUpload(): boolean {
    return typeof this.adapter.uploadFile === 'function'
  }

  /**
   * 上传媒体文件，返回可访问 URL。
   * 未配置外部上传接口时返回 null（调用方回退本地 dataURL/objectURL）。
   */
  async uploadFile(file: File, kind: NodeKind): Promise<string | null> {
    if (!this.supportsUpload) return null
    return this.adapter.uploadFile!(file, kind)
  }

  // -------------------- 内部工具 --------------------

  /**
   * 统一请求封装：优先走真实接口（adapter），失败时根据 enableMock 走兜底模拟。
   * adapter 实现 submitTask + queryTask 时自动走"提交 → 轮询"异步形态。
   * 错误统一转换为 CanvasModelError（保留 code/category 供 UI 使用）。
   */
  private async call<R>(invoke: () => Promise<R>, fallback: () => Promise<R>): Promise<R> {
    try {
      const res = await invoke()
      // 后端真实返回
      if (res !== undefined && res !== null) {
        return res
      }
      if (this.options.enableMock) return fallback()
      throw new CanvasModelError('请求返回空', 'EMPTY_RESPONSE', 'service')
    } catch (err) {
      if (this.options.enableMock) {
        // 控制台提示，便于联调时识别走的是模拟
        console.warn('[CanvasModelApi] 走模拟数据：', err)
        return fallback()
      }
      throw toModelError(err)
    }
  }

  /**
   * 单个能力调用入口：adapter 支持异步任务时走"提交 → 轮询"，
   * 否则退回同步直接调用（direct）。
   */
  private async runTask<R>(kind: ModelTaskKind, params: unknown, direct: () => Promise<R>): Promise<R> {
    const adapter = this.adapter
    if (adapter.submitTask && adapter.queryTask) {
      const res = await adapter.submitTask(kind, params)
      if (isTaskRef(res)) {
        // 后端返回任务引用 → 轮询至完成
        return (await this.waitTask(res.taskId)) as R
      }
      // 后端一次完成直接返回结果
      return res as R
    }
    return direct()
  }

  // -------------------- 模拟数据 --------------------

  private mockTextToImage(params: TextToImageParams): Promise<TextToImageResult> {
    const count = params.count ?? 1
    const urls = Array.from({ length: count }, (_, i) =>
      `https://picsum.photos/seed/${encodeURIComponent(params.prompt)}${i}/${params.width ?? 512}/${params.height ?? 512}`
    )
    return Promise.resolve({ urls })
  }

  private mockTextToVideo(params: TextToVideoParams): Promise<TextToVideoResult> {
    return Promise.resolve({
      urls: [`https://example.com/mock-video/${encodeURIComponent(params.prompt)}.mp4`]
    })
  }

  private mockTextToAudio(params: TextToAudioParams): Promise<TextToAudioResult> {
    return Promise.resolve({
      urls: [`https://example.com/mock-audio/${encodeURIComponent(params.prompt)}.mp3`]
    })
  }

  private mockGenerateScenes(params: GenerateSceneParams): Promise<GeneratedScene[]> {
    const count = params.count ?? 2
    const scenes: GeneratedScene[] = Array.from({ length: count }, (_, i) => ({
      name: `${params.prompt} · 场景 ${i + 1}`,
      description: `基于「${params.prompt}」自动生成的第 ${i + 1} 个场景描述。`,
      cover: `https://picsum.photos/seed/${encodeURIComponent(params.prompt)}${i}/480/270`
    }))
    return Promise.resolve(scenes)
  }

  private mockGenerateBranches(params: GenerateBranchesParams): Promise<GeneratedBranch[]> {
    const count = params.count ?? 2
    const branches: GeneratedBranch[] = Array.from({ length: count }, (_, i) => ({
      label: `选项${String.fromCharCode(65 + i)}`,
      condition: `选择 ${String.fromCharCode(65 + i)}`,
      description: `从「${params.sceneName}」延伸出的第 ${i + 1} 条分支剧情。`
    }))
    return Promise.resolve(branches)
  }
}

/** 将生成的场景数据转换为画布节点（供 manager 直接落位） */
export function generatedSceneToNode(
  scene: GeneratedScene,
  position: { x: number; y: number }
): CanvasNodeData {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    kind: 'group',
    name: scene.name,
    x: position.x,
    y: position.y,
    width: 480,
    height: 300,
    description: scene.description,
    cover: scene.cover,
    mediaUrl: scene.mediaUrl,
    createdAt: now,
    updatedAt: now
  }
}

/** 将生成的分支数据转换为画布连线（需指定 from/to 节点） */
export function generatedBranchToEdge(
  branch: GeneratedBranch,
  fromId: string,
  toId: string
): CanvasEdgeData {
  return {
    id: crypto.randomUUID(),
    kind: 'branch',
    fromId,
    toId,
    label: branch.label,
    condition: branch.condition
  }
}
