import { afterEach, describe, expect, it, vi } from "vitest";
import { validateDesign } from "@/lib/floor-plan/validation";
import { prepareDraftInput, decodeDraft } from "../api/draft";
import { buildAiCatalog } from "../model/catalog";
import { planExamples } from "../model/examples";

const catalog = buildAiCatalog({});
const items = catalog.entries.filter(entry => entry.type !== "stairs");
const sofa = items.find(item => item.name === "双人沙发")!;
const pdf = vi.hoisted(() => ({ destroy: vi.fn(), getPage: vi.fn(), cleanup: vi.fn() }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "pdf-worker.js" }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {}, PasswordException: class extends Error {},
  getDocument: () => ({ promise: Promise.resolve({ numPages: 5, getPage: pdf.getPage }), destroy: pdf.destroy }),
}));
const single = () => ({
  summary: "简洁单间", width: 6000, depth: 5000, walls: [],
  rooms: [{ id: "a", name: "起居室", box: [0, 0, 6000, 5000], mat: "wood" }],
  openings: [{ wall: "bottom", kind: "door", at: 3000, width: 900, into: "up" },
    { wall: "top", kind: "window", at: 3000, width: 1500 }],
  furniture: [{ room: "a", items: [{ code: sofa.code, back: "left", along: 2200, gap: 0 }] }],
});
afterEach(() => vi.unstubAllGlobals());

describe("工作台起稿输入", () => {
  it("不调用生成服务，目录只包含必要字段且不含楼梯", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = await prepareDraftInput([], new AbortController().signal);
    expect(result.images).toEqual([]);
    expect(result.catalog).toEqual(items);
    expect(Object.keys(result.catalog[0]).sort()).toEqual(["catalogId", "category", "code", "d", "height", "name", "type", "w"]);
    expect(fetch).not.toHaveBeenCalled();
    await expect(prepareDraftInput([], AbortSignal.abort())).rejects.toThrow();
  });
  it("图片超过上限时继续缩小分辨率，JPEG 头部计入 240000 字符", async () => {
    const close = vi.fn(), drawImage = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 2400, height: 1800, close })));
    vi.stubGlobal("document", { createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({ fillRect: vi.fn(), drawImage }),
      toDataURL(this: { width: number }) { return "data:image/jpeg;base64," + "a".repeat(this.width > 1200 ? 240000 : 10000); },
    }) });
    const result = await prepareDraftInput([new File(["x"], "图纸.png")], new AbortController().signal);
    expect(result.images[0]).toMatch(/^data:image\/jpeg;base64,/);
    expect(result.images[0].length).toBeLessThanOrEqual(240000);
    expect(close).toHaveBeenCalledOnce();
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(result.notes.join("")).toContain("核对");
  });
  it("PDF 不与图片混传，超量及未知文件不进入解析", async () => {
    const signal = new AbortController().signal, image = new File(["xx"], "img.jpg");
    await expect(prepareDraftInput([image, new File(["x"], "图纸.pdf")], signal)).rejects.toThrow("单独");
    await expect(prepareDraftInput(Array(4).fill(image), signal)).rejects.toThrow("3 张");
    await expect(prepareDraftInput([new File(["x"], "x.exe")], signal)).rejects.toThrow("仅支持");
  });
  it("PDF 只取前 3 页，清理画布和解析任务，告知未读取页数", async () => {
    pdf.getPage.mockResolvedValue({
      getViewport: () => ({ width: 700, height: 500 }),
      render: () => ({ promise: Promise.resolve() }), cleanup: pdf.cleanup,
    });
    vi.stubGlobal("document", { createElement: () => ({ toDataURL: () => "data:image/jpeg;base64,YQ==" }) });
    const result = await prepareDraftInput([new File(["pdf"], "图纸.PDF")], new AbortController().signal);
    expect(pdf.getPage.mock.calls.map(args => args[0])).toEqual([1, 2, 3]);
    expect(result.images).toHaveLength(3);
    expect(result.notes.join("")).toMatch(/共 5 页.*前 3 页/);
    expect(pdf.destroy).toHaveBeenCalledOnce();
    expect(pdf.cleanup).toHaveBeenCalledTimes(3);
  });
});

