const FRAME = '#container';
const getDoc = () => { try { return document.querySelector(FRAME)?.contentDocument || null; } catch { return null; } };
const vis = (d, el) => {
  if (!el) return false;
  const w = d.defaultView || window;
  const cs = w.getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length > 0;
};
const cells = (d) => [...d.querySelectorAll('div.cell')].filter((c) => c.querySelector('.question'));
const current = (d) => cells(d).find((c) => vis(d, c)) || cells(d)[0] || null;
// 交卷后部分单元测验的 iframe 会立刻跳到结束页(end.html)，此时页内没有题目/选项/解析
const isEndPage = (d) => {
  if (!d) return false;
  const p = (d.location?.pathname || '').split('/').pop() || '';
  if (/^end\.html?$/i.test(p)) return true;
  if (cells(d).length || d.querySelector('video')) return false;
  return /结束|已完成|完成学习|返回课程|再学一次/.test((d.body?.textContent || '').slice(0, 2000));
};
// 解析按钮：交卷后页面是 #btn_view_analysis；交卷后跳 end.html 再重新打开单元测验时落在起始页(start-r.html)，按钮 id 是 #analysis
const analysisBtn = (d) => {
  if (!d) return null;
  const b1 = d.querySelector('#btn_view_analysis');
  if (b1 && vis(d, b1)) return b1;
  const b2 = d.querySelector('#analysis');
  if (b2 && vis(d, b2)) return b2;
  return [...d.querySelectorAll('button, .btn, a')].find((x) => vis(d, x) && /^查看解析$/.test((x.textContent || '').replace(/\s+/g, ' ').trim())) || null;
};
const letter = (s) => ((String(s || '').trim().match(/^([A-Za-z])/) || [])[1] || '').toUpperCase();
const SEL = /(^|[\s-])(active|selected|checked|cur|current|on)([\s-]|$)/;
const picked = (li) => {
  if (li.querySelector('input:checked, input[checked]')) return true;
  if (li.getAttribute('aria-selected') === 'true') return true;
  return [li, ...li.querySelectorAll('*')].some((e) => SEL.test(typeof e.className === 'string' ? e.className : ''));
};
const resultPage = d => !!d && (/\/start-r\.html?$/i.test(d.location?.pathname || '') || vis(d,d.querySelector('#youScore')));
const review = d => !!d && (resultPage(d) || !!analysisBlock(d) || /退出解析|退出回顾/.test(d.querySelector('#btn_submit')?.textContent || '') || !!analysisBtn(d) || /正确答案[：:]/.test(current(d)?.innerText || ''));
const reviewError = '当前为解析回顾页，作答无效，请先 restart_quiz';
const grade = d => {
  const number = sel => { const s = d?.querySelector(sel)?.innerText?.match(/\d+(?:\.\d+)?/); return s ? Number(s[0]) : null; };
  const cover = d?.querySelector('.exam-cover')?.innerText || '';
  const score = number('#youScore') ?? Number(cover.match(/^\s*(\d+(?:\.\d+)?)\s*分/)?.[1] ?? NaN);
  const passScore = number('#formScore') ?? Number(cover.match(/及格\s*\/\s*满分\s*(\d+(?:\.\d+)?)/)?.[1] ?? NaN);
  const cur = chapterInfo().cur, status = cur?.isQuiz ? cur.status : 'unknown';
  const numeric = Number.isFinite(score) && Number.isFinite(passScore);
  const passed = numeric ? score >= passScore : status === 'unknown' ? null : status === 'done';
  return { score: Number.isFinite(score) ? score : null, passScore: Number.isFinite(passScore) ? passScore : null, passed, status, passedSource: numeric ? 'score' : passed == null ? null : 'chapter' }; 
};
const read = (d) => {
  if (!d) return null;
  const cell = current(d);
  if (!cell) return null;
  const q = cell.querySelector('.question');
  const ul = cell.querySelector('ul.option, .option');
  const options = ul ? [...ul.querySelectorAll('li')].map((li, i) => ({
    no: i + 1,
    label: letter(li.textContent) || String.fromCharCode(65 + i),
    text: (li.textContent || '').replace(/\s+/g, ' ').trim(),
    selected: picked(li),
  })) : [];
  let progress = '';
  for (const el of d.querySelectorAll('body *')) {
    const t = (el.textContent || '').trim();
    if (/^\d+\s*\/\s*\d+$/.test(t) && vis(d, el)) { progress = t.replace(/\s/g, ''); break; }
  }
  const btn = d.querySelector('#btn_view_analysis');
  const body = d.body.innerText || '', list = cells(d);
  const [pos, count] = progress.split('/').map(Number);
  const index = Number(q?.textContent?.match(/^\s*第?\s*(\d+)\s*[题.．、]/)?.[1]) || pos || (list.length > 1 ? list.indexOf(cell)+1 : null);
  const next = d.querySelector('#btn_next');
  const last = next && (!vis(d,next) || next.disabled || next.classList.contains('disabled')) && (vis(d,d.querySelector('#btn_submit')) || !!analysisBtn(d));
  const total = count || Number(body.match(/共\s*(\d+)\s*(?:道)?题/)?.[1]) || (list.length > 1 ? list.length : last ? index : null);
  const reviewing = review(d);
  return {
    questionIndex: index, totalQuestions: total, reviewing, editable: !reviewing,
    selectionSource: reviewing ? '历史界面标记，非提交记录，以解析我的回答为准' : '当前界面选择',
    question: (q?.textContent || '').replace(/\s+/g, ' ').trim(),
    options,
    chosen: options.filter((o) => o.selected).map((o) => o.label),
    progress: `${index ?? '?'}/${total ?? '?'}`,
    renderedQuestions: list.length, cellTotal: list.length, // 仅当前 DOM
    canViewAnalysis: !!btn && vis(d, btn),
  };
};
const click = async (d, el) => {
  const w = d.defaultView;
  try { el.scrollIntoView({ block: 'center' }); } catch {}
  for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new w.MouseEvent(t, { bubbles: true, cancelable: true, view: w }));
  await new Promise((r) => setTimeout(r, 350));
};
const pickOption = async (d, li) => {
  const w = d.defaultView || window;
  const input = li.querySelector('input[type="radio"], input[type="checkbox"], input');
  const label = li.querySelector('label') || li;
  if (input) { try { input.click(); } catch {} }
  if (!picked(li)) {
    try { label.scrollIntoView({ block: 'center' }); } catch {}
    for (const t of ['mousedown', 'mouseup', 'click']) label.dispatchEvent(new w.MouseEvent(t, { bubbles: true, cancelable: true, view: w }));
    await new Promise((r) => setTimeout(r, 200));
  }
  if (input && !picked(li)) {
    input.checked = true;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
  }
  await new Promise((r) => setTimeout(r, 250));
  return picked(li);
};
const choose = async (d, raw) => {
  const cell = current(d);
  const ul = cell?.querySelector('ul.option, .option');
  if (!ul) {
    if (isEndPage(d)) return { ok: false, error: '当前 iframe 已跳到结束页(end.html)，页面里没有题目和选项列表（交卷后会自动跳转）；请先重新进入该单元测验再作答' };
    return { ok: false, error: '当前题目未找到选项列表' };
  }
  const lis = [...ul.querySelectorAll('li')];
  const key = String(raw || '').trim().toUpperCase();
  const idx = /^\d+$/.test(key) ? Number(key) - 1 : key.charCodeAt(0) - 65;
  if (!(idx >= 0 && idx < lis.length)) return { ok: false, error: `选项超出范围(共 ${lis.length} 项): ${raw}` };
  if (!picked(lis[idx])) await pickOption(d, lis[idx]);
  const st = read(d);
  return { ok: true, data: { question: st.question, picked: st.chosen } };
};

