import { describe, expect, it, vi } from "vitest";
import { blankDesign } from "@/lib/floor-plan/templates";
import { generatePlanCandidate } from "../api/ai-client";
import { generateDraft } from "../api/draft";

vi.mock("../api/ai-client", () => ({ generatePlanCandidate: vi.fn() }));
const request = () => ({
  text: "保留客厅，增加卫浴", files: [], model: "openai/gpt-6-astra",
  signal: new AbortController().signal, previous: blankDesign(), history: [],
});

describe("首页草稿请求", () => {
  it("同一模型接收助手、知识摘要和上版几何，关掉检索后不再发送资料", async () => {
    const input = request();
    const generate = vi.mocked(generatePlanCandidate);
    generate.mockImplementation(async body => ({
      success: true, model: body.model, candidate: { candidateId: "demo", index: 0, summary: "方案", result: body.examples![0].output },
    }));
    const assistant = { name: "偏好", prompt: "优先采光" };
    const retrieve = vi.fn(async () => [{ title: "规则", snippet: "材料说明", id: "private-id" }]);
    const result = await generateDraft({ ...input, assistant, retrieve });
    expect(result.model).toBe(input.model);
    const [body, signal] = generate.mock.calls[0];
    expect(signal).toBe(input.signal);
    expect(body.model).toBe(input.model);
    expect(body.draft?.assistant).toEqual(assistant);
    expect(body.draft?.previous?.rooms).toHaveLength(1);
    expect(body.draft?.knowledge).toEqual([{ title: "规则", snippet: "材料说明" }]);
    expect(body.description).not.toContain("材料说明");
    await generateDraft(input);
    expect(retrieve).toHaveBeenCalledOnce();
    expect(generate.mock.calls[1][0].draft?.knowledge).toEqual([]);
    expect(generate.mock.calls[1][0].draft?.assistant).toBeUndefined();
  });

  it("不支持的模型与已停止的任务不会调用生成接口", async () => {
    const generate = vi.mocked(generatePlanCandidate);
    generate.mockClear();
    await expect(generateDraft({ ...request(), model: "doubao/seedream-5" })).rejects.toThrow("请选择");
    await expect(generateDraft({ ...request(), signal: AbortSignal.abort() })).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
  });
});
