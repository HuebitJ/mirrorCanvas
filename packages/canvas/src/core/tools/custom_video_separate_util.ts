/**
 * 音视频分离纯工具函数（不依赖 Vue / manager，供上层调用）。
 * 通过 <video> + captureStream + MediaRecorder 将源视频同时分离为：
 *  - 视频轨道（无声视频，webm）
 *  - 音频轨道（纯音频，webm）
 * 实现浏览器端的音视频分离。
 */

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('编码失败'))
    reader.readAsDataURL(blob)
  })
}

/** AudioBuffer → PCM16 WAV Blob（常用音频格式） */
function encodeWav(audioBuf: AudioBuffer): Blob {
  const numChannels = Math.max(1, Math.min(2, audioBuf.numberOfChannels))
  const sampleRate = audioBuf.sampleRate
  const numFrames = audioBuf.length
  const bytesPerSample = 2
  const blockAlign = numChannels * bytesPerSample
  const dataSize = numFrames * blockAlign
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bytesPerSample * 8, true)
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)
  const channels: Float32Array[] = []
  for (let c = 0; c < numChannels; c++) channels.push(audioBuf.getChannelData(c))
  let offset = 44
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      let sample = Math.max(-1, Math.min(1, channels[c][i]))
      sample = sample < 0 ? sample * 0x8000 : sample * 0x7fff
      view.setInt16(offset, sample, true)
      offset += 2
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

/** 将录制得到的 webm 音频 blob 转码为 WAV dataURL */
async function webmToWavDataUrl(webmBlob: Blob): Promise<string> {
  const arrayBuf = await webmBlob.arrayBuffer()
  const Ctx: typeof AudioContext =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ctx = new Ctx()
  try {
    const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0))
    const wavBlob = encodeWav(audioBuf)
    return await blobToDataUrl(wavBlob)
  } finally {
    ctx.close()
  }
}

export interface SeparateResult {
  /** 视频轨道 dataURL（无声视频） */
  videoDataUrl: string
  /** 音频轨道 dataURL（纯音频），源无音轨时为 null */
  audioDataUrl: string | null
}

/**
 * 分离音视频：将源视频重新编码为无声视频轨 + 纯音频轨。
 * @param src 源视频地址（URL 或 dataURL）
 * @returns 分离后的视频轨与音频轨 dataURL
 */
export async function separateVideoAudio(src: string): Promise<SeparateResult> {
  const video = document.createElement('video')
  video.preload = 'auto'
  video.src = src
  // 离屏定位，避免影响页面布局；不静音以捕获音频轨道
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;height:auto;opacity:0;pointer-events:none;'

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve()
    video.onerror = () => reject(new Error('视频加载失败'))
  })

  const duration = video.duration
  if (!duration || !Number.isFinite(duration)) throw new Error('视频时长无效')

  // seek 到起点，确保 captureStream 从 0 开始捕获
  await new Promise<void>(resolve => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      resolve()
    }
    video.addEventListener('seeked', onSeeked)
    video.currentTime = 0
  })

  await video.play()
  const stream = (video as any).captureStream() as MediaStream

  // 分离轨道：视频轨仅保留 video track，音频轨仅保留 audio track
  const videoOnly = new MediaStream(stream.getVideoTracks())
  const audioTracks = stream.getAudioTracks()
  const audioOnly = audioTracks.length ? new MediaStream(audioTracks) : null

  const videoMime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm'
  const audioMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm'

  // 视频轨 recorder
  const recVideo = new MediaRecorder(videoOnly, { mimeType: videoMime, videoBitsPerSecond: 8_000_000 })
  const vChunks: BlobPart[] = []
  recVideo.ondataavailable = ev => {
    if (ev.data.size) vChunks.push(ev.data)
  }
  const vDone = new Promise<string>((resolve, reject) => {
    recVideo.onstop = async () => {
      try {
        resolve(await blobToDataUrl(new Blob(vChunks, { type: 'video/webm' })))
      } catch (e) {
        reject(e)
      }
    }
    recVideo.onerror = () => reject(new Error('视频轨道录制失败'))
  })

  // 音频轨 recorder（源无音轨则跳过）
  let recAudio: MediaRecorder | null = null
  let aDone: Promise<string | null> = Promise.resolve(null)
  if (audioOnly) {
    const audioRec = new MediaRecorder(audioOnly, { mimeType: audioMime, audioBitsPerSecond: 192_000 })
    recAudio = audioRec
    const aChunks: BlobPart[] = []
    audioRec.ondataavailable = ev => {
      if (ev.data.size) aChunks.push(ev.data)
    }
    aDone = new Promise<string>((resolve, reject) => {
      audioRec.onstop = async () => {
        try {
          const webmBlob = new Blob(aChunks, { type: 'audio/webm' })
          resolve(await webmToWavDataUrl(webmBlob))
        } catch (e) {
          reject(e)
        }
      }
      audioRec.onerror = () => reject(new Error('音频轨道录制失败'))
    })
    audioRec.start()
  }

  recVideo.start()

  const done = Promise.all([vDone, aDone]).then(([videoDataUrl, audioDataUrl]) => ({
    videoDataUrl,
    audioDataUrl
  }))

  const timer = setInterval(() => {
    if (video.currentTime >= duration - 0.05) {
      clearInterval(timer)
      recVideo.stop()
      recAudio?.stop()
      video.pause()
      video.src = ''
    }
  }, 100)

  return done
}