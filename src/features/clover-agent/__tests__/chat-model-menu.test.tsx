import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatModelMenu } from "../components/chat-model-menu";
import { readChatModel, rememberChatModel } from "../model/model-preferences";
import { CHAT_MODELS, IMAGE_MODEL } from "../model/models";

vi.mock("@/components/ui/dropdown-menu", () => {
  const content = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    DropdownMenu: content, DropdownMenuTrigger: content, DropdownMenuContent: content, DropdownMenuLabel: content,
    DropdownMenuItem: ({ children }: { children: ReactNode }) => <div role="menuitem">{children}</div>,
  };
});

const defaultModel = "google/gemini-3.8-flash";
afterEach(() => vi.unstubAllGlobals());

describe("首页和工作台共用模型菜单", () => {
  it("生成户型只允许九个对话模型，工作台另有图片模型", () => {
    const render = (plan: boolean) => renderToStaticMarkup(
      <ChatModelMenu value={IMAGE_MODEL} plan={plan} onChange={vi.fn()} />,
    );
    const home = render(true), workbench = render(false);
    expect(home.match(/role="menuitem"/g)).toHaveLength(9);
    expect(home).toContain('aria-label="选择模型：Gemini 3.8 Flash"');
    expect(home).not.toContain("Seedream");
    expect(workbench.match(/role="menuitem"/g)).toHaveLength(10);
    expect(workbench).toContain("Seedream 5 · 文生图");
    for (const model of CHAT_MODELS.filter(m => m.id !== IMAGE_MODEL)) {
      expect(home).toContain(model.name);
      expect(workbench).toContain(model.name);
    }
  });

  it("首选模型为空、无效或误存图片模型时读取默认值；图片模型不覆盖对话偏好", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      setItem: (k: string, v: string) => storage.set(k, v),
      getItem: (k: string) => storage.get(k) ?? null,
    });
    expect(readChatModel()).toBe(defaultModel);
    rememberChatModel("moonshotai/kimi-k3");
    rememberChatModel(IMAGE_MODEL);
    rememberChatModel("unknown");
    expect(readChatModel()).toBe("moonshotai/kimi-k3");
    const key = [...storage.keys()][0];
    storage.set(key, IMAGE_MODEL);
    expect(readChatModel()).toBe(defaultModel);
    storage.set(key, "unknown");
    expect(readChatModel()).toBe(defaultModel);
  });

  it("浏览器拒绝存储不影响读取或选择", () => {
    const deny = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: deny, setItem: deny });
    expect(readChatModel()).toBe(defaultModel);
    expect(() => rememberChatModel("moonshotai/kimi-k3")).not.toThrow();
  });
});
