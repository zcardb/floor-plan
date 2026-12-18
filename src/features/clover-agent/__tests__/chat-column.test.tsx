import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CloverChatColumn, CommentComposer } from "../components/clover-chat-column";
import ChatMarkdown from "../components/chat-markdown";
import { SessionList } from "../components/session-menu";
import { pagedListFake } from "@/hooks/use-paged-list.testing";
import { CHAT_LIMITS } from "../model/chat";
import { CHAT_MODELS } from "../model/models";
import type { CloverAgent } from "../hooks/use-clover-agent";

vi.mock("@/hooks/use-paged-list", () => import("@/hooks/use-paged-list.testing"));

const agent = (overrides: Partial<CloverAgent> = {}): CloverAgent => ({
  connection: "unavailable",
  reason: "对话服务尚未接入",
  comments: [],
  draft: null,
  pending: [],
  pins: [],
  pick: vi.fn(),
  setDraftText: vi.fn(),
  addDraftImages: vi.fn(),
  removeDraftImage: vi.fn(),
  confirmDraft: vi.fn(),
  cancelDraft: vi.fn(),
  withdraw: vi.fn(),
  updateText: vi.fn(),
  resolve: vi.fn(),
  composerDraft: { text: "", files: [] },
  setComposerDraft: vi.fn(),
  model: CHAT_MODELS[0].id,
  setModel: vi.fn(),
  draftKey: "user:project:session",
  sessions: {
    current: { id: "s1", title: "客厅方案" },
    loading: false,
    version: 3,
    source: vi.fn(),
    open: vi.fn(),
    create: vi.fn(),
    rename: vi.fn(),
  },
  hasOlder: false,
  loadingOlder: false,
  loadOlder: vi.fn(),
  messages: [],
  busy: false,
  queue: { items: [], paused: false, awaitingDecision: false, submitting: null, remove: vi.fn(), setPaused: vi.fn(), edit: vi.fn(), move: vi.fn(), steer: vi.fn() },
  cancel: vi.fn(),
  retryTurn: vi.fn(),
  confirm: vi.fn(),
  sendAll: vi.fn(async () => false),
  retry: vi.fn(),
  ...overrides,
});

const pendingComment = {
  id: "c1",
  number: 2,
  target: { kind: "room" as const, id: "r1" },
  targetLabel: "客厅",
  text: "把这里换成落地窗",
  images: [{ id: "i1", name: "窗.png", url: "blob:window" }],
  phase: "queued" as const,
  createdAt: 1,
  alive: true,
  anchor: [0, 0] as [number, number],
};

