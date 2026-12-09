// React 版工单台。和 MindWire 有关的只有 useSkills(...) 那一段：页面「视图」技能直接读写组件的 state。
import { useEffect, useState, useSyncExternalStore } from 'react';
import { page, useSkills } from './mindwire.ts';
import { NewTicketDialog, type DraftState } from './NewTicketDialog.tsx';
import { StatsView } from './StatsView.tsx';
import { EMPTY_DRAFT, createTicket, isPriority, statusText, subscribe, summary, tickets, tx, type Draft, type Filter, type View } from '../data.ts';

const viewFromUrl = (): View => (new URLSearchParams(location.search).get('view') === 'stats' ? 'stats' : 'list');

export function App() {
  // 工单数据在 React 之外（data.ts，相当于你的 store / 接口缓存）：技能写进去，这里订阅后自动重渲染
  const list = useSyncExternalStore(subscribe, tickets);
  const [view, setView] = useState<View>(viewFromUrl);
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [flash, setFlash] = useState<{ id: string; n: number } | null>(null);

  // 路由：SPA 内换视图，告诉 MindWire 现在是哪一页（智能体每轮都会看到）
  const navigate = (next: View) => {
    if (next === view) return;
    history.pushState(null, '', `?view=${next}`);
    setView(next);
  };
  useEffect(() => {
    const onPop = () => setView(viewFromUrl());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    page.setContext({ pageKind: view });
    document.title = view === 'stats' ? tx('工单台 · 统计', 'Tickets · Stats') : tx('工单台 · 列表', 'Tickets · List');
  }, [view]);

  const shown = list.filter((t) => filter === 'all' || t.status === filter);
  const current = list.find((t) => t.id === selected);
  const onList = () => (view === 'list' ? true : tx('当前在统计页，先用 goto 跳到 list', 'On the stats view; use goto to switch to list first'));

  // ---------- 智能体能操作的界面：每个 handler 都在改 React 的 state ----------
  useSkills([{
    id: 'view',
    name: tx('页面视图', 'Page view'),
    description: '工单台页面本身：切换筛选、选中并展开一张工单、替用户填新建表单、高亮某张工单、在列表和统计之间切换。',
    domains: ['ops'],
    // 页面状态：用户说「这张」「刚才那个表单」时靠它。读的是最新一次渲染的 state
    state: () => ({ view, filter: view === 'list' ? filter : undefined, selected: current ? summary(current) : null, newTicketForm: draft && { ...draft.fields, filledByAgent: [...draft.filled] } }),
    actions: {
      filter: {
        description: '切换列表页的状态筛选',
        sideEffect: 'ui',
        available: onList,
        paramsSchema: { type: 'object', required: ['status'], properties: { status: { type: 'string', description: 'all | open | closed' } } },
        handler: (p) => {
          if (!['all', 'open', 'closed'].includes(String(p.status))) return { ok: false, error: tx('status 只能是 all / open / closed', 'status must be all / open / closed') };
          setFilter(p.status as Filter);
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
          if (!id) { setSelected(null); return { ok: true, data: { selected: null } }; }
          const t = list.find((x) => x.id === id);
          if (!t) return { ok: false, error: tx(`没有工单 ${id}`, `No ticket ${id}`) };
          if (filter !== 'all' && t.status !== filter) setFilter('all'); // 被筛选掉了就切回全部，让用户看得到
          setSelected(id);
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
          // 代填 = 改受控表单的 state，不去动 DOM 的 value（React 下次渲染会把它覆盖回去）
          const fields: Draft = { ...(draft?.fields ?? EMPTY_DRAFT) };
          const filled = new Set<keyof Draft>();
          for (const key of ['title', 'priority', 'assignee'] as const) {
            if (p[key] === undefined || p[key] === '') continue;
            (fields as Record<string, string>)[key] = String(p[key]).slice(0, 80);
            filled.add(key);
          }
          setDraft({ fields, filled });
          return { ok: true, data: { filled: { ...fields, filledByAgent: [...filled] }, submitted: false, next: tx('等用户检查并点「提交」', 'Waiting for the user to check the form and click Submit') } };
        },
      },
      highlight: {
        description: '在列表里滚动到并高亮一张工单',
        sideEffect: 'ui',
        available: onList,
        paramsSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
        handler: (p) => {
          const id = String(p.id);
          if (!shown.some((t) => t.id === id)) return { ok: false, error: tx(`列表里看不到 ${id}（可能被筛选掉）`, `${id} is not visible in the list (filtered out)`) };
          setFlash((f) => ({ id, n: (f?.n ?? 0) + 1 }));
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
          navigate(target);
          return { ok: true, data: { view: target, navigated: target !== view } };
        },
      },
    },
  }], 'App');

  // 高亮：滚到那一行，用 key 重新挂载触发动画
  useEffect(() => { if (flash) document.getElementById(flash.id)?.scrollIntoView({ block: 'center' }); }, [flash]);

  const submit = (fields: Draft) => {
    const ticket = createTicket({ title: fields.title.trim(), priority: fields.priority, assignee: fields.assignee.trim() });
    setDraft(null);
    setSelected(ticket.id);
  };

  return (
    <>
      <header>
        <b>{tx('工单台', 'Tickets')}</b>
        <nav>
          {(['list', 'stats'] as const).map((v) => (
            <a key={v} href={`?view=${v}`} className={v === view ? 'on' : ''} onClick={(e) => { e.preventDefault(); navigate(v); }}>
              {v === 'list' ? tx('列表', 'List') : tx('统计', 'Stats')}
            </a>
          ))}
        </nav>
        <span className="meta">{tx('MindWire 页面实例', 'MindWire page instance')} {page.info.instance.slice(0, 8)}</span>
        <button type="button" onClick={() => page.toggle()}>{tx('智能体（MindWire 浮层）', 'Agent (MindWire panel)')}</button>
      </header>
      <main>
        {view === 'stats' ? <StatsView list={list} /> : (
          <>
            <h2>{tx('工单列表', 'Tickets')}</h2>
            <div className="toolbar">
              <div className="filters">
                {(['all', 'open', 'closed'] as const).map((f) => (
                  <button key={f} type="button" className={f === filter ? 'on' : ''} onClick={() => setFilter(f)}>
                    {{ all: tx('全部', 'All'), open: tx('未关闭', 'Open'), closed: tx('已关闭', 'Closed') }[f]}
                  </button>
                ))}
              </div>
              <button type="button" className="new-btn" onClick={() => setDraft((d) => d ?? { fields: { ...EMPTY_DRAFT }, filled: new Set(), byUser: true })}>{tx('＋ 新建工单', '+ New ticket')}</button>
            </div>
            <table>
              <tbody>
                <tr>{[tx('编号', 'ID'), tx('标题', 'Title'), tx('优先级', 'Priority'), tx('状态', 'Status'), tx('处理人', 'Assignee')].map((h) => <th key={h}>{h}</th>)}</tr>
                {shown.map((t) => (
                  <tr key={flash?.id === t.id ? `${t.id}#${flash.n}` : t.id} id={t.id} title={tx('点一下选中', 'Click to select')}
                    className={[t.id === selected ? 'selected' : '', flash?.id === t.id ? 'flash' : ''].join(' ').trim()}
                    onClick={() => setSelected(t.id === selected ? null : t.id)}>
                    {/* 标题、处理人可能来自模型：React 默认按文本渲染，不会当成 HTML */}
                    {[t.id, t.title, t.priority, statusText(t), t.assignee].map((v, i) => <td key={i}>{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {current && (
              <aside id="detail">
                <div className="row"><b>{current.id} {current.title}</b><button type="button" title={tx('取消选择', 'Deselect')} onClick={() => setSelected(null)}>×</button></div>
                <div><span>{tx('优先级', 'Priority')}</span><b>{current.priority}</b></div>
                <div><span>{tx('状态', 'Status')}</span><b>{statusText(current)}</b></div>
                <div><span>{tx('处理人', 'Assignee')}</span><b>{current.assignee}</b></div>
                <div><span>{tx('创建于', 'Created')}</span><b>{current.createdAt}</b></div>
                {current.note && <div><span>{tx('说明', 'Note')}</span><b>{current.note}</b></div>}
                <p className="hint">{tx('选中后可以直接对智能体说「关闭这张」。', 'With a ticket selected, you can tell the agent "close this one".')}</p>
              </aside>
            )}
          </>
        )}
      </main>
      {draft && view === 'list' && <NewTicketDialog draft={draft} onChange={setDraft} onSubmit={submit} onClose={() => setDraft(null)} />}
    </>
  );
}
