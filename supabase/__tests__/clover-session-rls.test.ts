import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { expect, it } from "vitest";

// CLOVER_TEST_POSTGRES=1 pnpm exec vitest run supabase
// 只启动临时 Unix socket，不读取 PG* 环境变量或连接开发者已有的数据库。
it.runIf(process.env.CLOVER_TEST_POSTGRES === "1")("isolates Clover sessions by project owner", () => {
  const tmp = mkdtempSync("/tmp/clover-pg-");
  const data = `${tmp}/data`;
  const env = { PATH: process.env.PATH, LC_ALL: "C" };
  const sql = (input: string) => execFileSync("psql", [
    "-XqAt", "-h", tmp, "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1",
  ], { input, encoding: "utf8", env, stdio: "pipe" }).trim();
  let started = false;
  try {
    execFileSync("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8"], { env, stdio: "pipe" });
    execFileSync("pg_ctl", [
      "-D", data, "-l", `${tmp}/postgres.log`, "-o", `-k ${tmp} -c listen_addresses=''`, "-w", "start",
    ], { env });
    started = true;
    const owner = randomUUID();
    const stranger = randomUUID();
    const project = randomUUID();
    const otherProject = randomUUID();
    sql(`
      create role anon;
      create role authenticated;
      create schema auth;
      grant usage on schema auth to authenticated;
      create table auth.users (id uuid primary key);
      insert into auth.users values ('${owner}'), ('${stranger}');
      create function auth.uid() returns uuid language sql stable as
        $$ select current_setting('request.jwt.claim.sub', true)::uuid $$;
      \\i supabase/migrations/migration_20261008_060035000
      grant all on public.interior_design_projects to authenticated;
      insert into public.interior_design_projects (id, owner_id, name, state)
        values ('${project}', '${owner}', 'test', '{"furniture":[],"walls":[]}'),
               ('${otherProject}', '${owner}', 'other', '{"furniture":[],"walls":[]}');
      \\i supabase/migrations/migration_20261217_132749_65a9fd02-7af9-4e5b-a73b-0041b9889b5d
    `);
    const asUser = (id: string, query: string) =>
      sql(`set role authenticated; set request.jwt.claim.sub = '${id}'; ${query}`);
    const connect = `select public.interior_clover_session('${project}')`;
    const call = (params: string) => `select public.interior_clover_session('${project}', ${params})`;
    const session = JSON.parse(asUser(owner, connect));
    expect(session).toEqual({ id: expect.stringMatching(/^[a-f0-9-]{36}$/), title: "设计对话" });
    expect(JSON.parse(asUser(owner, connect))).toEqual(session);
    const second = JSON.parse(asUser(owner, call("'create', null, '方案 B'")));
    expect(second.id).not.toBe(session.id);
    const search = (query: string) => JSON.parse(asUser(owner, call(`'list', null, null, 1, 1, '${query}'`)));
    expect(search(" b ")).toEqual({
      list: [second], counts: { all: 2 }, pagination: { total: 1, page: 1, pageSize: 1 },
    });
    expect(search("设计").list).toEqual([session]);
    expect(search("%").pagination.total).toBe(0);
    expect(search("_").pagination.total).toBe(0);
    expect(search(" ").pagination.total).toBe(2);
    expect(JSON.parse(asUser(owner, call(`'rename', '${second.id}', '书房'`)))).toEqual({ ...second, title: "书房" });
    expect(JSON.parse(asUser(owner, call(`'connect', '${second.id}'`)))).toEqual({ ...second, title: "书房" });
    expect(JSON.parse(asUser(owner, call("'list', null, null, 2, 1")))).toEqual({
      list: [session], counts: { all: 2 }, pagination: { total: 2, page: 2, pageSize: 1 },
    });
    expect(JSON.parse(asUser(owner, call("'list', null, null, 1, 0"))).list).toEqual([]);
    expect(JSON.parse(asUser(owner, connect))).toEqual(session);
    for (const action of ["connect", "rename"]) {
      const access = call(`'${action}', '${second.id}', 'change'`);
      expect(asUser(stranger, access)).toBe("");
      expect(asUser(owner, access.replace(project, otherProject))).toBe("");
    }
    expect(asUser(stranger, call("'create', null, 'test'"))).toBe("");
    expect(asUser(stranger, call("'list'"))).toBe("");
    expect(asUser(stranger, connect)).toBe("");
    expect(asUser(stranger, "select count(*) from public.interior_clover_sessions")).toBe("0");
    expect(() => asUser(stranger, `insert into public.interior_clover_sessions (project_id) values ('${project}')`))
      .toThrow(/row-level security/);
    expect(() => asUser(owner, "update public.interior_clover_sessions set id = gen_random_uuid()"))
      .toThrow(/permission denied/);
    expect(() => sql(`set role anon; ${connect}`)).toThrow(/permission denied/);
    asUser(owner, `delete from public.interior_design_projects where id = '${project}'`);
    expect(sql("select count(*) from public.interior_clover_sessions")).toBe("0");
    expect(asUser(owner, connect)).toBe("");
  } finally {
    if (started) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"], { env });
    rmSync(tmp, { recursive: true });
  }
}, 30_000);