describe("CloverChatColumn", () => {
  it("发送操作栏显示所选模型，生成中禁用选择但不阻止停止", () => {
    const model = CHAT_MODELS[0];
    const render = (busy: boolean) => renderToStaticMarkup(<CloverChatColumn
      agent={agent({ busy, connection: "online", model: model.id })} loggedIn login={vi.fn()} onSelectObject={vi.fn()} />);
    const available = render(false);
    expect(available).toMatch(/<button(?=[^>]*aria-label="选择")(?=[^>]*aria-pressed="false")/);
    expect(available).not.toContain("退出评论");
    expect(available).toContain(`aria-label="选择模型：${model.name}"`);
    expect(available).toContain(`<span>${model.name}</span>`);
    expect(available).not.toMatch(/<button(?=[^>]*选择模型：)[^>]*disabled/);
    const busy = render(true);
    expect(busy).toMatch(/<button(?=[^>]*选择模型：)[^>]*disabled/);
    expect(busy).toContain('aria-label="停止生成"');
  });
  it("左下角选择入口反映画布工具的开启状态", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent()} loggedIn login={vi.fn()}
      onSelectObject={vi.fn()} selectionActive />);
    expect(html).toMatch(/<button(?=[^>]*aria-label="选择")(?=[^>]*aria-pressed="true")/);
    expect(html).toContain("<span>选择</span>");
  });
  it("游客看到对话栏与登录提示，发送按钮可点击（点击后触发登录）", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "idle", reason: "" })} loggedIn={false} login={vi.fn()} />);
    expect(html).toContain("设计对话");
    expect(html).toContain("你好，我是小筑");
    expect(html).toContain("未登录");
    expect(html).toContain("登录后可发送消息");
    expect(html).toContain("aria-label=\"发送\"");
    expect(html).not.toMatch(/aria-label="发送"[^>]*disabled/);
    expect(html).not.toContain("对话服务尚未接入");
    expect(html).toMatch(/aria-label="新建对话"[^>]*disabled/);
  });

  it("会话切换和新建在等待收讫时锁定，生成中可以切换", () => {
    const render = (props: Partial<CloverAgent>) => renderToStaticMarkup(
      <CloverChatColumn agent={agent({ connection: "online", ...props })} loggedIn login={vi.fn()}
        renderProjectMenu={({ triggerTitle, history }) => <><button>{triggerTitle}</button>{history}</>} />,
    );
    expect(render({})).toContain(">客厅方案</button>");
    expect(render({})).toContain("会话历史");
    expect(render({})).toContain("新建对话");
    const offline = render({ sessions: { ...agent().sessions, current: null } });
    expect(offline).toContain(">设计对话</button>");
    expect(offline).toMatch(/<input(?=[^>]*搜索历史对话)[^>]*disabled/);
    expect(render({ busy: true })).not.toMatch(/<button(?=[^>]*新建对话)[^>]*disabled/);
    const inFlight = render({ busy: true, queue: { ...agent().queue, submitting: "waiting" } });
    expect(inFlight).toContain("消息发出后可切换对话");
    expect(inFlight).toMatch(/<button(?=[^>]*新建对话)[^>]*disabled/);
  });

  it("对话历史每页 10 条；第 11 条出现时才挂载滚动哨兵，并支持重命名和重试", () => {
    const { sessions } = agent();
    const render = () => renderToStaticMarkup(<SessionList sessions={sessions} reason="" />);
    pagedListFake.reset();
    pagedListFake.remote.list = [sessions.current, { id: "s2", title: "书房" },
      ...Array.from({ length: 8 }, (_, i) => ({ id: String(i), title: `卧室 ${i}` }))];
    expect(render()).not.toContain("正在加载更多");
    pagedListFake.remote.total = 11;
    const html = render();
    expect(pagedListFake.options).toMatchObject({ key: "3:", pageSize: 10 });
    const first = { page: 1, pageSize: 10 };
    pagedListFake.options?.remote?.(first);
    expect(sessions.source).toHaveBeenCalledWith(first, "");
    expect(html).toContain('aria-current="true"');
    expect(html).toMatch(/<input(?=[^>]*搜索历史对话)[^>]*maxLength="60"/i);
    expect(html).toContain("重命名对话：书房");
    expect(html).toContain("正在加载更多");
    pagedListFake.loading = true;
    const loading = render();
    expect(loading).toContain("加载对话中");
    expect(loading).not.toMatch(/重命名对话：书房|正在加载更多/);
    pagedListFake.loading = false;
    pagedListFake.error = "读取失败";
    expect(render()).toContain("重试");
    pagedListFake.reset();
  });

  it("已登录但服务未接入：显示真实原因、禁用发送、提供重新连接", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent()} loggedIn login={vi.fn()} />);
    expect(html).toContain("暂不可用");
    expect(html).toContain("对话服务尚未接入");
    expect(html).toMatch(/aria-label="发送"[^>]*disabled/);
    expect(html).toContain("重新连接");
  });

  it("已连接时显示已连接状态，空白时禁用发送，单独的评论可以发送", () => {
    const empty = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "online", reason: "" })} loggedIn login={vi.fn()} />);
    expect(empty).toContain("已连接");
    expect(empty).toMatch(/aria-label="发送"[^>]*disabled/);
    const withComment = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "online", reason: "", pending: [pendingComment] })} loggedIn login={vi.fn()} />);
    expect(withComment).toContain("1 条评论待发送");
    expect(withComment).not.toMatch(/aria-label="发送"[^>]*disabled/);
  });

  it("恢复文字草稿，纯文字可以发送，超过长度上限时保留内容并提示", () => {
    const renderText = (text: string) => renderToStaticMarkup(
      <CloverChatColumn agent={agent({ connection: "online", composerDraft: { text, files: [] } })} loggedIn login={vi.fn()} />,
    );
    expect(renderText("   ")).toMatch(/aria-label="发送"[^>]*disabled/);
    expect(renderText("客厅采光怎么样？")).toContain("客厅采光怎么样？");
    expect(renderText("客厅采光怎么样？")).not.toMatch(/aria-label="发送"[^>]*disabled/);
    const long = "字".repeat(CHAT_LIMITS.maxTextLength + 1);
    expect(renderText(long)).toContain(long);
    expect(renderText(long)).toContain(`最多输入 ${CHAT_LIMITS.maxTextLength} 字`);
    expect(renderText(long)).toMatch(/aria-label="发送"[^>]*disabled/);
  });

  it("串联用户评论、工具、流式回复；生成中无新输入时只有停止入口", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent({
      connection: "online", busy: true, messages: [
        { id: "u", role: "user", text: "还有这个", comments: [{ ...pendingComment, imageUrls: [] }] },
        { id: "t", role: "tool", title: "读取当前方案", status: "succeeded", text: "共 3 个房间" },
        { id: "a", role: "assistant", text: "正在分析客厅采光", status: "running" },
      ],
    })} loggedIn login={vi.fn()} />);
    expect(html).toContain("把这里换成落地窗");
    expect(html).toMatch(/还有这个[\s\S]*读取当前方案[\s\S]*共 3 个房间[\s\S]*正在分析客厅采光/);
    expect(html).toContain('aria-label="停止生成"');
    expect(html).not.toContain('aria-label="发送"');
    expect(html).not.toContain("你好，我是小筑");
    expect(html).toContain('aria-label="小筑"');
    expect(html).toContain("处理过程");
  });

  it("回复完成后只预览确实提到的风格，嵌套名称取最长匹配，按首次提及顺序最多三个", () => {
    const renderStyles = ["原木", "法式", "北欧", "北欧原木", "奶油风", "新中式"].map(name => ({ id: name, name }));
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent({ messages: [{
      id: "reply", role: "assistant", status: "succeeded", text: "效果图推荐北欧原木、奶油风，再比较北欧原木、法式和新中式。",
    }] })} loggedIn login={vi.fn()} renderStyles={renderStyles} onPreviewStyle={vi.fn()} />);
    expect(html.match(/aria-label="预览效果：[^"]+"/g)).toEqual([
      'aria-label="预览效果：北欧原木"', 'aria-label="预览效果：奶油风"', 'aria-label="预览效果：法式"',
    ]);
    expect(html).not.toContain('aria-label="预览效果"');
  });

  it("无真实名称时只为本轮明确的效果图请求展示普通预览；不为其它轮次、失败或生成中回复补入口", () => {
    const messages: CloverAgent["messages"] = [
      { id: "one", role: "user", text: "我想看装修效果图" },
      { id: "tool", role: "tool", text: "已读取当前设计", status: "succeeded" },
      { id: "answer", role: "assistant", text: "试试没有列入目录的海岛风。", status: "succeeded" },
      { id: "two", role: "user", text: "造价呢" },
      { id: "plain", role: "assistant", text: "还需要补充单价。", status: "succeeded" },
      { id: "failed", role: "assistant", text: "渲染图", status: "failed" },
      { id: "live", role: "assistant", text: "北欧", status: "running" },
    ];
    const render = (onPreviewStyle?: (id?: string) => void) => renderToStaticMarkup(<CloverChatColumn
      agent={agent({ messages })} loggedIn login={vi.fn()} renderStyles={[{ id: "nordic", name: "北欧" }]}
      onPreviewStyle={onPreviewStyle} />);
    const preview = vi.fn();
    expect(render(preview).match(/aria-label="预览效果[^"]*"/g)).toEqual(['aria-label="预览效果"']);
    expect(preview).not.toHaveBeenCalled();
    expect(render()).not.toContain("预览效果");
  });

  it("生成中有内容时同一个主按钮从停止切换为加入队列，队首保留独立暂停入口", () => {
    const items = ["客厅", "书房"].map(text => ({
      id: text, model: CHAT_MODELS[0].id, payload: { text, comments: [], images: [] },
    }));
    const html = (paused: boolean, awaitingDecision: boolean) => renderToStaticMarkup(<CloverChatColumn
      agent={agent({
        busy: !awaitingDecision, connection: "online",
        composerDraft: { text: "继续调整", files: [] },
        queue: { ...agent().queue, items, paused, awaitingDecision },
      })} loggedIn login={vi.fn()} />);
    const running = html(false, false);
    expect(running.match(/class="clover-send"/g)).toHaveLength(1);
    expect(running).not.toContain('aria-label="停止生成"');
    expect(running).toContain('aria-label="加入队列"');
    expect(running).toContain('aria-label="暂停队列"');
    expect(running).toContain('aria-label="移除排队消息 2"');
    expect(html(true, false)).toContain('aria-label="恢复队列"');
    expect(html(false, true)).toContain("等待处理提案");
  });

  it("生成中仅附图、引用或评论也能排队，纯空白则仍是停止", () => {
    const render = (overrides: Partial<CloverAgent>) => renderToStaticMarkup(<CloverChatColumn
      agent={agent({ connection: "online", busy: true, ...overrides })} loggedIn login={vi.fn()} />);
    const quote = { id: "q", messageId: "m", text: "餐厅", comment: "" };
    for (const html of [
      render({ composerDraft: { text: "", files: [new File(["image"], "户型.png", { type: "image/png" })] } }),
      render({ composerDraft: { text: "", files: [], quotes: [quote] } }),
      render({ pending: [pendingComment] }),
    ]) {
      expect(html.match(/class="clover-send"/g)).toHaveLength(1);
      expect(html).toContain('aria-label="加入队列"');
      expect(html).not.toMatch(/aria-label="加入队列"[^>]*disabled|aria-label="停止生成"/);
    }
    const blank = render({ composerDraft: { text: "   ", files: [] } });
    expect(blank).toContain('aria-label="停止生成"');
    expect(blank).not.toContain('aria-label="加入队列"');
  });

  it("待确认提案且无新输入时，唯一的暂停或恢复入口移至主按钮", () => {
    const items = [{ id: "1", model: CHAT_MODELS[0].id, payload: { text: "调整动线", comments: [], images: [] } }];
    for (const paused of [false, true]) {
      const html = renderToStaticMarkup(<CloverChatColumn agent={agent({
        connection: "online", queue: { ...agent().queue, items, paused, awaitingDecision: true },
      })} loggedIn login={vi.fn()} />);
      const label = paused ? "恢复队列" : "暂停队列";
      expect(html.match(/aria-label="(?:恢复|暂停)队列"/g)).toEqual([`aria-label="${label}"`]);
      expect(html).toContain(`aria-label="${label}" class="clover-send"`);
      expect(html).not.toMatch(/aria-label="(?:恢复|暂停)队列"[^>]*disabled|aria-label="加入队列"/);
    }
  });

  it("长历史仅挂载可见区附近的消息，向上加载时禁用重复请求", () => {
    const render = (loadingOlder: boolean) => renderToStaticMarkup(<CloverChatColumn agent={agent({
      connection: "online", hasOlder: true, loadingOlder,
      messages: Array.from({ length: 400 }, (_, i) => ({ role: "user", id: String(i), text: `问题 ${i}` })),
    })} loggedIn login={vi.fn()} />);
    const html = render(false);
    expect(html).toContain("加载更早的消息");
    expect(html).toContain("问题 0");
    expect(html.match(/class="clover-row"/g)?.length).toBeLessThan(30);
    expect(render(true)).toMatch(/class="clover-older"[^>]*disabled/);
  });

  it("只对待确认修改显示操作，只对允许重试的错误显示重试", () => {
    const render = (pending: boolean) => renderToStaticMarkup(<CloverChatColumn agent={agent({
      connection: "online", messages: [
        { id: "p", role: "proposal", text: "沙发右移 200 mm", status: pending ? "running" : "succeeded" },
        { id: "e", role: "error", text: "网络断开", retryable: pending },
      ],
    })} loggedIn login={vi.fn()} />);
    const waiting = render(true);
    expect(waiting).toContain("应用修改");
    expect(waiting).toContain("拒绝");
    expect(waiting).toContain("重试");
    const done = render(false);
    expect(done).toContain("已应用");
    expect(done).not.toContain("应用修改");
    expect(done).not.toContain("重试");
  });

  it("Markdown 支持表格和安全外链，不执行原始 HTML 或加载模型给出的图片", () => {
    const html = renderToStaticMarkup(<ChatMarkdown text={[
      "**房间** [参考](https://example.org) [链接](javascript:alert) <img src=x onerror=alert(1)> ![图片](https://example.org/tracker)",
      "", "| 位置 | 尺寸 |", "| --- | --- |", "| 客厅 | 3m |",
    ].join("\n")} />);
    expect(html).toContain("<strong>房间</strong>");
    expect(html).toContain("<table>");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toMatch(/javascript:|<img|tracker|onerror/);
  });

  it("待发送评论显示编号、部件名、文字与图片；对象已不存在时给出标记且不提供定位", () => {
    const orphan = { ...pendingComment, id: "c2", number: 3, phase: "orphaned" as const, alive: false, anchor: null, text: "这面墙保留" };
    const html = renderToStaticMarkup(
      <CloverChatColumn agent={agent({ connection: "online", reason: "", pending: [pendingComment, orphan] })} loggedIn login={vi.fn()} onLocate={vi.fn()} />,
    );
    expect(html).toContain("2 条评论待发送");
    expect(html).toContain(">2</span>");
    expect(html).toContain("客厅");
    expect(html).toContain("把这里换成落地窗");
    expect(html).toContain("blob:window");
    expect(html).toContain("对象已不存在");
    expect(html).toContain("这面墙保留");
    expect(html).toContain("定位");
  });

  it("登录过期时说明原因并禁用发送", () => {
    const html = renderToStaticMarkup(<CloverChatColumn agent={agent({ connection: "expired", reason: "登录已过期，请重新登录" })} loggedIn login={vi.fn()} />);
    expect(html).toContain("登录已过期");
    expect(html).toMatch(/aria-label="发送"[^>]*disabled/);
  });
});

