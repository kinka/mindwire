// MindWire Page Skill for Hacker News (https://news.ycombinator.com/newest and list views)
// Read stories with rank, title, URL, domain, points, comments count, and timestamp;
// filter locally by keyword/domain/minPoints; open a story or comments thread; or load the next page.

const clean = (s) => (s || '').replace(/[\u00a0\s]+/g, ' ').trim();

function parseStories() {
  const rows = [...document.querySelectorAll('tr.athing')];
  return rows.map((tr) => {
    const sub = tr.nextElementSibling;
    const titleLink = tr.querySelector('.titleline > a');
    const site = clean(tr.querySelector('.sitestr')?.textContent);
    const scoreText = clean(sub?.querySelector('.score')?.textContent);
    const points = Number((scoreText.match(/(\d+)/) || [])[1] ?? 0);
    const user = clean(sub?.querySelector('.hnuser')?.textContent);
    const ageEl = sub?.querySelector('.age');
    const ageText = clean(ageEl?.textContent);
    const timestamp = (ageEl?.getAttribute('title') || '').split(' ')[0] || '';
    const subLinks = sub ? [...sub.querySelectorAll('a')] : [];
    const commentsLink = subLinks.find((a) => /comment|discuss/i.test(clean(a.textContent))) || subLinks.at(-1);
    const commentsText = clean(commentsLink?.textContent);
    const comments = Number((commentsText.match(/(\d+)/) || [])[1] ?? 0);
    const rank = Number((clean(tr.querySelector('.rank')?.textContent).match(/(\d+)/) || [])[1] ?? 0);

    return {
      id: tr.id,
      rank: rank || null,
      title: clean(titleLink?.textContent),
      url: titleLink?.href || '',
      domain: site,
      points,
      author: user,
      age: ageText,
      timestamp,
      comments,
      commentsUrl: commentsLink?.href || (tr.id ? `https://news.ycombinator.com/item?id=${tr.id}` : ''),
    };
  });
}

function moreLink() {
  return document.querySelector('a.morelink');
}

export default {
  id: 'hn-newest',
  name: 'Hacker News Reader',
  description: '读取 Hacker News 当前页帖子列表（标题、链接、域名、点赞数、评论数、发布时间），支持按关键词/域名/最低分数筛选、打开帖子或评论区以及翻到下一页。',
  scenes: [
    { label: '今天有什么值得看', prompt: '读取当前页的帖子，挑出最值得看的 5 条，每条用一句中文说明讲了什么、为什么值得看，并附上链接。' },
    { label: '只看 AI 相关', prompt: '从当前页筛出和 AI、大模型、智能体有关的帖子，按分数从高到低列出来，标题翻译成中文。' },
    { label: '讨论最热的帖子', prompt: '找出当前页评论最多的 3 个帖子，列出标题、分数和评论数，然后问我要不要打开其中一个的评论区。' },
    { label: '按关键词找', prompt: '在当前页找标题里包含【关键词】的帖子，列出标题、分数和链接；这一页没有的话告诉我，再问我要不要翻到下一页。' },
  ],
  state() {
    const stories = parseStories();
    return {
      url: location.href,
      title: document.title,
      storyCount: stories.length,
      hasNextPage: !!moreLink(),
    };
  },
  actions: {
    list_stories: {
      description: '读取当前页 Hacker News 帖子列表，返回排名、标题、链接、域名、分数、评论数和发布时间',
      sideEffect: 'none',
      params: {
        limit: '最多返回条数，默认 30（整页）',
      },
      handler(params) {
        const stories = parseStories();
        const limit = Math.max(1, Math.min(Number(params?.limit) || 30, 100));
        return {
          ok: true,
          data: {
            url: location.href,
            totalOnPage: stories.length,
            hasNextPage: !!moreLink(),
            stories: stories.slice(0, limit),
          },
        };
      },
    },
    filter_stories: {
      description: '在当前页帖子中按关键词、域名或最低点赞数筛选，方便快速挑出感兴趣的内容',
      sideEffect: 'none',
      params: {
        keyword: '标题关键词（不区分大小写），留空不限制',
        domain: '来源域名关键词，例如 github.com 或 arxiv.org，留空不限制',
        minPoints: '最低点赞数（数字），留空或 0 不限制',
      },
      handler(params) {
        const kw = clean(String(params?.keyword || '')).toLowerCase();
        const dom = clean(String(params?.domain || '')).toLowerCase();
        const minPts = Number(params?.minPoints) || 0;
        const matched = parseStories().filter((s) => {
          if (kw && !s.title.toLowerCase().includes(kw)) return false;
          if (dom && !s.domain.toLowerCase().includes(dom) && !s.url.toLowerCase().includes(dom)) return false;
          if (minPts > 0 && s.points < minPts) return false;
          return true;
        });
        return {
          ok: true,
          data: {
            filters: { keyword: kw, domain: dom, minPoints: minPts },
            matchCount: matched.length,
            stories: matched,
          },
        };
      },
    },
    open_story: {
      description: '在当前页打开指定帖子原文或它的 Hacker News 评论讨论页',
      sideEffect: 'navigation',
      params: {
        id: '帖子 id（从 list_stories 获取）',
        target: '打开目标：article（原文，默认）或 comments（HN 评论页）',
      },
      handler(params) {
        const id = clean(String(params?.id || ''));
        const story = parseStories().find((s) => s.id === id);
        if (!story) return { ok: false, error: `当前页未找到 id=${id} 的帖子` };
        const url = params?.target === 'comments' ? story.commentsUrl : (story.url || story.commentsUrl);
        if (!url) return { ok: false, error: '该帖子没有可打开的链接' };
        location.href = url;
        return { ok: true, data: { opened: url, title: story.title } };
      },
    },
    next_page: {
      description: '点击页面底部的 More 链接翻到下一页帖子',
      sideEffect: 'navigation',
      params: {},
      handler() {
        const link = moreLink();
        if (!link) return { ok: false, error: '当前页没有下一页（未找到 More 链接）' };
        const nextUrl = link.href;
        link.click();
        return { ok: true, data: { navigatingTo: nextUrl } };
      },
    },
  },
};
