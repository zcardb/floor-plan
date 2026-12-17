import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PendingQuotes, QuoteEditor, QuoteSelection, SentQuotes } from "../components/chat-quotes";
import type { ReplyQuote } from "../model/protocol";

const quotes: ReplyQuote[] = [
  { id: "first", messageId: "reply-a", text: "书桌侧对窗户", comment: "保留这个建议" },
  { id: "second", messageId: "reply-b", text: "<img src=x>\n靠墙放柜子", comment: "" },
];

describe("引用回复", () => {
  it("没有选区和引用时不占空间、不触发添加", () => {
    const add = vi.fn();
    expect(renderToStaticMarkup(<QuoteSelection onAdd={add} />)).toBe("");
    expect(renderToStaticMarkup(<PendingQuotes quotes={[]} onChange={vi.fn()} />)).toBe("");
    expect(renderToStaticMarkup(<SentQuotes quotes={[]} />)).toBe("");
    expect(add).not.toHaveBeenCalled();
  });

  it("跨回复引用按添加顺序展示，每段可以独立评论和移除", () => {
    const html = renderToStaticMarkup(<PendingQuotes quotes={quotes} onChange={vi.fn()} />);
    expect(html).toContain("2 段引用待发送");
    expect(html).toMatch(/书桌侧对窗户[\s\S]*保留这个建议[\s\S]*靠墙放柜子/);
    expect(html.match(/maxLength="1000"/gi)).toHaveLength(2);
    for (const index of [1, 2]) {
      expect(html).toContain(`aria-label="引用 ${index} 的评论"`);
      expect(html).toContain(`aria-label="移除引用 ${index}"`);
    }
    expect(html).not.toContain("<img");
  });

  it("先预览引用再确认，允许不填评论，弹层不创建表单或发送按钮", () => {
    const confirm = vi.fn();
    const html = renderToStaticMarkup(<QuoteEditor text={quotes[1].text} onConfirm={confirm} onCancel={vi.fn()} />);
    expect(html).toContain('role="dialog" aria-label="引用回复"');
    expect(html).toContain("&lt;img src=x&gt;\n靠墙放柜子");
    expect(html).toMatch(/<textarea(?=[^>]*aria-label="引用评论")(?=[^>]*maxLength="1000")/i);
    expect(html).toMatch(/<button type="button"[^>]*>取消<\/button>/);
    expect(html).toMatch(/<button type="button"[^>]*>确认添加<\/button>/);
    expect(html).not.toMatch(/<form|提交|发送|\s(?:required|disabled)(?:=|\s|>)/);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("已发送的引文和评论按纯文本展示，不含编辑入口或空白评论", () => {
    const html = renderToStaticMarkup(<SentQuotes quotes={quotes} />);
    expect(html.match(/<blockquote>/g)).toHaveLength(2);
    expect(html).toContain("<p>保留这个建议</p>");
    expect(html).toContain("&lt;img src=x&gt;\n靠墙放柜子");
    expect(html).not.toMatch(/<img|<textarea|<button|<p><\/p>/);
  });
});
