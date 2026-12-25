import { useI18n } from "../i18n";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  Cpu,
  Download,
  ExternalLink,
  HardDrive,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { createRead } from "../utils/read";
import { useRead } from "../utils/useRead";
import { formatBytes } from "../utils/format";
import {
  LocalAiChatDeltaEvent,
  LocalAiChatMessage,
  LocalAiLogEvent,
  LocalAiOverview,
  RemoteMlxModel,
} from "../types";
import { TerminalDrawer, type TerminalHandle } from "../components/TerminalDrawer";

const localAiRead = createRead(() => invoke<LocalAiOverview>("get_local_ai_overview"), 10_000);

interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tokens_per_sec?: number | null;
  error?: string | null;
  streaming?: boolean;
}

interface ChatSession {
  id: string;
  title: string;
  model: string;
  updatedAt: number;
  messages: UiMessage[];
}

const SESSIONS_STORAGE_KEY = "mymacpulse.local_ai.sessions.v1";

function loadSavedSessions(): ChatSession[] {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.id === "string" && Array.isArray(s.messages))
      .map((s) => ({
        ...s,
        messages: s.messages.map((m: UiMessage) => ({ ...m, streaming: false })),
      }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 50);
  } catch {
    return [];
  }
}

function saveSessions(sessions: ChatSession[]) {
  try {
    localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(sessions.slice(0, 50)));
  } catch {
    // ignore quota errors
  }
}

function makeSessionTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > 26 ? `${clean.slice(0, 26)}…` : clean;
}

type EndpointPreset = "mlx" | "custom";

const DEFAULT_MLX_ENDPOINT = "http://127.0.0.1:8080/v1";

type ModelCategory = "all" | "trending" | "light" | "general" | "coding" | "reasoning";

type ModelCapability =
  | "tools"
  | "agent"
  | "thinking"
  | "coding"
  | "long_ctx"
  | "writing"
  | "fast";

interface CapabilityMeta {
  labelKey:
    | "工具 / MCP"
    | "Agent / Skill"
    | "深度思考"
    | "代码"
    | "长上下文"
    | "写作翻译"
    | "极速对话";
  tipKey:
    | "支持 OpenAI Tool Calling，可通过外部客户端（如 LM Studio / Cline / Cherry Studio）挂载 MCP"
    | "工具调用与指令遵循较稳，适合多步 Agent 与 Skill 编排"
    | "支持思维链（Thinking / Reasoning）深度推理"
    | "针对代码生成、重构与工程排错优化"
    | "支持超长上下文窗口，适合大文档与多工具 Schema"
    | "文风自然，适合写作、润色与多语言翻译"
    | "超低延迟与极低内存占用，适合轻量问答与快速验证";
  bg: string;
  color: string;
}

const CAPABILITY_META: Record<ModelCapability, CapabilityMeta> = {
  tools: {
    labelKey: "工具 / MCP",
    tipKey:
      "支持 OpenAI Tool Calling，可通过外部客户端（如 LM Studio / Cline / Cherry Studio）挂载 MCP",
    bg: "var(--mac-accent-soft)",
    color: "var(--mac-accent)",
  },
  agent: {
    labelKey: "Agent / Skill",
    tipKey: "工具调用与指令遵循较稳，适合多步 Agent 与 Skill 编排",
    bg: "var(--mac-green-soft)",
    color: "var(--mac-green)",
  },
  thinking: {
    labelKey: "深度思考",
    tipKey: "支持思维链（Thinking / Reasoning）深度推理",
    bg: "var(--mac-orange-soft)",
    color: "var(--mac-orange)",
  },
  coding: {
    labelKey: "代码",
    tipKey: "针对代码生成、重构与工程排错优化",
    bg: "var(--mac-grouped)",
    color: "var(--mac-text-secondary)",
  },
  long_ctx: {
    labelKey: "长上下文",
    tipKey: "支持超长上下文窗口，适合大文档与多工具 Schema",
    bg: "var(--mac-grouped)",
    color: "var(--mac-text-secondary)",
  },
  writing: {
    labelKey: "写作翻译",
    tipKey: "文风自然，适合写作、润色与多语言翻译",
    bg: "var(--mac-grouped)",
    color: "var(--mac-text-secondary)",
  },
  fast: {
    labelKey: "极速对话",
    tipKey: "超低延迟与极低内存占用，适合轻量问答与快速验证",
    bg: "var(--mac-grouped)",
    color: "var(--mac-text-secondary)",
  },
};

interface CatalogModel {
  id: string;
  title: string;
  vendor: string;
  params: string;
  sizeHint: string;
  ramGb: number;
  category: Exclude<ModelCategory, "all" | "trending">;
  capabilities: ModelCapability[];
  descKey:
    | "最新 Qwen3.5 超轻极速版，毫秒级响应"
    | "最新 4B 全能小钢炮，后台常驻无感"
    | "Google 最新 Gemma 4 端侧模型，轻快精准"
    | "MLX 社区最火 9B 主力，速度与质量兼得"
    | "原生支持思考与快速双模式切换"
    | "Google QAT 感知量化 12B，写作翻译出色"
    | "24GB 机型高画质旗舰主力，复杂任务稳健"
    | "新版 DeepSeek-R1-0528 蒸馏推理模型"
    | "Mistral 新一代代码 Agent 模型，工程能力强"
    | "MoE 架构仅激活 3B 参数，24GB 编程飞快"
    | "社区顶流 27B 新旗舰，24GB 可跑顶配";
}

