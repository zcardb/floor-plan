import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { messageContext, isDraft } from "../../worker/src/context";
import { userText } from "../../worker/src/model";
vi.mock("https://esm.sh/@supabase/supabase-js@2", () => import("@supabase/supabase-js"));

describe("Home draft references", () => {
  let handle: (request: Request) => Promise<Response>;
  const saved = vi.fn();
  const forwarded = vi.fn();
  beforeAll(async () => {
    vi.stubGlobal("Deno", {
      env: { get: (key: string) => key === "SUPABASE_URL" ? "https://api.example.test" : "test-key" },
      serve: (handler: typeof handle) => { handle = handler; },
    });
    vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (new URL(request.url).hostname === "api.enter.pro") {
        forwarded(await request.json());
        return Response.json({}, { status: 429 });
      }
      if (path === "/auth/v1/user") return Response.json({ id: randomUUID() });
      if (path.endsWith("/interior_ai_agents")) return Response.json([]);
      if (path.endsWith("/interior_ai_generations")) {
        if (request.method === "GET") return Response.json([]);
        if (request.method === "POST") saved(await request.json());
        return Response.json([]);
      }
      return Response.json({}, { status: 400 });
    });
    await import("../functions/interior-ai-design/index");
  });
  afterAll(() => vi.unstubAllGlobals());

  const post = (image: string, model = "alibaba/qwen-3.8-max") => handle(new Request("https://example.test", {
    method: "POST", headers: { Authorization: "Bearer test" },
    body: JSON.stringify({ generationId: randomUUID(), index: 0, mode: "plan", description: "参考户型", images: [image], model,
      draft: { assistant: { name: "顾问", prompt: "试验偏好" }, knowledge: [{ title: "A", snippet: "试验资料" }] },
      catalog: [{ code: "F1", catalogId: "desk", name: "书桌", category: "桌", type: "desk", w: 1000, d: 600 }] }),
  }));
  it("only accepts bounded JPEG data on the selected vision protocol and never stores inline references", async () => {
    const inline = "data:image/jpeg;base64,/9j/aabb";
    expect((await post(inline, "unknown")).status).toBe(400);
    expect((await post(inline + "x".repeat(560000))).status).toBe(400);
    expect((await post("data:image/jpeg;base64,XXXX")).status).toBe(400);
    await post(inline);
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ images: [] }));
  });
  it.each([
    ["google/gemini-3.8-flash", "inlineData"],
    ["anthropic/claude-sonnet-5.5", "base64"],
    ["openai/gpt-6-astra", "input_image"],
    ["alibaba/qwen-3.8-max", "image_url"],
  ])("routes private references and the selected assistant through %s", async (model, kind) => {
    forwarded.mockClear();
    await post("data:image/jpeg;base64,/9j/aabb", model);
    expect(forwarded).toHaveBeenCalledOnce();
    const wire = JSON.stringify(forwarded.mock.calls[0][0]);
    expect(wire).toContain(kind);
    expect(wire).toContain("/9j/aabb");
    expect(wire).toContain("试验资料");
    expect(wire).toContain("试验偏好");
    expect(JSON.stringify(saved.mock.calls)).not.toContain("试验资料");
  });
  it("limits transcripts and keeps assistant and evidence out of the stored prompt", () => {
    const turns = [{ role: "user", text: "生成" }, { role: "assistant", text: "已生成" }];
    expect(isDraft(turns)).toBe(true);
    expect(isDraft(turns.slice(1))).toBe(false);
    expect(isDraft([...turns].reverse())).toBe(false);
    const hit = { title: "验收", source: "knowledge", snippet: "验收暗号" };
    const input = { text: "报价", comments: [], images: [] };
    expect(messageContext({ knowledge: Array(7).fill(hit) })).toBeNull();
    expect(messageContext({ assistant: { name: "", prompt: "x" } })).toBeNull();
    const context = messageContext({ knowledge: [hit], assistant: { name: "预算", prompt: "计算" } });
    expect(userText(input, {}, context!)).toContain("验收暗号");
    expect(userText(input)).not.toContain("验收暗号");
  });
});
