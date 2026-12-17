import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { useSessions } from "../hooks/use-sessions";

function mount(scope: string) {
  let controls: ReturnType<typeof useSessions>;
  function Probe() {
    controls = useSessions("project", scope);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return controls!;
}

afterEach(() => vi.unstubAllGlobals());

it("从其它会话离开项目再重进，默认会话沿用原草稿及队列键，不影响其它账号", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key),
    removeItem: (key: string) => values.delete(key),
  });
  const scope = "owner:project";
  const initial = mount(scope);
  initial.onSession({ id: "a", title: "默认对话" });
  initial.sessions.open("b");
  const returned = mount(scope);
  expect(returned.selected).toBe("b");
  returned.onSession({ id: "b", title: "新对话" });
  returned.sessions.open("a");
  expect(mount(scope).selected).toBeUndefined();
  const other = mount("other:project");
  other.onSession({ id: "b", title: "默认对话" });
  other.sessions.open("a");
  expect(mount("other:project").selected).toBe("a");
  expect(mount(scope).selected).toBeUndefined();
});
