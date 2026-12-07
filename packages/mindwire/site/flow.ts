// 首页的「MindWire ⇄ 页面」演示：脚本驱动的动画，不连模型、不发请求。
// 左边是智能体窗口，右边是业务页，中间是两者之间真实会走的 postMessage（mindwire/1）。

import { t } from '../src/core/i18n.ts';

type Side = 'agent' | 'page';
type Mode = 'embed' | 'popup';

// 两种接入方式的差别：业务页在哪（控制台里的 iframe / 另一个窗口）、ready 发给谁、通道两端叫什么
const MODES: Record<Mode, { label: string; lane: string; addr: string; peer: string }> = {
  embed : { label: t('嵌入到本页', 'Embed here'), lane: 'parent ⇄ iframe', addr: '<iframe src="tickets/">', peer: 'parent' },
  popup : { label: t('弹窗打开', 'Open in popup'), lane: t('opener ⇄ 弹窗', 'opener ⇄ popup'),   addr: 'tickets/',                peer: 'opener' },
};
type Ticket = { id: string; title: string; status: string };

const TICKETS: Ticket[] = [
  { id: 'T-101', title: t('登录页偶发白屏', 'Login page goes blank'), status: t('处理中', 'In progress') },
  { id: 'T-102', title: t('导出按钮无响应', 'Export button does nothing'), status: t('已修复', 'Fixed') },
  { id: 'T-103', title: t('行情推送延迟', 'Price feed lags'), status: t('处理中', 'In progress') },
];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

// 浏览器窗口的标题栏：三个圆点 + 标题 + 地址
const winbar = (title: string, addr: string) => {
  const bar = el('div', 'flow-winbar');
  const address = el('code', 'flow-addr', addr);
  bar.append(el('span', 'flow-lights'), el('span', 'flow-wintitle', title), address);
  return { bar, address };
};

