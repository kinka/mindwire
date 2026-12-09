<!-- Vue 版工单台。和 MindWire 有关的只有 useSkills(...) 那一段：页面「视图」技能直接读写组件的 ref。 -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { page, useSkills } from './mindwire.ts';
import NewTicketDialog from './NewTicketDialog.vue';
import StatsView from './StatsView.vue';
import { EMPTY_DRAFT, createTicket, isPriority, statusText, subscribe, summary, tickets, tx, type Draft, type DraftState, type Filter, type View } from '../data.ts';

const viewFromUrl = (): View => (new URLSearchParams(location.search).get('view') === 'stats' ? 'stats' : 'list');

// 工单数据在 Vue 之外（data.ts，相当于你的 store / 接口缓存）：技能写进去，这里订阅后刷新
const list = shallowRef(tickets());
const off = subscribe(() => { list.value = tickets(); });
onUnmounted(off);

const view = ref<View>(viewFromUrl());
const filter = ref<Filter>('all');
const selected = ref<string | null>(null);
const draft = ref<DraftState | null>(null);
const flash = ref<{ id: string; n: number } | null>(null);

const shown = computed(() => list.value.filter((t) => filter.value === 'all' || t.status === filter.value));
const current = computed(() => list.value.find((t) => t.id === selected.value));

// 路由：SPA 内换视图，告诉 MindWire 现在是哪一页（智能体每轮都会看到）
function navigate(next: View) {
  if (next === view.value) return;
  history.pushState(null, '', `?view=${next}`);
  view.value = next;
}
const onPop = () => { view.value = viewFromUrl(); };
onMounted(() => addEventListener('popstate', onPop));
onUnmounted(() => removeEventListener('popstate', onPop));
watch(view, (v) => {
  page.setContext({ pageKind: v });
  document.title = v === 'stats' ? tx('工单台 · 统计', 'Tickets · Stats') : tx('工单台 · 列表', 'Tickets · List');
}, { immediate: true });

const onList = () => (view.value === 'list' ? true : tx('当前在统计页，先用 goto 跳到 list', 'On the stats view; use goto to switch to list first'));

// ---------- 智能体能操作的界面：每个 handler 都在改组件的 ref ----------
useSkills([{
  id: 'view',
  name: tx('页面视图', 'Page view'),
  description: '工单台页面本身：切换筛选、选中并展开一张工单、替用户填新建表单、高亮某张工单、在列表和统计之间切换。',
  domains: ['ops'],
  // 页面状态：用户说「这张」「刚才那个表单」时靠它。读 ref 拿到的总是当前值
  state: () => ({
    view: view.value,
    filter: view.value === 'list' ? filter.value : undefined,
    selected: current.value ? summary(current.value) : null,
    newTicketForm: draft.value && { ...draft.value.fields, filledByAgent: [...draft.value.filled] },
  }),
  actions: {
    filter: {
      description: '切换列表页的状态筛选',
      sideEffect: 'ui',
      available: onList,
      paramsSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string', description: 'all | open | closed' } } },
      handler: (p) => {
        if (!['all', 'open', 'closed'].includes(String(p.status))) return { ok: false, error: tx('status 只能是 all / open / closed', 'status must be all / open / closed') };
        filter.value = p.status as Filter;
        return { ok: true, data: { filter: p.status } };
      },
    },
    select: {
      description: '在列表里选中一张工单并展开详情（用户也可以自己点行选中）。id 传空字符串取消选中。',
      sideEffect: 'ui',
      available: onList,
      paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: '如 T-101；空字符串表示取消选中' } } },
      handler: (p) => {
        const id = String(p.id || '');
        if (!id) { selected.value = null; return { ok: true, data: { selected: null } }; }
        const t = list.value.find((x) => x.id === id);
        if (!t) return { ok: false, error: tx(`没有工单 ${id}`, `No ticket ${id}`) };
        if (filter.value !== 'all' && t.status !== filter.value) filter.value = 'all'; // 被筛选掉了就切回全部，让用户看得到
        selected.value = id;
        return { ok: true, data: { selected: summary(t) } };
      },
    },
    fill: {
      description: '替用户填写「新建工单」表单，只填不提交：填过的字段标黄，由用户检查后自己点「提交」。用户说「帮我填/起个草稿/先别建」时用它；要直接建好用 tickets.create。',
      sideEffect: 'ui',
      available: onList,
      paramsSchema: { type: 'object', properties: { title: { type: 'string' }, priority: { type: 'string', description: 'P0 | P1 | P2' }, assignee: { type: 'string' } } },
      handler: (p) => {
        if (p.priority !== undefined && !isPriority(p.priority)) return { ok: false, error: tx('priority 只能是 P0 / P1 / P2', 'priority must be P0 / P1 / P2') };
        // 代填 = 改 v-model 绑定的数据，不去动 DOM 的 value（下次更新会被覆盖回去）
        const fields: Draft = { ...(draft.value?.fields ?? EMPTY_DRAFT) };
        const filled = new Set<keyof Draft>();
        for (const key of ['title', 'priority', 'assignee'] as const) {
          if (p[key] === undefined || p[key] === '') continue;
          (fields as Record<string, string>)[key] = String(p[key]).slice(0, 80);
          filled.add(key);
        }
        draft.value = { fields, filled };
        return { ok: true, data: { filled: { ...fields, filledByAgent: [...filled] }, submitted: false, next: tx('等用户检查并点「提交」', 'Waiting for the user to check the form and click Submit') } };
      },
    },
    highlight: {
      description: '在列表里滚动到并高亮一张工单',
      sideEffect: 'ui',
      available: onList,
      paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      handler: async (p) => {
        const id = String(p.id);
        if (!shown.value.some((t) => t.id === id)) return { ok: false, error: tx(`列表里看不到 ${id}（可能被筛选掉）`, `${id} is not visible in the list (filtered out)`) };
        flash.value = { id, n: (flash.value?.n ?? 0) + 1 };
        await nextTick();
        document.getElementById(id)?.scrollIntoView({ block: 'center' });
        return { ok: true, data: { highlighted: id } };
      },
    },
    goto: {
      // SPA 里换视图不会整页刷新，页面实例不变，所以是 ui，不需要 afterReply（整页跳转才用 navigation + afterReply）
      description: '在 list（列表）和 stats（统计）之间切换。单页应用内切换，不刷新页面。',
      sideEffect: 'ui',
      paramsSchema: { type: 'object', required: ['view'], properties: { view: { type: 'string', description: 'list | stats' } } },
      handler: (p) => {
        const target: View = p.view === 'stats' ? 'stats' : 'list';
        const navigated = target !== view.value;
        navigate(target);
        return { ok: true, data: { view: target, navigated } };
      },
    },
  },
}], 'App');

