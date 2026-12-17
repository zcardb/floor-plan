import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DropdownMenuContent, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Logo } from '@/components/logo/logo';
import { ProjectMenu } from '../components/project-menu';

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => [initial, vi.fn()],
  useRef: (current: unknown) => ({ current }),
}));
vi.mock('../hooks/use-project-creation', () => ({ useProjectCreation: () => ({ actions: {} }) }));

type Node = ReactElement<Record<string, unknown>>;
function nodes(tree: ReactNode): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return isValidElement<Record<string, unknown>>(tree) ? [tree, ...nodes(tree.props.children as ReactNode)] : [];
}

function render(history?: ReactNode, triggerTitle?: string) {
  return nodes(ProjectMenu({
    project: { id: 'p', name: '项目名称', updatedAt: '', revision: 1, cloud: true },
    loggedIn: true, localProjects: [], onOpen: vi.fn(), onBack: vi.fn(), onCreateProject: vi.fn(),
    email: 'test@example.invalid', onLogout: vi.fn(), triggerTitle, history,
  }));
}

describe('对话栏中的项目菜单', () => {
  it('Logo 后显示会话名，三个项目入口下方是会话历史，没有账号区', () => {
    const history = <input type="search" aria-label="搜索历史对话" />;
    const tree = render(history, '客厅改造');
    const trigger = tree.find(n => n.props.className === 'project-menu-trigger')!;
    expect(trigger.props['aria-label']).toBe('切换对话：客厅改造');
    expect(nodes(trigger).some(n => n.type === Logo)).toBe(true);
    expect(tree.find(n => n.props.className === 'project-menu-title')!.props.children).toBe('客厅改造');
    expect(tree.find(n => n.type === DropdownMenuContent)!.props.className).toContain('clover-session-menu');
    const entries = tree.filter(n => n.props.className === 'project-menu-entry');
    expect(entries.map(n => n.props.children)).toEqual(['返回', '新建项目', '切换项目']);
    const separator = tree.findIndex(n => n.type === DropdownMenuSeparator);
    expect(separator).toBeGreaterThan(tree.indexOf(entries[2]));
    expect(tree.indexOf(history)).toBeGreaterThan(separator);
    expect(tree.some(n => n.props.className === 'project-menu-email')).toBe(false);
  });

  it('历史区的键盘输入不传给菜单快捷定位，不阻止默认输入和点击，中文输入时 Esc 不关闭菜单', () => {
    const tree = render(<input />);
    expect(tree.some(n => n.props['aria-label'] === '切换对话：设计对话')).toBe(true);
    const group = tree.find(n => n.props['aria-label'] === '会话历史')!;
    const event = { stopPropagation: vi.fn(), preventDefault: vi.fn(), isComposing: true };
    (group.props.onKeyDown as (e: typeof event) => void)(event);
    expect(event.stopPropagation).toHaveBeenCalledOnce();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(group.props.onClick).toBeUndefined();
    const menu = tree.find(n => n.type === DropdownMenuContent)!;
    (menu.props.onEscapeKeyDown as (e: typeof event) => void)(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('不提供历史区时仍展示项目名和账号操作', () => {
    const tree = render(undefined, '客厅改造');
    expect(tree.some(n => n.props['aria-label'] === '项目：项目名称')).toBe(true);
    expect(tree.some(n => n.props.className === 'project-menu-email')).toBe(true);
    expect(tree.some(n => n.props['aria-label'] === '会话历史')).toBe(false);
  });
});
