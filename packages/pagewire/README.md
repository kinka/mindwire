# @kinka/pagewire

PageWire 浏览器 connector SDK：把浏览器中的页面能力接到标准 MCP 中继。页面登录态和执行代码始终留在浏览器。

## 安装与中继

```sh
npm i @kinka/pagewire                 # 浏览器 connector（只依赖 @kinka/mindwire/core）
npx @kinka/pagewire-relay --port 8010 # MCP 中继服务（见 packages/pagewire-relay）
```

## 两个独立维度

PageWire 有两组互不绑定的选择：

| 维度 | 模式 | 含义 |
|---|---|---|
| 页面执行 | Skills | PageWire 直接管理 `skills` 并生成工具描述/调用分发 |
| 页面执行 | Executor | 宿主实现结构化 `listTools()` / `invoke()`，可桥接 iframe、扩展或其它标签页 |
| MCP 路由 | Paired（默认，`/`） | 用户在页面点「连接 agent」出一次性配对码，agent `claim` 后绑定当前 MCP 会话 |
| MCP 路由 | Discovery（`/discovery`） | 模型通过 `list_pages` 选择公开 `pageId` |
| MCP 路由 | Bound（`/bound`） | 宿主用稳定 binding key 绑定页面，模型不看到 `pageId` |

常见组合：面向终端用户的浏览器页是 **Skills + Paired**；多页面批量运维是 **Skills + Discovery**；由宿主托管智能体会话的平台是 **Executor + Bound**。组合自由。

## 路由模型

- `pageId`：公开页面路由句柄（仅 Discovery 需要）
- `pageToken`：服务端签发的私密 capability，仅 SDK 内部保存到 `sessionStorage`
- 配对码：Paired 模式下的短期一次性秘密，由用户手势触发生成，用后即焚，不进入模型上下文
- 同一 Tab 刷新恢复相同 pageId；新标签页创建新页面
- 页面注册、binding、agent presence 和 pending 调用均为 PageWire 进程内状态

## Skills 模式

PageWire 和能力代码位于同一 JS Context 时直接传 skills：

```ts
import { createPageWire } from "@kinka/pagewire";

const wire = createPageWire({
  serverUrl: "https://relay.example.com",
  bizId: "billing",
  pageKind: "customer-detail",
  displayName: "客户详情",
  skills: [{
    id: "customer",
    name: "客户详情",
    description: "读取当前客户详情页的数据",
    actions: {
      read: async () => ({ ok: true, data: getCurrentCustomer() }),
    },
  }],
});

await wire.connect();
```

SDK 自动实现 `list_tools` 和 `invoke`。技能规范和 MindWire 是同一套（`@kinka/mindwire/core`）：一个技能一个工具，action 做 enum；action 可以是裸 handler（只读），也可以写 `description`、`params`（或 `paramsSchema`）、`sideEffect`，说明会进工具描述。

**写操作审批**（`approval` 选项）：远端智能体要执行写操作（`sideEffect: 'write'`，或 handler 里调 `ctx.confirm`）时，必须有人确认：

| `approval` | 谁确认 | 说明 |
|---|---|---|
| `'page'`（默认） | 用户在本页上 | SDK 在页面上弹审批卡（shadow DOM，倒计时，后台标签页闪标题）；中继把这次调用的超时延长到审批时限，并给客户端发进度通知「等待用户在页面上确认」 |
| `'agent'` | 用户在智能体客户端里 | 中继在发起这次调用的 MCP 请求上发 elicitation；客户端不支持 elicitation 就不执行 |
| `'deny'` | — | 不允许远端写操作 |
| `(spec, { tool, bizIds }) => outcome` | 自己决定 | 接业务已有的确认框、按规则放行等 |

拒绝、超时（270 秒）、无法审批一律不执行，回 `outcome: not_submitted` 并写明不要换路重试。Executor 模式下同样通过 `context.confirm(spec)` 发审批。

同一份 skills 也可以交给 `MindWire.init`，给同一浏览器里的智能体用（见仓库根目录 README）。

