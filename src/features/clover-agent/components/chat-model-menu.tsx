import { Check, ChevronDown } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CHAT_MODELS, IMAGE_MODEL } from "../model/models";
import { DEFAULT_CHAT_MODEL } from "../model/model-preferences";
import "./chat-model-menu.css";

interface Props {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  plan?: boolean;
}

const planModels = CHAT_MODELS.filter(model => model.id !== IMAGE_MODEL);

/** 首页生成户型和工作台设计对话共享同一菜单；户型入口不提供文生图。 */
export function ChatModelMenu({ value, onChange, disabled, plan }: Props) {
  const models = plan ? planModels : CHAT_MODELS;
  const selected = models.find(model => model.id === value) ?? models.find(model => model.id === DEFAULT_CHAT_MODEL)!;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="clover-model-trigger" aria-label={`选择模型：${selected.name}`} disabled={disabled}>
          <span>{selected.name}</span><ChevronDown size={13} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="toolbar-menu clover-model-menu" side="top" align="end" sideOffset={8} collisionPadding={12}>
        <DropdownMenuLabel className="project-menu-heading">选择模型</DropdownMenuLabel>
        {models.map(({ id, name }) => {
          const active = selected.id === id;
          return (
            <DropdownMenuItem key={id} aria-current={active || undefined} data-active={active || undefined}
              disabled={disabled} onSelect={() => onChange(id)}>
              {id === IMAGE_MODEL ? name + " · 文生图" : name}
              {active && <Check size={15} aria-hidden="true" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
