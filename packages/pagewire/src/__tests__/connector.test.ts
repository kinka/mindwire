/**
 * @kinka/pagewire connector tests against real wire routes.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import express from "express";
import type { Server } from "node:http";
import { createPageWire, type PageWire, type SkillDefinition } from "../index.js";
import { PageWireRegistry as Registry, registerWireRoutes as registerRoutes } from "@kinka/pagewire-relay";

const memoryStorage = new Map<string, string>();

function installSessionStorage() {
  const storage = {
    getItem: (key: string) => memoryStorage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memoryStorage.set(key, value);
    },
    removeItem: (key: string) => {
      memoryStorage.delete(key);
    },
  };
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: storage,
  });
}

describe("createPageWire pageId + pageToken", () => {
  let server: Server;
  let baseUrl: string;
  let registry: Registry;
  const wires: PageWire[] = [];

  beforeEach(async () => {
    memoryStorage.clear();
    installSessionStorage();
    registry = new Registry({
      defaultTimeoutMs: 3_000,
      minTimeoutMs: 100,
      maxTimeoutMs: 5_000,
      reconnectTtlMs: 60_000,
    });
    const app = express();
    app.use(express.json());
    registerRoutes(app, registry);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(() => {
    for (const wire of wires.splice(0)) wire.disconnect();
    registry.dispose();
    server.close();
  });

  const track = (wire: PageWire) => {
    wires.push(wire);
    return wire;
  };

  test("connect creates page and answers invoke for that pageId", async () => {
    const wire = track(
      createPageWire({
        serverUrl: baseUrl,
        bizId: "demo",
        displayName: "Demo Page",
        skills: [
          {
            id: "echo",
            name: "Echo",
            description: "echo",
            actions: {
              say: async (params) => ({ ok: true, data: { msg: params?.msg ?? null } }),
            },
          },
        ],
      }),
    );

    await wire.connect();
    expect(wire.state()).toBe("online");
    expect(wire.pageId()!).toBeTruthy();

    const pageId = wire.pageId()!;
    const result = await registry.waitForResult(pageId, "invoke", {
      tool: "echo",
      args: { action: "say", params: { msg: "hi" } },
    });
    expect(result).toEqual({ ok: true, data: { msg: "hi" } });
  });

  const notesSkills = (onWrite: () => void): SkillDefinition[] => [{
    id: "notes", name: "Notes", description: "notes",
    actions: {
      list: { description: "list notes", sideEffect: "none", handler: () => ({ ok: true, data: [] }) },
      add: { description: "add a note", sideEffect: "write", params: { text: "required" }, handler: () => { onWrite(); return { ok: true, outcome: "committed" }; } },
    },
  }];

  test("approval function: confirmed writes run, and the relay holds the call while waiting", async () => {
    let wrote = false;
    const asked: unknown[] = [];
    const wire = track(createPageWire({
      serverUrl: baseUrl,
      skills: notesSkills(() => { wrote = true; }),
      approval: async (spec, request) => { asked.push({ title: spec.title, tool: request.tool }); await new Promise((r) => setTimeout(r, 30)); return "confirmed" as const; },
    }));
    await wire.connect();
    const added = await registry.waitForResult(wire.pageId()!, "invoke", { tool: "notes", args: { action: "add", params: { text: "x" } } }) as any;
    expect(added).toEqual({ ok: true, data: { outcome: "committed" } });
    expect(wrote).toBe(true);
    expect(asked).toEqual([{ title: "Notes：add", tool: "notes" }]);
  });

  test("approval deny / agent without a channel / page without a DOM all fail closed", async () => {
    for (const approval of ["deny", "agent", "page"] as const) {
      let wrote = false;
      const wire = track(createPageWire({ serverUrl: baseUrl, skills: notesSkills(() => { wrote = true; }), approval }));
      await wire.connect();
      const added = await registry.waitForResult(wire.pageId()!, "invoke", { tool: "notes", args: { action: "add", params: { text: "x" } } }) as any;
      expect(added.data).toMatchObject({ ok: false, outcome: "not_submitted" });
      expect(wrote).toBe(false);
      wire.disconnect();
    }
  });

  test("skills mode shares MindWire's skill spec; writes fail closed without an approval channel", async () => {
    let wrote = false;
    const wire = track(createPageWire({
      serverUrl: baseUrl,
      bizId: "demo",
      skills: notesSkills(() => { wrote = true; }),
    }));
    await wire.connect();
    const pageId = wire.pageId()!;
    const listed = await registry.waitForResult(pageId, "list_tools", {}) as any;
    expect(listed.data.mode).toBe("skills");
    expect(listed.data.tools.map((t: any) => t.name)).toEqual(["notes"]);
    expect(listed.data.tools[0].inputSchema.properties.action.enum).toEqual(["list", "add"]);
    expect(listed.data.tools[0].description).toContain("[写操作，需用户确认]");
    const added = await registry.waitForResult(pageId, "invoke", { tool: "notes", args: { action: "add", params: { text: "x" } } }) as any;
    expect(added.data).toMatchObject({ ok: false, outcome: "not_submitted" });
    expect(wrote).toBe(false);
  });

  test("structured executor receives parsed requests/context and preserves rich content", async () => {
    const calls: unknown[] = [];
    const wire = track(createPageWire({
      serverUrl: baseUrl,
      executor: {
        listTools(request, context) {
          calls.push({ kind: "list", request, context });
          return {
            tools: [{
              name: "capture",
              title: "Capture",
              description: "Capture current page",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true, untrustedContentHint: true },
            }],
          };
        },
        invoke(request, context) {
          calls.push({ kind: "invoke", request, context });
          return {
            data: { captured: true },
            content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
          };
        },
      },
    }));
    await wire.connect();
    const pageId = wire.pageId()!;
    expect(await registry.waitForResult(pageId, "list_tools", { domain: "ops", bizIds: ["sales"] }))
      .toEqual({ ok: true, data: { tools: [{
        name: "capture",
        title: "Capture",
        description: "Capture current page",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true, untrustedContentHint: true },
      }] } });
    expect(await registry.waitForResult(pageId, "invoke", {
      tool: "capture",
      args: { quality: 50 },
      bizIds: ["sales"],
    })).toEqual({
      ok: true,
      data: { captured: true },
      content: [{ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }],
    });
    expect(calls).toEqual([
      { kind: "list", request: { domain: "ops" }, context: expect.objectContaining({ bizIds: ["sales"] }) },
      { kind: "invoke", request: { tool: "capture", args: { quality: 50 } }, context: expect.objectContaining({ bizIds: ["sales"] }) },
    ]);
  });

  test("executor failures and malformed output become wire errors", async () => {
    const wire = track(createPageWire({
      serverUrl: baseUrl,
      executor: {
        listTools: () => ({ tools: [{ name: "", description: "bad" }] }),
        invoke: () => { throw new Error("executor failed"); },
      },
    }));
    await wire.connect();
    const pageId = wire.pageId()!;
    expect(await registry.waitForResult(pageId, "list_tools", {})).toEqual({
      ok: false,
      error: "listTools returned a tool without a non-empty name",
    });
    expect(await registry.waitForResult(pageId, "invoke", { tool: "x", args: {} })).toEqual({
      ok: false,
      error: "executor failed",
    });
  });

  test("rejects simultaneous skills and executor instead of keeping dual semantics", () => {
    expect(() => createPageWire({
      serverUrl: baseUrl,
      skills: [],
      executor: { listTools: () => ({ tools: [] }), invoke: () => ({ data: null }) },
    })).toThrow("mutually exclusive");
  });

  test("stored pageToken resumes the same pageId", async () => {
    const first = track(
      createPageWire({
        serverUrl: baseUrl,
        skills: [],
      }),
    );
    await first.connect();
    const pageId = first.pageId()!;
    first.disconnect();

    const second = track(
      createPageWire({
        serverUrl: baseUrl,
        skills: [],
      }),
    );
    await second.connect();
    expect(second.pageId()!).toBe(pageId);
  });

  test("binds and unbinds a host key with PageToken authentication", async () => {
    const wire = track(createPageWire({ serverUrl: baseUrl, skills: [] }));
    await wire.connect();

    const bound = await wire.bind("session:alpha/beta", { bizIds: [" sales ", "billing", "sales", ""] });
    expect(bound).toEqual({
      bindingKey: "session:alpha/beta",
      pageId: wire.pageId()!,
      bound: true,
    });
    expect(registry.getBinding("session:alpha/beta")).toEqual({
      bindingKey: "session:alpha/beta",
      pageId: wire.pageId()!,
      bizIds: ["sales", "billing"],
      source: "bound",
    });

    const unbound = await wire.unbind("session:alpha/beta");
    expect(unbound).toEqual({
      bindingKey: "session:alpha/beta",
      pageId: wire.pageId()!,
      unbound: true,
    });
    expect(registry.getBinding("session:alpha/beta")).toBeNull();
  });

  test("bind can ensure a page before connect without exposing pageToken", async () => {
    const wire = track(createPageWire({ serverUrl: baseUrl, skills: [] }));
    const bound = await wire.bind("session-before-connect");
    expect(bound.pageId).toBe(wire.pageId()!);
    expect(bound.bound).toBe(true);
    expect("pageToken" in wire).toBe(false);
  });

  test("managed binding applies after first online and exposes observable state", async () => {
    const states: string[] = [];
    const wire = track(createPageWire({
      serverUrl: baseUrl,
      skills: [],
      binding: { bindingKey: "managed-session", bizIds: [" sales ", "sales", "billing"] },
      onBindingChange: (binding) => states.push(binding.status),
    }));

    expect(wire.bindingState()).toEqual({
      status: "pending",
      desired: { bindingKey: "managed-session", bizIds: ["sales", "billing"] },
      applied: null,
      error: null,
    });

    await wire.connect();
    const result = await wire.whenBound();
    expect(result).toEqual({ bindingKey: "managed-session", pageId: wire.pageId()!, bound: true });
    expect(wire.bindingState()).toEqual({
      status: "bound",
      desired: { bindingKey: "managed-session", bizIds: ["sales", "billing"] },
      applied: result,
      error: null,
    });
    expect(registry.getBinding("managed-session")?.bizIds).toEqual(["sales", "billing"]);
    expect(states).toContain("pending");
    expect(states.at(-1)).toBe("bound");
  });

  test("managed binding coalesces offline session switches and rejects obsolete waiters", async () => {
    const wire = track(createPageWire({ serverUrl: baseUrl, skills: [] }));
    wire.setBinding({ bindingKey: "session-old", bizIds: ["old"] });
    const obsolete = wire.whenBound();
    wire.setBinding({ bindingKey: "session-current", bizIds: ["current"] });

    await expect(obsolete).rejects.toThrow("desired binding changed");
    await wire.connect();
    await wire.whenBound();

    expect(registry.getBinding("session-old")).toBeNull();
    expect(registry.getBinding("session-current")?.pageId).toBe(wire.pageId()!);
  });

  test("managed binding switches online and clearing desired state does not unbind", async () => {
    const wire = track(createPageWire({
      serverUrl: baseUrl,
      skills: [],
      binding: { bindingKey: "session-first" },
    }));
    await wire.connect();
    await wire.whenBound();

    wire.setBinding({ bindingKey: "session-second", bizIds: ["billing"] });
    await wire.whenBound();
    expect(registry.getBinding("session-second")?.bizIds).toEqual(["billing"]);

    wire.setBinding(null);
    expect(wire.bindingState()).toEqual({ status: "idle", desired: null, applied: null, error: null });
    expect(registry.getBinding("session-second")?.pageId).toBe(wire.pageId()!);
    await expect(wire.whenBound()).rejects.toThrow("no desired managed binding");
  });

  test("managed binding retries a temporary bind failure while the connector stays online", async () => {
    const originalFetch = globalThis.fetch;
    let remainingFailures = 1;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (remainingFailures > 0 && init?.method === "PUT" && url.includes("/wire/bindings/")) {
        remainingFailures -= 1;
        return Promise.resolve(new Response("temporary outage", { status: 503 }));
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const states: string[] = [];
      const wire = track(createPageWire({
        serverUrl: baseUrl,
        skills: [],
        binding: { bindingKey: "retry-session" },
        onBindingChange: (binding) => states.push(binding.status),
      }));
      await wire.connect();
      await wire.whenBound();

      expect(remainingFailures).toBe(0);
      expect(states).toContain("error");
      expect(states.at(-1)).toBe("bound");
      expect(registry.getBinding("retry-session")?.pageId).toBe(wire.pageId()!);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("unbind reports replacement conflicts predictably", async () => {
    const first = track(createPageWire({
      serverUrl: baseUrl,
      pageTokenStorageKey: "pagewire:first",
      skills: [],
    }));
    const second = track(createPageWire({
      serverUrl: baseUrl,
      pageTokenStorageKey: "pagewire:second",
      skills: [],
    }));
    await first.connect();
    await second.connect();
    await first.bind("shared-session");
    await second.bind("shared-session");

    await expect(first.unbind("shared-session")).rejects.toThrow(
      'PageWire unbind failed for "shared-session": 409',
    );
    expect(registry.getBinding("shared-session")?.pageId).toBe(second.pageId()!);
  });

  test("managed binding reapplies after a fresh registry recreates the same pageId", async () => {
    const restartStorageKey = "pagewire:restart-stable-url";
    const first = track(createPageWire({
      serverUrl: baseUrl,
      pageTokenStorageKey: restartStorageKey,
      skills: [],
    }));
    await first.connect();
    const pageId = first.pageId()!;
    await first.bind("restart-session");
    first.disconnect();

    registry.dispose();
    registry = new Registry({
      defaultTimeoutMs: 3_000,
      minTimeoutMs: 100,
      maxTimeoutMs: 5_000,
      reconnectTtlMs: 60_000,
    });
    // The HTTP routes close over the registry used at startup, so verify the SDK's
    // explicit host contract with a second server representing a restarted process.
    server.close();
    const app = express();
    app.use(express.json());
    registerRoutes(app, registry);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

    const second = track(createPageWire({
      serverUrl: baseUrl,
      pageTokenStorageKey: restartStorageKey,
      skills: [],
      binding: { bindingKey: "restart-session" },
    }));
    await second.connect();
    expect(second.pageId()!).toBe(pageId);
    await second.whenBound();
    expect(registry.getBinding("restart-session")?.pageId).toBe(pageId);
  });

  test("does not expose channelKey/agentMcpConfig APIs", () => {
    const wire = track(
      createPageWire({
        serverUrl: baseUrl,
        skills: [],
      }),
    );
    expect("channelKey" in wire).toBe(false);
    expect("agentKey" in wire).toBe(false);
    expect("agentMcpConfig" in wire).toBe(false);
    expect("pageToken" in wire).toBe(false);
    expect(typeof wire.pageId).toBe("function");
    expect(typeof wire.bind).toBe("function");
    expect(typeof wire.unbind).toBe("function");
    expect(typeof wire.setBinding).toBe("function");
    expect(typeof wire.bindingState).toBe("function");
    expect(typeof wire.whenBound).toBe("function");
  });
});
