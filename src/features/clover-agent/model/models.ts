/** IDs come from the existing Enter integrations. Never route non-chat protocols directly. */
export const IMAGE_MODEL = "doubao/seedream-5";
export const CHAT_MODELS = [
  { id: "alibaba/qwen-3.8-max", name: "Qwen 3.8 Max" },
  { id: "moonshotai/kimi-k3", name: "Kimi K3" },
  { id: "minimax/minimax-m3", name: "MiniMax M3" },
  { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5" },
  { id: "anthropic/claude-opus-5.5", name: "Claude Opus 5.5" },
  { id: "openai/gpt-6.1-sol", name: "GPT 6.1 Sol" },
  { id: "openai/gpt-6-astra", name: "GPT 6 Astra" },
  { id: "openai/gpt-6-luna", name: "GPT 6 Luna" },
  { id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  { id: IMAGE_MODEL, name: "Seedream 5" },
] as const;

export const findChatModel = (id: unknown) => CHAT_MODELS.find(model => model.id === id);
