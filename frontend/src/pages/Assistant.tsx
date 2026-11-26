import React, { useState, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { usePortfolio } from "../context/PortfolioContext";
import { useAuth } from "../context/AuthContext";
import {
  Send,
  Bot,
  User,
  Sparkles,
  ArrowRight,
  Loader2,
  Trash2,
  AlertCircle,
  Clock,
  MessageSquare,
  MessageSquarePlus,
  Plus,
  X
} from "lucide-react";
import {
  loadUserThreadStore,
  saveUserThreadStore,
  startOrFocusNewThread,
  appendMessageToThread,
  selectUserThread,
  clearActiveUserThread,
  deleteUserThread,
  hasUserMessages
} from "../utils/chatThreads";
import type {
  ChatMessage,
  ChatThread,
  UserThreadStore
} from "../utils/chatThreads";

export const Assistant: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { holdings } = usePortfolio();
  const { profile, user } = useAuth();

  const uid = user?.uid || "guest";

  const [store, setStore] = useState<UserThreadStore>(() => loadUserThreadStore(uid));
  const [inputVal, setInputVal] = useState("");
  const [sendingState, setSendingState] = useState<{ uid: string; threadId: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const loadedUidRef = useRef<string>(uid);
  const handledPrefillRef = useRef<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Isolate threads per account: reload when authenticated user UID changes without leaking prior user data
  useEffect(() => {
    if (loadedUidRef.current !== uid) {
      const nextStore = loadUserThreadStore(uid);
      loadedUidRef.current = uid;
      setStore(nextStore);
      setInputVal("");
      setErrorMsg(null);
    }
  }, [uid]);

  // Persist user-scoped threads only after confirming store ownership matches active user UID
  useEffect(() => {
    if (loadedUidRef.current !== uid || store.userId !== uid) return;
    saveUserThreadStore(uid, store);
  }, [store, uid]);

  const userThreads: ChatThread[] =
    store.userId === uid ? store.threads.filter((t) => t.userId === uid) : [];
  const activeThread: ChatThread | null =
    userThreads.find((t) => t.id === store.activeThreadId) ?? userThreads[0] ?? null;
  const messages: ChatMessage[] = activeThread?.messages ?? [];

  const isCurrentThreadLoading =
    sendingState !== null &&
    sendingState.uid === uid &&
    sendingState.threadId === activeThread?.id;
  const loading = isCurrentThreadLoading;

  // Load prefill query if redirected from another page (like Learning Center)
  useEffect(() => {
    if (loadedUidRef.current !== uid || store.userId !== uid) return;
    const state = location.state as { prefillQuery?: string } | null;
    const prefillQuery = state?.prefillQuery;
    if (!prefillQuery) return;

    const prefillKey = `${uid}:${location.key}:${prefillQuery}`;
    if (handledPrefillRef.current === prefillKey) return;
    handledPrefillRef.current = prefillKey;

    let targetThread: ChatThread | null = activeThread;
    if (!targetThread || hasUserMessages(targetThread)) {
      const nextStore = startOrFocusNewThread(store, uid);
      setStore(nextStore);
      targetThread =
        nextStore.threads.find((t) => t.id === nextStore.activeThreadId) ?? null;
    }

    navigate(location.pathname, { replace: true, state: null });

    if (targetThread) {
      void handleSend(prefillQuery, {
        threadId: targetThread.id,
        baseMessages: targetThread.messages
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, uid, store.userId]);

  // Scroll to bottom on new messages or thread switch
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, isCurrentThreadLoading, activeThread?.id]);

  const handleSend = async (
    text: string,
    targetOverride?: { threadId: string; baseMessages: ChatMessage[] }
  ) => {
    const trimmed = text.trim();
    const targetUid = uid;
    const targetThreadId = targetOverride?.threadId ?? activeThread?.id;
    const baseMessages = targetOverride?.baseMessages ?? messages;

    if (!trimmed || !targetThreadId) return;
    if (
      sendingState !== null &&
      sendingState.uid === targetUid &&
      sendingState.threadId === targetThreadId
    ) {
      return;
    }

    const userMsg: ChatMessage = { role: "user", content: trimmed, timestamp: Date.now() };
    const updatedMessages = [...baseMessages, userMsg];

    setStore((prev) => appendMessageToThread(prev, targetUid, targetThreadId, userMsg));
    if (!targetOverride) {
      setInputVal("");
    }
    setSendingState({ uid: targetUid, threadId: targetThreadId });
    setErrorMsg(null);

    try {
      const response = await fetch(`${import.meta.env.VITE_API_URL}/api/v1/chat/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: updatedMessages.map((m) => ({ role: m.role, content: m.content })),
          holdings: holdings.map((h) => ({
            name: h.name,
            type: h.type,
            quantity: h.quantity,
            avgPrice: h.avgPrice,
            currentPrice: h.currentPrice,
            source: h.source
          })),
          profile: profile
            ? {
                fullName: profile.fullName,
                age: profile.age,
                occupation: profile.occupation,
                annualIncome: profile.annualIncome,
                experience: profile.experience,
                goal: profile.goal,
                horizon: profile.horizon,
                capacity: profile.capacity,
                riskAppetite: profile.riskAppetite
              }
            : null
        })
      });

      if (!response.ok) throw new Error("Chat assistant backend error");

      const data = await response.json();
      if (loadedUidRef.current === targetUid) {
        const replyMsg: ChatMessage = {
          role: "assistant",
          content: data.response,
          timestamp: Date.now()
        };
        setStore((prev) => appendMessageToThread(prev, targetUid, targetThreadId, replyMsg));
      }
    } catch (err) {
      console.warn("FastAPI chat assistant unreachable, executing client-side fallback:", err);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (loadedUidRef.current === targetUid) {
        const fallbackReply = runLocalChatFallback(trimmed);
        const fallbackMsg: ChatMessage = {
          role: "assistant",
          content: fallbackReply,
          timestamp: Date.now()
        };
        setStore((prev) => appendMessageToThread(prev, targetUid, targetThreadId, fallbackMsg));
      }
    } finally {
      setSendingState((prev) =>
        prev && prev.uid === targetUid && prev.threadId === targetThreadId ? null : prev
      );
    }
  };

  const runLocalChatFallback = (query: string): string => {
    const q = query.toLowerCase();
    const total_val = holdings.reduce((sum, h) => sum + h.quantity * h.currentPrice, 0);
    const holdings_count = holdings.length;

    const eq_val = holdings
      .filter((h) => ["Stock", "ETF", "Mutual Fund"].includes(h.type))
      .reduce((sum, h) => sum + h.quantity * h.currentPrice, 0);
    const debt_val = holdings
      .filter((h) => ["Bond", "Govt Security", "Liquid Fund"].includes(h.type))
      .reduce((sum, h) => sum + h.quantity * h.currentPrice, 0);
    const reit_val = holdings
      .filter((h) => ["REIT", "InvIT"].includes(h.type))
      .reduce((sum, h) => sum + h.quantity * h.currentPrice, 0);

    const eq_pct = total_val > 0 ? (eq_val / total_val) * 100 : 0;
    const debt_pct = total_val > 0 ? (debt_val / total_val) * 100 : 0;
    const reit_pct = total_val > 0 ? (reit_val / total_val) * 100 : 0;

    const risk_appetite = profile?.riskAppetite || "Moderate";
    const goal = profile?.goal || "Wealth Creation";
    const holding_names = holdings.map((h) => h.name);
    const holding_summary =
      holding_names.slice(0, 3).join(", ") +
      (holding_names.length > 3 ? `, and ${holding_names.length - 3} other(s)` : "");

    if (q.includes("risk") || q.includes("risky") || q.includes("danger")) {
      if (total_val === 0) {
        return (
          "Your portfolio currently has no holdings imported. You face zero market price volatility risk, but high **inflation risk** on idle cash.\n\n" +
          "Go to the Dashboard to import portfolio details or browse recommended assets in the Smart Investment Hub!"
        );
      }
      const alignment =
        (risk_appetite === "Aggressive" && eq_pct > 60) ||
        (risk_appetite === "Conservative" && debt_pct > 60)
          ? "aligned with"
          : "mismatched with";
      let advice = "";
      if (risk_appetite === "Conservative" && eq_pct > 50) {
        advice =
          "\n\n**Actionable Advice**: Your portfolio holds high equity exposure which exposes you to stock drawdowns. Consider shifting 25% of your wealth into RBI G-Secs or AAA corporate debt.";
      } else if (risk_appetite === "Aggressive" && debt_pct > 50) {
        advice =
          "\n\n**Actionable Advice**: Your aggressive profile seeks growth, yet you hold substantial debt. Consider introducing low-cost index tracker ETFs (e.g. SBI Nifty 50 ETF) to optimize capital appreciation.";
      }
      return (
        `Analyzing your ₹${total_val.toLocaleString("en-IN")} portfolio, here is your risk distribution:\n\n` +
        `* **Equity Exposure (${eq_pct.toFixed(1)}%)**: Growth holdings include \`${holding_summary}\`.\n` +
        `* **Fixed Income (${debt_pct.toFixed(1)}%)**: Capital preservation anchor.\n` +
        `* **Alternatives (${reit_pct.toFixed(1)}%)**: Non-correlated income assets.\n\n` +
        `Your allocation is **${alignment}** your self-declared **${risk_appetite}** risk tolerance.${advice}`
      );
    }

    if (q.includes("reit") || q.includes("invit") || q.includes("real estate")) {
      const has_reit = reit_val > 0;
      return (
        "**REITs (Real Estate Investment Trusts)** and **InvITs (Infrastructure Investment Trusts)** distribute commercial rental incomes and infrastructure dividends dynamically:\n\n" +
        "* **Defensive Yields**: Currently yield 7-10% in regular distributions.\n" +
        "* **Stock Correlation**: Low correlation to equity index swings, stabilizing your drawdowns.\n" +
        `* **Your Profile**: You have ${has_reit ? "some" : "0%"} alternatives exposure. Adding commercial REITs matching NIDHI's suitability allocation optimizes passive yields.`
      );
    }

    if (q.includes("diversif") || q.includes("spread") || q.includes("sectors")) {
      if (holdings_count <= 2) {
        return (
          `You hold only ${holdings_count} asset(s). This is high issuer risk.\n\n` +
          "**Diversification** eliminates unsystematic risk by spreading your funds across sectors and issuers. " +
          "We recommend reallocating to indexes (Nifty 50 ETF) and G-Secs in the Smart Investment Hub."
        );
      }
      return (
        `Your portfolio contains ${holdings_count} holdings. Your asset category weights are:\n` +
        `* Equities: ${eq_pct.toFixed(1)}%\n` +
        `* Debt/Bonds: ${debt_pct.toFixed(1)}%\n` +
        `* Alternatives: ${reit_pct.toFixed(1)}%\n\n` +
        "This is an effective spread to reduce single-company volatility risk."
      );
    }

    if (
      q.includes("bond") ||
      q.includes("g-sec") ||
      q.includes("gsec") ||
      q.includes("fixed income")
    ) {
      return (
        "Bonds are debt agreements paying fixed interest returns. " +
        "NIDHI recommends government securities and AAA corporate bonds (yielding 7-8%) to secure guaranteed compounding and hedge equity corrections."
      );
    }

    if (q.includes("market fall") || q.includes("crash") || q.includes("correction")) {
      return (
        `During stock market crashes, your equity assets (${eq_pct.toFixed(1)}%) will correct. ` +
        `However, your debt/cash buffers (${debt_pct.toFixed(1)}%) will remain completely stable, cushioning drawdowns. ` +
        `Maintaining liquid reserves prevents forced selling and allows buying cheap assets during corrections.`
      );
    }

    if (q.includes("reduce risk") || q.includes("rebalance")) {
      return (
        "To systematically reduce your portfolio risk:\n" +
        "1. Shift funds from individual stocks to index tracker ETFs (SBI Nifty 50 ETF).\n" +
        "2. Reallocate capital to safe sovereign debt (7.18% GS 2033).\n" +
        "3. Allocate to cash reserves (HDFC Liquid Mutual Fund).\n" +
        "4. Diversify with rent-yielding commercial REITs."
      );
    }

    return (
      `Hello! I am NIDHI, your AI Financial Assistant.\n\n` +
      `Your declared Goal is **${goal}** with **${risk_appetite}** risk tolerance. ` +
      `You hold **${holdings_count}** assets valued at **₹${total_val.toLocaleString("en-IN")}**.\n\n` +
      "Ask me specific questions, like:\n" +
      "* *Why is my portfolio risky?*\n" +
      "* *Should I invest in REITs or InvITs?*\n" +
      "* *Explain diversification benefits.*\n" +
      "* *What happens if the stock market falls?*"
    );
  };

  const getDynamicSuggestions = (): string[] => {
    if (messages.length === 0) {
      return [
        "What is compounding?",
        "How do I start a SIP?",
        "Explain NIDHI scores.",
        "What are REITs & InvITs?"
      ];
    }

    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role === "user") {
      return [];
    }

    const content = lastMsg.content.toLowerCase();

    // Contextual match based on latest assistant response
    if (content.includes("risk") || content.includes("volatile") || content.includes("appetite")) {
      return [
        "How do I reduce my portfolio risk?",
        "What is NIDHI's Health Score?",
        "Will I make a profit in the future?"
      ];
    }
    if (content.includes("reit") || content.includes("invit") || content.includes("alternative")) {
      return [
        "Which REITs are listed in India?",
        "What is the tax on REIT payouts?",
        "What is a safe InvIT to buy?"
      ];
    }
    if (content.includes("tax") || content.includes("ltcg") || content.includes("gains")) {
      return [
        "How does tax harvesting work in India?",
        "What is the current STCG tax rate?",
        "What are the best tax-saving mutual funds?"
      ];
    }
    if (content.includes("diversif") || content.includes("spread") || content.includes("asset class")) {
      return [
        "How should I split my equity investments?",
        "What are the benefits of Nifty 50 Index ETFs?",
        "How to balance sector concentration?"
      ];
    }
    if (content.includes("rebalance") || content.includes("shift") || content.includes("sell")) {
      return [
        "Suggest specific rebalancing trades.",
        "How often should I rebalance my portfolio?",
        "Will rebalancing trigger capital gains tax?"
      ];
    }
    if (content.includes("sip") || content.includes("monthly") || content.includes("compounding")) {
      return [
        "Calculate my compounding returns.",
        "What are the best mutual funds for a SIP?",
        "How does rupee cost averaging help?"
      ];
    }

    // Default choices based on whether portfolio has holdings
    if (holdings.length === 0) {
      return [
        "How do I import my portfolio?",
        "What is a good starting asset allocation?",
        "What are the best investments in India?",
        "What happens if the stock market falls?"
      ];
    }

    return [
      "Analyze my portfolio risk.",
      "Do I need to rebalance my holdings?",
      "Suggest tax optimization steps.",
      "What are the best investments right now?"
    ];
  };

  const handleNewThread = () => {
    setStore((prev) => startOrFocusNewThread(prev, uid));
    setInputVal("");
    setErrorMsg(null);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  };

  const handleSelectThread = (threadId: string) => {
    setStore((prev) => selectUserThread(prev, uid, threadId));
    setErrorMsg(null);
  };

  const handleDeleteThread = (threadId: string) => {
    setStore((prev) => deleteUserThread(prev, uid, threadId));
    setErrorMsg(null);
  };

  const clearChat = () => {
    setStore((prev) => clearActiveUserThread(prev, uid));
    setErrorMsg(null);
  };

  const formatTime = (ts: number) => {
    return new Date(ts).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  };

  const formatDate = (ts: number) => {
    const d = new Date(ts);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return "Today";
    if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
    return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  };

  const scrollToMessage = (idx: number) => {
    const el = document.getElementById(`msg-${idx}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      // Add a quick visual flash to draw attention
      el.classList.add("bg-zinc-900/60");
      setTimeout(() => {
        el.classList.remove("bg-zinc-900/60");
      }, 800);
    }
  };

  // Group user threads by last updated date while retaining per-message jump support in active thread
  const groupedThreads = userThreads.reduce((acc, thread) => {
    const dateLabel = formatDate(thread.updatedAt);
    if (!acc[dateLabel]) acc[dateLabel] = [];
    acc[dateLabel].push(thread);
    return acc;
  }, {} as Record<string, ChatThread[]>);

  const userMessageCount = messages.filter((m) => m.role === "user").length;

  return (
    <div className="flex flex-col h-[calc(100vh-8.5rem)] min-h-[420px] bg-zinc-950 border border-zinc-900 rounded-xl overflow-hidden shadow-xl">
      {/* Chat Header */}
      <div className="bg-zinc-900 border-b border-zinc-800/80 px-4 sm:px-6 py-4 flex justify-between items-center gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-950 flex items-center justify-center border border-indigo-900/60 shrink-0">
            <Bot className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-zinc-100 flex items-center gap-1.5">
              <span className="truncate">AI Financial Assistant</span>
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            </h1>
            <p className="text-[10px] text-zinc-400 font-medium truncate">
              Portfolio Context: {holdings.length} Holdings • Goal: {profile?.goal || "None"} •{" "}
              <span className="text-zinc-500">{userMessageCount} messages in history</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Start New Chat Thread */}
          <button
            type="button"
            onClick={handleNewThread}
            title="New Chat"
            aria-label="New Chat"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <MessageSquarePlus className="w-3.5 h-3.5 shrink-0" />
            <span>New Chat</span>
          </button>

          {/* Toggle History Panel */}
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            title="Chat History"
            aria-label="Chat History"
            className={`p-2 rounded-lg transition-colors cursor-pointer shrink-0 ${
              showHistory
                ? "bg-zinc-700 text-zinc-200"
                : "text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            <Clock className="w-4 h-4" />
          </button>

          {/* Clear Current Thread */}
          <button
            type="button"
            onClick={clearChat}
            title="Clear Conversation"
            aria-label="Clear Conversation"
            className="text-zinc-500 hover:text-zinc-300 p-2 hover:bg-zinc-800 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* History Sidebar (User-Scoped Threads) */}
        {showHistory && (
          <aside className="absolute inset-y-0 left-0 z-20 md:static w-72 md:w-64 border-r border-zinc-800/80 bg-zinc-950/95 md:bg-zinc-950/80 backdrop-blur-sm md:backdrop-blur-none flex flex-col min-h-0 overflow-hidden shrink-0 shadow-2xl md:shadow-none">
            <div className="px-4 py-3 border-b border-zinc-800/60 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <MessageSquare className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span className="text-[10px] font-bold text-zinc-300 uppercase tracking-wider truncate">
                  Conversation History
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleNewThread}
                  title="New Thread"
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-semibold bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-zinc-100 transition-colors cursor-pointer"
                >
                  <Plus className="w-3 h-3 text-indigo-400" />
                  <span>New</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowHistory(false)}
                  title="Close History"
                  className="md:hidden p-1 rounded-md text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
              {Object.keys(groupedThreads).length === 0 ? (
                <p className="text-[10px] text-zinc-600 text-center py-4">No history yet</p>
              ) : (
                Object.entries(groupedThreads).map(([date, threads]) => (
                  <div key={date}>
                    <p className="text-[9px] uppercase font-bold text-zinc-600 tracking-widest mb-2">
                      {date}
                    </p>
                    <div className="space-y-2">
                      {threads.map((thread) => {
                        const isActive = thread.id === activeThread?.id;
                        const threadUserMsgs = thread.messages
                          .map((msg, idx) => ({ ...msg, originalIdx: idx }))
                          .filter((m) => m.role === "user");

                        return (
                          <div
                            key={thread.id}
                            className={`rounded-lg border transition-colors ${
                              isActive
                                ? "bg-zinc-900 border-indigo-500/50"
                                : "bg-zinc-900/60 hover:bg-zinc-800 border-zinc-800/60"
                            }`}
                          >
                            <div
                              onClick={() => handleSelectThread(thread.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  handleSelectThread(thread.id);
                                }
                              }}
                              className="w-full text-left p-2.5 cursor-pointer group flex items-start justify-between gap-2"
                            >
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`text-[11px] font-medium truncate leading-snug ${
                                    isActive
                                      ? "text-zinc-100"
                                      : "text-zinc-400 group-hover:text-zinc-200"
                                  }`}
                                >
                                  {thread.title}
                                </p>
                                <span className="text-[9px] text-zinc-600 mt-0.5 block">
                                  {formatTime(thread.updatedAt)} • {threadUserMsgs.length}{" "}
                                  {threadUserMsgs.length === 1 ? "msg" : "msgs"}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteThread(thread.id);
                                }}
                                title="Delete Thread"
                                aria-label={`Delete thread ${thread.title}`}
                                className="p-1 rounded text-zinc-600 hover:text-red-400 hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0 opacity-70 group-hover:opacity-100"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>

                            {/* Jump to specific user messages inside the currently active thread */}
                            {isActive && threadUserMsgs.length > 0 && (
                              <div className="px-2.5 pb-2 pt-1 border-t border-zinc-800/50 space-y-1">
                                {threadUserMsgs.map((m, i) => (
                                  <button
                                    key={`${thread.id}-${m.originalIdx}-${i}`}
                                    type="button"
                                    onClick={() => scrollToMessage(m.originalIdx)}
                                    className="w-full text-left px-2 py-1 rounded bg-zinc-950/60 hover:bg-zinc-800 text-[10px] text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer flex items-center justify-between gap-2"
                                  >
                                    <span className="truncate">{m.content}</span>
                                    <span className="text-[8px] text-zinc-600 shrink-0">
                                      {formatTime(m.timestamp)}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        )}

        {/* Messages Window */}
        <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-6 space-y-4">
          {messages.map((m, idx) => (
            <div
              key={`${activeThread?.id || "none"}-${idx}`}
              id={`msg-${idx}`}
              className={`flex gap-4 max-w-3xl animate-fade-in p-2 rounded-xl transition-all duration-300 ${
                m.role === "user" ? "ml-auto flex-row-reverse" : "mr-auto"
              }`}
            >
              {/* Avatar icon */}
              <div
                className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${
                  m.role === "user"
                    ? "bg-zinc-800 border-zinc-700 text-zinc-200"
                    : "bg-indigo-950/60 border-indigo-900/50 text-indigo-400"
                }`}
              >
                {m.role === "user" ? (
                  <User className="w-4 h-4" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
              </div>

              {/* Bubble */}
              <div className={`flex flex-col gap-1 min-w-0 ${m.role === "user" ? "items-end" : "items-start"}`}>
                <div
                  className={`p-4 rounded-xl border text-xs leading-relaxed whitespace-pre-wrap break-words ${
                    m.role === "user"
                      ? "bg-zinc-900 border-zinc-800 text-zinc-100"
                      : "bg-zinc-950/40 border-zinc-900/80 text-zinc-300 shadow-sm"
                  }`}
                >
                  {m.content}
                </div>
                <span className="text-[9px] text-zinc-600 px-1">{formatTime(m.timestamp)}</span>
              </div>
            </div>
          ))}

          {loading && (
            <div className="flex gap-4 max-w-3xl mr-auto animate-pulse">
              <div className="w-8 h-8 rounded-lg bg-indigo-950/60 border border-indigo-900/50 flex items-center justify-center text-indigo-400 shrink-0">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              </div>
              <div className="bg-zinc-950/30 border border-zinc-900/50 p-4 rounded-xl text-zinc-500 text-xs flex items-center gap-2">
                NIDHI is analyzing portfolio data...
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="flex gap-2 items-center bg-red-950/20 border border-red-900/30 text-red-400 text-[11px] p-3 rounded-lg max-w-md mx-auto">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div ref={chatEndRef} />
        </div>
      </div>

      {/* Suggested Quick Prompts */}
      {!loading && getDynamicSuggestions().length > 0 && (
        <div className="px-6 pb-2 space-y-2 shrink-0">
          <p className="text-[9px] uppercase tracking-wider text-zinc-500 font-semibold">Suggested Prompts</p>
          <div className="flex flex-wrap gap-2">
            {getDynamicSuggestions().map((s, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => void handleSend(s)}
                className="py-1.5 px-3 border border-zinc-850 bg-zinc-950/60 hover:bg-zinc-900 hover:border-zinc-750 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 transition-colors rounded-lg flex items-center gap-1 cursor-pointer"
              >
                {s}
                <ArrowRight className="w-3 h-3 text-zinc-500" />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Input box */}
      <div className="p-4 bg-zinc-900 border-t border-zinc-800/80 shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSend(inputVal);
          }}
          className="flex gap-2"
        >
          <input
            ref={inputRef}
            type="text"
            required
            disabled={loading}
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            placeholder="Ask about your risk, suitability check, or asset details..."
            className="flex-1 min-w-0 bg-zinc-950 border border-zinc-800 rounded-lg py-2.5 px-4 text-xs text-zinc-100 focus:outline-none focus:border-zinc-700 transition-colors disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={loading || !inputVal.trim()}
            className="w-10 h-10 bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-850 disabled:text-zinc-650 text-white rounded-lg flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