## Executor 模式

能力由其它运行时持有时，提供结构化 Executor：

```ts
const wire = createPageWire({
  serverUrl,
  bizId: "host",
  pageKind: "host-bridge",
  executor: {
    async listTools({ domain }, { bizIds }) {
      return {
        tools: [{
          name: "capture_screenshot",
          title: "截取页面",
          description: "截取当前活动标签页的可见区域",
          inputSchema: { type: "object" },
          annotations: {
            readOnlyHint: true,
            untrustedContentHint: true,
          },
        }],
        mode: "extension",
        domain,
        bizIds,
      };
    },

    async invoke({ tool, args }, { bizIds }) {
      const outcome = await browserBridge.invoke(tool, args, bizIds);
      if (!outcome.ok) throw new Error(outcome.error);
      return {
        data: outcome.result,
        content: outcome.imageBase64
          ? [{ type: "image", data: outcome.imageBase64, mimeType: "image/jpeg" }]
          : undefined,
      };
    },
  },
});
```

约束：

- `skills` 和 `executor` 是互斥的页面执行模式
- `listTools()` 必须返回唯一、非空名称的 `tools[]`
- `invoke()` 成功返回 `{ data?, content? }`；失败必须抛异常
- `content` 当前支持 MCP 文本与图片 block
- `context.bizIds` 是 PageWire 计算出的有效业务范围，Executor 必须 fail closed

## 和 WebMCP 的关系

WebMCP（`document.modelContext`）和 PageWire 解决的是同一件事：页面把自己的功能声明成工具，交给页面外的智能体调用。截至 2026 年底，它还是 W3C 社区组草案，Chrome 和 Edge 在 origin trial 阶段，接口仍在变（入口从 `navigator.modelContext` 改成了 `document.modelContext`，声明式表单已从规范里删掉）。

| | WebMCP | PageWire |
|---|---|---|
| 谁来调用 | 浏览器内置助手、扩展；桌面 MCP 客户端要靠 MCP-B 这类扩展加本地中继桥接 | 任何 MCP 客户端，经部署好的中继 |
| 页面要求 | 浏览器支持（目前是 trial）或装扩展 | 引入 SDK，不装扩展 |
| 智能体位置 | 基本在用户本机 | 本机、别的机器或平台托管（Bound 模式）都可以 |
| 配对和授权 | 规范没定义，由浏览器或桥接决定 | 一次性配对码、发现、宿主绑定三种模式，加 `bizIds` 范围 |
| 写操作确认 | 规范仍在讨论 | 页面审批卡、客户端 elicitation 或禁止；拒绝、超时都不执行 |

两者的差别主要在部署和管控，不在「能不能把页面工具交出去」。等 WebMCP 稳定、浏览器默认开启后，打算加一个 Executor，把页面用 `registerTool` 注册的工具经 PageWire 转发，同时套上配对和审批。

### 字段对齐

工具描述字段对齐当前 WebMCP W3C Community Group Draft 的稳定核心：

```ts
{
  name,
  title?,
  description,
  inputSchema?,
  annotations?: {
    readOnlyHint?,
    untrustedContentHint?,
  }
}
```

PageWire 不是 `document.modelContext` 的 polyfill。pageId/pageToken、Paired/Discovery/Bound、bizIds/domain 和远程中继均为 PageWire 自己的职责。WebMCP 尚处于草案期，动态 `registerTool`/AbortSignal 生命周期和 `outputSchema` 暂不复制；后续可在工具 registry 层提供适配。

## MCP 路由模式

### Paired（默认）

面向终端用户的默认路由。用户在自己的页面点「连接 agent」出一次性配对码，agent 用 `claim({code})` 把**当前 MCP 会话**绑定到该页；之后 `list_tools` / `invoke` 都不需要 `pageId`。同一份静态配置可服务多个用户，各自会话按服务端 `Mcp-Session-Id` 隔离，互不串页。

