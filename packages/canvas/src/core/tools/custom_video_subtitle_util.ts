/**
 * 视频添加字幕纯工具函数（不依赖 Vue / manager，供上层调用）。
 *
 * 将字幕条目（时间区间 + 文本）烧录到视频上：
 *  - 用 RAF 循环把视频帧绘制到 <canvas>，并在当前时间命中字幕区间时叠加字幕文本
 *  - 用 canvas.captureStream + 视频音频轨 组合成新流，经 MediaRecorder 重编码为带字幕的 webm
 *
 * 浏览器端实现，输出为新的视频 dataURL。
 */

export interface SubtitleEntry {
  start: number
  end: number
  text: string
}

/** 字幕样式与位置（均为归一化相对值，适应任意视频分辨率） */
export interface SubtitleStyle {
  /** 水平位置 0-1（相对宽） */
  x: number
  /** 垂直位置 0-1（相对高，文本中心） */
  y: number
  /** 字号 0-1（相对高） */
  fontSize: number
  color: string
  strokeColor: string
  /** 描边宽度 0-1（相对高） */
  strokeWidth: number
  fontFamily: string
  bold: boolean
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  x: 0.5,
  y: 0.9,
  fontSize: 0.05,
  color: '#ffffff',
  strokeColor: '#000000',
  strokeWidth: 0.008,
  fontFamily: '"PingFang SC","Microsoft YaHei",sans-serif',
  bold: true
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('编码失败'))
    reader.readAsDataURL(blob)
  })
}

