import { ref, onMounted, onBeforeUnmount } from 'vue';

export function useLibraryDragAdd(onAdd: (file: any) => void) {
  const draggingFile = ref<any>(null);
  const isDraggingOverScreen = ref(false);

  function handleDragStart(e: DragEvent, file: any) {
    draggingFile.value = file;
    e.dataTransfer?.setData('application/webcut-material', file.id);
    e.dataTransfer!.effectAllowed = 'copy';
    document.body.classList.add('webcut-dragging-material');
  }

  function handleGlobalDragOver(e: DragEvent) {
    if (!draggingFile.value) {
      return;
    }
    const target = e.target as HTMLElement;
    const isOverScreen = target?.closest('.webcut-screen-box, .we-preview') !== null;
    if (isOverScreen) {
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
      isDraggingOverScreen.value = true;
    }
    else {
      isDraggingOverScreen.value = false;
    }
  }

  function handleGlobalDrop(e: DragEvent) {
    if (!draggingFile.value) {
      return;
    }
    const target = e.target as HTMLElement;
    const isOverScreen = target?.closest('.webcut-screen-box, .we-preview') !== null;
    if (isOverScreen) {
      e.preventDefault();
      onAdd(draggingFile.value);
    }
    draggingFile.value = null;
    isDraggingOverScreen.value = false;
    document.body.classList.remove('webcut-dragging-material');
  }

  function handleDragEnd() {
    draggingFile.value = null;
    isDraggingOverScreen.value = false;
    document.body.classList.remove('webcut-dragging-material');
  }

  onMounted(() => {
    document.addEventListener('dragover', handleGlobalDragOver);
    document.addEventListener('drop', handleGlobalDrop);
    document.addEventListener('dragend', handleDragEnd);
  });

  onBeforeUnmount(() => {
    document.removeEventListener('dragover', handleGlobalDragOver);
    document.removeEventListener('drop', handleGlobalDrop);
    document.removeEventListener('dragend', handleDragEnd);
  });

  return {
    draggingFile,
    isDraggingOverScreen,
    handleDragStart,
  };
}
