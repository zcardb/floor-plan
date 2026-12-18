import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeDraft, prepareDraftInput } from "../../src/features/ai-design/api/draft";
import { draftStream, requestDraft, validDraft } from "../src/draft";
import type { ModelEnv } from "../src/model";

const { catalog } = await prepareDraftInput([], new AbortController().signal);
const sofa = catalog.find(item => item.type === "sofa")!;
const draft = { catalog };
const plan = {
  summary: "南向开间", width: 6000, depth: 5000, walls: [],
  rooms: [{ id: "r1", name: "客厅", mat: "wood", box: [0, 0, 6000, 5000] }],
  openings: [
    { wall: "left", kind: "door", at: 1200, width: 900, into: "right" },
    { wall: "bottom", kind: "window", at: 3000, width: 1600 },
  ],
  furniture: [{ room: "r1", items: [{ code: sofa.code, back: "up", along: 3000, gap: 0 }] }],
};
const reply = (result = plan) => "南窗前留出活动区。\n<plan>\n" + JSON.stringify(result) + "\n</plan>";
const env = {
  CLOVER_TICKET_SECRET: randomBytes(32).toString("hex"), CLOVER_GATEWAY_KEY: "test-gateway",
  CLOVER_RELAY_URL: "https://edge.example.test/functions/v1/clover-agent-session/model",
  ENTER_AI_URL: "https://example.test/chat", ENTER_AI_TOKEN: "test-direct",
} as ModelEnv;
const sessionId = randomUUID();

function response(text: string, complete = true) {
  const events = [...text].map(content => "data: " + JSON.stringify({
    choices: [{ delta: { content, reasoning_content: "内部推理" } }],
  }) + "\r\n\r\n");
  if (complete) events.push("data: [DONE]\n\n");
  return new Response(events.join(""), { headers: { "Content-Type": "text/event-stream" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("首页首轮户型生成", () => {
  it("接收实际内置目录，拒绝无界目录、重复代号、重复 ID、错误尺寸与缺字段", () => {
    expect(validDraft(draft)).toBe(true);
    for (const bad of [null, [], {}, { catalog: [] }, { catalog: [null] }, { catalog: Array(801).fill(sofa) },
      { catalog: [sofa, { ...sofa, catalogId: "other" }] }, { catalog: [sofa, { ...sofa, code: "F999" }] },
      { catalog: [{ ...sofa, d: -10 }] }, { catalog: [{ ...sofa, name: "" }] }]) {
      expect(validDraft(bad)).toBe(false);
    }
  });

  it("拆开的标签、思考段与 JSON 不出现在可见说明中，单间方案能被实际户型构建器读取", () => {
    const stage = vi.fn(), deltas: string[] = [];
    const stream = draftStream(text => deltas.push(text), stage);
    for (const ch of "<think>内部内容</think>" + reply()) stream.feed(ch);
    expect(deltas.join("")).toBe("南窗前留出活动区。\n");
    expect(stage).toHaveBeenCalledOnce();
    const { result, items } = stream.finish();
    expect(items).toBe(1);
    expect(result).toMatchObject(plan);
    const layout = decodeDraft(result, catalog);
    expect(layout.design.rooms).toHaveLength(1);
    expect(layout.design.furniture[0]?.type).toBe("sofa");
    expect(layout.design.openings).toHaveLength(2);
  });

  it("未标记的 JSON、截断、无效结构和超限内容不会变成完成的方案", () => {
    for (const text of [
      JSON.stringify(plan), reply().slice(0, -1), reply({ ...plan, rooms: [] }),
      reply({ ...plan, width: 41000 }), reply({ ...plan, walls: Array(151).fill({}) }),
      reply() + "额外的内容", "草稿\n<plan>\n" + "x".repeat(64_000), "<plan>{}</plan>",
    ]) {
      const shown: string[] = [];
      const stream = draftStream(delta => shown.push(delta), vi.fn());
      expect(() => { stream.feed(text); stream.finish(); }).toThrow();
      expect(shown.join("")).not.toContain("width");
    }
  });

  it.each(["google/gemini-3.8-flash", "alibaba/qwen-3.8-max", "openai/gpt-6-astra", "anthropic/claude-opus-5.5"])(
    "使用一次签名代转，保留 %s、图片与本轮偏好；不发工具/内部目录 ID，明确多层限制", async model => {
      const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(response(reply()));
      vi.stubGlobal("fetch", upstream);
      const shown: string[] = [];
      const content = { text: "设计两层住宅", images: ["data:image/jpeg;base64,/9j/"], comments: [] };
      const context = {
        assistant: { name: "预算", prompt: "控制成本" },
        knowledge: [{ source: "knowledge", title: "居住偏好", snippet: "大窗" }],
      };
      await requestDraft(env, sessionId, model, content, draft, context, new AbortController().signal,
        delta => shown.push(delta), vi.fn());
      expect(shown.join("")).toContain("仅支持单层");
      expect(shown.join("")).not.toMatch(/内部推理|<plan>|"width"/);
      expect(upstream).toHaveBeenCalledOnce();
      const [url, options] = upstream.mock.calls[0];
      expect(url).toBe(env.CLOVER_RELAY_URL);
      const headers = new Headers(options?.headers);
      const body = String(options?.body);
      const expected = createHmac("sha256", env.CLOVER_TICKET_SECRET)
        .update(["model.v1", headers.get("X-Clover-Timestamp"), sessionId, body].join("\n")).digest("hex");
      expect(headers.get("X-Clover-Signature")).toBe(expected);
      expect(JSON.parse(body)).toMatchObject({ model, stream: true, max_tokens: 4096 });
      expect(JSON.parse(body)).not.toHaveProperty("tools");
      const parts = JSON.parse(body).messages[1].content;
      expect(parts[1].image_url.url).toBe(content.images[0]);
      expect(JSON.parse(parts[0].text)).toMatchObject(context);
      expect(parts[0].text).not.toContain("catalogId");
    },
  );

  it("上游未完成或中途停止不重试、不产出结构化结果", async () => {
    const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(response(reply(), false)).mockResolvedValueOnce(response(reply()));
    vi.stubGlobal("fetch", upstream);
    const controller = new AbortController();
    const run = (emit: (text: string) => void) => requestDraft(env, sessionId, "alibaba/qwen-3.8-max",
      { text: "客厅", images: [], comments: [] }, draft, {}, controller.signal, emit, vi.fn());
    await expect(run(vi.fn())).rejects.toThrow("incomplete");
    await expect(run(() => controller.abort())).rejects.toThrow();
    await expect(run(vi.fn())).rejects.toThrow();
    expect(upstream).toHaveBeenCalledTimes(2);
  });
});
