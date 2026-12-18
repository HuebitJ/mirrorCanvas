<script setup lang="ts">
/**
 * 视频剪辑器弹窗（基于 WebCut 视频编辑 UI 框架）
 * - 使用 WebCutProvider 包裹，自建简洁四区布局：顶部工具栏 / 左侧素材库 / 中间预览 / 右侧属性 / 底部时间轴
 * - 导出能力来自 useWebCutPlayer().exportBlob()（WebCodecs，无需 FFmpeg.wasm）
 * - 导出结果通过 complete 事件回写画布，新增视频节点
 */
import { computed, onBeforeUnmount, provide, ref, watch } from 'vue'
import type { WebCutColors } from '../plugins/webcut'
import { EXTERNAL_MATERIALS_KEY, type ExternalMaterialLoader } from '../plugins/webcut/hooks/library'
import { subscribeSettings } from '../core/hbcanvas-settings'
import {
  WebCutProvider,
  WebCutLibrary,
  WebCutPlayerScreen,
  WebCutPlayerButton,
  WebCutTimeClock,
  WebCutSelectAspectRatio,
  WebCutPanel,
  WebCutManager,
  WebCutToast,
  WebCutLoading
} from '../plugins/webcut'
import ClipEditorHeader from './hbcanvas-plug-video-clip-header.vue'
import ClipKeyboardGuard from './hbcanvas-plug-video-clip-guard.vue'
import type { ClipEditorResult } from '../core/tools/custom_video_clip_editor_util'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    /** 是否深色主题；不传则自动跟随 html[data-theme] */
    darkMode?: boolean | null
    /**
     * 外部素材加载器：素材库「外部」页签按需调用，返回当前类型的视频/音频/图片列表。
     * type 取值 'video' | 'audio' | 'image'
     */
    loadExternalMaterials?: ExternalMaterialLoader
  }>(),
  { modelValue: false, darkMode: null }
)
const emit = defineEmits<{
  'update:modelValue': [boolean]
  complete: [result: ClipEditorResult]
}>()

provide(EXTERNAL_MATERIALS_KEY, props.loadExternalMaterials)

const projectId = ref(`clip-${Date.now()}`)

/** 深浅主题：未显式传 darkMode 时跟随 html[data-theme]；属性缺省视为深色（画布 :root 默认即深色） */
const isDarkMode = computed(
  () => props.darkMode ?? (document.documentElement.getAttribute('data-theme') || 'dark') === 'dark'
)

/** 读取当前主题色（--mc-accent，设置中心可改）；读不到回退默认绿 */
function readAccent(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--mc-accent').trim()
  return v || '#85ce61'
}

/** hex 颜色混合：ratio 为 other 的占比（0~1） */
function mixColor(hex: string, other: string, ratio: number): string {
  const parse = (c: string) => {
    const s = c.replace('#', '')
    return [
      parseInt(s.slice(0, 2), 16),
      parseInt(s.slice(2, 4), 16),
      parseInt(s.slice(4, 6), 16)
    ]
  }
  const [r1, g1, b1] = parse(hex)
  const [r2, g2, b2] = parse(other)
  const m = (a: number, b: number) => Math.round(a * (1 - ratio) + b * ratio)
  const to2 = (n: number) => n.toString(16).padStart(2, '0')
  return `#${to2(m(r1, r2))}${to2(m(g1, g2))}${to2(m(b1, b2))}`
}

