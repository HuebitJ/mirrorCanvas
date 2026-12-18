/**
 * 音频波形（音频线）解析缓存。
 *
 * 音频节点有媒体后不再只显示固定声波图标，而是把音频解码成峰值数组，
 * 按节点宽度采样绘制成真实波形。解码走 WebAudio 的 decodeAudioData，
 * 不依赖播放元素；同一地址只解码一次，失败做 30s 负缓存，避免反复下载坏链。
 */

import { resolveMediaUrl } from './hbcanvas-media-utils'

/** 峰值桶数量（缓存按地址存固定长度，绘制时再按节点宽度缩放，避免不同尺寸产生不同缓存） */
const PEAK_BUCKETS = 160

const peaksCache = new Map<string, number[]>()
const pending = new Map<string, Promise<number[] | null>>()
/** 失败时间戳（负缓存）：只短期抑制重试，避免一次瞬时失败让节点永久停留在占位图标 */
const failedAt = new Map<string, number>()
const FAIL_RETRY_MS = 30_000

let audioCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (audioCtx) return audioCtx
  const Ctor =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined
  if (!Ctor) return null
  try {
    audioCtx = new Ctor()
  } catch {
    audioCtx = null
  }
  return audioCtx
}

/** 同步读缓存（无则返回 undefined：调用方先画占位图标，再异步补波形） */
export function peekAudioPeaks(url: string): number[] | undefined {
  return peaksCache.get(url)
}

/** 计算单声道/多声道混合后的峰值，并归一化到 0~1 */
function computePeaks(audio: AudioBuffer): number[] {
  const channels = Math.max(1, audio.numberOfChannels)
  const length = audio.length
  const bucketSize = Math.max(1, Math.floor(length / PEAK_BUCKETS))
  const peaks: number[] = []
  let maxPeak = 0
  for (let i = 0; i < PEAK_BUCKETS; i++) {
    const start = i * bucketSize
    const end = Math.min(length, start + bucketSize)
    let peak = 0
    for (let ch = 0; ch < channels; ch++) {
      const data = audio.getChannelData(ch)
      for (let j = start; j < end; j++) {
        const v = Math.abs(data[j])
        if (v > peak) peak = v
      }
    }
    peaks.push(peak)
    if (peak > maxPeak) maxPeak = peak
  }
  // 静音文件：保持全 0，绘制成一条极细的基线
  return maxPeak > 0 ? peaks.map(p => p / maxPeak) : peaks
}

/** 获取音频峰值；解析/解码失败返回 null（30s 内不重试） */
export function getAudioPeaks(url: string): Promise<number[] | null> {
  const hit = peaksCache.get(url)
  if (hit) return Promise.resolve(hit)
  const inflight = pending.get(url)
  if (inflight) return inflight
  const failed = failedAt.get(url)
  if (failed && Date.now() - failed < FAIL_RETRY_MS) return Promise.resolve(null)

  let taskRef: Promise<number[] | null> | null = null
  const task = (async (): Promise<number[] | null> => {
    const ctx = getAudioContext()
    if (!ctx) return null
    // 先解析地址（同源代理/302/签名地址 → 可直接 fetch 的地址），失败则用原地址
    let target = url
    try {
      target = await resolveMediaUrl(url, 'audio')
    } catch {
      /* 保持原地址 */
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15_000)
    try {
      const resp = await fetch(target, { signal: controller.signal })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const buffer = await resp.arrayBuffer()
      // Safari 的 decodeAudioData 会转移 ArrayBuffer，先复制一份避免影响后续使用
      const audio = await ctx.decodeAudioData(buffer.slice(0))
      const peaks = computePeaks(audio)
      peaksCache.set(url, peaks)
      failedAt.delete(url)
      return peaks
    } catch {
      failedAt.set(url, Date.now())
      return null
    } finally {
      clearTimeout(timer)
      // 失效后可能已有新任务接管同一地址，旧任务不得误删新任务的记录
      if (taskRef && pending.get(url) === taskRef) pending.delete(url)
    }
  })()
  taskRef = task
  pending.set(url, task)
  return task
}

/** 使某个地址的波形缓存失效（媒体换地址 / 加载失败重试时用） */
export function invalidateAudioPeaks(url?: string): void {
  if (!url) {
    peaksCache.clear()
    pending.clear()
    failedAt.clear()
    return
  }
  if (!peaksCache.get(url)) {
    peaksCache.delete(url)
    pending.delete(url)
    failedAt.delete(url)
  }
}