export function mountFlow(host: HTMLElement): () => void {
  const root = el('details', 'flow');
  root.open = true;
  const summary = el('summary', 'flow-summary');
  summary.append(el('b', '', t('它是怎么工作的', 'How it works')), el('span', 'flow-sub', t('智能体和业务页在同一个浏览器里，用 postMessage 对话', 'The agent and the business page share one browser and talk over postMessage')));

  // ---------- 智能体窗口 ----------
  const chat = el('section', 'flow-pane flow-chat');
  chat.setAttribute('aria-label', t('智能体窗口', 'Agent window'));
  const chatHead = el('header', 'flow-pane-head');
  chatHead.append(el('span', 'flow-dot'), el('span', '', t('智能体', 'Agent')));
  const chatBody = el('div', 'flow-chat-body');
  chat.append(winbar(t('MindWire 控制台', 'MindWire console'), 'mindwire/').bar, chatHead, chatBody);

  // ---------- 通道 ----------
  const lane = el('section', 'flow-lane');
  lane.setAttribute('aria-label', t('窗口之间的消息', 'Messages between windows'));
  const laneHead = el('header', 'flow-lane-head');
  const log = el('ol', 'flow-log');
  lane.append(laneHead, log);

  // ---------- 业务页 ----------
  const page = el('section', 'flow-pane flow-page');
  page.setAttribute('aria-label', t('业务页', 'Business page'));
  const pageHead = el('header', 'flow-pane-head');
  pageHead.append(el('span', 'flow-dot'), el('span', '', t('工单台', 'Tickets')));
  const pageBar = winbar(t('工单台', 'Tickets'), '');
  const table = el('table', 'flow-table');
  const rows = new Map<string, { row: HTMLTableRowElement; status: HTMLTableCellElement }>();
  for (const ticket of TICKETS) {
    const row = el('tr');
    const status = el('td', 'flow-status');
    row.append(el('td', 'flow-id', ticket.id), el('td', '', ticket.title), status);
    table.append(row);
    rows.set(ticket.id, { row, status });
  }
  const skills = el('div', 'flow-skills');
  skills.dataset.label = t('已登记', 'Registered');
  page.append(pageBar.bar, pageHead, table, skills);

  // 嵌入：一个控制台窗口，业务页是窗口里的 iframe；弹窗：外层窗口拆掉（display: contents），两个窗口并排
  const stage = el('div', 'flow-stage');
  const hostWin = el('div', 'flow-host');
  const hostBody = el('div', 'flow-hostbody');
  hostBody.append(chat, lane, page);
  hostWin.append(winbar(t('MindWire 控制台', 'MindWire console'), 'mindwire/').bar, hostBody);
  stage.append(hostWin);
  // 接入方式切换：和控制台上「嵌入到本页 / 弹窗打开」两个按钮对应
  const modes = el('div', 'flow-modes');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', t('接入方式', 'How it connects'));
  const modeButtons = new Map<Mode, HTMLButtonElement>();
  for (const m of Object.keys(MODES) as Mode[]) {
    const b = el('button', 'flow-mode', MODES[m].label);
    b.type = 'button';
    b.onclick = () => setMode(m);
    modes.append(b);
    modeButtons.set(m, b);
  }
  const caption = el('p', 'flow-caption');
  caption.setAttribute('aria-live', 'polite');
  const controls = el('div', 'flow-controls');
  const toggle = el('button', 'flow-btn', t('暂停', 'Pause'));
  toggle.type = 'button';
  controls.append(caption, toggle);
  root.append(summary, modes, stage, controls);
  host.append(root);

  // ---------- 小动作 ----------
  const say = (who: 'user' | 'bot', text: string) => {
    const bubble = el('div', `flow-msg flow-${who}`, text);
    chatBody.append(bubble);
    return bubble;
  };
  const chip = (text: string) => {
    const node = el('div', 'flow-chip flow-running', text);
    chatBody.append(node);
    return { done: () => node.classList.remove('flow-running') };
  };
  const send = (from: Side, type: string, detail = '') => {
    const item = el('li', `flow-pkt flow-from-${from}`);
    item.append(el('span', 'flow-arrow', from === 'agent' ? '→' : '←'), el('code', 'flow-type', type));
    if (detail) item.append(el('span', 'flow-detail', detail));
    log.append(item);
    while (log.children.length > 6) log.firstElementChild!.remove();
    (from === 'agent' ? page : chat).classList.add('flow-hit');
    window.setTimeout(() => (from === 'agent' ? page : chat).classList.remove('flow-hit'), 450);
  };
  const mark = (ids: string[], className: string, on = true) => { for (const id of ids) rows.get(id)!.row.classList.toggle(className, on); };
  const setStatus = (id: string, text: string) => {
    const r = rows.get(id)!;
    r.status.textContent = text;
    r.status.dataset.s = text;
  };

  const reset = () => {
    chatBody.replaceChildren();
    log.replaceChildren();
    skills.replaceChildren();
    caption.textContent = '';
    for (const ticket of TICKETS) { setStatus(ticket.id, ticket.status); mark([ticket.id], 'flow-scan', false); mark([ticket.id], 'flow-done', false); }
    // 弹窗模式开场时弹窗还没打开
    page.classList.toggle('flow-closed', mode === 'popup');
  };

  let mode: Mode = 'embed';

  let approve: HTMLButtonElement | null = null;
  let listing: { done: () => void } | null = null;
  type Step = { at: number; caption?: string; run: () => void };
  const register = () => {
    page.classList.remove('flow-closed');
    send('page', 'ready', `bizId=tickets → ${MODES[mode].peer}`);
    for (const s of ['tickets.list', 'tickets.close']) skills.append(el('code', 'flow-skill', s));
  };
  // 开场：嵌入时控制台直接把页面放进 iframe；弹窗要用户先点一下（浏览器只允许用户手势弹窗）
  const opening = (): Step[] => mode === 'embed'
    ? [{ at: 0, caption: t('控制台把业务页嵌进 iframe；页面加载 page-sdk，向 parent 发 ready 登记技能', 'The console embeds the business page in an iframe; the page loads page-sdk and sends ready to its parent to register skills'), run: () => { reset(); register(); } }]
    : [
        { at: 0, caption: t('用户点「弹窗打开」：浏览器只允许用户点击时弹窗', 'The user clicks Open in popup: browsers only open popups on a user click'), run: () => { reset(); } },
        { at: 1100, caption: t('业务页在新窗口里加载 page-sdk，向 opener 发 ready 登记技能', 'The business page loads page-sdk in the new window and sends ready to its opener to register skills'), run: register },
      ];
  const OFFSET: Record<Mode, number> = { embed: 0, popup: 1100 };
  const ending: Record<Mode, string> = {
    embed : t('同一个窗口里直接通信，不经过服务端。前提是业务页允许被嵌（X-Frame-Options / frame-ancestors）', 'Direct talk inside one window, no server in between. The business page must allow embedding (X-Frame-Options / frame-ancestors)'),
    popup : t('两个窗口靠 opener 引用直接通信，不经过服务端。业务页不让嵌、或要整屏操作时用这种', 'Two windows talk directly through the opener reference, no server in between. Use it when the page cannot be embedded or needs the full screen'),
  };
  const scriptFor = (): Step[] => [...opening(), ...[
    { at: 1400, caption: t('用户在智能体窗口里提问', 'The user asks in the agent window'), run: () => { say('user', t('把已经修复的工单关掉', 'Close the tickets that are fixed')); } },
    { at: 2400, caption: t('每轮开始前，智能体重新拉一遍技能清单和页面状态', 'Each turn starts with the agent fetching the skill list and page state'), run: () => { send('agent', 'list_tools'); } },
    { at: 3100, run: () => { send('page', 'reply', t('2 个技能 · 状态', '2 skills · state')); } },
    { at: 4000, caption: t('读操作直接在页面里执行，用的是页面自己的登录态', 'Reads run right in the page, with the page\'s own login session'), run: () => {
      listing = chip('tickets · list');
      send('agent', 'invoke', 'list');
      mark(TICKETS.map((ticket) => ticket.id), 'flow-scan');
    } },
    { at: 4900, run: () => { send('page', 'reply', t('3 张工单', '3 tickets')); mark(TICKETS.map((ticket) => ticket.id), 'flow-scan', false); listing?.done(); } },
    { at: 6000, caption: t('写操作先回到智能体窗口，由用户审批', 'Writes go back to the agent window for the user to approve'), run: () => {
      chip('tickets · close T-102');
      send('agent', 'invoke', 'close T-102');
      mark(['T-102'], 'flow-scan');
    } },
    { at: 6900, run: () => {
      send('page', 'confirm', t('关闭 T-102？', 'Close T-102?'));
      const card = el('div', 'flow-card');
      card.append(el('b', '', t('关闭工单 T-102', 'Close ticket T-102')), el('span', '', t('导出按钮无响应', 'Export button does nothing')));
      approve = el('button', 'flow-approve', t('确认', 'Approve'));
      approve.type = 'button';
      approve.tabIndex = -1;
      card.append(approve);
      chatBody.append(card);
    } },
    { at: 8300, caption: t('只有发起调用的智能体窗口能确认，页面脚本伪造不出来', 'Only the agent window that made the call can approve; page scripts cannot fake it'), run: () => {
      approve?.classList.add('flow-pressed');
      send('agent', 'confirm_result', t('同意', 'approved'));
      // 审批完收成一行，给后面的回复腾地方
      window.setTimeout(() => {
        const card = approve?.closest('.flow-card');
        if (card) card.replaceWith(el('div', 'flow-chip flow-approved', t('用户已确认：关闭 T-102', 'Approved: close T-102')));
      }, 500);
    } },
    { at: 9100, caption: t('页面执行写操作，回执带上落地状态', 'The page runs the write; the reply says whether it landed'), run: () => {
      setStatus('T-102', t('已关闭', 'Closed'));
      mark(['T-102'], 'flow-scan', false);
      mark(['T-102'], 'flow-done');
      send('page', 'reply', 'committed');
    } },
    { at: 10100, run: () => { say('bot', t('已关闭 T-102。另外两张还在处理中，没有动。', 'Closed T-102. The other two are still in progress, left alone.')); } },
    { at: 11300, caption: ending[mode], run: () => {} },
  ].map((step) => ({ ...step, at: step.at + OFFSET[mode] }))];
  const loopMs = () => 14500 + OFFSET[mode];

  // 播放：可见时才走；用户暂停、标签页隐藏、卡片收起都会停
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timers: number[] = [];
  let paused = false;
  let visible = true;
  const stop = () => { for (const timer of timers) clearTimeout(timer); timers = []; };
  const play = () => {
    stop();
    if (paused || !visible || !root.open || document.hidden) return;
    for (const step of scriptFor()) {
      timers.push(window.setTimeout(() => {
        if (step.caption) caption.textContent = step.caption;
        step.run();
        chatBody.scrollTop = chatBody.scrollHeight;
      }, step.at));
    }
    timers.push(window.setTimeout(play, loopMs()));
  };
  const lastFrame = () => { stop(); for (const step of scriptFor()) { if (step.caption) caption.textContent = step.caption; step.run(); } };
  function setMode(next: Mode) {
    mode = next;
    root.dataset.mode = next;
    laneHead.textContent = `postMessage · ${MODES[next].lane}`;
    pageBar.address.textContent = MODES[next].addr;
    for (const [m, b] of modeButtons) b.setAttribute('aria-pressed', String(m === next));
    reset();
    if (reduced) lastFrame(); else play();
  }
  toggle.onclick = () => {
    paused = !paused;
    toggle.textContent = paused ? t('播放', 'Play') : t('暂停', 'Pause');
    play();
  };
  const onVisibility = () => { if (document.hidden) stop(); else play(); };
  document.addEventListener('visibilitychange', onVisibility);
  root.addEventListener('toggle', () => { if (root.open) play(); else stop(); });
  const io = new IntersectionObserver(([entry]) => {
    const now = !!entry?.isIntersecting;
    if (now === visible) return;
    visible = now;
    if (visible) play(); else stop();
  });
  io.observe(stage);

  // 减弱动态效果：不自动循环，停在完整的最后一帧
  if (reduced) {
    paused = true;
    toggle.textContent = t('播放', 'Play');
  }
  setMode('embed');

  return () => { stop(); io.disconnect(); document.removeEventListener('visibilitychange', onVisibility); root.remove(); };
}