```text
claim({ code })                      // 用户读出的一次性配对码
list_tools({ domain? })              // 绑定后无需 pageId
invoke({ tool, args?, timeoutMs? })
```

```json
{
  "mcpServers": {
    "pagewire": {
      "type": "http",
      "url": "https://relay.example.com/",
      "headers": {
        "Authorization": "Bearer <PAGEWIRE_MCP_ACCESS_TOKEN>",
        "X-PageWire-Biz-Ids": "billing,sales"
      }
    }
  }
}
```

浏览器侧由用户手势触发出码——懒生成，避免页面一加载就弹码：

```ts
// 用户点击「连接 agent」按钮时
const { code, expiresAt } = await wire.createPairingCode();
showToUser(code); // 只在本页显示，读给 agent
```

配对码是短期一次性秘密（服务端默认 90 秒 TTL），用后即焚，且只在用户点击的那个页面出现，不广播给其它页面。`claim` 采用 last-writer-wins：同一会话再次 `claim` 会改绑到新页面。

### Discovery（`/discovery`）

需要模型自行枚举多个在线页面时使用。

```text
list_pages()
list_tools({ pageId, domain? })
invoke({ pageId, tool, args?, timeoutMs? })
```

```json
{
  "mcpServers": {
    "pagewire": {
      "type": "http",
      "url": "https://relay.example.com/discovery",
      "headers": {
        "Authorization": "Bearer <PAGEWIRE_MCP_ACCESS_TOKEN>",
        "X-PageWire-Biz-Ids": "billing,sales"
      }
    }
  }
}
```

### Bound Host Integration

Bound 适合由宿主会话明确选择浏览器页面的场景，例如聊天系统用自己的 `sessionId` 决定当前会话应调用哪个浏览器页面。接入由两端使用同一个稳定 binding key 完成：

```text
MCP header X-PageWire-Binding-Key
                 ===
浏览器 binding.bindingKey / wire.setBinding({ bindingKey })
```

#### 1. 配置 Bound MCP

```json
{
  "mcpServers": {
    "browser": {
      "type": "http",
      "url": "https://relay.example.com/bound",
      "headers": {
        "Authorization": "Bearer <PAGEWIRE_MCP_ACCESS_TOKEN>",
        "X-PageWire-Binding-Key": "session_123",
        "X-PageWire-Biz-Ids": "*"
      }
    }
  }
}
```

如果服务端未配置 `PAGEWIRE_MCP_ACCESS_TOKEN`，省略 `Authorization`。真实 access token 由部署方提供，不由 PageWire 页面生成。

模型只看到：

```text
list_tools({ domain? })
invoke({ tool, args?, timeoutMs? })
```

Bound schema 不包含 `list_pages` 或 `pageId`。

#### 2. 浏览器宿主管理 binding 生命周期

```ts
import { createPageWire } from "@kinka/pagewire";

let activeSessionId: string | null = "session_123";

const wire = createPageWire({
  serverUrl: "https://relay.example.com",
  bizId: "host-app",
  executor,
  binding: { bindingKey: activeSessionId, bizIds: ["sales"] },
  onBindingChange(state) {
    if (state.status === "error") console.error("PageWire bind failed", state.error);
  },
});

export async function switchActiveSession(nextSessionId: string): Promise<void> {
  const previousSessionId = activeSessionId;
  activeSessionId = nextSessionId;
  wire.setBinding({ bindingKey: nextSessionId, bizIds: ["sales"] });
  await wire.whenBound();

  // 可选清理：切换到新 key 不依赖 unbind；旧 key 也可能已由其它页面接管。
  if (previousSessionId && previousSessionId !== nextSessionId) {
    void wire.unbind(previousSessionId).catch(() => undefined);
  }
}

await wire.connect();
await wire.whenBound(); // 需要强一致时等待当前期望 binding 应用完成
```

宿主只负责在以下时机提供期望 binding：

- 创建 connector 时通过 `binding`
- active session 变化