function openNew() { draft.value ??= { fields: { ...EMPTY_DRAFT }, filled: new Set(), byUser: true }; }
function submit(fields: Draft) {
  const ticket = createTicket({ title: fields.title.trim(), priority: fields.priority, assignee: fields.assignee.trim() });
  draft.value = null;
  selected.value = ticket.id;
}
const rowKey = (id: string) => (flash.value?.id === id ? `${id}#${flash.value.n}` : id);
const filterLabel = { all: tx('全部', 'All'), open: tx('未关闭', 'Open'), closed: tx('已关闭', 'Closed') };
const heads = [tx('编号', 'ID'), tx('标题', 'Title'), tx('优先级', 'Priority'), tx('状态', 'Status'), tx('处理人', 'Assignee')];
</script>

<template>
  <header>
    <b>{{ tx('工单台', 'Tickets') }}</b>
    <nav>
      <a v-for="v in (['list', 'stats'] as const)" :key="v" :href="`?view=${v}`" :class="{ on: v === view }" @click.prevent="navigate(v)">
        {{ v === 'list' ? tx('列表', 'List') : tx('统计', 'Stats') }}
      </a>
    </nav>
    <span class="meta">{{ tx('MindWire 页面实例', 'MindWire page instance') }} {{ page.info.instance.slice(0, 8) }}</span>
    <button type="button" @click="page.toggle()">{{ tx('智能体（MindWire 浮层）', 'Agent (MindWire panel)') }}</button>
  </header>
  <main>
    <StatsView v-if="view === 'stats'" :list="list" />
    <template v-else>
      <h2>{{ tx('工单列表', 'Tickets') }}</h2>
      <div class="toolbar">
        <div class="filters">
          <button v-for="f in (['all', 'open', 'closed'] as const)" :key="f" type="button" :class="{ on: f === filter }" @click="filter = f">{{ filterLabel[f] }}</button>
        </div>
        <button type="button" class="new-btn" @click="openNew">{{ tx('＋ 新建工单', '+ New ticket') }}</button>
      </div>
      <table>
        <tbody>
          <tr><th v-for="h in heads" :key="h">{{ h }}</th></tr>
          <!-- 标题、处理人可能来自模型：{{ }} 按文本渲染，不会当成 HTML（别用 v-html） -->
          <tr v-for="t in shown" :key="rowKey(t.id)" :id="t.id" :title="tx('点一下选中', 'Click to select')"
            :class="{ selected: t.id === selected, flash: flash?.id === t.id }" @click="selected = t.id === selected ? null : t.id">
            <td>{{ t.id }}</td><td>{{ t.title }}</td><td>{{ t.priority }}</td><td>{{ statusText(t) }}</td><td>{{ t.assignee }}</td>
          </tr>
        </tbody>
      </table>
      <aside v-if="current" id="detail">
        <div class="row"><b>{{ current.id }} {{ current.title }}</b><button type="button" :title="tx('取消选择', 'Deselect')" @click="selected = null">×</button></div>
        <div><span>{{ tx('优先级', 'Priority') }}</span><b>{{ current.priority }}</b></div>
        <div><span>{{ tx('状态', 'Status') }}</span><b>{{ statusText(current) }}</b></div>
        <div><span>{{ tx('处理人', 'Assignee') }}</span><b>{{ current.assignee }}</b></div>
        <div><span>{{ tx('创建于', 'Created') }}</span><b>{{ current.createdAt }}</b></div>
        <div v-if="current.note"><span>{{ tx('说明', 'Note') }}</span><b>{{ current.note }}</b></div>
        <p class="hint">{{ tx('选中后可以直接对智能体说「关闭这张」。', 'With a ticket selected, you can tell the agent "close this one".') }}</p>
      </aside>
    </template>
  </main>
  <NewTicketDialog v-if="draft && view === 'list'" v-model="draft" @submit="submit" @close="draft = null" />
</template>
