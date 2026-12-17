import { Bot, Check, Library, Loader2, RefreshCw } from "lucide-react";
import { ListLoadMore } from "@/components/list-load-more/list-load-more";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EditorTooltip } from "@/components/ui/editor-tooltip";
import { ASSISTANT_PRESETS, assistantPage } from "@/features/ai-design";
import { usePagedList } from "@/hooks/use-paged-list";
import { MENU_PAGE_SIZE } from "@/lib/paging";
import "./assistant-menu.css";

type Choice = { name: string; prompt: string };
interface Props {
  value?: Choice;
  enabled: boolean;
  loggedIn?: boolean;
  disabled?: boolean;
  onChange: (assistant: Choice | undefined) => void;
  onEnabledChange: (enabled: boolean) => void;
}

function Option({ item, value, onChange }: Pick<Props, "value" | "onChange"> & { item?: Choice }) {
  const active = item ? item.name === value?.name && item.prompt === value.prompt : !value;
  return (
    <DropdownMenuItem data-active={active || undefined} aria-current={active || undefined}
      onSelect={() => onChange(item && { name: item.name, prompt: item.prompt })}>
      <span>{item?.name ?? "小筑"}</span>
      {active && <Check size={15} aria-hidden="true" />}
    </DropdownMenuItem>
  );
}

function PersonalAssistants(props: Pick<Props, "value" | "onChange">) {
  const list = usePagedList({ key: "assistants", remote: assistantPage, pageSize: MENU_PAGE_SIZE });
  return (
    <>
      <DropdownMenuLabel className="project-menu-heading">我的小助手</DropdownMenuLabel>
      {list.list.map(item => <Option key={item.id} item={item} {...props} />)}
      {list.error ? (
        <DropdownMenuItem onSelect={event => { event.preventDefault(); list.reload(); }}>
          <RefreshCw size={14} />读取失败，重试
        </DropdownMenuItem>
      ) : list.loading ? <DropdownMenuItem disabled><Loader2 className="animate-spin" size={14} />正在加载</DropdownMenuItem>
        : !list.list.length ? <DropdownMenuItem disabled>暂无个人小助手</DropdownMenuItem> : <ListLoadMore list={list} />}
    </>
  );
}

export function AssistantMenu({ value, enabled, loggedIn = true, disabled, onChange, onEnabledChange }: Props) {
  const label = "选择小助手：" + (value?.name ?? "小筑");
  return (
    <DropdownMenu>
      <EditorTooltip label={label + (enabled ? " · 知识库已开启" : " · 知识库已关闭")} side="top">
        <DropdownMenuTrigger asChild>
          <button type="button" className="clover-icon-button clover-assistant-trigger" aria-label={label} disabled={disabled}
            data-enabled={enabled} data-active={!!value}>
            <Bot size={17} strokeWidth={1.75} />
          </button>
        </DropdownMenuTrigger>
      </EditorTooltip>
      <DropdownMenuContent side="top" align="center" className="toolbar-menu clover-assistant-menu"
        collisionPadding={12} sideOffset={8}>
        <DropdownMenuCheckboxItem checked={enabled} onCheckedChange={onEnabledChange}
          onSelect={event => event.preventDefault()}>
          <Library size={15} />使用知识库
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="project-menu-heading">小助手</DropdownMenuLabel>
        <Option value={value} onChange={onChange} />
        {ASSISTANT_PRESETS.map(item => <Option key={item.name} item={item} value={value} onChange={onChange} />)}
        {loggedIn && <PersonalAssistants value={value} onChange={onChange} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