// 交卷前核对：整份试卷是否每题都已作答（分页答题会逐题翻页核对，核对完回到原题）
const surveyAnswers = async (d, maxMs = 15000) => {
  const t0 = Date.now();
  const st0 = read(d);
  const m = String(st0?.progress || '').match(/^(\d+)\s*\/\s*(\d+)$/);
  if (cells(d).length > 1 && (!m || cells(d).length === Number(m[2]))) {
    const list = cells(d).map((c, i) => {
      const q = (c.querySelector('.question')?.textContent || '').replace(/\s+/g, ' ').trim();
      const ul = c.querySelector('ul.option, .option');
      const ok = !!ul && [...ul.querySelectorAll('li')].some((li) => picked(li));
      return { no: i + 1, question: q, answered: ok };
    });
    return { total: list.length, checked: list.length, unanswered: list.filter((x) => !x.answered), unreachable: [] };
  }
  let total = m ? Number(m[2]) : 0;
  if (!total && !st0?.questionIndex) return { total: null, checked: 0, unanswered: [], unreachable: [], incomplete: true };
  const curNo = st0.questionIndex;
  const prev = d.querySelector('#btn_prev');
  const next = d.querySelector('#btn_next');
  const map = new Map();
  const noOf = (s) => Number((String(s?.progress || '').match(/^(\d+)\s*\//) || [])[1] || 0);
  const rec = () => {
    const s = read(d);
    if (!s) return 0;
    const no = noOf(s) || (map.size + 1);
    if (!map.has(no)) map.set(no, { no, question: s.question, answered: s.chosen.length > 0, chosen: s.chosen });
    return no;
  };
  let at = rec() || curNo;
  while (prev && vis(d, prev) && at > 1 && Date.now() - t0 < maxMs) {
    await click(d, prev);
    const na = rec();
    if (!na || na >= at) break;
    at = na;
  }
  while ((!total || at < total) && Date.now() - t0 < maxMs) {
    const forward = d.querySelector('#btn_next');
    if (!vis(d, forward) || forward.disabled || forward.classList.contains('disabled')) {
      if (!total && vis(d,d.querySelector('#btn_submit'))) total = at;
      break;
    }
    await click(d, forward);
    const na = rec();
    if (!na || na <= at) break;
    at = na;
  }
  if (!total) return { total: null, checked: map.size, unanswered: [], unreachable: [], incomplete: true };
  let guard = 0;
  while (at !== curNo && guard++ < total + 3 && Date.now() - t0 < maxMs + 6000) {
    const b = at > curNo ? prev : next;
    if (!b || !vis(d, b)) break;
    await click(d, b);
    const na = noOf(read(d));
    if (!na || na === at) break;
    at = na;
  }
  const list = [...map.values()].sort((a, b) => a.no - b.no);
  // 有些单元测验翻页会跳题（如 1 ↔ 3），中间题号永远到不了：记为 unreachable，默认拒绝交卷
  const seen = new Set(list.map((x) => x.no));
  const unreachable = [];
  for (let n = 1; n <= (total || list.length); n++) if (!seen.has(n)) unreachable.push(n);
  return { total: total || list.length, checked: list.length, unanswered: list.filter((x) => !x.answered), unreachable };
};

const collectAnswers = async (d, details = false) => {
  const entry = (question, answer, text) => {
    if (!details) return { question, answer };
    const mine = text.match(/我的(?:回答|答案|作答)\s*[：:]\s*([A-Za-z]+|未作答|未答|未选择)/)?.[1];
    return { question, answer, myAnswer: mine?.toUpperCase() ?? null };
  };
  const grab = () => cells(d).map((c) => {
    const text = (c.textContent || '').replace(/\s+/g, ' ').trim();
    const q = (c.querySelector('.question')?.textContent || '').replace(/\s+/g, ' ').trim();
    const answer = ((text.match(/正确答案[：:]\s*([A-Za-z]+)/) || [])[1] || '').toUpperCase();
    return entry(q, answer, text);
  }).filter((x) => x.question && x.answer);
  let list = grab();
  if (list.length && (!details || cells(d).length > 1)) return list;
  // #que-content 每次只渲染一道题，不能用 cell 数量推断总题数。
  const deadline = Date.now() + 9500;
  const seen = new Map();
  const title = () => current(d)?.querySelector('.question')?.textContent.replace(/\s+/g, ' ').trim() || '';
  const turn = async (selector) => {
    const b = d.querySelector(selector), before = title();
    if (!vis(d, b) || b.disabled || Date.now() >= deadline) return false;
    await click(d, b);
    const until = Math.min(deadline, Date.now() + 1300);
    do {
      d = getDoc() || d;
      if (title() && title() !== before && ansOf(d)) return true;
      await new Promise(r => setTimeout(r, 100));
    } while (Date.now() < until);
    return false;
  };
  const back = new Set();
  while (!/^1\s*[.、．]/.test(title()) && !back.has(title())) {
    back.add(title());
    if (!await turn('#btn_prev')) break;
  }
  do {
    const question = title(), answer = ansOf(d);
    if (!question || !answer || seen.has(question)) break;
    seen.set(question, entry(question, answer, analysisBlock(d)?.textContent || current(d)?.textContent || '')); 
    const [n, total] = (read(d)?.progress || '').split('/').map(Number);
    if (total && n >= total) break;
  } while (await turn('#btn_next'));
  return [...seen.values()];
};

// 进入解析模式：重新打开单元测验后先落在起始页，点 #analysis（“查看解析”）进入答题回顾页；
// 此时“正确答案”还没显示，需要翻到最后一题点 #btn_view_analysis（“作答完成”）才会展示解析
// 答题回顾页里解析不在题目单元格内，而在独立的 #con-analysis 块里（如“正确答案：B 我的回答：B”），只显示当前题
const analysisBlock = (d) => {
  const b = d?.querySelector('#con-analysis');
  return b && vis(d, b) && /正确答案[：:]/.test(b.textContent || '') ? b : null;
};
const hasAnswerText = (d) => !!analysisBlock(d) || /正确答案[：:]/.test(current(d)?.textContent || '');
const ansOf = (d) => {
  const src = (analysisBlock(d)?.textContent || '') + ' ' + (current(d)?.textContent || '');
  return ((src.match(/正确答案[：:]\s*([A-Za-z]+)/) || [])[1] || '').toUpperCase();
};
const enterAnalysis = async (d) => {
  const deadline = Date.now() + 11500;
  let reopened = false, acted = false, finishing = false;
  const clicked = new WeakSet(), advanced = new Set();
  while (Date.now() < deadline) {
    d = getDoc();
    if (d && ansOf(d) && current(d)) return { reopened, analysisState: acted ? 'entered' : 'already' };
    const btn = analysisBtn(d);
    if (btn && !clicked.has(btn) && !finishing) {
      clicked.add(btn);
      acted = true;
      finishing = btn.id === 'btn_view_analysis';
      await click(d, btn);
      continue;
    }
    if (d && !btn && !reopened && isEndPage(d)) {
      reopened = true;
      acted = true;
      finishing = false;
      advanced.clear();
      await reopenQuiz(3500);
      continue;
    }
    const q = d && current(d)?.querySelector('.question')?.textContent;
    const next = d?.querySelector('#btn_next');
    const submit = d?.querySelector('#btn_submit');
    const reviewing = /退出解析/.test(submit?.textContent || '');
    if (q && !finishing && !reviewing && !advanced.has(q) && vis(d, next) && !next.disabled && !(vis(d, submit) && /交卷|提交/.test(submit.textContent))) {
      advanced.add(q);
      acted = true;
      await click(d, next);
      continue;
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return { reopened, analysisState: 'no_answer_text' };
};

const SEC_SEL = '#list_chapter .cell.section';
const sections = () => [...document.querySelectorAll(SEC_SEL)].map((el, i) => {
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  const name = (el.querySelector('.text')?.textContent || text).replace(/\s+/g, ' ').trim();
  const status = el.classList.contains('learnDone') ? 'done' : el.classList.contains('noLearnDone') ? 'undone' : 'unknown';
  return { i, el, name, isQuiz: /单元测验/.test(text), status, active: el.classList.contains('active'), locked: vis(document, el.querySelector('i.chapter-lock')) };
});
const brief = (s) => (s ? { index: s.i + 1, name: s.name, type: s.isQuiz ? 'quiz' : 'video', status: s.status, locked: !!s.locked } : null);
const chapterInfo = () => {
  const list = sections();
  const cur = list.find((s) => s.active) || null;
  const nxt = cur ? list.slice(cur.i + 1).find((s) => !s.locked) || null : null;
  return { list, cur, nxt, total: list.length };
};
const videoState = () => {
  const d = getDoc();
  if (!d) return { frame: false, hasVideo: false, ended: true };
  const v = d.querySelector('video');
  if (!v) return { frame: true, hasVideo: false, ended: true, page: (d.location?.pathname || '').split('/').pop() || '' };
  const dur = Math.round(v.duration || 0);
  const t = Math.round(v.currentTime || 0);
  return { frame: true, hasVideo: true, paused: !!v.paused, ended: !!v.ended, muted: !!v.muted, currentTime: t, duration: dur, progress: dur ? +(t / dur).toFixed(3) : 0, endedOrNear: !!v.ended || (dur > 0 && dur - t <= 2) };
};
const openSection = async (el) => {
  const w = window;
  try { el.scrollIntoView({ block: 'center' }); } catch {}
  const node = el.querySelector('.text') || el;
  for (const t of ['mousedown', 'mouseup', 'click']) node.dispatchEvent(new w.MouseEvent(t, { bubbles: true, cancelable: true, view: w }));
  await new Promise((r) => setTimeout(r, 1200));
};
// 交卷后 iframe 跳到结束页(end.html)时，尝试从章节列表重新打开当前单元测验，便于查看解析
const reopenQuiz = async (maxMs = 8000) => {
  const q = sections().find((s) => s.isQuiz && s.active);
  if (!q) return false;
  await openSection(q.el);
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const nd = getDoc();
    if (nd && (cells(nd).length || analysisBtn(nd))) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
};
const setMute = (on) => {
  const d = getDoc();
  const v = d?.querySelector('video');
  if (!v) return null;
  try { v.muted = !!on; v.defaultMuted = !!on; } catch {}
  try { v.dispatchEvent(new (d.defaultView || window).Event('volumechange', { bubbles: true })); } catch {}
  return v;
};
const startVideo = async (mute) => {
  const d = getDoc();
  const v = d?.querySelector('video');
  if (!v) return null;
  if (String(mute || '').trim() === '1' && !v.muted) setMute(true);
  if (v.paused && !v.ended) {
    try { await v.play(); } catch {}
    if (v.paused && String(mute || '').trim() === '1') { try { v.muted = true; await v.play(); } catch {} }
  }
  return v;
};
const jumpByStatus = async (params) => {
  const info = chapterInfo();
  if (!info.cur) return { ok: false, error: '未在章节列表(#list_chapter)中找到当前章节，请确认课程目录已加载' };
  const force = String(params?.force || '').trim() === '1';
  const base = { current: brief(info.cur), next: brief(info.nxt), video: videoState(), totalSections: info.total };
  if (info.cur.status !== 'done' && !force) {
    return { ok: true, data: { ...base, jumped: false, action: 'stay', reason: `当前章节「${info.cur.name}」学习状态未完成，先不跳转；请继续观看或重播本节` } };
  }
  if (!info.nxt) return { ok: true, data: { ...base, jumped: false, action: 'end', reason: '已经是最后一个章节，没有下一节可跳转' } };
  const target = brief(info.nxt);
  await openSection(info.nxt.el);
  const after = chapterInfo();
  return { ok: true, data: { ...base, jumped: true, action: info.nxt.isQuiz ? 'next_quiz' : 'next_section', target, after: brief(after.cur) } };
};

const waitVideoEnd = (d, ms) => new Promise((resolve) => {
  const v = d.querySelector('video');
  if (!v) return resolve('no_video');
  const dur0 = Number(v.duration) || 0;
  const t0v = Number(v.currentTime) || 0;
  if (v.ended || (dur0 > 0 && dur0 - t0v <= 1.5)) return resolve('ended');
  let done = false;
  let timer = null;
  let obs = null;
  const finish = (reason) => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    v.removeEventListener('ended', onEnded);
    v.removeEventListener('timeupdate', onTime);
    try { obs && obs.disconnect(); } catch {}
    resolve(reason);
  };
  const onEnded = () => finish('ended');
  const onTime = () => {
    const dur = Number(v.duration) || 0;
    const t = Number(v.currentTime) || 0;
    if (dur > 0 && dur - t <= 1.5) finish('near_end');
  };
  v.addEventListener('ended', onEnded);
  v.addEventListener('timeupdate', onTime);
  timer = setTimeout(() => finish('timeout'), Math.max(1000, ms));
  try {
    const w = d.defaultView || window;
    obs = new w.MutationObserver(() => { if (!v.isConnected) finish('video_removed'); });
    if (d.body) obs.observe(d.body, { childList: true, subtree: true });
  } catch {}
});

const AUTO_KEY = '__mwAutoChain__';
const autoCtl = () => { try { return window[AUTO_KEY] || null; } catch { return null; } };
// 自动连播全程事件驱动：不再使用 Worker 心跳或 setInterval 轮询，改由 video 事件 / 章节列表 DOM 变化 / 页面可见性事件触发调度。
const startAutoChain = (opts = {}) => {
  const prev = autoCtl();
  if (prev?.alive && prev.st?.on && prev.guardVersion === 3) { prev.patch(opts); return prev; }
  if (prev?.alive) prev.stop('更新失焦恢复监听');
  const st = {
    alive: true, on: true, mute: opts.mute !== false, force: !!opts.force,
    jumps: 0, logs: [], stopReason: '', startedAt: Date.now(),
    pendingSince: 0, pausedSince: 0, busy: false, resumes: 0, focusResumes: 0, heartbeat: '', waitTimer: null,
    jumpedFrom: -1, jumpAt: 0,
    notifyFn: typeof opts.notify === 'function' ? opts.notify : null,
  };
  const log = (m) => { st.logs.unshift(`${new Date().toLocaleTimeString()} ${m}`); if (st.logs.length > 12) st.logs.pop(); };
  // 单次工具调用内的事件驱动等待：让 auto_play 一次调用就等到“跳转完成”或“连播停止”，避免智能体反复轮询 auto_play_status。
  const waiters = [];
  const flush = (ev) => { while (waiters.length) { try { waiters.shift()(ev); } catch {} } };
  // 长任务通知：本次调用没有在等（waitSeconds=0，已立即返回）时，跳转/停止后主动用 ctx.notify 通知智能体，无需轮询
  const fire = (name, data) => {
    if (waiters.length) return;
    try { st.notifyFn && st.notifyFn(name, data); } catch {}
  };
  const stop = (reason) => {
    if (!st.on) return;
    st.on = false;
    clearTimeout(retryTimer);
    st.stopReason = reason || '已停止';
    log('停止：' + st.stopReason);
    const hadWaiter = waiters.length > 0;
    flush('stop');
    if (!hadWaiter) {
      const infoStop = chapterInfo();
      fire('auto_play_stopped', { reason: st.stopReason, jumps: st.jumps, running: false, stoppedAt: Date.now(), current: brief(infoStop.cur), next: brief(infoStop.nxt), video: videoState() });
    }
  };
  let watched = null;
  let boundDoc = null;
  let mo = null;
  const lostFocus = () => {
    try { return !!document.hidden || !!(boundDoc && boundDoc.hidden) || !document.hasFocus(); } catch { return false; }
  };
  const onEnded = () => { if (!st.pendingSince) st.pendingSince = Date.now(); if (st.on) tick(); };
  const onTime = () => {
    const v = watched;
    if (!v || st.pendingSince) return;
    const dur = Number(v.duration) || 0;
    const t = Number(v.currentTime) || 0;
    if (dur > 0 && dur - t <= 1.5) { st.pendingSince = Date.now(); if (st.on) tick(); }
  };
  // blur 可能早于 hasFocus 更新，pause 也可能在页面隐藏前触发。
  let blurUntil = 0, retryTimer = null;
  const background = () => lostFocus() || Date.now() < blurUntil;
  const recover = (why) => {
    clearTimeout(retryTimer);
    const v = watched;
    if (!st.on || !v || v.ended) return;
    const attempt = (delay) => {
      if (!st.on || watched !== v || !v.isConnected || v.ended || !background()) return;
      if (v.paused) resumeIfPaused(why);
      if (v.paused || delay < 1600) retryTimer = setTimeout(() => attempt(Math.min(delay * 2, 5000)), delay);
    };
    attempt(100);
  };
  const resumeIfPaused = (why) => {
    if (!st.on) return;
    const vv = watched || getDoc()?.querySelector('video') || null;
    if (!vv || !vv.paused || vv.ended) return;
    startVideo(st.mute ? '1' : '0').then(() => {
      if (vv.paused || vv.ended) return;
      st.resumes += 1;
      st.focusResumes += 1;
      st.pausedSince = 0;
      log(`失焦/切后台导致播放中断，已自动恢复播放（${why || 'pause'}）`);
    }).catch(() => {});
  };
  const onPause = () => {
    const v = watched;
    if (!v || !st.on) return;
    if (v.ended) { onEnded(); return; }
    st.pausedSince = st.pausedSince || Date.now();
    if (background()) recover('pause');
  };
  const onPlay = () => { st.pausedSince = 0; };
  const watch = (v) => {
    if (v === watched) return;
    if (watched) {
      watched.removeEventListener('ended', onEnded);
      watched.removeEventListener('timeupdate', onTime);
      watched.removeEventListener('pause', onPause, true);
      watched.removeEventListener('play', onPlay);
      watched.removeEventListener('playing', onPlay);
    }
    watched = v;
    if (v) {
      v.addEventListener('ended', onEnded);
      v.addEventListener('timeupdate', onTime);
      v.addEventListener('pause', onPause, true);
      v.addEventListener('play', onPlay);
      v.addEventListener('playing', onPlay);
    }
  };
  const kick = () => { if (st.on) tick(); };
  const onFocusBack = () => { blurUntil = 0; kick(); resumeIfPaused('focus'); };
  const onBlurBack = () => { blurUntil = Date.now() + 1500; recover('blur'); };
  const onVisible = () => {
    kick();
    if (document.hidden || boundDoc?.hidden) return recover('hidden');
    if (!document.hidden) { resumeIfPaused('visibilitychange'); setTimeout(() => resumeIfPaused('visible'), 300); }
  };
  let listMo = null;
  let kickTimer = null;
  const kickSoon = () => {
    if (kickTimer) return;
    kickTimer = setTimeout(() => { kickTimer = null; kick(); }, 300);
  };
  const bindList = () => {
    if (listMo) return;
    const host = document.querySelector('#list_chapter');
    if (!host) return;
    try {
      listMo = new MutationObserver(() => kickSoon());
      listMo.observe(host, { attributes: true, attributeFilter: ['class', 'style'], subtree: true, childList: true });
    } catch {}
  };
  const frame = document.querySelector(FRAME);
  const onFrameLoad = () => { bindDoc(getDoc()); kick(); };
  try { if (frame) frame.addEventListener('load', onFrameLoad); } catch {}
  const bindDoc = (d) => {
    if (!d || d === boundDoc) return;
    boundDoc = d;
    try {
      d.addEventListener('visibilitychange', onVisible);
      const w = d.defaultView;
      if (w) { w.addEventListener('focus', onFocusBack); w.addEventListener('pageshow', onFocusBack); w.addEventListener('blur', onBlurBack); }
      if (mo) { try { mo.disconnect(); } catch {} }
      mo = new (d.defaultView || window).MutationObserver(() => {
        const v = d.querySelector('video');
        if (v !== watched) { watch(v || null); if (v) kick(); }
      });
      if (d.body) mo.observe(d.body, { childList: true, subtree: true });
    } catch {}
  };
  const tick = async () => {
    if (!st.on || st.busy) return;
    st.busy = true;
    try {
      const d = getDoc();
      if (!d) return;
      const info = chapterInfo();
      if (!info.cur) return;
      bindDoc(d);
      bindList();
      const v = d.querySelector('video');
      watch(v || null);
      const curDone = info.cur.status === 'done';
      if (curDone) {
        // 学习状态已完成：不管视频有没有播完，都直接跳到下一节测验或视频
        if (st.jumpedFrom === info.cur.i && Date.now() - (st.jumpAt || 0) < 15000) return;
        if (!st.pendingSince) st.pendingSince = Date.now();
      } else {
        if (!v && info.cur.isQuiz) { stop('当前是单元测验，需人工作答'); return; }
        if (v) {
          const dur = Number(v.duration) || 0;
          const t = Number(v.currentTime) || 0;
          const ended = !!v.ended || (dur > 0 && dur - t <= 1.5);
          if (!ended) {
            st.pendingSince = 0;
            if (v.paused) {
              st.pausedSince = st.pausedSince || Date.now();
              if (Date.now() - st.pausedSince > 8000) {
                await startVideo(st.mute ? '1' : '0');
                st.pausedSince = 0;
                log('视频处于暂停，已自动继续播放');
              }
            } else st.pausedSince = 0;
            return;
          }
          if (!st.pendingSince) st.pendingSince = Date.now();
        }
        if (!st.pendingSince) return;
      }
      if (info.cur.status !== 'done' && !st.force) {
        if (Date.now() - st.pendingSince > 180000) { stop('等待学习状态更新超时(180s)'); return; }
        if (!st.waitTimer) {
          st.waitTimer = setTimeout(() => {
            st.waitTimer = null;
            if (st.on && st.pendingSince && Date.now() - st.pendingSince > 180000) stop('等待学习状态更新超时(180s)');
          }, 182000);
        }
        return;
      }
      const res = await jumpByStatus({ force: st.force ? '1' : '' });
      if (!res.ok) { log('跳转失败：' + res.error); stop('跳转失败'); return; }
      if (!res.data.jumped) { stop(res.data.reason || '没有下一项可跳转'); return; }
      st.jumps += 1;
      st.jumpedFrom = info.cur.i;
      st.jumpAt = Date.now();
      st.pendingSince = 0;
      if (st.waitTimer) { clearTimeout(st.waitTimer); st.waitTimer = null; }
      log(`已跳转：${res.data.target?.name || ''}`);
      fire('auto_play_jumped', { action: res.data.action, from: brief(info.cur), target: res.data.target, jumps: st.jumps, muted: st.mute, running: true });
      await new Promise((r) => setTimeout(r, 2500));
      if (st.on) {
        const nd = getDoc();
        bindDoc(nd);
        watch(nd?.querySelector('video') || null);
        await startVideo(st.mute ? '1' : '0');
        log('已开始播放新章节');
        if (st.on) setTimeout(kick, 2500);
      }
      flush('jump');
    } catch (e) {
      log('异常：' + (e?.message || e));
    } finally { st.busy = false; }
  };
  st.heartbeat = 'event-driven';
  const onTopVisible = () => {
    kick();
    if (document.hidden) return recover('topHidden');
    if (!document.hidden) { resumeIfPaused('topVisible'); setTimeout(() => resumeIfPaused('topVisible'), 300); }
  };
  document.addEventListener('visibilitychange', onTopVisible);
  window.addEventListener('focus', onFocusBack);
  window.addEventListener('pageshow', onFocusBack);
  window.addEventListener('blur', onBlurBack);
  const ctl = {
    guardVersion: 3,
    alive: true,
    st,
    patch(o = {}) {
      if (o.mute !== undefined) st.mute = !!o.mute;
      if (o.force !== undefined) st.force = !!o.force;
      if (typeof o.notify === 'function') st.notifyFn = o.notify;
    },
    stop(reason) {
      stop(reason || '手动停止');
      if (st.waitTimer) { clearTimeout(st.waitTimer); st.waitTimer = null; }
      if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; }
      try { listMo && listMo.disconnect(); } catch {}
      listMo = null;
      try { if (frame) frame.removeEventListener('load', onFrameLoad); } catch {}
      document.removeEventListener('visibilitychange', onTopVisible);
      window.removeEventListener('focus', onFocusBack);
      window.removeEventListener('pageshow', onFocusBack);
      window.removeEventListener('blur', onBlurBack);
      if (boundDoc) {
        try {
          boundDoc.removeEventListener('visibilitychange', onVisible);
          const w = boundDoc.defaultView;
          if (w) { w.removeEventListener('focus', onFocusBack); w.removeEventListener('pageshow', onFocusBack); w.removeEventListener('blur', onBlurBack); }
        } catch {}
      }
      try { mo && mo.disconnect(); } catch {}
      if (watched) {
        watched.removeEventListener('ended', onEnded);
        watched.removeEventListener('timeupdate', onTime);
        watched.removeEventListener('pause', onPause, true);
        watched.removeEventListener('play', onPlay);
        watched.removeEventListener('playing', onPlay);
      }
      ctl.alive = false;
    },
    waitFor(ms) {
      return new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => { if (!done) { done = true; resolve('timeout'); } }, Math.max(1000, ms));
        waiters.push((ev) => { if (!done) { done = true; clearTimeout(timer); resolve(ev); } });
      });
    },
    snapshot() {
      return {
        running: st.on, muted: st.mute, force: st.force, jumps: st.jumps,
        stopReason: st.stopReason, runningSeconds: Math.round((Date.now() - st.startedAt) / 1000),
        resumes: st.resumes, focusResumes: st.focusResumes, focusGuard: 'pause/blur/visibilitychange/focus/pageshow 上自动恢复被中断的播放', heartbeat: st.heartbeat, tabHidden: !!document.hidden, logs: [...st.logs],
      };
    },
  };
  window[AUTO_KEY] = ctl;
  log('页面内自动连播已启动（静音=' + st.mute + '）');
  tick();
  return ctl;
};

