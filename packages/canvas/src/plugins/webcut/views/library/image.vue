<script setup lang="ts">
import { ref, computed } from 'vue';
import {
  NButton,
  NIcon,
  NUpload,
  NUploadDragger,
  useMessage,
} from 'naive-ui';
import { Add, Upload } from '@vicons/carbon';
import { useWebCutLibrary, useExternalMaterials, type ExternalMaterial } from '../../hooks/library';
import { useLibraryDragAdd } from '../../hooks/library-drag';
import ScrollBox from '../../components/scroll-box/index.vue';
import { useWebCutPlayer } from '../../hooks';
import { useWebCutLocalFile } from '../../hooks/local-file';
import { useT } from '../../hooks/i18n';
import { useWebCutHistory } from '../../hooks/history';

const t = useT();
const message = useMessage();

const { push } = useWebCutPlayer();
const { files, addNewFile } = useWebCutLibrary();
const { fileUrl } = useWebCutLocalFile();
const { push: pushHistory } = useWebCutHistory();

const allImageList = computed(() => {
  const items = files.value.filter((file) => file.type.startsWith('image/')).sort((a, b) => (b.time || 0) - (a.time || 0));
  return items;
});
const actionType = ref<'external' | 'import' | 'all'>('external');

/** 宿主注入的外部素材加载器（按需拉取） */
const loadExternal = useExternalMaterials();
const externalList = ref<ExternalMaterial[]>([]);
let externalFetched = false;
async function switchExternal() {
  actionType.value = 'external';
  if (externalFetched || !loadExternal) return;
  externalFetched = true;
  try {
    const result = await loadExternal('image');
    externalList.value = Array.isArray(result) ? result : [];
  } catch (e) {
    console.error('加载外部图片失败', e);
    externalFetched = false;
  }
}

async function handleFileChange(e: any) {
  const file = e.file.file;
  await addNewFile(file);
  actionType.value = 'all';
}

async function handleAdd(material: any) {
  try {
    const source = material.url ? material.url : `file:${material.id}`;
    await push('image', source, { autoFitRect: 'contain' });
    await pushHistory();
  }
  catch (e: any) {
    console.error(e);
    message.error(e?.message || t('添加失败，请检查素材是否可用'));
  }
}

// 拖拽添加
const { handleDragStart } = useLibraryDragAdd(handleAdd);
</script>

<template>
  <div class="webcut-library-panel">
    <aside class="webcut-library-panel-aside">
      <div class="webcut-library-panel-aside-btn" :class="{ 'webcut-library-panel-aside-btn--active': actionType === 'external' }" @click="switchExternal">{{ t('外部') }}</div>
      <div class="webcut-library-panel-aside-btn" :class="{ 'webcut-library-panel-aside-btn--active': actionType === 'import' }" @click="actionType = 'import'">{{ t('导入') }}</div>
      <div class="webcut-library-panel-aside-btn" :class="{ 'webcut-library-panel-aside-btn--active': actionType === 'all' }" @click="actionType = 'all'">{{ t('全部') }}</div>
    </aside>

    <!-- 右侧素材列表 -->
    <main class="webcut-library-panel-main">
      <div class="webcut-meterial-panel-upload" v-if="actionType === 'import'">
        <n-upload multiple :show-file-list="false" accept=".jpg,.jpeg,.png,.gif,.webp" @change="handleFileChange">
          <n-upload-dragger>
            <div>
              <n-icon :component="Upload" size="large"></n-icon>
            </div>
            <div>{{ t('拖拽图片到这里') }}</div>
            <div><small>{{ t('或者点击上传') }}</small></div>
          </n-upload-dragger>
        </n-upload>
      </div>

      <scroll-box class="webcut-material-container" v-if="actionType === 'external'">
        <div class="webcut-material-list">
          <div v-for="(material, index) in externalList" :key="material.url || index" class="webcut-material-item"
            @dblclick="handleAdd(material)"
            draggable="true"
            @dragstart="handleDragStart($event, material)">
            <div class="webcut-material-preview">
              <img :src="material.url" class="webcut-material-image" />
              <n-button class="webcut-add-button" size="tiny" type="primary" circle @click="handleAdd(material)">
                <template #icon>
                  <n-icon>
                    <Add />
                  </n-icon>
                </template>
              </n-button>
            </div>
            <div class="webcut-material-title">
              {{ material.name }}
            </div>
          </div>
          <div v-if="!loadExternal" class="webcut-empty-materials">{{ t('未绑定外部素材回调') }}</div>
          <div v-else-if="externalList.length === 0" class="webcut-empty-materials">{{ t('暂无外部素材') }}</div>
        </div>
      </scroll-box>

      <scroll-box class="webcut-material-container" v-if="actionType === 'all'">
        <div class="webcut-material-list">
          <div v-for="file in allImageList" :key="file.id" class="webcut-material-item"
            @dblclick="handleAdd(file)"
            draggable="true"
            @dragstart="handleDragStart($event, file)">
            <div class="webcut-material-preview">
              <img :src="fileUrl(file.id)" class="webcut-material-image" />
              <n-button class="webcut-add-button" size="tiny" type="primary" circle @click="handleAdd(file)">
                <template #icon>
                  <n-icon>
                    <Add />
                  </n-icon>
                </template>
              </n-button>
            </div>
            <div class="webcut-material-title">
              {{ file.name }}
            </div>
          </div>
          <div v-if="allImageList.length === 0" class="webcut-empty-materials">
            {{ t('暂无素材，请先导入素材') }}
          </div>
        </div>
      </scroll-box>
    </main>
  </div>
</template>

<style scoped lang="less">
@import "../../styles/library.less";

.webcut-add-button {
  opacity: 1 !important;
  width: 22px;
  height: 22px;
}

/* 覆盖 library.less 的固定宽度，卡片缩小为固定宽度并多列排列，避免撑出左侧栏 */
.webcut-material-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
  max-width: 100%;
  box-sizing: border-box;
}
.webcut-material-item {
  width: 84px;
  max-width: 100%;
  box-sizing: border-box;
}
.webcut-material-preview {
  width: 84px;
  max-width: 100%;
  height: 48px;
  box-sizing: border-box;
}
.webcut-material-image {
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  object-fit: cover;
}

.webcut-library-panel-main {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  padding: 0 12px;
}
</style>