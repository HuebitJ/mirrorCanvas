<script setup lang="ts">
/**
 * 节点内容编辑弹窗
 * 仅负责节点"内容"的编辑（媒体 URL / 文本 / 分组描述）；
 * 节点标题（name）请通过画布上双击标题文字就地重命名，不在本弹窗内修改。
 * 根据节点类型提供不同编辑能力：
 *  - image：图片 URL 输入 + 本地文件上传（转 dataURL）
 *  - video：视频 URL 输入 + 本地文件上传（objectURL + 自动截取首帧作封面）
 *  - text ：多行文本输入
 *  - audio：音频 URL 输入 + 本地文件上传
 *  - group：分组描述编辑
 *  - 角色/场景/道具：变体图像列表（名称 / 属性 / 封面）编辑
 */
import { ref, watch, computed } from 'vue'
import { ElMessage } from 'element-plus'
import type { AssetVariant, CanvasNodeData, NodeKind } from '../core/hbcanvas-types'
import { useResolvedMediaUrl } from '../core/hbcanvas-media-utils'
import {
  ASSET_KIND_META,
  getAssetInfo,
  getAssetVariants,
  isAssetKind
} from '../core/hbcanvas-node-definitions'

const props = defineProps<{
  modelValue: boolean
  node: CanvasNodeData | null
  /** 外部上传接口（adapter.uploadFile）：返回可访问 URL；未传或返回 null 时回退本地 dataURL/objectURL */
  upload?: (file: File, kind: NodeKind) => Promise<string | null>
}>()
const emit = defineEmits<{
  'update:modelValue': [boolean]
  confirm: [id: string, patch: Partial<CanvasNodeData>]
}>()

const mediaUrl = ref('')
const mediaCover = ref('')
const textContent = ref('')
const nodeDesc = ref('')
/** 资产节点（角色/场景/道具）的变体列表与封面 id */
const variants = ref<AssetVariant[]>([])
const coverId = ref('')
/** 资产节点信息字段（名称/性别/年龄/设定等，按类型定制） */
const assetInfo = ref<Record<string, string>>({})

/** 预览地址：解析 302 跳转（blob），避免跨域/COS 错误导致图片预览加载失败 */
const resolvedImageUrl = useResolvedMediaUrl(mediaUrl, 'image')
const resolvedCoverUrl = useResolvedMediaUrl(mediaCover, 'image')

const kind = computed(() => props.node?.kind)
const isAssetNode = computed(() => !!kind.value && isAssetKind(kind.value))
const assetMeta = computed(() =>
  isAssetNode.value ? ASSET_KIND_META[kind.value as 'character' | 'scene' | 'prop'] : null
)
const title = computed(() => {
  if (isAssetNode.value && assetMeta.value) return `编辑${assetMeta.value.title}`
  switch (kind.value) {
    case 'image':
      return '编辑图片节点'
    case 'video':
      return '编辑视频节点'
    case 'text':
      return '编辑文本节点'
    case 'audio':
      return '编辑音频节点'
    case 'group':
      return '编辑分组节点'
    default:
      return '编辑节点'
  }
})

watch(
  () => props.node,
  n => {
    if (!n) return
    mediaUrl.value = n.mediaUrl || ''
    mediaCover.value = n.cover || ''
    textContent.value = (n.props?.textContent as string) || ''
    nodeDesc.value = n.description || ''
    variants.value = getAssetVariants(n).map(v => ({ ...v }))
    coverId.value = (n.props?.coverId as string) || variants.value[0]?.id || ''
    assetInfo.value = { ...getAssetInfo(n) }
  },
  { immediate: true }
)

function close() {
  emit('update:modelValue', false)
}

function handleConfirm() {
  if (!props.node) return
  const id = props.node.id
  if (isAssetNode.value) {
    const unit = assetMeta.value?.unit || '视图'
    const list = variants.value.map((v, i) => ({
      ...v,
      name: v.name.trim() || `${unit} ${i + 1}`,
      attr: (v.attr || '').trim()
    }))
    emit('confirm', id, {
      props: {
        ...props.node.props,
        variants: list,
        coverId: coverId.value || list[0]?.id,
        info: { ...assetInfo.value }
      }
    })
  } else if (kind.value === 'text') {
    emit('confirm', id, {
      props: { ...props.node.props, textContent: textContent.value }
    })
  } else if (kind.value === 'group' || kind.value === 'start' || kind.value === 'skill') {
    emit('confirm', id, { description: nodeDesc.value })
  } else {
    emit('confirm', id, {
      mediaUrl: mediaUrl.value,
      cover: mediaCover.value
    })
  }
  ElMessage.success('已更新节点内容')
  close()
}

function handleClearMedia() {
  mediaUrl.value = ''
  mediaCover.value = ''
}

// -------------------- 文件处理 --------------------

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