const DOWNLOADABLE_MODELS: CatalogModel[] = [
  {
    id: "mlx-community/Qwen3.5-0.8B-4bit",
    title: "Qwen3.5 0.8B",
    vendor: "Alibaba",
    params: "0.8B · 4-bit",
    sizeHint: "~0.5 GB",
    ramGb: 1,
    category: "light",
    capabilities: ["fast", "thinking"],
    descKey: "最新 Qwen3.5 超轻极速版，毫秒级响应",
  },
  {
    id: "mlx-community/Qwen3.5-4B-MLX-4bit",
    title: "Qwen3.5 4B",
    vendor: "Alibaba",
    params: "4B · 4-bit",
    sizeHint: "~2.4 GB",
    ramGb: 4,
    category: "light",
    capabilities: ["tools", "thinking", "long_ctx"],
    descKey: "最新 4B 全能小钢炮，后台常驻无感",
  },
  {
    id: "mlx-community/gemma-4-e4b-it-4bit",
    title: "Gemma 4 E4B",
    vendor: "Google",
    params: "4B · 4-bit",
    sizeHint: "~2.6 GB",
    ramGb: 4,
    category: "light",
    capabilities: ["tools", "thinking", "long_ctx"],
    descKey: "Google 最新 Gemma 4 端侧模型，轻快精准",
  },
  {
    id: "mlx-community/Qwen3.5-9B-MLX-4bit",
    title: "Qwen3.5 9B",
    vendor: "Alibaba",
    params: "9B · 4-bit",
    sizeHint: "~5.2 GB",
    ramGb: 7,
    category: "general",
    capabilities: ["tools", "agent", "thinking", "long_ctx"],
    descKey: "MLX 社区最火 9B 主力，速度与质量兼得",
  },
  {
    id: "mlx-community/Qwen3-8B-4bit",
    title: "Qwen3 8B",
    vendor: "Alibaba",
    params: "8B · 4-bit",
    sizeHint: "~4.6 GB",
    ramGb: 6,
    category: "general",
    capabilities: ["tools", "thinking", "long_ctx"],
    descKey: "原生支持思考与快速双模式切换",
  },
  {
    id: "mlx-community/gemma-3-12b-it-qat-4bit",
    title: "Gemma 3 12B QAT",
    vendor: "Google",
    params: "12B · 4-bit",
    sizeHint: "~7.0 GB",
    ramGb: 9,
    category: "general",
    capabilities: ["writing", "long_ctx"],
    descKey: "Google QAT 感知量化 12B，写作翻译出色",
  },
  {
    id: "mlx-community/Qwen3-14B-4bit",
    title: "Qwen3 14B",
    vendor: "Alibaba",
    params: "14B · 4-bit",
    sizeHint: "~8.2 GB",
    ramGb: 11,
    category: "general",
    capabilities: ["tools", "agent", "thinking", "long_ctx"],
    descKey: "24GB 机型高画质旗舰主力，复杂任务稳健",
  },
  {
    id: "mlx-community/DeepSeek-R1-0528-Qwen3-8B-4bit",
    title: "DeepSeek R1-0528 8B",
    vendor: "DeepSeek",
    params: "8B · 4-bit",
    sizeHint: "~4.6 GB",
    ramGb: 6,
    category: "reasoning",
    capabilities: ["thinking", "tools", "coding"],
    descKey: "新版 DeepSeek-R1-0528 蒸馏推理模型",
  },
  {
    id: "mlx-community/Devstral-Small-2-24B-Instruct-2512-4bit",
    title: "Devstral Small 2 24B",
    vendor: "Mistral",
    params: "24B · 4-bit",
    sizeHint: "~14.0 GB",
    ramGb: 16,
    category: "coding",
    capabilities: ["agent", "tools", "coding", "long_ctx"],
    descKey: "Mistral 新一代代码 Agent 模型，工程能力强",
  },
  {
    id: "mlx-community/Qwen3-Coder-30B-A3B-Instruct-4bit",
    title: "Qwen3 Coder 30B-A3B",
    vendor: "Alibaba",
    params: "30B MoE · 4-bit",
    sizeHint: "~17.0 GB",
    ramGb: 19,
    category: "coding",
    capabilities: ["agent", "tools", "coding", "long_ctx"],
    descKey: "MoE 架构仅激活 3B 参数，24GB 编程飞快",
  },
  {
    id: "mlx-community/Qwen3.8-27B-4bit",
    title: "Qwen3.8 27B",
    vendor: "Alibaba",
    params: "27B · 4-bit",
    sizeHint: "~15.5 GB",
    ramGb: 18,
    category: "reasoning",
    capabilities: ["agent", "tools", "thinking", "coding", "long_ctx"],
    descKey: "社区顶流 27B 新旗舰，24GB 可跑顶配",
  },
];

const CATALOG_BY_ID = new Map<string, CatalogModel>(
  DOWNLOADABLE_MODELS.map((m) => [m.id.toLowerCase(), m]),
);