/** hex → rgba 字符串 */
function hexToRgba(hex: string, alpha: number): string {
  const s = hex.replace('#', '')
  const r = parseInt(s.slice(0, 2), 16)
  const g = parseInt(s.slice(2, 4), 16)
  const b = parseInt(s.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

/** 当前主题色（响应式：设置中心变更时刷新 WebCut 主题映射） */
const accentRef = ref(readAccent())
const unsubscribeAccent = subscribeSettings(() => {
  accentRef.value = readAccent()
})
onBeforeUnmount(unsubscribeAccent)

// WebCut 项目配色：主色全部取自 --mc-accent（明暗主题一致，hover/pressed 由主色混合派生）
const webcutColors = computed<WebCutColors>(() => {
  const accent = accentRef.value
  const hover = mixColor(accent, '#ffffff', 0.18)
  const pressed = mixColor(accent, '#000000', 0.18)
  return {
    primaryColor: accent,
    primaryColorHover: hover,
    primaryColorPressed: pressed,
    primaryColorSuppl: hover,
    textColor: '#1f2d3d',
    textColorHover: accent,
    textColorDark: '#e0e0e0',
    textColorDarkHover: mixColor(accent, '#ffffff', 0.12),
    backgroundColor: '#ffffff',
    backgroundColorDark: '#141414',
    greyColor: '#f5f7fa',
    greyColorDark: '#1d1d1d',
    greyDeepColor: '#eef1f6',
    greyDeepColorDark: '#262626',
    railBgColor: '#ffffff',
    railBgColorDark: '#1d1d1d',
    railHoverBgColor: hexToRgba(accent, 0.12),
    railHoverBgColorDark: hexToRgba(accent, 0.15),
    lineColor: '#dcdfe6',
    lineColorDark: '#303030',
    thumbColor: '#f5f7fa',
    thumbColorDark: '#333333',
    managerTopBarColor: '#ffffff',
    managerTopBarColorDark: '#141414',
    closeIconColor: '#8c9bb0',
    closeIconColorDark: '#737373'
  }
})

// 每次打开生成新的 projectId，配合 destroy-on-close 提供全新剪辑项目
watch(
  () => props.modelValue,
  val => {
    if (val) {
      projectId.value = `clip-${Date.now()}`
    }
  }
)

function onExport(result: ClipEditorResult) {
  emit('complete', result)
}
function close() {
  emit('update:modelValue', false)
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    fullscreen
    append-to-body
    destroy-on-close
    :close-on-click-modal="false"
    class="clip-editor-dlg"
    @update:model-value="close"
  >
    <WebCutProvider
      :data="{ id: projectId }"
      :is-dark-mode="isDarkMode"
      :colors="webcutColors"
    >
      <div class="clip-editor-webcut">
        <ClipKeyboardGuard />
        <ClipEditorHeader class="we-header" @complete="onExport" @close="close" />

        <div class="we-media">
          <WebCutLibrary />
        </div>

        <div class="we-preview">
          <WebCutPlayerScreen class="we-screen" />
          <div class="we-controls">
            <div class="we-controls-main">
              <WebCutTimeClock />
              <WebCutPlayerButton />
              <WebCutSelectAspectRatio display-aspect />
            </div>
          </div>
        </div>

        <div class="we-params">
          <WebCutPanel />
        </div>

        <div class="we-timeline">
          <WebCutManager />
        </div>

        <WebCutToast />
        <WebCutLoading />
      </div>
    </WebCutProvider>
  </el-dialog>
</template>

<style scoped lang="scss">
.clip-editor-webcut {
  display: grid;
  grid-template-columns: 360px 1fr 320px;
  grid-template-rows: 48px 1fr 300px;
  grid-template-areas:
    'header header header'
    'media preview params'
    'timeline timeline timeline';
  width: 100%;
  height: 100%;
  color: var(--mc-text-primary);
  background: var(--mc-bg-secondary);
}

.we-header {
  grid-area: header;
}

.we-media {
  grid-area: media;
  background: var(--mc-bg-primary);
  border-right: 1px solid var(--mc-border-color);
  overflow: hidden;
}

.we-preview {
  grid-area: preview;
  display: flex;
  flex-direction: column;
  background: #000;
  overflow: hidden;
}

/* 拖拽图片到预览区时高亮 */
:global(.webcut-dragging-material) .we-preview {
  box-shadow: inset 0 0 0 2px var(--mc-accent, #85ce61);
}

.we-screen {
  flex: 1;
  min-height: 0;
}

.we-controls {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 16px;
  background: var(--mc-bg-primary);
  border-top: 1px solid var(--mc-border-color);
}

.we-controls-main {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
}

.we-params {
  grid-area: params;
  background: var(--mc-bg-primary);
  border-left: 1px solid var(--mc-border-color);
  overflow: hidden;
}

.we-timeline {
  grid-area: timeline;
  background: var(--mc-bg-primary);
  border-top: 1px solid var(--mc-border-color);
  overflow: hidden;
}

/* 素材库页签与按钮在左侧窄列下的尺寸/排版优化 */
.we-media {
  /* 页签恢复竖排（图标在上文字在下），5 个页签等分填充 */
  :deep(.webcut-library-tab) {
    flex-direction: column;
    gap: 2px;
    padding: 5px 1px;
    line-height: 1.1;
  }
  :deep(.webcut-library-tab span) {
    font-size: 10px;
    white-space: nowrap;
    transform: scale(0.92);
  }
  :deep(.webcut-library-tab .n-icon) {
    font-size: 16px;
  }
  /* 页签等分填充，杜绝 space-between 导致的最后一个页签溢出/遮挡 */
  :deep(.webcut-library-tabs .n-tabs-nav-scroll-content) {
    width: 100%;
    min-width: 0;
  }
  :deep(.webcut-library-tabs .n-tabs-wrapper) {
    flex: 1;
    width: 100%;
    min-width: 0;
  }
  :deep(.webcut-library-tabs .n-tabs-tab-wrapper) {
    flex: 1 1 0%;
    min-width: 0;
  }
  :deep(.webcut-library-tabs .n-tabs-tab) {
    width: 100%;
    margin: 0;
    padding: 0 2px;
    justify-content: center;
    min-width: 0;
  }
  /* 内层「当前/导入/全部」按钮放大、铺满 */
  :deep(.webcut-library-panel) {
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }
  :deep(.webcut-library-panel-aside) {
    width: 64px;
    min-width: 64px;
  }
  :deep(.webcut-library-panel-main) {
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    box-sizing: border-box;
  }
  :deep(.webcut-library-panel-aside-btn) {
    width: calc(100% - 4px);
    height: 30px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    margin: 2px;
  }
  /* 素材项横向铺满：每项占满主区宽度，预览图等比铺满 */
  :deep(.webcut-material-list) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  :deep(.webcut-material-item) {
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  :deep(.webcut-material-preview) {
    width: 100%;
    max-width: 100%;
    height: auto;
    aspect-ratio: 16 / 9;
    border-radius: 8px;
    overflow: hidden;
  }
  :deep(.webcut-material-preview video),
  :deep(.webcut-material-preview img),
  :deep(.webcut-material-preview .webcut-transition-preview-icon) {
    width: 100%;
    height: 100%;
    object-fit: cover;
    max-width: 100%;
    max-height: 100%;
  }
  :deep(.webcut-material-title) {
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.3;
    margin-top: 4px;
  }
  /* 关键：naive-ui 滚动条 content 层被大图片撑开，导致素材溢出左侧栏 */
  :deep(.webcut-material-container .n-scrollbar-content) {
    max-width: 100%;
    box-sizing: border-box;
  }
}

/* 右侧属性面板：页签与表单留白、字号更舒适；各属性块改为圆角卡片 */
/* 提升 naive-ui 浮层（颜色选择器、下拉框等）到工作台 popper 层（见 hbcanvas-z-index.ts），
   避免被 Element Plus 全屏弹窗 / 端子菜单遮挡 */
:global(.v-binder-follower-container) {
  z-index: var(--mc-z-workspace-popper) !important;
}

.we-params {
  /* 面板头部：40px 高 + 底部分隔线（对齐导演台 dc-right-tabs） */
  :deep(.webcut-panel-header) {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    height: 40px;
    padding: 0 12px;
    border-bottom: 1px solid var(--mc-border-color);
  }
  /* 页签：胶囊分段控件（对齐导演台 dc-right-tab） */
  :deep(.webcut-panel-tabs) {
    margin: 0;
    gap: 4px;
    background: transparent;
  }
  :deep(.webcut-panel-tab) {
    display: flex;
    align-items: center;
    height: 26px;
    margin: 0;
    padding: 0 14px;
    background: transparent;
    border-radius: 999px;
    font-size: 12px;
    color: var(--mc-text-secondary);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;

    &:hover {
      color: var(--mc-text-primary);
      background: var(--mc-bg-hover);
    }
  }
  :deep(.webcut-panel-tab--active) {
    background: var(--mc-accent-light);
    color: var(--mc-accent);
    font-weight: 600;

    &:hover {
      background: var(--mc-accent-light);
      color: var(--mc-accent);
    }
  }
  :deep(.webcut-panel-form) {
    box-sizing: border-box;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  /* 每个属性项作为一个圆角分区卡片（对齐导演台 dc-prop-section） */
  :deep(.webcut-panel-form .n-form-item) {
    background: var(--mc-bg-secondary);
    border: 1px solid var(--mc-border-color);
    border-radius: var(--mc-radius-base, 8px);
    padding: 12px;
    margin: 0;
    align-items: center;
  }
  :deep(.webcut-panel-form .n-form-item-label) {
    width: 64px;
    min-width: 64px;
    padding: 0 8px 0 0;
    margin: 0;
    justify-content: flex-end;
  }
  :deep(.webcut-panel-form .n-form-item-label__text) {
    font-size: 12px;
    color: var(--mc-text-secondary);
    word-break: keep-all;
  }
  :deep(.webcut-panel-form .n-form-item-control) {
    flex: 1;
    min-width: 0;
  }
  :deep(.webcut-panel-form .n-form-item-control__content) {
    align-items: center;
    flex-wrap: nowrap;
    width: 100%;
  }
  :deep(.webcut-panel-form .n-form-item .n-input-group) {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  :deep(.webcut-panel-form .n-form-item .n-input-number) {
    min-width: 60px;
  }

  /* ===== 控件观感统一（对齐导演台：填充式输入 + 轻量按钮 + 纯文字标签） ===== */
  /* 输入/下拉：统一填充底色与圆角，弱化边框存在感 */
  :deep(.webcut-panel-form .n-input),
  :deep(.webcut-panel-form .n-base-selection) {
    background-color: var(--mc-bg-tertiary);
    border-radius: 6px;
  }
  /* 数字输入：隐藏常驻加减步进按钮（改由输入/滑块/拖拽调值，与导演台一致） */
  :deep(.webcut-panel-form .n-input-number .n-input-number-suffix) {
    display: none;
  }
  /* 组内前缀标签（X/Y/W/H 等）：去底色边框，弱化为纯文字角标 */
  :deep(.webcut-panel-form .n-input-group-label) {
    background: transparent;
    border: none;
    padding: 0 2px 0 8px;
    font-size: 12px;
    color: var(--mc-text-secondary);
  }
  /* 输入框内前缀（W/H）：同样弱化为纯文字 */
  :deep(.webcut-panel-form .n-input .n-input__prefix) {
    color: var(--mc-text-secondary);
    font-size: 12px;
  }
  /* 小按钮（居中/原始尺寸/平铺/拉伸/重置/置顶等）：统一填充幽灵风，hover 提亮 */
  :deep(.webcut-panel-form .n-button) {
    height: 28px;
    border-radius: 6px;
    background-color: var(--mc-bg-tertiary);
    color: var(--mc-text-secondary);
    font-size: 12px;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  :deep(.webcut-panel-form .n-button:hover) {
    background-color: var(--mc-bg-hover);
    color: var(--mc-text-primary);
  }
  /* 单选按钮组（对齐/缩放适配等）：选中态用 accent 底 + accent 字 */
  :deep(.webcut-panel-form .n-radio-group) {
    --n-button-color: var(--mc-bg-tertiary);
    --n-button-color-active: var(--mc-accent-light);
    --n-button-text-color: var(--mc-text-secondary);
    --n-button-text-color-active: var(--mc-accent);
    --n-button-border-color: var(--mc-border-color);
    --n-button-border-radius: 6px;
  }
  :deep(.webcut-panel-form .n-radio-button .n-radio__label) {
    font-size: 12px;
  }

  /* 颜色选择器：占满、带边框、隐藏内部文字 */
  :deep(.webcut-panel-form .n-color-picker) {
    width: 100%;
  }
  :deep(.webcut-panel-form .n-color-picker__fill) {
    width: 100%;
    border: 1px solid var(--mc-border-color);
    border-radius: 4px;
  }
  :deep(.webcut-panel-form .n-color-picker__value) {
    opacity: 0 !important;
  }
  /* 描边行：颜色选择器 + 数字输入 */
  :deep(.webcut-panel-form .n-input-group .n-color-picker) {
    flex: 1;
    min-width: 0;
  }
  :deep(.webcut-panel-form .n-input-group .n-color-picker + .n-input-number) {
    width: 80px;
    flex: 0 0 80px;
    margin: 0 !important;
  }
  /* 单选按钮组（对齐）均分 */
  :deep(.webcut-panel-form .n-radio-group) {
    width: 100%;
    display: flex;
  }
  :deep(.webcut-panel-form .n-radio-button) {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  /* 位置/尺寸等多行输入组之间加间距 */
  :deep(.n-form-item--flex-column .n-form-item-control__content) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  :deep(.n-form-item--flex-column .n-input-group) {
    display: flex;
    gap: 4px;
  }
  :deep(.n-form-item--flex-column .n-input-group-label) {
    flex-shrink: 0;
    width: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  :deep(.n-form-item--flex-column .n-input-number) {
    flex: 1;
  }
  :deep(.n-form-item--flex-column .n-button) {
    flex-shrink: 0;
  }
  /* 尺寸操作按钮（原始尺寸/平铺/拉伸）均分 */
  :deep(.n-form-item--flex-column .n-input-group:last-child .n-button) {
    flex: 1;
    padding: 0 4px;
  }
  /* 底边距/图层等按钮不换行 */
  :deep(.n-form-item--flex-column .n-input-group .n-button) {
    white-space: nowrap;
  }

  /* 透明度/音量滑块 + 数字框：保持横向 */
  :deep(.n-form-item--flex-row .n-form-item-control__content) {
    flex-direction: row;
    gap: 8px;
  }
  :deep(.webcut-panel-form .n-slider) {
    flex: 1;
    min-width: 0;
  }
  :deep(.webcut-panel-form .n-slider + .n-input-number) {
    width: 64px;
    flex: 0 0 64px;
    margin: 0 !important;
  }

  /* 旋转控件：输入框与旋钮纵向堆叠，避免互相遮挡 */
  :deep(.n-form-item--flex-start .n-form-item-control__content) {
    flex-direction: column;
    align-items: stretch;
    flex-wrap: nowrap;
    gap: 8px;
  }
  :deep(.n-form-item--flex-start .n-input-number) {
    width: 100%;
  }
  :deep(.n-form-item--flex-start .webcut-angle-picker) {
    align-self: center;
    zoom: 0.88;
  }

  /* 图层按钮四宫格 */
  :deep(.webcut-layer-btns) {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
    width: 100%;
  }

  /* 滤镜/动画面板里的选择区也做卡片化间隔 */
  :deep(.webcut-panel-form .n-divider) {
    margin: 8px 0;
  }

  /* 滚动条：细半透明条（对齐导演台 dc-props 统一滚动条） */
  :deep(.webcut-panel-content .n-scrollbar) {
    --n-scrollbar-color: rgba(128, 128, 128, 0.3);
  }
  :deep(.webcut-panel-content .n-scrollbar-rail--vertical .n-scrollbar-bar) {
    right: 2px;
    width: 4px;
    border-radius: 999px;
  }
  :deep(.webcut-panel-content .n-scrollbar-rail--horizontal .n-scrollbar-bar) {
    bottom: 2px;
    height: 4px;
    border-radius: 999px;
  }
}
</style>

<style lang="scss">
/* 弹窗外壳样式必须用全局块：append-to-body 后弹窗节点被 Teleport 到 body，
   scoped 的 :deep() 无法命中（弹窗元素不带组件 data-v 属性） */
.clip-editor-dlg.el-dialog {
  padding: 0;
  margin: 0 !important;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 0;
  background: var(--mc-bg-secondary);
}
.clip-editor-dlg .el-dialog__header {
  display: none;
  padding: 0;
  margin: 0;
  height: 0;
  min-height: 0;
  overflow: hidden;
}
.clip-editor-dlg .el-dialog__body {
  padding: 0;
  flex: 1;
  min-height: 0;
  height: auto;
  overflow: hidden;
  background: var(--mc-bg-secondary);
}
/* 遮罩层禁止滚动，防止内容加载后页面出现滚动条 */
body > .el-overlay:has(.clip-editor-dlg) {
  overflow: hidden;
}
/* 分层：剪辑器全屏弹窗遮罩用工作台层级（--mc-z-workspace，见 hbcanvas-z-index.ts），
   避免端子的浮动菜单透出到剪辑页 */
body > .el-overlay:has(.clip-editor-dlg) {
  z-index: var(--mc-z-workspace) !important;
}
/* WebCut 内部直接引用 --primary-color 系变量的组件跟随画布主题色 */
.clip-editor-webcut,
.clip-editor-dlg {
  --primary-color: var(--mc-accent, #85ce61);
  --primary-color-hover: color-mix(in srgb, var(--mc-accent, #85ce61) 82%, #ffffff);
  --primary-color-pressed: color-mix(in srgb, var(--mc-accent, #85ce61) 82%, #000000);
}
</style>