/** 截取视频首帧作为封面 */
function extractVideoCover(file: File): Promise<{ url: string; cover: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.src = url
    video.muted = true
    video.playsInline = true
    video.addEventListener('loadeddata', () => {
      video.currentTime = Math.min(1, (video.duration || 2) / 2)
    })
    video.addEventListener('seeked', () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth || 480
        canvas.height = video.videoHeight || 300
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const cover = canvas.toDataURL('image/jpeg', 0.8)
        resolve({ url, cover })
      } catch {
        resolve({ url, cover: '' })
      }
    })
    video.addEventListener('error', () => reject(new Error('视频加载失败')))
  })
}

/** 优先走外部上传接口（返回 URL），未配置时回退本地 dataURL/objectURL（视频封面由调用方另行截取） */
async function resolveUploadUrl(file: File, kind: NodeKind): Promise<string> {
  if (props.upload) {
    const url = await props.upload(file, kind)
    if (url) return url
  }
  if (kind === 'video') {
    return URL.createObjectURL(file)
  }
  if (kind === 'audio') {
    return URL.createObjectURL(file)
  }
  return readFileAsDataURL(file)
}

/** el-upload 自定义上传：图片 */
async function onImageUpload(option: { file: File }) {
  try {
    mediaUrl.value = await resolveUploadUrl(option.file, 'image')
    ElMessage.success(props.upload ? '图片已上传' : '图片已加载')
  } catch {
    ElMessage.error('图片上传失败')
  }
}

/** el-upload 自定义上传：视频 */
async function onVideoUpload(option: { file: File }) {
  try {
    // 先本地截取首帧作封面，再解析播放地址
    const { cover } = await extractVideoCover(option.file)
    mediaCover.value = cover
    mediaUrl.value = await resolveUploadUrl(option.file, 'video')
    ElMessage.success(props.upload ? '视频已上传' : '视频已加载' + (cover ? '，已截取封面' : ''))
  } catch {
    ElMessage.error('视频上传失败')
  }
}

/** el-upload 自定义上传：音频 */
async function onAudioUpload(option: { file: File }) {
  try {
    mediaUrl.value = await resolveUploadUrl(option.file, 'audio')
    ElMessage.success(props.upload ? '音频已上传' : '音频已加载')
  } catch {
    ElMessage.error('音频上传失败')
  }
}