describe("CommentComposer", () => {
  const draft = { ...pendingComment, number: 0, phase: "draft" as const, text: "", images: [] };
  it("选中对象即可输入，不抢焦点；展开时仅呈现横向操作条和切回按钮", () => {
    const collapsed = renderToStaticMarkup(<CommentComposer inline onEdit={vi.fn()} agent={agent()} />);
    expect(collapsed).toContain('placeholder="添加评论…"');
    expect(collapsed).not.toMatch(/autofocus|取消评论|aria-label="发送"/i);
    expect(collapsed).toContain('aria-label="展开编辑"');
    expect(collapsed).toContain('aria-label="添加图片"');
    const expanded = renderToStaticMarkup(<CommentComposer inline onEdit={vi.fn()} agent={agent()}><button>复制对象</button></CommentComposer>);
    expect(expanded).toMatch(/收起编辑[\s\S]*复制对象/);
    expect(expanded).not.toMatch(/textarea|取消评论|确认评论|添加图片/);
  });
  it("草稿为空时不能确认；有文字后可以确认", () => {
    const empty = renderToStaticMarkup(<CommentComposer agent={agent({ draft })} />);
    expect(empty).toContain("客厅");
    expect(empty).not.toContain("评论会加入左侧输入框");
    expect(empty).not.toContain('aria-label="发送"');
    expect(empty).not.toContain('选择模型：');
    expect(empty).toMatch(/aria-label="确认评论"[^>]*disabled/);
    const filled = renderToStaticMarkup(<CommentComposer agent={agent({ draft: { ...draft, text: "换成一米八的床" } })} />);
    expect(filled).toContain('aria-label="确认评论"');
    expect(filled).not.toMatch(/aria-label="确认评论"[^>]*disabled/);
  });
  it("没有草稿时不渲染", () => {
    expect(renderToStaticMarkup(<CommentComposer agent={agent({ draft: null })} />)).toBe("");
  });
  it("附图允许不另填文字，可以预览和移除", () => {
    const html = renderToStaticMarkup(<CommentComposer agent={agent({ draft: { ...draft, images: pendingComment.images } })} />);
    expect(html).toContain("预览 窗.png");
    expect(html).toContain("移除图片 窗.png");
    expect(html).not.toMatch(/aria-label="确认评论"[^>]*disabled/);
  });
});
