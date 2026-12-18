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

const allAudioList = computed(() => {
  const items = files.value.filter((file) => file.type.startsWith('audio/')).sort((a, b) => (b.time || 0) - (a.time || 0));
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
    const result = await loadExternal('audio');
    externalList.value = Array.isArray(result) ? result : [];
  } catch (e) {
    console.error('加载外部音频失败', e);
    externalFetched = false;
  }
}

async function handleFileChange(e: any) {
  const file = e.file.file;
  await addNewFile(file);
  actionType.value = 'all';
}

function handleClickAudio(id: string) {
  const audio = document.getElementById(id) as HTMLAudioElement;
  if (audio.paused) {
    audio.play();
  } else {
    audio.pause();
  }
}

function onLeaveAudio(id: string) {
  const audio = document.getElementById(id) as HTMLAudioElement;
  audio.pause();
}

async function handleAdd(material: any) {
  try {
    const source = material.url ? material.url : `file:${material.id}`;
    await push('audio', source);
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
        <n-upload multiple :show-file-list="false" accept=".mp3,.wav,.ogg,.flac,.m4a" @change="handleFileChange">
          <n-upload-dragger>
            <div>
              <n-icon :component="Upload" size="large"></n-icon>
            </div>
            <div>{{ t('拖拽音频到这里') }}</div>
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
            <div class="webcut-material-preview" @mouseleave="onLeaveAudio(`ext-${index}`)">
              <div class="webcut-audio-placeholder" @click="handleClickAudio(`ext-${index}`)">
                <span class="webcut-audio-icon">🎵</span>
              </div>
              <audio :src="material.url" class="webcut-material-audio" :id="`ext-${index}`"></audio>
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
          <div v-for="file in allAudioList" :key="file.id" class="webcut-material-item"
            @dblclick="handleAdd(file)"
            draggable="true"
            @dragstart="handleDragStart($event, file)">
            <div class="webcut-material-preview" @mouseleave="onLeaveAudio(file.id)">
              <div class="webcut-audio-placeholder" @click="handleClickAudio(file.id)">
                <span class="webcut-audio-icon">🎵</span>
              </div>
              <audio :src="fileUrl(file.id)" class="webcut-material-audio" :id="file.id"></audio>
              <n-button class="webcut-add-button" size="tiny" type="primary" circle @click.stop="handleAdd(file)">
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
          <div v-if="allAudioList.length === 0" class="webcut-empty-materials">
            {{ t('暂无素材，请先导入素材') }}
          </div>
        </div>
      </scroll-box>
    </main>
  </div>
</template>

<style scoped lang="less">
.webcut-library-panel {
  display: flex;
  height: 100%;
  margin: 0 4px;
}

.webcut-library-panel-aside {
  width: 60px;
  min-width: 60px;
}

.webcut-library-panel-aside-btn {
  background: var(--webcut-grey-deep-color);
  margin: 2px;
  border-radius: 4px;
  font-size: var(--webcut-font-size-tiny);
  padding: 2px 4px;
  cursor: pointer;

  &--active {
    background-color: var(--webcut-grey-color);
  }
}

.webcut-library-panel-main {
  flex: 1;
  margin-left: 8px;
}

.webcut-material-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 16px;
}

.webcut-material-item {
  width: 100px;
}

.webcut-material-item:hover .webcut-material-preview {
  box-shadow: 0 0 4px var(--webcut-grey-deep-color);
}

.webcut-material-item .webcut-material-preview .webcut-audio-icon {
  transition: transform 0.3s ease;
}

.webcut-material-item:hover .webcut-material-preview .webcut-audio-icon {
  transform: scale(1.05);
}

.webcut-material-preview {
  width: 100px;
  height: 70px;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--webcut-grey-deep-color);
  border-radius: 8px;
  border: 1px solid var(--border-color);
  overflow: hidden;
  position: relative;
  cursor: default;
}

.webcut-material-title {
  font-size: var(--webcut-font-size-tiny);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: 4px;
}

.webcut-audio-placeholder {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
}

.webcut-audio-icon {
  font-size: 2em;
}

.webcut-add-button {
  position: absolute;
  bottom: 4px;
  right: 4px;
  width: 22px;
  height: 22px;
  z-index: 10;
  opacity: 1;
  transition: all 0.3s ease;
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

.webcut-library-panel-main {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  padding: 0 12px;
}

.webcut-empty-materials {
  margin-top: 12px;
  margin-left: 24px;
  font-size: var(--webcut-font-size-tiny);
  opacity: .6;
}

.webcut-material-container {
  height: 100%;
  overflow: auto;
}
</style>