import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// CLOVER_TEST_POSTGRES=1 pnpm exec vitest run supabase/__tests__/knowledge.test.ts
// 仅启动本测试专用的 PostgreSQL，私有 Unix socket、无 TCP、无用户 PG* 配置。
describe.runIf(process.env.CLOVER_TEST_POSTGRES === "1")("个人知识库 RPC", () => {
  const env = { PATH: process.env.PATH, LC_ALL: "C" };
  const alice = randomUUID(), bob = randomUUID(), bulk = randomUUID();
  let tmp: string;
  let started = false;
  const flags = () => ["-XqAt", "-h", tmp, "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"];
  const sql = (input: string) => execFileSync("psql", flags(), { env, input, encoding: "utf8", stdio: "pipe" }).trim();
  const login = (id: string) => `set role authenticated; set request.jwt.claim.sub = '${id}';`;
  const rpc = (id: string, call: string) => sql(login(id) + "select public.interior_knowledge_" + call);
  const item = (id: string, call: string) => JSON.parse(rpc(id, call));
  const concurrent = (id: string, call: string) => new Promise<string>((resolve, reject) => {
    execFile("psql", [...flags(), "-c", login(id) + "select public.interior_knowledge_" + call], { env },
      (err, stdout, stderr) => err ? reject(new Error(stderr)) : resolve(stdout.trim()));
  });

  beforeAll(() => {
    tmp = mkdtempSync("/tmp/knowledge-pg-");
    const data = `${tmp}/data`;
    execFileSync("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8"], { env, stdio: "pipe" });
    execFileSync("pg_ctl", [
      "-D", data, "-l", `${tmp}/postgres.log`, "-o", `-k ${tmp} -c listen_addresses=''`, "-w", "start",
    ], { env });
    started = true;
    sql(`
      create role authenticated;
      create role anon;
      create schema auth;
      grant usage on schema auth to authenticated;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('${alice}'), ('${bob}'), ('${bulk}');
      create function auth.uid() returns uuid language sql stable as
        $$ select current_setting('request.jwt.claim.sub', true)::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as
        $$ select coalesce(current_setting('request.jwt.claims',true)::jsonb,'{}') $$;
      \\i supabase/migrations/migration_20261217_164208_7cc6f2bb-ff39-40fb-9614-f504f72aaf56
    `);
  }, 30_000);
  afterAll(() => {
    if (started) execFileSync("pg_ctl", ["-D", `${tmp}/data`, "-m", "fast", "-w", "stop"], { env });
    if (tmp) rmSync(tmp, { recursive: true });
  });

  it("隔离他人数据，禁止匿名用户，包括 authenticated 下的匿名账号", () => {
    const saved = item(alice, "save(' 门窗标准 ', '窗前保持整洁', 'standard', array[' Doors ', 'doors', '门窗'])");
    expect(saved).toMatchObject({ title: "门窗标准", revision: 1, enabled: true, tags: ["Doors", "门窗"] });
    expect(item(bob, "page()").list).toEqual([]);
    expect(item(bob, "search('门窗')")).toEqual([]);
    expect(sql(login(bob) + "select count(*) from interior_knowledge_private.entries")).toBe("0");
    expect(() => rpc(bob, `delete('${saved.id}', 1)`)).toThrow(/P0001/);
    expect(() => rpc(bob, `save('新名','正文','other','{}',true,'${saved.id}',1)`)).toThrow(/P0001/);
    expect(() => sql(login(bob) + `update interior_knowledge_private.entries set owner_id='${alice}'`)).toThrow(/42501/);
    for (const action of ["page()", "save('x','y','other')", "search('门窗')", `delete('${saved.id}',1)`]) {
      const call = "select public.interior_knowledge_" + action;
      expect(() => sql("set role anon;" + call)).toThrow(/42501/);
      expect(() => sql(login(alice) + `set request.jwt.claims='{"is_anonymous":true}';` + call)).toThrow(/42501/);
    }
  });

  it("支持编辑切换、陈旧版本保护和真正并行竞争下单一写入", async () => {
    const original = item(alice, "save('墙面报价','单价 100','pricing')");
    const edit = (title: string) => `save('${title}','单价 110','pricing',array['人工'],false,'${original.id}',1)`;
    const results = await Promise.allSettled([concurrent(alice, edit("价格 A")), concurrent(alice, edit("价格 B"))]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(String(results.find(r => r.status === "rejected")?.reason)).toContain("P0001");
    const updated = item(alice, "page(1, 10, '人工', 'pricing')").list[0];
    expect(updated).toMatchObject({ id: original.id, body: "单价 110", enabled: false, revision: 2 });
    expect(item(alice, "search('单价')")).toEqual([]);
    expect(() => rpc(alice, `delete('${original.id}',1)`)).toThrow(/P0001/);
    expect(rpc(alice, `delete('${original.id}',2)`)).toBe("t");
    expect(item(alice, "page(1, 10, '人工')").list).toEqual([]);
  });

  it("中文短语和相邻双字、英文关键词、长文段落，按相关性去重且不返回全文", () => {
    item(alice, "save('木地板保养',repeat('先清洁。',300) || 'Kitchen Island requires 90cm clearance.过道净宽建议充足。','preference',array['茶室'])");
    item(alice, "save('过道净宽','门口不得堆放杂物','standard')");
    item(alice, "save('过道净宽备份','门口不得堆放杂物','other')");
    const matches = item(alice, "search('过道净宽')");
    expect(matches).toHaveLength(2);
    expect(matches[0].title).toContain("过道净宽");
    expect(matches[0].score).toBeGreaterThan(matches[1].score);
    expect(matches[1].snippet).toContain("过道净宽建议充足");
    expect(matches[1].snippet.length).toBeLessThanOrEqual(400);
    expect(matches[1]).not.toHaveProperty("body");
    for (const query of ["kitchen island", "ISLAND kitchens", "茶室", "怎样让过道更舒适"]) {
      expect(item(alice, `search('${query}')`).some((r: { title: string }) => r.title === "木地板保养")).toBe(true);
    }
    expect(item(alice, "search('...')")).toEqual([]);
  });

  it("拒绝空白、超长、无效类型、缺失版本、过多标签和重名，允许跨用户同名", () => {
    const { id } = item(bob, "save('Build', 'notes', 'other')");
    expect(() => rpc(bob, "save(' build ', 'ok', 'other')")).toThrow(/23505/);
    expect(item(alice, "save('build','ok','other')").revision).toBe(1);
    for (const args of [
      "' ', 'n', 'other'", "'x', E'  \\n  ', 'other'", "'x','n','bogus'",
      "repeat('x',81),'n','other'", "'x',repeat('n',20001),'other'",
      "'x','n','other',array_fill('a'::text,array[11])", "'x','n','other',array[repeat('t',25)]",
      `'x','n','other','{}',true,'${id}'`,
    ]) expect(() => rpc(bob, `save(${args})`)).toThrow(/22023/);
  });

  it("分页、总量计数和片段上限；并发不能超过 200 条，删除可复用空槽", async () => {
    sql(login(bulk) + `select public.interior_knowledge_save('Case ' || i, 'Kitchen ' || i,
      case when i <= 30 then 'pricing' else 'other' end, '{}', i > 5) from generate_series(1, 199) i`);
    const last = await Promise.allSettled([
      concurrent(bulk, "save('Last A', 'kitchen', 'other')"), concurrent(bulk, "save('Last B', 'kitchen', 'other')"),
    ]);
    expect(last.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(String(last.find(r => r.status === "rejected")?.reason)).toContain("22023");
    const page = item(bulk, "page(2,20,'case','pricing')");
    expect(page.pagination).toEqual({ page: 2, pageSize: 20, total: 30 });
    expect(page.list).toHaveLength(10);
    expect(page.counts).toMatchObject({ all: 200, pricing: 30, other: 170, enabled: 195 });
    expect(item(bulk, "page()").list).toHaveLength(20);
    expect(item(bulk, "page(1,0)").list).toHaveLength(0);
    expect(item(bulk, "page(1,200)").list).toHaveLength(100);
    expect(item(bulk, "search('kitchen',50)")).toHaveLength(12);
    expect(item(bulk, "search('kitchen',1)")).toHaveLength(1);
    rpc(bulk, `delete('${page.list[0].id}',1)`);
    expect(item(bulk, "save('reused','new','other')").revision).toBe(1);
  }, 20_000);
});