/** el-upload 自定义上传：资产变体图像（追加到列表，首张自动设为封面） */
async function onVariantUpload(option: { file: File }) {
  if (!assetMeta.value) return
  try {
    const url = await resolveUploadUrl(option.file, 'image')
    const id = `variant_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const unit = assetMeta.value.unit
    variants.value = [
      ...variants.value,
      { id, name: `${unit} ${variants.value.length + 1}`, attr: '', url }
    ]
    if (!coverId.value) coverId.value = id
    ElMessage.success(`已添加${unit}`)
  } catch {
    ElMessage.error('图片上传失败')
  }
}

/** 移除变体；若移除的是封面则自动顺延到第一张 */
function removeVariant(index: number) {
  const removed = variants.value[index]
  variants.value = variants.value.filter((_, i) => i !== index)
  if (removed && coverId.value === removed.id) {
    coverId.value = variants.value[0]?.id || ''
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    :width="isAssetNode ? '680px' : '520px'"
    append-to-body
    :lock-scroll="false"
    @update:model-value="close"
  >
    <el-form v-if="node" label-position="top" class="node-edit-form">
      <!-- 图片节点 -->
      <template v-if="kind === 'image'">
        <el-form-item label="图片地址">
          <el-input v-model="mediaUrl" placeholder="粘贴图片 URL" clearable>
            <template #append>
              <el-upload
                :http-request="onImageUpload"
                :show-file-list="false"
                accept="image/*"
              >
                <el-button>上传</el-button>
              </el-upload>
            </template>
          </el-input>
        </el-form-item>
        <div v-if="mediaUrl" class="media-preview">
          <img :src="resolvedImageUrl" alt="预览" />
          <el-button text type="danger" @click="handleClearMedia">清除图片</el-button>
        </div>
      </template>

      <!-- 视频节点 -->
      <template v-else-if="kind === 'video'">
        <el-form-item label="视频地址">
          <el-input v-model="mediaUrl" placeholder="粘贴视频 URL" clearable>
            <template #append>
              <el-upload
                :http-request="onVideoUpload"
                :show-file-list="false"
                accept=".mp4,.mov,.webm"
              >
                <el-button>上传</el-button>
              </el-upload>
            </template>
          </el-input>
        </el-form-item>
        <div v-if="mediaCover" class="media-preview">
          <img :src="resolvedCoverUrl" alt="封面预览" />
          <span class="cover-hint">视频封面（首帧）</span>
          <el-button text type="danger" @click="handleClearMedia">清除视频</el-button>
        </div>
      </template>

      <!-- 音频节点 -->
      <template v-else-if="kind === 'audio'">
        <el-form-item label="音频地址">
          <el-input v-model="mediaUrl" placeholder="粘贴音频 URL" clearable>
            <template #append>
              <el-upload
                :http-request="onAudioUpload"
                :show-file-list="false"
                accept=".mp3,.wav,.m4a,.aac,.flac"
              >
                <el-button>上传</el-button>
              </el-upload>
            </template>
          </el-input>
        </el-form-item>
        <div v-if="mediaUrl" class="audio-hint">
          <el-icon><Headset /></el-icon>
          <span>音频已就绪</span>
          <el-button text type="danger" @click="handleClearMedia">清除音频</el-button>
        </div>
      </template>

      <!-- 文本节点 -->
      <template v-else-if="kind === 'text'">
        <el-form-item label="文本内容">
          <el-input
            v-model="textContent"
            type="textarea"
            :rows="8"
            placeholder="输入要展示的文本内容..."
            resize="vertical"
          />
        </el-form-item>
      </template>

      <!-- 角色 / 场景 / 道具：信息字段 + 变体图像列表 -->
      <template v-else-if="isAssetNode && assetMeta">
        <div class="asset-info">
          <div v-for="f in assetMeta.fields" :key="f.key" class="asset-info-row">
            <span class="asset-info-label">{{ f.label }}</span>
            <el-input
              v-model="assetInfo[f.key]"
              size="small"
              :placeholder="f.placeholder"
              :type="f.key === 'setting' ? 'textarea' : 'text'"
              :rows="f.key === 'setting' ? 2 : undefined"
            />
          </div>
        </div>
        <div class="variant-head">
          <span class="variant-summary">
            共 {{ variants.length }} 个{{ assetMeta.unit }} · 封面取选中的一张
          </span>
          <el-upload
            :http-request="onVariantUpload"
            :show-file-list="false"
            accept="image/*"
            multiple
          >
            <el-button type="primary" size="small">上传{{ assetMeta.unit }}图片</el-button>
          </el-upload>
        </div>
        <div v-if="variants.length === 0" class="variant-empty">
          还没有{{ assetMeta.unit }}图像，点击上方按钮添加
        </div>
        <div v-else class="variant-list">
          <div v-for="(v, i) in variants" :key="v.id" class="variant-row">
            <img class="variant-thumb" :src="v.url" alt="变体预览" />
            <div class="variant-fields">
              <el-input
                v-model="v.name"
                size="small"
                :placeholder="`${assetMeta.unit}名称`"
              />
              <el-input
                v-model="v.attr"
                size="small"
                :placeholder="assetMeta.attrPlaceholder"
              />
            </div>
            <el-button
              size="small"
              :type="coverId === v.id ? 'primary' : 'default'"
              @click="coverId = v.id"
            >
              {{ coverId === v.id ? '封面' : '设为封面' }}
            </el-button>
            <el-button size="small" text type="danger" @click="removeVariant(i)">
              删除
            </el-button>
          </div>
        </div>
      </template>

      <!-- 分组节点 -->
      <template v-else-if="kind === 'group'">
        <el-form-item label="分组描述">
          <el-input
            v-model="nodeDesc"
            type="textarea"
            :rows="4"
            placeholder="输入场景描述..."
          />
        </el-form-item>
      </template>

      <!-- 扩展节点（开始 / Skill） -->
      <template v-else-if="kind === 'start' || kind === 'skill'">
        <el-form-item label="节点说明">
          <el-input
            v-model="nodeDesc"
            type="textarea"
            :rows="4"
            placeholder="输入节点说明..."
          />
        </el-form-item>
      </template>
    </el-form>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" @click="handleConfirm">确定</el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.node-edit-form {
  .media-preview {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 12px;
    background: var(--mc-bg-secondary);
    border-radius: 8px;

    img {
      max-width: 100%;
      max-height: 200px;
      object-fit: contain;
      border-radius: 6px;
    }

    .cover-hint {
      font-size: 12px;
      color: var(--mc-text-secondary);
    }
  }

  .audio-hint {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    background: var(--mc-bg-secondary);
    border-radius: 8px;
    color: var(--mc-text-secondary);
    font-size: 13px;
  }

  .asset-info {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 12px;

    .asset-info-row {
      display: flex;
      align-items: center;
      gap: 10px;

      .asset-info-label {
        width: 44px;
        flex-shrink: 0;
        font-size: 12px;
        color: var(--mc-text-secondary);
      }
    }
  }

  .variant-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 10px;

    .variant-summary {
      font-size: 12px;
      color: var(--mc-text-secondary);
    }
  }

  .variant-empty {
    padding: 28px 0;
    text-align: center;
    font-size: 12px;
    color: var(--mc-text-secondary);
    background: var(--mc-bg-secondary);
    border-radius: 8px;
  }

  .variant-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 360px;
    overflow-y: auto;
    padding-right: 2px;
  }

  .variant-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px;
    background: var(--mc-bg-secondary);
    border-radius: 8px;

    .variant-thumb {
      width: 52px;
      height: 52px;
      flex: 0 0 auto;
      border-radius: 6px;
      object-fit: cover;
      background: var(--mc-bg-primary);
    }

    .variant-fields {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
  }
}
</style>