export default {
  id: 'amac-learning-quiz',
  name: '基金远程培训-单元测验助手',
  description: '测验状态图：start.html 开始 → main.html 答题/翻题/交卷 → end.html 结束 → start-r.html 成绩/重答；start-r → 查看解析 → main 回顾（selected/chosen 仅历史标记，不可编辑）→ restart_quiz 返回成绩页重答。基金从业人员远程培训：读取 iframe 播放器内单元测验的题目、选项与作答状态，支持选择选项、上下翻题、查看解析、交卷与重新答题（交卷前会逐题核对是否所有题目都已作答，未答完不提交、先补答，确实要强制交卷传 force=1）、从解析汇总正确答案，并可按学习状态连续播放视频（播完自动跳到下一节或下一个单元测验），支持对播放器内视频自动静音/取消静音；连续播放改为页面内常驻自动连播器（auto_play 调用一次后由 video 的 ended/timeupdate 事件驱动自动跳下一节，不再靠定时轮询反复调用，省 token；并且 auto_play 支持 waitSeconds 参数，一次调用就能在页面内等到跳转/停止再返回，智能体无需反复轮询 auto_play_status）；页面失去焦点/切到后台时尝试恢复播放：全程事件驱动（video 的 ended/timeupdate/pause 事件、章节列表 DOM 变化、iframe load、visibilitychange/focus/pageshow），已移除 setInterval 与 Worker 心跳等定时轮询；失焦/切后台已做专门处理：监听 video 的 pause 与 window 的 blur/focus/pageshow、document/iframe 的 visibilitychange，被浏览器或站点中断的播放会立即并多次重试恢复，浏览器冻结标签页时可能需要切回页面。',
  scenes: [
    {
      label: '现在学到哪一节了',
      prompt: '先调用 play_status 和 quiz_status，帮我看看当前学的是哪一节、学习状态是否已完成、视频播放到哪儿、下一项是下一节视频还是单元测验；如果当前已经在单元测验里，就顺便把题目、选项和我已经选了什么一起列出来。',
    },
    {
      label: '自动做完当前单元测验',
      prompt: '当前是单元测验：如果还停在“开始答题”页面，先用 start_quiz 点击开始答题，用 quiz_status 读取题目，从首题 next_question 枚举题号和题型，检查每次回执，与 totalQuestions 和已有 answer_key.total 核对，跳题则停。回首题逐题 select_option，多选选齐，不重复选；prev_question 和 next_question 复核每题 chosen 后停在末题；全部答完后才调用 submit_quiz 交卷——submit_quiz 会自动核对整份试卷，若返回“还有 N 道题未作答”，绝不能当作已交卷，必须用 prev_question/next_question 翻回这些题用 select_option 补选后再次调用 submit_quiz，直到真正提交成功；报告 score 和 passed，未通过用 quiz_result 核对错题，不重复提交。',
    },
    {
      label: '核对成绩与错题',
      prompt: '用 quiz_result 查看提交、分数和通过情况，按题号列出我的回答和正确答案，标注未核实的题目，不重答。',
    },
    {
      label: '自动刷课并答题通关',
      prompt: '全自动循环，不用我盯着：第一步用 auto_play（mute=1）启动静音连播长任务（立刻返回，之后等页面的 auto_play_jumped / auto_play_stopped 通知，不要循环调用 auto_play_status 轮询）；收到 auto_play_stopped 且原因是遇到单元测验时，用 start_quiz 进入答题，quiz_status 读题，从首题 next_question 枚举题型和题号核对总数，跳题则停，回首题逐题 select_option 选齐正确项，prev_question 和 next_question 复查每题 chosen 后停在末题，然后才 submit_quiz 交卷（若 submit_quiz 返回还有未作答题目，先用 prev_question/next_question 翻回去补答再交，绝不能在没答完时交卷）；逐次查看回执，禁止重复提交；已提交后看 passed，未知则看 play_status.current.status 的 done/undone，不等刷新、不打开解析。若已通过就直接再次 auto_play（mute=1）继续连播下一段；若没通过，则用 answer_key 拿到正确答案对照表，restart_quiz 重新答题，按答案表逐题 select_option + next_question 到最后一题、确认每题都已选中后再 submit_quiz（若仍提示有未作答题目就先补答），确认通过后再 auto_play（mute=1）继续连播。如此反复，直到通知显示没有下一项（已是最后一节）或我喊停时用 auto_play_stop 收尾，最后汇总每份测验的分数、重答次数、跳过的章节和停止原因。',
    },
  ],
  actions: {
    start_quiz: {
      description: '点击单元测验页面上的“开始答题”按钮(#start)进入答题界面（开始作答/计时）；若已在答题界面则直接返回当前题目状态。',
      sideEffect: 'ui',
      params: {},
      async handler() {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const findStart = () => {
          const b = d.querySelector('#start');
          if (b && vis(d, b)) return b;
          return [...d.querySelectorAll('button, .btn, a')].find((x) => vis(d, x) && /^开始答题$/.test((x.textContent || '').replace(/\s+/g, ' ').trim())) || null;
        };
        const btn = findStart();
        if (!btn) {
          const st = read(d);
          if (st) return { ok: true, data: { started: false, alreadyStarted: true, note: '未找到“开始答题”按钮，当前已在答题界面', state: st } };
          return { ok: false, error: '未找到“开始答题”按钮(#start)，请确认已进入单元测验页面' };
        }
        await click(d, btn);
        const ok = [...d.querySelectorAll('button, .btn, a')].find((b) => vis(d, b) && b !== btn && /^(确定|确认|是)$/.test((b.textContent || '').trim()));
        if (ok) await click(d, ok);
        let st = null;
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 300));
          st = read(getDoc());
          if (st) break;
        }
        return { ok: true, data: { started: true, state: st } };
      },
    },
    quiz_status: {
      description: '读取题目、选项和 questionIndex/totalQuestions；? 为未知，cellTotal 仅为当前渲染数。回顾页 selected/chosen 为历史标记，不能证明提交。',
      sideEffect: 'none',
      params: {},
      handler() {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const st = read(d);
        if (!st && chapterInfo().cur?.isQuiz) {
          const submitted = resultPage(d) || isEndPage(d);
          return { ok:true, data:{ page:d.location.pathname.split('/').pop(), submitted, editable:false, questionIndex:null, totalQuestions:null, progress:'?/?', cellTotal:0, canViewAnalysis:!!analysisBtn(d), ...(submitted ? grade(d) : {}) } };
        }
        if (!st) return { ok: false, error: '当前 iframe 中未找到题目，请确认已进入单元测验' };
        return { ok: true, data: st };
      },
    },
    select_option: {
      description: '按选项字母(A/B/C/D)或序号(1/2/3/4)选择当前题目的答案。',
      sideEffect: 'ui',
      params: { option: '选项字母 A/B/C/D 或序号 1/2/3/4' },
      handler(params) {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        if (review(d) || isEndPage(d)) return {ok:false,error:reviewError};
        return choose(d, params.option);
      },
    },
    next_question: {
      description: '点击“下一题”翻到下一道测验题。',
      sideEffect: 'ui',
      params: {},
      async handler() {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const btn = d.querySelector('#btn_next');
        if (!btn) return { ok: false, error: '未找到“下一题”按钮' };
        await click(d, btn);
        return { ok: true, data: read(d) };
      },
    },
    prev_question: {
      description: '点击“上一题”翻回上一道测验题。',
      sideEffect: 'ui',
      params: {},
      async handler() {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const btn = d.querySelector('#btn_prev');
        if (!btn) return { ok: false, error: '未找到“上一题”按钮' };
        await click(d, btn);
        return { ok: true, data: read(d) };
      },
    },
    view_analysis: {
      description: '交卷后点击“作答完成/查看解析”，返回正确答案与解析文本；若交卷后 iframe 已跳到结束页(end.html)，会先尝试重新打开当前单元测验（重新打开后落在起始页，会自动点“查看解析”进入答题回顾页，并翻到最后一题点“作答完成”等解析显示出来）。',
      sideEffect: 'ui',
      params: {},
      async handler() {
        let d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const { reopened, analysisState } = await enterAnalysis(d);
        d = getDoc() || d;
        const btn = analysisBtn(d);
        const cell = current(d);
        const block = analysisBlock(d);
        const text = ((cell?.textContent || '') + (block ? ' ' + block.textContent : '')).replace(/\s+/g, ' ').trim();
        const answer = ansOf(d);
        const data = { answer, text: text.slice(0, 600), canViewAnalysis: !!btn && vis(d, btn), analysisState };
        if (!answer && analysisState === 'no_answer_text') data.note = '已尝试进入解析页但未读到“正确答案”文本，可能页面还没加载完，可稍后重新调用 view_analysis';
        if (reopened) data.reopenedFromEndPage = true;
        return { ok: true, data };
      },
    },
    answer_key: {
      description: '交卷并显示解析后，汇总各题的正确答案（题干 + 正确选项字母），用于给出“理解题目后的答案”对照表；若交卷后 iframe 已跳到结束页(end.html)，会先尝试重新打开当前单元测验。',
      sideEffect: 'ui',
      params: {},
      async handler() {
        let d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const { reopened } = await enterAnalysis(d);
        d = getDoc() || d;
        const cell = current(d);
        const shown = /正确答案[：:]/.test(cell?.textContent || '') || hasAnswerText(d);
        if (!shown) return { ok: false, error: '当前未显示解析（尚未交卷），请先调用 submit_quiz 交卷后再获取正确答案' };
        const answers = await collectAnswers(d);
        if (!answers.length) return { ok: false, error: '未在解析中读取到“正确答案”文本' };
        const data = { total: answers.length, answers };
        if (reopened) data.reopenedFromEndPage = true;
        return { ok: true, data };
      },
    },
    quiz_result: {
      description:'读取测验成绩和提交状态；已提交时进入解析并逐题汇总我的回答与正确答案，可能切换页面。未展示的分数或回答为 null。',
      sideEffect:'ui', params:{},
      async handler(){
        let d = getDoc();
        if (!d || !chapterInfo().cur?.isQuiz) return {ok:false,error:'当前不是单元测验'};
        const submitted = review(d) || isEndPage(d);
        if (!submitted) return {ok:true,data:{submitted:false,score:null,passed:null,totalQuestions:read(d)?.totalQuestions ?? null,answers:[],complete:false}};
        if (!resultPage(d) && grade(d).score == null) {
          await reopenQuiz(2600);
          d = getDoc();
        }
        const result = grade(d);
        if (d && (review(d) || isEndPage(d))) await enterAnalysis(d);
        d = getDoc();
        const answers = d && hasAnswerText(d) ? await collectAnswers(d,true) : [];
        const last = read(getDoc());
        const totalQuestions = last?.totalQuestions ?? null;
        const complete = answers.length > 0 && answers.length === totalQuestions && answers.every((x,i)=>Number(x.question.match(/^\s*(\d+)[.、．]/)?.[1] || i+1) === i+1);
        return {ok:true,data:{submitted:true,...result,totalQuestions,total:answers.length,complete,answers}};
      }
    },
    restart_quiz: {
      description: '点击“重新答题”按钮，清空已选答案并重置当前单元测验，重新开始作答。',
      sideEffect: 'none',
      params: {},
      confirm: () => ({ title: '确认重新答题', summary: '将清空当前单元测验已选答案并重新开始作答。' }),
      async handler() {
        let d = getDoc();
        const find = () => [...(d?.querySelectorAll('#t-reload,button,.btn,a') || [])].find(b=>vis(d,b) && (b.id==='t-reload' || /重新答题/.test(b.textContent)));
        if (!find() && (review(d) || isEndPage(d))) {
          await reopenQuiz(3500);
          d = getDoc();
        }
        const btn = find();
        if (!btn) return {ok:false,error:'未找到重新答题。请从目录重新打开已提交的测验，停在 start-r.html；不要在解析页交卷。'};
        await click(d, btn);
        const ok = [...d.querySelectorAll('button, .btn, a')].find((b) => vis(d, b) && /^(确定|确认|是)$/.test((b.textContent || '').trim()));
        if (ok) await click(d, ok);
        await new Promise((r) => setTimeout(r, 500));
        d = getDoc();
        if (!d || review(d) || (!current(d) && !vis(d,d.querySelector('#start')))) return {ok:false,error:'尚未确认进入新一轮答题，请先查看 quiz_status'};
        return { ok: true, data: { restarted: true, state: read(d) } };
      },
    },
    play_status: {
      description: '读取当前章节的学习状态（已完成/未完成）、播放器 iframe 内视频的播放状态，以及下一项是下一节视频还是下一个单元测验。',
      sideEffect: 'none',
      params: {},
      handler() {
        const d = getDoc();
        const info = chapterInfo();
        if (!info.cur) return { ok: false, error: '未在章节列表(#list_chapter)中找到当前章节，请确认课程目录已加载' };
        return { ok: true, data: { current: brief(info.cur), next: brief(info.nxt), video: videoState(), totalSections: info.total, iframe: !!d } };
      },
    },
    play_video: {
      description: '在播放器 iframe 内开始或继续播放当前章节的视频（传 mute=1 则先自动静音再播放，可绕过浏览器自动播放拦截）。',
      sideEffect: 'ui',
      params: { mute: '填 1 则自动静音播放（先静音再播放）' },
      async handler(params) {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        if (!d.querySelector('video')) return { ok: false, error: '当前 iframe 中没有视频（可能是单元测验或视频已播放结束）' };
        const v = await startVideo(params.mute);
        return { ok: true, data: { video: videoState(), playing: !!v && !v.paused } };
      },
    },
    mute_video: {
      description: '自动静音或取消静音播放器 iframe 内的视频（页面无静音按钮，直接设置 video.muted），静音后自动播放不会被浏览器拦截。',
      sideEffect: 'ui',
      params: { mute: '填 1 静音（默认），填 0 取消静音' },
      handler(params) {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        if (!d.querySelector('video')) return { ok: false, error: '当前 iframe 中没有视频（可能是单元测验）' };
        const on = String(params.mute ?? '1').trim() !== '0';
        const v = setMute(on);
        return { ok: true, data: { muted: !!v.muted, volume: v.volume, video: videoState() } };
      },
    },
    play_next: {
      description: '按学习状态决定是否跳转：当前章节学习已完成则跳到下一节视频或下一个单元测验，未完成则不跳并提示继续观看。',
      sideEffect: 'ui',
      params: { force: '填 1 则忽略学习状态，强制跳到下一项' },
      async handler(params) {
        return jumpByStatus(params);
      },
    },
    continuous_play: {
      description: '连续播放（单次等待）：确保当前视频在播放，并通过 video 的 ended/timeupdate 事件等待它播完（不再定时轮询），播完后按学习状态自动跳到下一节视频或下一个单元测验。',
      sideEffect: 'ui',
      params: { maxSeconds: '最多等待视频播放结束的秒数（默认 0 表示只立即判断一次），最大 1800', mute: '填 1 则自动静音播放（先静音再播放）', force: '填 1 则忽略学习状态强制跳转' },
      async handler(params) {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        const wait = Math.max(0, Math.min(1800, Number(String(params.maxSeconds || '0').trim()) || 0));
        const t0 = Date.now();
        const vs0 = videoState();
        const doneNow = chapterInfo().cur?.status === 'done';
        let reason = !vs0.hasVideo ? 'no_video' : (vs0.endedOrNear ? 'ended' : 'playing');
        if (doneNow) reason = 'status_done';
        else if (vs0.hasVideo) {
          await startVideo(params.mute);
          if (wait > 0) reason = await waitVideoEnd(d, wait * 1000);
        }
        const ended = !vs0.hasVideo || reason === 'status_done' || reason === 'ended' || reason === 'near_end' || reason === 'video_removed' || reason === 'video_replaced';
        if (wait > 0 && !ended) {
          const info = chapterInfo();
          return { ok: true, data: { waitedSeconds: Math.round((Date.now() - t0) / 1000), waitReason: reason, jumped: false, action: 'still_playing', current: brief(info.cur), next: brief(info.nxt), video: videoState(), reason: '视频尚未播完，本次未跳转；如需长期自动连播请改用 auto_play（一次启动，无需反复调用与轮询）' } };
        }
        if (ended) await new Promise((r) => setTimeout(r, 2500));
        const res = await jumpByStatus(params);
        if (!res.ok) return res;
        let videoAfter = videoState();
        if (res.data.jumped) { await startVideo(params.mute); videoAfter = videoState(); }
        return { ok: true, data: { ...res.data, waitedSeconds: Math.round((Date.now() - t0) / 1000), waitReason: reason, videoAfter } };
      },
    },
    auto_play: {
      description: '推荐：启动页面内常驻“自动连播器”，只需调用一次。它监听 video 的 ended/timeupdate 事件（不再定时轮询等待），视频播完自动按学习状态跳到下一节并静音播放；若当前章节学习状态已是“已完成”，则不管视频有没有播完都立即跳到下一节测验或视频；页面失去焦点或切到后台时通过 pause/visibilitychange/focus 事件自动恢复被中断的播放，失焦和页面隐藏时立即检查，若仍暂停则退避重试；全程事件驱动，不使用 setInterval / Worker 心跳等定时轮询；遇到单元测验自动停止并提示。传 waitSeconds 后本次调用会在页面内一直等到跳转完成/停止/超时才返回，因此一次调用就能跑完一段，不需要再用 auto_play_status 反复轮询；已对接长任务通知：不传 waitSeconds 时 auto_play 立即返回，连播器作为长任务在页面内继续推进，成功跳转时发 auto_play_jumped 通知、停止时发 auto_play_stopped 通知，智能体收到通知再安排下一步即可，全程无需轮询。',
      sideEffect: 'ui',
      params: { mute: '填 0 则取消静音（默认静音播放，避免自动播放被拦截）', force: '填 1 则忽略学习状态，播完强制跳到下一项', waitSeconds: '可选：本次调用最多在页面内等待多少秒（推荐 600），等到成功跳转一节、遇到单元测验、没有下一节或超时才返回；留空/填 0 则是纯长任务模式：立即返回，之后靠 auto_play_jumped / auto_play_stopped 通知继续，最大 900' },
      events: {
        auto_play_jumped: '连播器成功跳到下一节视频或下一个单元测验时发出，带 action(next_section/next_quiz)、from、target、jumps、muted、running；收到后按 action 继续（next_quiz 就用 start_quiz 答题），需要接着连播再调用一次 auto_play',
        auto_play_stopped: '连播器停止时发出（遇到单元测验、已是最后一节、等待学习状态更新超时 180s、跳转失败或手动停止），带 reason、jumps、running=false、current、next、video',
      },
      async handler(params, ctx) {
        const mute = String(params?.mute ?? '1').trim() !== '0';
        const force = String(params?.force ?? '0').trim() === '1';
        const wait = Math.max(0, Math.min(900, Number(String(params?.waitSeconds ?? '0').trim()) || 0));
        const notify = typeof ctx?.notify === 'function' ? (name, data) => ctx.notify(name, data) : null;
        let ctl = startAutoChain({ mute, force, notify });
        // 兼容页面上残留的旧版连播器（没有 waitFor）：先停掉再启动一个新的
        if (wait > 0 && ctl.alive && typeof ctl.waitFor !== 'function') {
          try { ctl.stop('升级连播器'); } catch {}
          ctl = startAutoChain({ mute, force, notify });
        }
        if (videoState().hasVideo) await startVideo(mute ? '1' : '0');
        const pollHint = '连播器已在页面内自行推进，不要循环调用 auto_play_status 轮询；需要接着连播就再调用一次 auto_play（mute=1、waitSeconds=600）';
        if (wait > 0 && ctl.alive) {
          const t0 = Date.now();
          const waitedEvent = await ctl.waitFor(wait * 1000);
          const info2 = chapterInfo();
          return { ok: true, data: { ...ctl.snapshot(), waitedSeconds: Math.round((Date.now() - t0) / 1000), waitedEvent, current: brief(info2.cur), next: brief(info2.nxt), video: videoState(), pollHint } };
        }
        const info = chapterInfo();
        return { ok: true, data: { ...ctl.snapshot(), waitedSeconds: 0, waitedEvent: '', current: brief(info.cur), next: brief(info.nxt), video: videoState(), pollHint } };
      },
    },
    auto_play_status: {
      description: '查看页面内自动连播器的运行状态、已跳转次数、最近日志，以及当前章节与视频进度（只读，不改变播放）。',
      sideEffect: 'none',
      params: {},
      handler() {
        const ctl = autoCtl();
        const info = chapterInfo();
        if (!ctl) return { ok: true, data: { running: false, note: '尚未启动自动连播器，调用 auto_play 即可启动', current: brief(info.cur), next: brief(info.nxt), video: videoState(), totalSections: info.total, pollHint: '请勿循环调用本工具轮询，改用 auto_play（mute=1、waitSeconds=600）一次调用等待' } };
        return { ok: true, data: { ...ctl.snapshot(), current: brief(info.cur), next: brief(info.nxt), video: videoState(), totalSections: info.total, pollHint: '请勿循环调用本工具轮询：连播器在页面内自动推进，改用 auto_play（mute=1、waitSeconds=600）一次调用等待，或仅在需要时查一次状态' } };
      },
    },
    auto_play_stop: {
      description: '停止页面内的自动连播器（停止后不再自动跳章节，也不再自动继续播放）。',
      sideEffect: 'ui',
      params: {},
      handler() {
        const ctl = autoCtl();
        if (!ctl) return { ok: true, data: { stopped: false, note: '当前没有正在运行的自动连播器' } };
        ctl.stop('手动停止');
        const info = chapterInfo();
        return { ok: true, data: { stopped: true, current: brief(info.cur), video: videoState() } };
      },
    },
    submit_quiz: {
      description: '提交当前单元测验（交卷）。提交前会先逐题核对整份试卷是否都已作答：还有题目没作答就不提交，返回未作答题目清单（补答后再调用即可；确实要强制交卷传 force=1）；跳题或无法核实全卷时默认拒交；回顾页禁止提交。返回 score、passed，分数未显示时为 null。',
      sideEffect: 'none',
      params: { force: '填 1 则跳过“是否所有题目都已作答”的核对，直接交卷；默认不填，未答完不会提交' },
      confirm: () => ({ title: '确认交卷', summary: '将提交当前单元测验答案，交卷后可能无法修改。' }),
      async handler(params) {
        const d = getDoc();
        if (!d) return { ok: false, error: '未找到同源播放器 iframe(#container)' };
        if (review(d) || isEndPage(d)) return {ok:false,error:reviewError,data:{submitted:false,endPage:false}};
        let btn = d.querySelector('#btn_submit');
        if (!btn) return { ok: false, error: '未找到“交卷”按钮' };
        const force = String(params?.force ?? '0').trim() === '1';
        let unreachable = [];
        if (!force) {
          const chk = await surveyAnswers(d);
          unreachable = chk.unreachable || [];
          if (chk.incomplete || unreachable.length) return {ok:false,error:`无法核实全卷，暂不交卷。${unreachable.length ? '未检查题号：'+unreachable.join('、') : '总题数未知或翻页未成功'}`,data:{submitted:false,...chk,current:read(d)}};
          if (chk.unanswered.length) {
            const skipNote = unreachable.length ? `（另有第${unreachable.join('、')}题因翻页跳题无法到达，未计入未作答）` : '';
            return {
              ok: false,
              error: `还有 ${chk.unanswered.length}/${chk.total} 道题未作答，暂不交卷：${chk.unanswered.map((x) => `第${x.no}题`).join('、')}${skipNote}。请用 select_option 逐题补答（可用 prev_question/next_question 翻题）后再次调用 submit_quiz；确认要强制交卷请传 force=1`,
              data: { submitted: false, total: chk.total, checked: chk.checked, unanswered: chk.unanswered, unreachable, current: read(d) },
            };
          }
        }
        btn = d.querySelector('#btn_submit');
        if (getDoc() !== d || review(d) || !vis(d,btn) || btn.disabled) return {ok:false,error:review(d) ? reviewError : '交卷按钮不可用，请确认已到末题'};
        await click(d, btn);
        const ok = [...d.querySelectorAll('button, .btn, a')].find((b) => vis(d, b) && /^(确定|确认|是)$/.test((b.textContent || '').trim()));
        if (ok) await click(d, ok);
        await new Promise((r) => setTimeout(r, 500));
        let nd = getDoc();
        const ended = isEndPage(nd) || resultPage(nd);
        if (!ended) return {ok:false,error:review(nd) ? reviewError : '未进入结束或成绩页，提交未确认，请先查 quiz_status，勿重复提交',data:{submitted:false,endPage:false,score:null,passed:null,state:read(nd),unreachable}};
        if (!resultPage(nd) && grade(nd).score == null) {
          await reopenQuiz(2600);
          nd = getDoc();
        }
        return {
          ok: true,
          data: {
            submitted: true, ...grade(nd),
            state: read(nd),
            endPage: ended,
            unreachable,
            note: '已到结束或成绩页。通过后直接继续连播；未通过可用 quiz_result 核对后 restart_quiz。',
          },
        };
      },
    },
  },
};
