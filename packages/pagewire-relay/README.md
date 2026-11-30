# @kinka/pagewire-relay

PageWire 的 MCP 中继：浏览器页面经 `/wire/*`（SSE 下行 + POST 上行）接入，远端智能体经 MCP（Streamable HTTP）调用页面技能。页面的登录态和执行代码始终留在浏览器。

```sh
pagewire-relay --port 8010 [--host 0.0.0.0] [--cors-origin https://app.example.com ...]
```

| 路径 | 用途 |
|---|---|
| `POST/GET/DELETE /` | MCP，Paired 模式（默认）：用户在页面上点「连接」得到一次性配对码，智能体 `claim` 后绑定本会话 |
| `/discovery` | MCP，Discovery 模式：模型用 `list_pages` 选页面 |
| `/bound` | MCP，Bound 模式：宿主用 `X-PageWire-Binding-Key` 绑定页面，模型看不到 `pageId`；`X-PageWire-Biz-Ids` 限定业务范围 |
| `/wire/*` | 浏览器协议（`@kinka/pagewire` 使用） |
| `GET /`（浏览器）、`/pagewire.js`、`/demo`、`/skill-spec` | 说明页、浏览器 UMD SDK、试点页、技能规范 |
| `/health` | 健康检查 |

嵌进自己的服务：

```ts
import { createRelayApp } from '@kinka/pagewire-relay';
const { app } = createRelayApp({ corsOrigins: ['https://app.example.com'] });
app.listen(8010);
```

页面注册、绑定、在途调用都在进程内存里：单实例部署；重启后页面会自动重连、重新注册。
