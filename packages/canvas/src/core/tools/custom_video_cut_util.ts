/**
 * 视频裁剪纯工具函数（不依赖 Vue / manager，供上层调用）。
 * 通过 <video> + captureStream + MediaRecorder 将选中区间 [start,end] 重新编码为新的 webm 视频，
 * 实现浏览器端可视化的"首尾裁剪"（保留音频轨道）。
 *
 * 音画同步要点（之前音画错位的根因）：
 *  - video 元素必须挂到 document 上：游离的 video 在部分浏览器里音轨/帧时钟会被节流，录制后音画错位；
 *  - 录制必须"先 start 再 play"：先 play 再 start 会让音轨晚于已在缓冲的视频帧开始，产生固定偏移；
 *  - 停止用 requestVideoFrameCallback 逐帧判定（精度到帧），避免 100ms 轮询多录/截断导致尾部错位。
 *
 * 长视频要点：分片收集（start(1000)）并直接返回 Blob，不再转 dataURL
 *（一两分钟视频转 dataURL 会产生数十 MB 字符串，容易卡死/内存溢出）。
 */

/**
 * 裁剪视频：截取 [start, end] 区间，重新编码为新的 webm 视频。
 * @param src 源视频地址（URL 或 blob/dataURL）
 * @param start 起始时间（秒）
 * @param end 结束时间（秒）
 * @returns 裁剪后的视频 Blob（video/webm）
 */
export async function cutVideo(src: string, start: number, end: number): Promise<Blob> {
  const video = document.createElement('video')
  video.preload = 'auto'
  video.playsInline = true
  video.src = src
  // 离屏定位，避免影响页面布局；不静音以保留音频轨道
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;height:auto;opacity:0;pointer-events:none;'
  // 必须挂到 DOM（见文件头说明）
  document.body.appendChild(video)

  let recorder: MediaRecorder | null = null
  const cleanup = () => {
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        // 已停止
      }
    }
    video.pause()
    video.src = ''
    video.remove()
  }

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve()
      video.onerror = () => reject(new Error('视频加载失败'))
    })

    const duration = Number.isFinite(video.duration) ? video.duration : Infinity
    const s = Math.max(0, Math.min(start, duration))
    const e = Math.max(s + 0.05, Math.min(end, duration))
    if (e - s < 0.05) throw new Error('裁剪区间过短')

    // 先 seek 到起始点，确保 captureStream 从 start 开始捕获
    await new Promise<void>(resolve => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked)
        resolve()
      }
      video.addEventListener('seeked', onSeeked)
      video.currentTime = s
    })

    // captureStream(30)：限制捕获帧率，降低长视频录制时的解码/编码压力，时钟更稳定
    const stream = (video as HTMLVideoElement & { captureStream: (fps?: number) => MediaStream }).captureStream(30)
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm'
    recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 })
    const chunks: BlobPart[] = []
    recorder.ondataavailable = ev => {
      if (ev.data.size) chunks.push(ev.data)
    }
    const done = new Promise<Blob>((resolve, reject) => {
      recorder!.onstop = () => {
        resolve(new Blob(chunks, { type: 'video/webm' }))
      }
      recorder!.onerror = () => reject(new Error('录制失败'))
    })

    // 关键顺序：先 start 再 play，保证音轨与视频帧从同一时刻开始推进
    recorder.start(1000)
    await video.play()

    // 帧级停止：到达选区结束立即停录（rVFC 不可用时回退 timeupdate）
    await new Promise<void>(resolve => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(guard)
        resolve()
      }
      const check = () => {
        if (video.currentTime >= e) {
          finish()
          return
        }
        scheduleFrame()
      }
      const scheduleFrame = () => {
        const v = video as HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: () => void) => number
        }
        if (typeof v.requestVideoFrameCallback === 'function') {
          v.requestVideoFrameCallback(check)
        } else {
          video.addEventListener('timeupdate', check, { once: true })
        }
      }
      // 兜底：极端情况下帧回调不触发（后台标签页/解码停滞），按时长 + 余量强制结束
      const guard = setTimeout(finish, Math.max(2000, (e - s) * 1000 + 30000))
      scheduleFrame()
    })

    recorder.stop()
    video.pause()
    return await done
  } finally {
    cleanup()
  }
}
