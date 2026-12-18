/**
 * 视频剪辑器导出结果类型
 * - 由 WebCut 剪辑器（hbcanvas-plug-video-clip.vue）导出视频后，
 *   以该结构回写画布，新增视频节点。
 */

/** 导出结果 */
export interface ClipEditorResult {
  dataUrl: string
  cover?: string
  width: number
  height: number
  duration: number
}