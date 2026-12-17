// 扩展内共享数据结构与消息协议。

export type ExecutionWorld = 'USER_SCRIPT' | 'MAIN';

export type SkillOrigin =
  | { kind: 'local' }
  | { kind: 'generated'; generatedFrom: string }
  | { kind: 'registry'; sourceId: string; repo: string; entry: string; version: string };

export type StoredSkill = {
  /** 唯一标识（不以下划线开头，满足 chrome.userScripts.register 约束） */
  id: string;
  name: string;
  description: string;
  /** Chrome match patterns，例如 ["https://example.com/*"] */
  matches: string[];
  /** 标准 MindWire Skill 源码（export default { id, name, description, actions, ... }） */
  code: string;
  enabled: boolean;
  world: ExecutionWorld;
  version: string;
  origin: SkillOrigin;
  updatedAt: number;
};

export type RegistrySource = {
  id: string;
  name: string;
  /** 支持 "owner/repo[@branch]"、内部 GitLab 仓库地址或直接指向 registry.json 的 HTTPS URL */
  spec: string;
  /** 可选：私有仓库访问令牌（GitLab Private Token / Bearer Token）；留空默认复用浏览器登录态 Cookie */
  token?: string;
  enabled: boolean;
};

export type RegistrySkillItem = {
  id: string;
  name: string;
  description: string;
  matches: string[];
  version: string;
  /** 相对 registry.json 所在目录的路径，或绝对 HTTPS URL */
  entry: string;
  world?: ExecutionWorld;
  author?: string;
  tags?: string[];
};

export type RegistryManifest = {
  name: string;
  description?: string;
  skills: RegistrySkillItem[];
};

export type ExtSettings = {
  /** 是否在已授权的业务页面注入可拖动悬浮球（点击打开 Side Panel） */
  showFab: boolean;
};

export type PageSnapshotElement = {
  tag: string;
  role?: string;
  text?: string;
  selector: string;
  frame?: string;
  shadow?: string;
  type?: string;
  name?: string;
  placeholder?: string;
  ariaLabel?: string;
  href?: string;
};

export type PageSnapshot = {
  url: string;
  origin: string;
  title: string;
  frames?: { selector: string; url: string; title: string; crossOrigin?: boolean }[];
  headings: string[];
  landmarks: string[];
  tables: { selector: string; frame?: string; shadow?: string; headers: string[]; rowCount: number }[];
  forms: { selector: string; frame?: string; shadow?: string; fields: PageSnapshotElement[] }[];
  actions: PageSnapshotElement[];
};

export const BRIDGE_CHANNEL = 'mindwire-ext/1';

/** 动作自身的执行时限，不含等用户确认的时间。 */
export const INVOKE_TIMEOUT_MS = 30_000;
/** 等用户确认的时限。加上执行时限要小于 5 分钟：Chrome 会终止处理单个消息超过 5 分钟的 service worker。 */
export const CONFIRM_WAIT_MS = 240_000;

export type ExtStatus = {
  userScriptsAvailable: boolean;
  tabId?: number;
  url?: string;
  origin?: string;
  siteGranted: boolean;
  activeSkills: { id: string; name: string; version: string }[];
};