function inferModelCapabilities(modelId: string): ModelCapability[] {
  const exact = CATALOG_BY_ID.get(modelId.toLowerCase());
  if (exact) return exact.capabilities;

  const lower = modelId.toLowerCase();
  const caps = new Set<ModelCapability>();
  const isTiny = /(?:^|[-_/])(0\.\d|1(?:\.\d)?|2(?:\.\d)?)b(?:$|[-_/.])/i.test(lower);

  if (lower.includes("devstral") || lower.includes("coder") || lower.includes("codestral")) {
    caps.add("coding");
    if (!isTiny) caps.add("tools");
    if (lower.includes("devstral") || lower.includes("qwen3-coder")) {
      caps.add("agent");
    }
  }

  if (
    lower.includes("-r1") ||
    lower.includes("thinking") ||
    lower.includes("reasoning") ||
    lower.includes("qwq")
  ) {
    caps.add("thinking");
  }

  if (lower.includes("qwen3") || lower.includes("gemma-4") || lower.includes("gemma4")) {
    if (isTiny) {
      caps.add("fast");
    } else {
      caps.add("tools");
      caps.add("long_ctx");
      if (!lower.includes("coder")) {
        caps.add("thinking");
      }
      if (/(?:^|[-_/])(9|14|24|27|30|32|70|72)b(?:$|[-_/.])/i.test(lower)) {
        caps.add("agent");
      }
    }
  } else if (
    lower.includes("llama-3.1") ||
    lower.includes("llama-3.2") ||
    lower.includes("llama-3.3") ||
    lower.includes("mistral") ||
    lower.includes("qwen2.5") ||
    lower.includes("glm-4")
  ) {
    if (isTiny) {
      caps.add("fast");
    } else {
      caps.add("tools");
    }
  } else if (lower.includes("gemma-3") || lower.includes("gemma3")) {
    caps.add("writing");
    caps.add("long_ctx");
  } else if (isTiny) {
    caps.add("fast");
  }

  return Array.from(caps).slice(0, 4);
}

