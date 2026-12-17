import { describe, expect, it } from "vitest";
import { referenceDesign } from "@/lib/floor-plan/templates";
import { searchCatalog } from "../model/search";

describe("本地目录索引", () => {
  const design = referenceDesign();
  it("按主题检索、同名去重，管理页不混入项目", () => {
    const results = searchCatalog({ design }, "全屋造价多少");
    expect(results[0].id).toBe("budget-total");
    expect(new Set(results.map(r => r.title)).size).toBe(results.length);
    expect(searchCatalog({ design, catalogOnly: true }, "全屋造价").some(r => r.source === "budget")).toBe(false);
    expect(searchCatalog({ design }, "客厅三人沙发价格")[0].title).toContain("沙发");
    expect(searchCatalog({ design }, "你好")).toHaveLength(0);
  });
  it.runIf(process.env.BENCH_CATALOG === "1")("同一户型、同样查询的索引重建与复用耗时", () => {
    const queries = ["三人沙发的价格", "主卧橡木地板", "全屋造价", "客厅风格", "餐椅尺寸"];
    const measure = (reuse: boolean) => {
      const timings: number[] = [];
      for (let i = 0; i < 105; i++) {
        const input = { design: reuse ? design : { ...design } };
        const start = performance.now();
        searchCatalog(input, queries[i % queries.length]);
        if (i >= 5) timings.push(performance.now() - start);
      }
      timings.sort((a, b) => a - b);
      return { p50: timings[49], p95: timings[94] };
    };
    console.info({ rebuild: measure(false), reuse: measure(true) });
  });
});