describe("模型户型结构校验", () => {
  it("允许单间，按本次代号取真实目录数据，不信任模型或传入的规格", () => {
    const raw = single();
    raw.furniture[0].items[0].code = "F999";
    const { design, summary } = decodeDraft(JSON.stringify(raw), [{ ...sofa, code: "F999", w: 50, type: "stairs" }]);
    expect(validateDesign(design).furniture[0]).toMatchObject({ type: "sofa", w: sofa.w, name: sofa.name });
    expect(summary).toContain("简洁单间");
    expect(design.openings).toHaveLength(2);
  });
  it("能处理内置多室范例的结构与交通关系（窗按单扇协议宽度）", () => {
    for (const { output } of planExamples(catalog)) {
      const openings = output.openings.map(o => ({ ...o, width: Math.min(3600, o.width) }));
      const { design } = decodeDraft({ ...output, openings, furniture: [] }, items);
      expect(design.rooms.length).toBe(output.rooms.length);
      expect(design.openings.length).toBe(output.openings.length);
    }
  });
  it("断裂 JSON、无效尺寸或房间、重复引用及家具代号均拒绝", () => {
    const input = single();
    for (const value of [
      null, "{", [], { ...input, width: 6 }, { ...input, depth: 50000 }, { ...input, rooms: [] },
      { ...input, rooms: [...input.rooms, ...input.rooms] },
      { ...input, rooms: [...input.rooms, { ...input.rooms[0], id: "other" }] },
      { ...input, furniture: [{ room: "a", items: [{ code: "F99999", back: "left" }] }] },
      { ...input, furniture: [{ room: "x", items: [] }] },
      { ...input, outline: [[0,0],[6000,0],[6000,5000],[1000,5000]] },
    ]) expect(() => decodeDraft(value, items)).toThrow();
  });
  it("不会把同一位置的两张沙发或无对应分区的内墙装入项目", () => {
    const plan = single();
    const badWall = { key: "bar", dir: "v", at: 3000, from: 0, to: 5000 };
    expect(() => decodeDraft({ ...plan, walls: [badWall] }, items)).toThrow("分区");
    plan.furniture[0].items.push(plan.furniture[0].items[0]);
    expect(() => decodeDraft(plan, items)).toThrow("重叠");
  });
  it("补正前拒绝越界、重叠、错误开向、孤立内墙与缺失入口", () => {
    const input = single(), door = input.openings[0];
    for (const extra of [
      { openings: [] }, { openings: [{ ...door, wall: "bad" }] },
      { openings: [{ ...door, at: 450 }] }, { openings: [door, { ...door, at: 3900 }] },
      { openings: [{ ...door, width: 500 }] }, { openings: [{ ...door, into: "right" }] },
      { walls: [{ key: "isolated", dir: "h", at: 1000, from: 500, to: 4000 }] },
    ]) expect(() => decodeDraft({ ...input, ...extra }, items)).toThrow();
  });
  it("开放客餐厅允许分隔线连通，实体墙隔开的空间必须另有通门，内墙不能开窗", () => {
    const input = { ...single(), furniture: [],
      rooms: [{ id: "a", name: "客厅", box: [0,0,3000,5000] }, { id: "b", name: "餐厅", box: [3000,0,6000,5000] }],
      openings: [{ wall: "left", at: 2000, width: 900, kind: "door", into: "right" }],
    };
    expect(decodeDraft(input, items).design.rooms).toHaveLength(2);
    const split = { ...input, walls: [{ key: "bar", dir: "v", at: 3000, from: 0, to: 5000 }] };
    expect(() => decodeDraft(split, items)).toThrow("无法从入户门到达");
    const inner = { wall: "bar", at: 2000, width: 900, kind: "door", into: "left" };
    expect(() => decodeDraft({ ...split, openings: [...split.openings, { ...inner, kind: "window" }] }, items)).toThrow("窗只能");
    expect(decodeDraft({ ...split, openings: [...split.openings, inner] }, items).design.rooms).toHaveLength(2);
  });
});