export const LocalAiView: React.FC = () => {
  const { t } = useI18n();
  const [toast, setToast] = useState<string | null>(null);
  const {
    data: overview,
    loading,
    refresh: loadOverview,
    setData: setOverview,
  } = useRead(localAiRead, (e) => setToast(`${t("加载本地 AI 状态失败:")} ${e}`));

  const [selectedModel, setSelectedModel] = useState("");
  const [preset, setPreset] = useState<EndpointPreset>("mlx");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_MLX_ENDPOINT);
  const [customModel, setCustomModel] = useState("");
  const [apiKey, setApiKey] = useState("");

  const [modelsOpen, setModelsOpen] = useState(false);
  const [modelCategory, setModelCategory] = useState<ModelCategory>("all");
  const [trendingModels, setTrendingModels] = useState<RemoteMlxModel[] | null>(null);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [trendingError, setTrendingError] = useState<string | null>(null);
  const [pullInput, setPullInput] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const loadTrendingModels = async () => {
    setTrendingLoading(true);
    setTrendingError(null);
    try {
      const list = await invoke<RemoteMlxModel[]>("fetch_latest_mlx_models");
      setTrendingModels(list);
    } catch (e) {
      setTrendingError(`${t("拉取最新模型失败:")} ${e}`);
    } finally {
      setTrendingLoading(false);
    }
  };

  useEffect(() => {
    if (modelsOpen && modelCategory === "trending" && trendingModels === null && !trendingLoading) {
      loadTrendingModels();
    }
  }, [modelsOpen, modelCategory]);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>(() => loadSavedSessions());
  const [activeSessionId, setActiveSessionId] = useState<string | null>(() => {
    const saved = loadSavedSessions();
    return saved[0]?.id ?? null;
  });
  const [promptInput, setPromptInput] = useState("");
  const [generating, setGenerating] = useState(false);

  const activeRequestIdRef = useRef<string | null>(null);
  const activeStreamSessionIdRef = useRef<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const terminal = useRef<TerminalHandle>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );
  const messages = activeSession?.messages ?? [];

  useEffect(() => {
    saveSessions(sessions);
  }, [sessions]);

  // Sync default local MLX model & port when overview updates
  useEffect(() => {
    if (!overview) return;
    if (overview.server.running && overview.server.model) {
      setSelectedModel(overview.server.model);
      if (preset === "mlx") {
        setBaseUrl(`${overview.server.endpoint}/v1`);
      }
    } else if (!selectedModel && overview.models.length > 0) {
      setSelectedModel(overview.models[0].id);
    }
  }, [overview, selectedModel, preset]);

  useEffect(() => {
    const unlistenLog = listen<LocalAiLogEvent>("local-ai://log", (ev) => {
      const p = ev.payload;
      terminal.current?.append(p.line, p.stream as "stdout" | "stderr");
      if (p.done && (p.action === "pull" || p.action === "install" || p.action === "server")) {
        setBusyAction(null);
        localAiRead.invalidate();
        loadOverview();
      }
    });

    const unlistenChat = listen<LocalAiChatDeltaEvent>("local-ai://chat-delta", (ev) => {
      const p = ev.payload;
      if (activeRequestIdRef.current && p.request_id !== activeRequestIdRef.current) {
        return;
      }
      const targetSessionId = activeStreamSessionIdRef.current;
      if (targetSessionId) {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId
              ? {
                  ...s,
                  updatedAt: Date.now(),
                  messages: s.messages.map((m) =>
                    m.id === p.request_id
                      ? {
                          ...m,
                          content: m.content + p.delta,
                          tokens_per_sec: p.tokens_per_sec ?? m.tokens_per_sec,
                          error: p.error ?? m.error,
                          streaming: !p.done,
                        }
                      : m,
                  ),
                }
              : s,
          ),
        );
      }
      if (p.done) {
        setGenerating(false);
        activeRequestIdRef.current = null;
        activeStreamSessionIdRef.current = null;
      }
    });

    return () => {
      unlistenLog.then((off) => off()).catch(() => {});
      unlistenChat.then((off) => off()).catch(() => {});
    };
  }, [loadOverview]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const installedSet = useMemo(
    () => new Set(overview?.models.map((m) => m.id) ?? []),
    [overview],
  );

  const systemMemGb = useMemo(
    () =>
      overview?.system_memory_bytes
        ? Math.round(overview.system_memory_bytes / (1024 * 1024 * 1024))
        : 0,
    [overview?.system_memory_bytes],
  );

  const filteredCatalog = useMemo(
    () =>
      modelCategory === "all"
        ? DOWNLOADABLE_MODELS
        : DOWNLOADABLE_MODELS.filter((m) => m.category === modelCategory),
    [modelCategory],
  );

  const getFitBadge = (ramGb: number) => {
    if (!systemMemGb) return null;
    if (ramGb <= systemMemGb * 0.55) {
      return { label: t("流畅推荐"), bg: "var(--mac-green-soft)", color: "var(--mac-green)" };
    }
    if (ramGb <= systemMemGb * 0.75) {
      return { label: t("可运行"), bg: "var(--mac-orange-soft)", color: "var(--mac-orange)" };
    }
    return { label: t("内存偏紧"), bg: "var(--mac-red-soft)", color: "var(--mac-red)" };
  };

  const serverRunning = Boolean(overview?.server.running);
  const localModel = serverRunning
    ? overview?.server.model ?? selectedModel
    : selectedModel || overview?.models[0]?.id || "";
  const effectiveModel = preset === "mlx" ? localModel : customModel.trim() || localModel;

  const handlePresetChange = (next: EndpointPreset) => {
    setPreset(next);
    if (next === "mlx") {
      setBaseUrl(`${overview?.server.endpoint ?? "http://127.0.0.1:8080"}/v1`);
    }
  };

  const handleStartServer = async (modelOverride?: string) => {
    const target = modelOverride || localModel;
    if (!target) {
      setModelsOpen(true);
      return;
    }
    setBusyAction("start");
    setToast(null);
    try {
      const updated = await invoke<LocalAiOverview>("start_mlx_server", {
        model: target,
        port: 8080,
      });
      localAiRead.invalidate();
      setOverview(updated);
      setSelectedModel(target);
      setPreset("mlx");
      setBaseUrl(`${updated.server.endpoint}/v1`);
      setModelsOpen(false);
    } catch (e) {
      setToast(`${t("启动 MLX 服务失败:")} ${e}`);
      setDrawerOpen(true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopServer = async () => {
    setBusyAction("stop");
    setToast(null);
    try {
      const updated = await invoke<LocalAiOverview>("stop_mlx_server");
      localAiRead.invalidate();
      setOverview(updated);
    } catch (e) {
      setToast(`${t("停止 MLX 服务失败:")} ${e}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePullModel = async (modelId?: string) => {
    const target = (modelId ?? pullInput).trim();
    if (!target) return;
    setBusyAction(`pull:${target}`);
    setToast(null);
    setDrawerOpen(true);
    try {
      await invoke("pull_mlx_model", { model: target });
      if (!modelId) setPullInput("");
    } catch (e) {
      terminal.current?.append(`${t("错误:")} ${e}`, "stderr");
      setBusyAction(null);
    }
  };

  const handleDeleteModel = async (modelId: string) => {
    setConfirmDelete(null);
    setBusyAction(`delete:${modelId}`);
    setToast(null);
    try {
      const updated = await invoke<LocalAiOverview>("delete_mlx_model", { model: modelId });
      localAiRead.invalidate();
      setOverview(updated);
      if (selectedModel === modelId) {
        setSelectedModel(updated.models[0]?.id ?? "");
      }
    } catch (e) {
      setToast(`${t("删除模型失败:")} ${e}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleInstallMlx = async () => {
    setBusyAction("install");
    setDrawerOpen(true);
    try {
      await invoke("install_mlx_lm");
    } catch (e) {
      terminal.current?.append(`${t("错误:")} ${e}`, "stderr");
      setBusyAction(null);
    }
  };

  const handleNewChat = () => {
    if (generating) return;
    setActiveSessionId(null);
  };

  const handleDeleteSession = (id: string) => {
    if (generating && activeStreamSessionIdRef.current === id) return;
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeSessionId === id) {
        setActiveSessionId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleSend = async () => {
    const text = promptInput.trim();
    if (!text || generating) return;
    if (!baseUrl.trim()) return;

    setPromptInput("");
    setToast(null);

    const history: LocalAiChatMessage[] = messages
      .filter((m) => !m.error && m.content.trim())
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: UiMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: text,
    };
    const reqId = `a-${Date.now()}`;
    const assistantMsg: UiMessage = {
      id: reqId,
      role: "assistant",
      content: "",
      streaming: true,
    };

    const now = Date.now();
    let targetSessionId = activeSessionId;
    if (!targetSessionId || !sessions.some((s) => s.id === targetSessionId)) {
      targetSessionId = `s-${now}`;
      const created: ChatSession = {
        id: targetSessionId,
        title: makeSessionTitle(text),
        model: effectiveModel || "default",
        updatedAt: now,
        messages: [userMsg, assistantMsg],
      };
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(targetSessionId);
    } else {
      setSessions((prev) =>
        prev
          .map((s) =>
            s.id === targetSessionId
              ? {
                  ...s,
                  title: s.title || makeSessionTitle(text),
                  model: effectiveModel || s.model,
                  updatedAt: now,
                  messages: [...s.messages, userMsg, assistantMsg],
                }
              : s,
          )
          .sort((a, b) => b.updatedAt - a.updatedAt),
      );
    }

    activeRequestIdRef.current = reqId;
    activeStreamSessionIdRef.current = targetSessionId;
    setGenerating(true);

    try {
      await invoke("chat_local_ai", {
        requestId: reqId,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || null,
        model: effectiveModel || "default",
        messages: [...history, { role: "user", content: text }],
        maxTokens: 1024,
      });
    } catch (e) {
      const errText = `${t("发送对话失败:")} ${e}`;
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                messages: s.messages.map((m) =>
                  m.id === reqId ? { ...m, streaming: false, error: errText } : m,
                ),
              }
            : s,
        ),
      );
      setGenerating(false);
      activeRequestIdRef.current = null;
      activeStreamSessionIdRef.current = null;
    }
  };

  const handleCancel = async () => {
    try {
      await invoke("cancel_local_ai_chat");
    } catch {
      // ignore
    }
    const targetSessionId = activeStreamSessionIdRef.current;
    const reqId = activeRequestIdRef.current;
    if (targetSessionId && reqId) {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                messages: s.messages.map((m) =>
                  m.id === reqId ? { ...m, streaming: false } : m,
                ),
              }
            : s,
        ),
      );
    }
    setGenerating(false);
    activeRequestIdRef.current = null;
    activeStreamSessionIdRef.current = null;
  };

  return (
    <div className="h-full flex flex-col gap-3 max-w-4xl mx-auto">
      {toast && (
        <div
          className="px-3 py-1.5 rounded-lg text-[12px] flex items-center justify-between shrink-0"
          style={{ background: "var(--mac-red-soft)", color: "var(--mac-red)" }}
        >
          <span className="truncate">{toast}</span>
          <button
            onClick={() => setToast(null)}
            className="text-[11px] font-medium hover:underline cursor-pointer ml-3 shrink-0"
          >
            {t("关闭")}
          </button>
        </div>
      )}

      {/* Compact Control Card: MLX Service + OpenAI Endpoint */}
      <div className="mac-card p-3.5 space-y-2.5 shrink-0">
        {/* Row 1: Local MLX Server Control */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Cpu className="w-4 h-4 text-[var(--mac-accent)] shrink-0" />
            <span className="text-[13px] font-semibold text-[var(--mac-text)]">Apple MLX</span>
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium"
              style={{
                background: serverRunning ? "var(--mac-green-soft)" : "var(--mac-grouped)",
                color: serverRunning ? "var(--mac-green)" : "var(--mac-text-tertiary)",
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  background: serverRunning ? "var(--mac-green-bar)" : "var(--mac-text-tertiary)",
                }}
              />
              {serverRunning ? t("运行中") : t("未启动")}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {overview && !overview.installed ? (
              overview.uv_path && (
                <button
                  onClick={handleInstallMlx}
                  disabled={busyAction === "install"}
                  className="mac-btn-primary"
                >
                  {busyAction === "install" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {busyAction === "install" ? t("安装中...") : t("通过 uv 一键安装 mlx-lm")}
                  </span>
                </button>
              )
            ) : (
              <>
                {overview && overview.models.length > 0 && (
                  <select
                    value={localModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    disabled={serverRunning || busyAction !== null}
                    className="mac-input px-2 py-1 max-w-[220px] truncate"
                  >
                    {overview.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                  </select>
                )}

                {serverRunning ? (
                  <button
                    onClick={handleStopServer}
                    disabled={busyAction === "stop"}
                    className="mac-btn-secondary"
                    style={{ color: "var(--mac-red)" }}
                  >
                    {busyAction === "stop" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                    <span>{busyAction === "stop" ? t("停止中...") : t("停止服务")}</span>
                  </button>
                ) : (
                  <button
                    onClick={() => handleStartServer()}
                    disabled={busyAction === "start" || !localModel}
                    className="mac-btn-primary"
                  >
                    {busyAction === "start" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{busyAction === "start" ? t("启动中...") : t("启动服务")}</span>
                  </button>
                )}

                <button
                  onClick={() => setModelsOpen(true)}
                  className="mac-btn-secondary"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>
                    {t("模型管理")} ({overview?.models.length ?? 0})
                  </span>
                </button>
              </>
            )}

            <button
              onClick={() => {
                localAiRead.invalidate();
                loadOverview();
              }}
              className="mac-btn-secondary px-2"
              title={t("刷新")}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setDrawerOpen((v) => !v)}
              className="mac-btn-secondary px-2"
              title={t("MLX 任务控制台")}
            >
              <Terminal className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Row 2: OpenAI Protocol Endpoint Selector */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--mac-divider)]">
          <span className="text-[11px] font-medium text-[var(--mac-text-secondary)] shrink-0">
            {t("OpenAI 协议地址")}
          </span>
          <select
            value={preset}
            onChange={(e) => handlePresetChange(e.target.value as EndpointPreset)}
            className="mac-input px-2 py-1"
          >
            <option value="mlx">{t("本机 MLX")} (8080)</option>
            <option value="custom">{t("自定义地址")}</option>
          </select>

          <input
            type="text"
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              if (preset !== "custom") setPreset("custom");
            }}
            placeholder={t("输入 OpenAI 兼容地址，例如 http://127.0.0.1:8080/v1")}
            className="mac-input flex-1 min-w-[200px] px-2.5 py-1 font-mono"
          />

          {preset !== "mlx" && (
            <>
              <input
                type="text"
                value={customModel}
                onChange={(e) => setCustomModel(e.target.value)}
                placeholder={t("模型名")}
                className="mac-input w-40 px-2.5 py-1"
              />
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={t("API Key（本地服务可留空）")}
                className="mac-input w-40 px-2.5 py-1"
              />
            </>
          )}
        </div>
      </div>

      {/* Main Chat Area: Left Session List + Right Conversation */}
      <div className="mac-card flex-1 min-h-[380px] flex overflow-hidden">
        {/* Left Sidebar: Sessions */}
        <aside className="w-52 shrink-0 border-r border-[var(--mac-divider)] flex flex-col bg-[var(--mac-grouped)]/40">
          <div className="px-3 py-2.5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] font-semibold text-[var(--mac-text-tertiary)]">
              {t("会话记录")} ({sessions.length})
            </span>
            <button
              onClick={handleNewChat}
              disabled={generating || !activeSession}
              className="mac-btn-secondary text-[11px] px-2 py-0.5"
              title={t("新对话")}
            >
              <Plus className="w-3 h-3" />
              <span>{t("新对话")}</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {sessions.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-3 text-[11px] text-[var(--mac-text-tertiary)] gap-1.5">
                <MessageSquare className="w-4 h-4 opacity-40" />
                <span>{t("暂无历史会话")}</span>
              </div>
            ) : (
              sessions.map((s) => {
                const isCurrent = s.id === activeSessionId;
                return (
                  <div
                    key={s.id}
                    onClick={() => {
                      if (generating) return;
                      setActiveSessionId(s.id);
                    }}
                    className={`group flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-lg cursor-pointer transition ${
                      isCurrent
                        ? "bg-[var(--mac-accent-soft)] text-[var(--mac-accent)]"
                        : "hover:bg-[var(--mac-hover)] text-[var(--mac-text)]"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium truncate">
                        {s.title || t("未命名对话")}
                      </div>
                      <div className="text-[10px] text-[var(--mac-text-tertiary)] truncate tabular-nums">
                        {new Date(s.updatedAt).toLocaleString(undefined, {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSession(s.id);
                      }}
                      disabled={generating && activeStreamSessionIdRef.current === s.id}
                      className="p-1 rounded opacity-0 group-hover:opacity-80 hover:!opacity-100 hover:bg-[var(--mac-red-soft)] text-[var(--mac-red)] cursor-pointer shrink-0 transition"
                      title={t("删除此会话")}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Panel: Messages + Composer */}
        <div className="flex-1 min-w-0 p-3.5 flex flex-col gap-3 overflow-hidden">
          <div className="flex-1 overflow-y-auto space-y-3 pr-1 select-text">
            {messages.length === 0 ? (
              <div className="h-full flex items-center justify-center text-[12px] text-[var(--mac-text-tertiary)]">
                {t("直接输入问题开始对话")}
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[82%] rounded-xl px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                      m.role === "user"
                        ? "bg-[var(--mac-accent)] text-white"
                        : "mac-subcard text-[var(--mac-text)]"
                    }`}
                  >
                    {m.content || (m.streaming ? "…" : "")}
                    {m.error && (
                      <div className="mt-1 text-[11px]" style={{ color: "var(--mac-red)" }}>
                        {m.error}
                      </div>
                    )}
                    {m.role === "assistant" &&
                      !m.streaming &&
                      !m.error &&
                      m.tokens_per_sec != null && (
                        <div className="mt-1 text-[10px] text-[var(--mac-text-tertiary)] tabular-nums">
                          {m.tokens_per_sec.toFixed(1)} tok/s
                        </div>
                      )}
                  </div>
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          {/* Composer */}
          <div className="flex items-end gap-2 pt-2 border-t border-[var(--mac-divider)] shrink-0">
            <textarea
              rows={2}
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              disabled={generating}
              placeholder={t("输入问题，按 Enter 发送（Shift+Enter 换行）...")}
              className="mac-input flex-1 px-3 py-2 resize-none leading-relaxed"
            />
            {generating ? (
              <button
                onClick={handleCancel}
                className="mac-btn-secondary h-[44px] px-3.5"
                style={{ color: "var(--mac-red)" }}
              >
                <Square className="w-3.5 h-3.5" />
                <span>{t("停止生成")}</span>
              </button>
            ) : (
              <button
                onClick={handleSend}
                disabled={!promptInput.trim() || !baseUrl.trim()}
                className="mac-btn-primary h-[44px] px-3.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{t("发送")}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Lightweight Model Manager Sheet */}
      {modelsOpen && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
          onClick={() => setModelsOpen(false)}
        >
          <div
            className="mac-card w-full max-w-2xl max-h-[84vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-[var(--mac-divider)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                  style={{ background: "var(--mac-accent-soft)", color: "var(--mac-accent)" }}
                >
                  <HardDrive className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-semibold text-[var(--mac-text)]">
                      {t("模型管理")}
                    </span>
                    <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                      {formatBytes(overview?.total_size_bytes ?? 0)}
                    </span>
                  </div>
                  {systemMemGb > 0 && (
                    <div className="text-[11px] text-[var(--mac-text-tertiary)]">
                      {t("本机统一内存")} {systemMemGb} GB · {t("已按硬件内存评估适配度")}
                    </div>
                  )}
                </div>
              </div>
              <button
                onClick={() => setModelsOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--mac-hover)] text-[var(--mac-text-secondary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-5">
              {/* Installed Models */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[var(--mac-text-tertiary)]">
                  {t("已下载模型")} ({overview?.models.length ?? 0})
                </div>
                {!overview || overview.models.length === 0 ? (
                  <div className="mac-subcard px-4 py-4 text-center text-[12px] text-[var(--mac-text-tertiary)]">
                    {t("暂无已缓存的 MLX 模型")}
                  </div>
                ) : (
                  <div className="mac-subcard divide-y divide-[var(--mac-divider)]">
                    {overview.models.map((m) => {
                      const caps = inferModelCapabilities(m.id);
                      return (
                      <div
                        key={m.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-[12.5px] font-medium text-[var(--mac-text)] truncate">
                              {m.id}
                            </span>
                            {m.is_active && (
                              <span
                                className="px-1.5 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                                style={{
                                  background: "var(--mac-green-soft)",
                                  color: "var(--mac-green)",
                                }}
                              >
                                {t("运行中")}
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className="text-[11px] text-[var(--mac-text-tertiary)] tabular-nums">
                              {formatBytes(m.size_bytes)}
                            </span>
                            {caps.map((cap) => {
                              const meta = CAPABILITY_META[cap];
                              return (
                                <span
                                  key={cap}
                                  title={t(meta.tipKey)}
                                  className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                  style={{ background: meta.bg, color: meta.color }}
                                >
                                  {t(meta.labelKey)}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() =>
                              invoke("open_external_url", {
                                url: `https://huggingface.co/${m.id}`,
                              }).catch(() => {})
                            }
                            className="mac-btn-secondary px-2 text-[11px]"
                            title={t("在 Hugging Face 中打开")}
                          >
                            <ExternalLink className="w-3 h-3" />
                          </button>
                          {!m.is_active && (
                            <button
                              onClick={() => handleStartServer(m.id)}
                              disabled={busyAction !== null}
                              className="mac-btn-secondary text-[11px]"
                            >
                              <Play className="w-3 h-3" />
                              <span>{t("启动服务")}</span>
                            </button>
                          )}
                          {confirmDelete === m.id ? (
                            <>
                              <button
                                onClick={() => handleDeleteModel(m.id)}
                                className="mac-btn-secondary text-[11px]"
                                style={{ color: "var(--mac-red)" }}
                              >
                                {t("确认删除")}
                              </button>
                              <button
                                onClick={() => setConfirmDelete(null)}
                                className="mac-btn-secondary text-[11px]"
                              >
                                {t("取消")}
                              </button>
                            </>
                          ) : (
                            <button
                              onClick={() => setConfirmDelete(m.id)}
                              disabled={busyAction !== null}
                              className="mac-btn-secondary px-2 text-[11px]"
                              style={{ color: "var(--mac-red)" }}
                              title={t("删除模型")}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Downloadable Models */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="text-[11px] font-semibold text-[var(--mac-text-tertiary)]">
                      {t("可下载模型")}
                    </div>
                    <button
                      onClick={() =>
                        invoke("open_external_url", {
                          url: "https://huggingface.co/mlx-community",
                        }).catch(() => {})
                      }
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--mac-accent)] hover:underline cursor-pointer"
                      title="https://huggingface.co/mlx-community"
                    >
                      <span>Hugging Face</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="mac-segmented">
                    {(
                      [
                        { id: "all", label: t("全部") },
                        { id: "trending", label: t("实时最新") },
                        { id: "light", label: t("轻量极速") },
                        { id: "general", label: t("日常主力") },
                        { id: "coding", label: t("代码编程") },
                        { id: "reasoning", label: t("深度推理") },
                      ] as const
                    ).map((cat) => (
                      <button
                        key={cat.id}
                        onClick={() => setModelCategory(cat.id)}
                        className={`mac-segment-btn text-[11px] px-2 py-0.5 ${
                          modelCategory === cat.id ? "mac-segment-btn-active" : ""
                        }`}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Live Trending Models OR Curated 2-Column Model Cards */}
                {modelCategory === "trending" ? (
                  <div className="space-y-2.5">
                    {trendingLoading ? (
                      <div className="mac-subcard py-10 flex items-center justify-center gap-2 text-[12px] text-[var(--mac-text-tertiary)]">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{t("正在从 Hugging Face 拉取最新热门 MLX 模型...")}</span>
                      </div>
                    ) : trendingError ? (
                      <div className="mac-subcard p-4 flex items-center justify-between gap-2 text-[12px]">
                        <span style={{ color: "var(--mac-red)" }}>{trendingError}</span>
                        <button onClick={loadTrendingModels} className="mac-btn-secondary text-[11px]">
                          {t("重试")}
                        </button>
                      </div>
                    ) : !trendingModels || trendingModels.length === 0 ? (
                      <div className="mac-subcard py-8 text-center text-[12px] text-[var(--mac-text-tertiary)]">
                        {t("暂无适配本机内存的在线趋势模型")}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {trendingModels.map((rm) => {
                          const already = installedSet.has(rm.id);
                          const pullingThis = busyAction === `pull:${rm.id}`;
                          const fit = rm.estimated_ram_gb ? getFitBadge(rm.estimated_ram_gb) : null;
                          const shortTitle = rm.id.replace("mlx-community/", "");
                          const caps = inferModelCapabilities(rm.id);
                          return (
                            <div
                              key={rm.id}
                              className="mac-subcard p-3 flex flex-col justify-between gap-2 border border-transparent hover:border-[var(--mac-border)] transition"
                            >
                              <div className="space-y-1.5">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-[12.5px] font-semibold text-[var(--mac-text)] truncate">
                                      {shortTitle}
                                    </div>
                                    <div className="text-[10px] text-[var(--mac-text-tertiary)] tabular-nums">
                                      {rm.params_label ?? "4-bit"} · ↓ {rm.downloads.toLocaleString()} · ♥ {rm.likes}
                                    </div>
                                  </div>
                                  {fit && (
                                    <span
                                      className="px-1.5 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                                      style={{ background: fit.bg, color: fit.color }}
                                    >
                                      {fit.label}
                                    </span>
                                  )}
                                </div>
                                {caps.length > 0 && (
                                  <div className="flex flex-wrap gap-1">
                                    {caps.map((cap) => {
                                      const meta = CAPABILITY_META[cap];
                                      return (
                                        <span
                                          key={cap}
                                          title={t(meta.tipKey)}
                                          className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                          style={{ background: meta.bg, color: meta.color }}
                                        >
                                          {t(meta.labelKey)}
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}
                                <button
                                  onClick={() =>
                                    invoke("open_external_url", {
                                      url: `https://huggingface.co/${rm.id}`,
                                    }).catch(() => {})
                                  }
                                  className="inline-flex items-center gap-1 max-w-full text-[10px] font-mono text-[var(--mac-accent)]/85 hover:text-[var(--mac-accent)] hover:underline cursor-pointer"
                                  title={`https://huggingface.co/${rm.id}`}
                                >
                                  <span className="truncate">huggingface.co/{rm.id}</span>
                                  <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                                </button>
                              </div>

                              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--mac-divider)]">
                                <span className="text-[10.5px] text-[var(--mac-text-tertiary)] tabular-nums">
                                  {rm.estimated_size_gb != null
                                    ? `~${rm.estimated_size_gb} GB`
                                    : "4-bit"}
                                  {rm.estimated_ram_gb != null
                                    ? ` · ${t("需内存")} ~${rm.estimated_ram_gb} GB`
                                    : ""}
                                </span>
                                {already ? (
                                  <span
                                    className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md"
                                    style={{
                                      background: "var(--mac-green-soft)",
                                      color: "var(--mac-green)",
                                    }}
                                  >
                                    <Check className="w-3 h-3" />
                                    {t("已下载")}
                                  </span>
                                ) : (
                                  <button
                                    onClick={() => handlePullModel(rm.id)}
                                    disabled={busyAction !== null}
                                    className="mac-btn-primary text-[11px] px-2.5 py-1"
                                  >
                                    {pullingThis ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Download className="w-3 h-3" />
                                    )}
                                    <span>{pullingThis ? t("下载中...") : t("下载")}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {filteredCatalog.map((rec) => {
                    const already = installedSet.has(rec.id);
                    const pullingThis = busyAction === `pull:${rec.id}`;
                    const fit = getFitBadge(rec.ramGb);
                    return (
                      <div
                        key={rec.id}
                        className="mac-subcard p-3 flex flex-col justify-between gap-2.5 border border-transparent hover:border-[var(--mac-border)] transition"
                      >
                        <div className="space-y-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-[13px] font-semibold text-[var(--mac-text)] truncate">
                                {rec.title}
                              </div>
                              <div className="text-[10px] text-[var(--mac-text-tertiary)]">
                                {rec.vendor} · {rec.params}
                              </div>
                            </div>
                            {fit && (
                              <span
                                className="px-1.5 py-0.5 rounded-full text-[10px] font-medium shrink-0"
                                style={{ background: fit.bg, color: fit.color }}
                              >
                                {fit.label}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-[var(--mac-text-secondary)] leading-relaxed">
                            {t(rec.descKey)}
                          </p>
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {rec.capabilities.map((cap) => {
                              const meta = CAPABILITY_META[cap];
                              return (
                                <span
                                  key={cap}
                                  title={t(meta.tipKey)}
                                  className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                  style={{ background: meta.bg, color: meta.color }}
                                >
                                  {t(meta.labelKey)}
                                </span>
                              );
                            })}
                          </div>
                          <button
                            onClick={() =>
                              invoke("open_external_url", {
                                url: `https://huggingface.co/${rec.id}`,
                              }).catch(() => {})
                            }
                            className="inline-flex items-center gap-1 max-w-full text-[10px] font-mono text-[var(--mac-accent)]/85 hover:text-[var(--mac-accent)] hover:underline cursor-pointer"
                            title={`https://huggingface.co/${rec.id}`}
                          >
                            <span className="truncate">huggingface.co/{rec.id}</span>
                            <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                          </button>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--mac-divider)]">
                          <span className="text-[10.5px] text-[var(--mac-text-tertiary)] tabular-nums">
                            {rec.sizeHint} · {t("需内存")} ~{rec.ramGb} GB
                          </span>
                          {already ? (
                            <span
                              className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md"
                              style={{
                                background: "var(--mac-green-soft)",
                                color: "var(--mac-green)",
                              }}
                            >
                              <Check className="w-3 h-3" />
                              {t("已下载")}
                            </span>
                          ) : (
                            <button
                              onClick={() => handlePullModel(rec.id)}
                              disabled={busyAction !== null}
                              className="mac-btn-primary text-[11px] px-2.5 py-1"
                            >
                              {pullingThis ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Download className="w-3 h-3" />
                              )}
                              <span>{pullingThis ? t("下载中...") : t("下载")}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}

                {/* Custom HF Repo Input */}
                <div className="pt-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-medium text-[var(--mac-text-tertiary)]">
                      {t("自定义模型仓库")}
                    </div>
                    <button
                      onClick={() =>
                        invoke("open_external_url", {
                          url: "https://huggingface.co/mlx-community",
                        }).catch(() => {})
                      }
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--mac-accent)] hover:underline cursor-pointer"
                    >
                      <span>{t("浏览更多 MLX 模型")}</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={pullInput}
                      onChange={(e) => setPullInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handlePullModel();
                      }}
                      placeholder={t(
                        "输入 Hugging Face 模型 ID，例如 mlx-community/Qwen2.5-7B-Instruct-4bit",
                      )}
                      className="mac-input flex-1 px-2.5 py-1.5"
                    />
                    <button
                      onClick={() => handlePullModel()}
                      disabled={!pullInput.trim() || busyAction?.startsWith("pull:")}
                      className="mac-btn-secondary shrink-0"
                    >
                      {busyAction?.startsWith("pull:") ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {busyAction?.startsWith("pull:") ? t("下载中...") : t("下载")}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <TerminalDrawer
        ref={terminal}
        title={t("MLX 任务控制台")}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
};