SDK 负责在 connector 首次进入 `online`、断线重连以及 PageWire 服务重启后自动重新应用当前期望 binding，并在内部串行化任务、丢弃过期 revision、重试暂时性错误。SDK 不会替宿主选择 active session。`setBinding(null)` 只停止托管，不自动删除服务端旧 binding；需要清理时显式调用 `wire.unbind()`。

#### 3. 设置 bizIds 能力范围

Bound 的有效 Executor scope 是两层范围的交集：

```text
X-PageWire-Biz-Ids: *
wire.setBinding({ bindingKey: "session_123", bizIds: ["sales"] })
→ context.bizIds = ["sales"]
```

另一个例子：

```text
MCP:      ["sales", "billing"]
binding:  ["sales"]
effective:["sales"]
```

规则：

- `*` 表示这一层不进一步缩小范围
- 两个显式范围无交集时，PageWire 在浏览器 dispatch 前拒绝调用
- Executor 必须使用 `context.bizIds` fail closed
- `bizIds` 只表示业务能力范围，不是用户或租户身份

#### 4. Binding 所有权与安全边界

- 同一 key 最后成功 bind 的页面生效（last-writer-wins）
- `wire.unbind(key)` 只有在当前页面仍拥有该 binding 时成功
- 切换 session 不要求先 unbind；如果旧 key 不再使用，可尝试清理
- binding key 和 pageId 是路由句柄，不是秘密或鉴权凭据
- MCP access token 用于认证 MCP 客户端
- pageToken 用于认证浏览器的 bind、SSE 和结果回传，由 SDK 私密管理，不进入模型上下文

#### 5. 常见错误

| 错误/现象 | 含义与处理 |
|---|---|
| `has no connected browser page` | binding 尚未建立或页面离线；确认 connector online 且 `bindingState()` 已为 bound |
| `no bizId overlap` | MCP header 与 binding 的 bizIds 无交集；修正两端 scope |
| unbind 返回 `409` | binding 已由其它页面接管；旧页面不能删除新 owner 的 binding |
| 重启后暂时不可调用 | binding/pending 不持久化；等待 connector online，SDK 会自动重绑当前期望状态 |
| 模型请求包含 pageId | MCP URL 配错；Bound 必须使用 `/bound` |

## Page Skill v1

```ts
type SkillDefinition = {
  id: string;
  name: string;
  description: string;
  domains?: string[];
  actions: Record<string, (params?: Record<string, unknown>) =>
    | { ok: boolean; data?: unknown; error?: string }
    | Promise<{ ok: boolean; data?: unknown; error?: string }>>;
};
```

要求：描述/action 面向模型可读；不得暴露凭据；有副作用需明确说明；返回结构化数据而非 HTML。

## API

| API | 说明 |
|---|---|
| `createPageWire(options)` | 创建 Skills 或 Executor connector |
| `wire.connect()` | 创建/恢复 page 并接收任务 |
| `wire.disconnect()` | 断开并停止重连 |
| `wire.state()` | `idle / connecting / online / offline` |
| `wire.agentAttached()` | agent 侧近期是否有活动 |
| `wire.pageId()` | 当前公开 pageId |
| `wire.createPairingCode()` | Paired 模式：为当前页面出一次性配对码 `{ code, expiresAt }`，由用户手势触发 |
| `wire.bind(bindingKey, { bizIds? })` | 低层原语：将稳定宿主 key 绑定到当前页面 |
| `wire.unbind(bindingKey)` | 当前页面仍拥有 binding 时解绑 |
| `wire.setBinding({ bindingKey, bizIds? } \| null)` | 设置 SDK 持续维护的单一期望 binding；`null` 只停止维护 |
| `wire.bindingState()` | 返回托管 binding 的 `idle / pending / bound / error` 状态 |
| `wire.whenBound()` | 等待调用时的当前期望 binding 应用完成 |

`pageToken` 不属于公开 API。

## 本地联调

```bash
pnpm run build
cd ../mcp-http && MCP_STANDALONE=pagewire pnpm start
# 打开 http://127.0.0.1:8010/demo
```
