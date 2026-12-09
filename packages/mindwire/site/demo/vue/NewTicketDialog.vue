<!-- 新建工单表单：v-model 绑定父组件的草稿。智能体代填和用户手填改的是同一份数据，区别只在 filled（智能体填过、用户还没改的字段，标黄）。 -->
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { PRIORITIES, tx, type Draft, type DraftState } from '../data.ts';

const draft = defineModel<DraftState>({ required: true });
const emit = defineEmits<{ submit: [fields: Draft]; close: [] }>();
const title = ref<HTMLInputElement>();

// 用户点「新建」打开的，焦点放到标题；智能体代填的不抢焦点（用户可能正在面板里打字）
onMounted(() => { if (draft.value.byUser) title.value?.focus(); });

function edit(key: keyof Draft, value: string) {
  const filled = new Set(draft.value.filled); filled.delete(key); // 用户改过的字段不再算「智能体填的」
  draft.value = { ...draft.value, fields: { ...draft.value.fields, [key]: value }, filled };
}
const val = (e: Event) => (e.target as HTMLInputElement).value;
function submit() {
  if (!draft.value.fields.title.trim()) { title.value?.focus(); return; }
  emit('submit', draft.value.fields);
}
</script>

<template>
  <!-- 非模态：<dialog open> 不加遮罩，用户可以一边开着表单一边让智能体改字段 -->
  <dialog id="new-dialog" open :aria-label="tx('新建工单', 'New ticket')" @keydown.esc.prevent="emit('close')">
    <form id="new-form" @submit.prevent="submit">
      <div class="row head"><b>{{ tx('新建工单', 'New ticket') }}</b><button type="button" class="x" :title="tx('关闭（Esc）', 'Close (Esc)')" @click="emit('close')">×</button></div>
      <label>{{ tx('标题', 'Title') }}<input ref="title" name="title" required :placeholder="tx('一句话描述问题', 'Describe the problem in one line')"
        :value="draft.fields.title" :class="{ 'ai-filled': draft.filled.has('title') }" @input="edit('title', val($event))"></label>
      <label>{{ tx('优先级', 'Priority') }}<select name="priority" :value="draft.fields.priority" :class="{ 'ai-filled': draft.filled.has('priority') }" @change="edit('priority', val($event))">
        <option v-for="p in PRIORITIES" :key="p" :value="p">{{ p }}</option>
      </select></label>
      <label>{{ tx('处理人', 'Assignee') }}<input name="assignee" :placeholder="tx('不填为未指派', 'Leave empty for unassigned')"
        :value="draft.fields.assignee" :class="{ 'ai-filled': draft.filled.has('assignee') }" @input="edit('assignee', val($event))"></label>
      <p v-if="draft.filled.size > 0" class="ai-note">{{ tx('黄框是智能体代填的，检查后由你点「提交」。', 'Fields in yellow were filled in by the agent. Check them, then click Submit yourself.') }}</p>
      <div class="row">
        <button type="submit" class="primary">{{ tx('提交', 'Submit') }}</button>
        <button type="button" @click="emit('close')">{{ tx('取消', 'Cancel') }}</button>
      </div>
    </form>
  </dialog>
</template>
