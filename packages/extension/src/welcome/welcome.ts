// 首次安装引导页逻辑：实时检测 chrome.userScripts 是否开启，并提供一键直达入口。

function checkUserScripts(): boolean {
  try {
    return typeof chrome.userScripts?.register === 'function';
  } catch {
    return false;
  }
}

function renderStatus() {
  const ready = checkUserScripts();
  const card = document.getElementById('us-card')!;
  const pill = document.getElementById('us-pill')!;
  const desc = document.getElementById('us-desc')!;
  const steps = document.getElementById('us-steps')!;

  card.classList.toggle('ready', ready);
  card.classList.toggle('pending', !ready);
  pill.textContent = ready ? '✅ 已开启' : '⚠️ 待开启';
  desc.textContent = ready
    ? '「允许用户脚本」已开启！现在可以点击浏览器右上角 MindWire 图标打开侧边栏开始体验。'
    : '插件通过 Chrome 官方 User Scripts 机制在隔离环境安全运行页面技能。开启后本页会自动识别。';
  steps.hidden = ready;
}

document.getElementById('btn-ext-details')!.addEventListener('click', () => {
  void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
});

document.getElementById('btn-try-hn')!.addEventListener('click', () => {
  void chrome.tabs.create({ url: 'https://news.ycombinator.com/newest' });
});

document.getElementById('btn-open-docs')!.addEventListener('click', () => {
  void chrome.tabs.create({ url: 'https://github.com/kinka/mindwire/tree/main/packages/extension#readme' });
});

renderStatus();
setInterval(renderStatus, 2000);