function drawSubtitle(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  text: string,
  st: SubtitleStyle
) {
  const w = canvas.width
  const h = canvas.height
  const fontSize = Math.max(12, Math.round(st.fontSize * h))
  ctx.font = `${st.bold ? '600' : '400'} ${fontSize}px ${st.fontFamily}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  const x = st.x * w
  const y = st.y * h
  if (st.strokeColor && st.strokeWidth > 0) {
    ctx.lineWidth = Math.max(2, st.strokeWidth * h)
    ctx.strokeStyle = st.strokeColor
    ctx.strokeText(text, x, y)
  }
  ctx.fillStyle = st.color
  ctx.fillText(text, x, y)
}

/**
 * 按浏览器支持情况挑选录制 MIME：
 * - Chrome/Edge/Firefox 优先 webm（vp9/vp8）
 * - Safari 仅支持 mp4（h264），isTypeSupported 探测后自动回落
 * - 全部不支持时返回 null，由 MediaRecorder 走浏览器默认容器
 */
function pickRecorderMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4'
  ]
  return candidates.find(m => MediaRecorder.isTypeSupported(m)) ?? null
}

/**
 * 尽力捕获视频音轨（跨浏览器）：
 * 1. HTMLMediaElement.captureStream（Chrome/Edge/Firefox，新版 Safari 已支持）
 * 2. AudioContext MediaElementSource 路由（Safari 旧版无 captureStream 时的兜底）：
 *    先静音建图（避免泄漏外放），再取消元素静音，经零增益连到扬声器实现"录制但不外放"
 * 3. 均失败则返回 null（录制无音轨的字幕视频，不阻断整体流程）
 */
function captureAudioTrack(
  video: HTMLVideoElement
): { track: MediaStreamTrack | null; cleanup: () => void } {
  const cleanups: Array<() => void> = []
  const runCleanups = () =>
    cleanups.forEach(fn => {
      try {
        fn()
      } catch {
        /* 忽略清理异常 */
      }
    })
  // 路径 1：元素级 captureStream
  try {
    const el = video as HTMLVideoElement & {
      captureStream?: () => MediaStream
      mozCaptureStream?: () => MediaStream
    }
    const stream = el.captureStream?.() ?? el.mozCaptureStream?.()
    const track = stream?.getAudioTracks()[0]
    if (track) return { track, cleanup: runCleanups }
  } catch {
    /* 跨域受限或不支持，继续尝试 AudioContext */
  }
  // 路径 2：AudioContext 路由（Safari 兜底）
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (AudioCtx) {
      const audioCtx = new AudioCtx()
      const source = audioCtx.createMediaElementSource(video)
      const dest = audioCtx.createMediaStreamDestination()
      const silentGain = audioCtx.createGain()
      silentGain.gain.value = 0
      source.connect(dest)
      source.connect(silentGain)
      silentGain.connect(audioCtx.destination)
      // 建图完成后取消静音：元素声音改走 AudioContext 图，扬声器侧零增益不外放
      video.muted = false
      void audioCtx.resume().catch(() => {})
      cleanups.push(() => {
        try {
          video.muted = true
          source.disconnect()
          void audioCtx.close()
        } catch {
          /* 忽略 */
        }
      })
      const track = dest.stream.getAudioTracks()[0] ?? null
      if (track) return { track, cleanup: runCleanups }
    }
  } catch {
    /* AudioContext 路由失败，降级为无音轨 */
  }
  return { track: null, cleanup: runCleanups }
}

/** 是否为跨域绝对地址（blob:/data:/同源地址均返回 false） */
function isCrossOriginMediaUrl(url: string): boolean {
  try {
    const u = new URL(url, window.location.href)
    return u.protocol.startsWith('http') && u.origin !== window.location.origin
  } catch {
    return false
  }
}

/**
 * 解析视频真实时长。
 * MediaRecorder 产出的 webm 头部不含时长信息，加载后 video.duration 为 Infinity/NaN，
 * 直接判定会误报"视频时长无效"（对已烧录过字幕的视频再次添加字幕时必现）。
 * 兜底：seek 到极大值可强制浏览器解析出真实时长，seeked 后 duration 变为有限值。
 */
function resolveMediaDuration(video: HTMLVideoElement): Promise<number> {
  const d = video.duration
  if (Number.isFinite(d) && d > 0) return Promise.resolve(d)
  return new Promise<number>(resolve => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      const next = video.duration
      resolve(Number.isFinite(next) && next > 0 ? next : 0)
    }
    video.addEventListener('seeked', onSeeked)
    try {
      video.currentTime = 1e101
    } catch {
      video.removeEventListener('seeked', onSeeked)
      resolve(0)
    }
  })
}

/**
 * 烧录字幕：将字幕条目绘制到视频帧上，重编码为新的带字幕视频。
 * @param src 源视频地址（URL 或 dataURL）
 * @param subs 字幕条目
 * @param style 字幕样式与位置
 * @returns 带字幕的视频 dataURL（dataURL 前缀携带实际容器 MIME，webm 或 mp4）
 */
export async function burnSubtitles(
  src: string,
  subs: SubtitleEntry[],
  style: SubtitleStyle = DEFAULT_SUBTITLE_STYLE
): Promise<string> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器不支持视频录制（MediaRecorder），无法烧录字幕')
  }
  const crossOrigin = isCrossOriginMediaUrl(src)
  const video = document.createElement('video')
  video.preload = 'auto'
  // 跨域视频必须声明 anonymous：服务器返回 CORS 允许头时视频可保持"不污染画布"，
  // 否则 drawImage 会把画布标记为 tainted，captureStream 直接失败
  if (crossOrigin) video.crossOrigin = 'anonymous'
  video.src = src
  video.muted = true // 起始静音保证自动播放；音频轨采集见 captureAudioTrack（Safari 路径会临时取消静音但不外放）
  video.playsInline = true
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:640px;height:auto;opacity:0;pointer-events:none;'

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve()
    video.onerror = () =>
      reject(
        new Error(
          crossOrigin
            ? '视频加载失败：跨域视频需服务器返回 CORS 允许头（Access-Control-Allow-Origin）'
            : '视频加载失败'
        )
      )
  })

  const duration = await resolveMediaDuration(video)
  if (!duration || !Number.isFinite(duration)) throw new Error('视频时长无效')
  if (!subs.length) throw new Error('没有可添加的字幕')

  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) throw new Error('视频尺寸无效')

  // seek 到起点，确保从 0 开始捕获
  await new Promise<void>(resolve => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      resolve()
    }
    video.addEventListener('seeked', onSeeked)
    video.currentTime = 0
  })

  await video.play()

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!

  // 跨域视频会污染画布导致 captureStream 抛 SecurityError，这里给出明确错误
  let canvasStream: MediaStream
  try {
    canvasStream = canvas.captureStream(30)
  } catch {
    throw new Error('视频跨域受限，无法烧录字幕')
  }

  // 音频轨：captureStream → AudioContext 路由 → 无音轨 三级兜底（详见 captureAudioTrack）
  const audio = captureAudioTrack(video)
  const combined = new MediaStream(canvasStream.getVideoTracks())
  if (audio.track) combined.addTrack(audio.track)

  const mimeType = pickRecorderMime()
  const recorder = new MediaRecorder(combined, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: 8_000_000
  })
  const chunks: BlobPart[] = []
  recorder.ondataavailable = ev => {
    if (ev.data.size) chunks.push(ev.data)
  }
  const done = new Promise<string>((resolve, reject) => {
    recorder.onstop = async () => {
      try {
        // Blob 类型必须与实际编码一致（Safari 产 mp4，Chrome 产 webm），
        // 上传侧依赖 dataURL 前缀推断扩展名，错标会导致校验失败
        resolve(await blobToDataUrl(new Blob(chunks, { type: recorder.mimeType || 'video/webm' })))
      } catch (e) {
        reject(e)
      }
    }
    recorder.onerror = () => reject(new Error('录制失败'))
  })

  // 逐帧绘制视频 + 字幕：优先 requestVideoFrameCallback（跟帧解码、后台不丢帧），
  // 不可用时回退 RAF；后台标签页 RAF 会被暂停，此时依赖 ended/interval 兜底结束录制
  let pumping = true
  let raf = 0
  let vfcId = 0
  const rVFC = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number
    cancelVideoFrameCallback?: (id: number) => void
  }
  const hasRVFC = typeof rVFC.requestVideoFrameCallback === 'function'
  const pumpFrame = () => {
    if (!pumping || video.readyState < 2) return
    ctx.drawImage(video, 0, 0, w, h)
    const t = video.currentTime
    const sub = subs.find(s => t >= s.start && t <= s.end)
    if (sub && sub.text) drawSubtitle(ctx, canvas, sub.text, style)
  }
  const loopRAF = () => {
    if (!pumping) return
    pumpFrame()
    raf = requestAnimationFrame(loopRAF)
  }
  const loopVFC = () => {
    if (!pumping) return
    pumpFrame()
    vfcId = rVFC.requestVideoFrameCallback!(loopVFC)
  }

  // 结束：'ended' 事件为主 + interval 轮询兜底（后台标签页定时器被节流至 1s 仍可用）
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    clearInterval(timer)
    video.removeEventListener('ended', finish)
    pumping = false
    cancelAnimationFrame(raf)
    if (typeof rVFC.cancelVideoFrameCallback === 'function' && vfcId) {
      rVFC.cancelVideoFrameCallback(vfcId)
    }
    audio.cleanup()
    if (recorder.state !== 'inactive') recorder.stop()
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
  video.addEventListener('ended', finish)
  const timer = setInterval(() => {
    if (video.ended || video.currentTime >= duration - 0.05) finish()
  }, 100)

  recorder.start()
  if (hasRVFC) loopVFC()
  else loopRAF()

  return done
}