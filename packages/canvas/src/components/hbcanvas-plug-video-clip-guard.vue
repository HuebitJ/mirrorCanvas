<script setup lang="ts">
/**
 * 剪辑器键盘快捷键守卫
 * - 画布层在 window 上绑定了 Ctrl+Z（撤销节点）/ Backspace（删除节点）等快捷键，
 *   剪辑器打开时这些按键会被画布劫持，导致剪辑撤销失效、按删除键跳转首页。
 * - 本组件在 document 捕获阶段拦截这些按键，转发给剪辑器自身的撤销/重做与删除逻辑。
 */
import { onBeforeUnmount, onMounted } from 'vue';
import { useWebCutContext, useWebCutManager, useWebCutHistory } from '../plugins/webcut';

const { rails, current, sources } = useWebCutContext();
const { deleteSegment } = useWebCutManager();
const { push: pushHistory, undo, redo } = useWebCutHistory();

/** 输入类元素内不拦截，保证正常文本编辑 */
function isEditableTarget(target: EventTarget | null) {
    const el = target as HTMLElement | null;
    if (!el || !el.tagName) {
        return false;
    }
    const tag = el.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

async function handleDelete() {
    if (!current.value || !current.value.segmentId) {
        return;
    }
    const { segmentId, railId } = current.value;
    const rail = rails.value.find(item => item.id === railId);
    if (!rail) {
        return;
    }
    const segment = rail.segments.find(item => item.id === segmentId);
    if (!segment) {
        return;
    }
    if (!sources.value.get(segment.sourceKey)) {
        return;
    }

    // 先删除再记录历史（push 保存的是删除后的状态，undo 才能回到删除前）
    deleteSegment({ segment, rail });
    await pushHistory();
}

async function handleKeyDown(event: KeyboardEvent) {
    if (isEditableTarget(event.target)) {
        return;
    }

    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    // 撤销 / 重做：交给剪辑器自己的历史记录
    if (ctrl && key === 'z') {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) {
            await redo();
        }
        else {
            await undo();
        }
        return;
    }
    if (ctrl && key === 'y') {
        event.preventDefault();
        event.stopPropagation();
        await redo();
        return;
    }

    // 删除当前选中片段
    if (key === 'backspace' || key === 'delete') {
        event.preventDefault();
        event.stopPropagation();
        await handleDelete();
    }
}

onMounted(() => {
    document.addEventListener('keydown', handleKeyDown, true);
});
onBeforeUnmount(() => {
    document.removeEventListener('keydown', handleKeyDown, true);
});
</script>

<template>
    <span style="display: none;"></span>
</template>