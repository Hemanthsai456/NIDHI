export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: number;
}

export interface ChatThread {
  id: string;
  userId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface UserThreadStore {
  userId: string;
  activeThreadId: string;
  threads: ChatThread[];
}

export const WELCOME_MESSAGE_CONTENT =
  "Hello! I am NIDHI, your AI Financial Assistant. I have analyzed your profile and current holdings.\n\nAsk me anything about your asset allocation, risk parameters, or suitability recommendations! You can use the quick-start prompts below.";

export const CLEARED_MESSAGE_CONTENT =
  "Chat history cleared. I've reloaded your current profile context. How can I assist you now?";

export const getThreadsStorageKey = (uid: string): string =>
  `nidhi_chat_threads_${uid}`;

export const getLegacyHistoryKey = (uid: string): string =>
  `nidhi_chat_history_${uid}`;

export const createWelcomeMessage = (
  content: string = WELCOME_MESSAGE_CONTENT
): ChatMessage => ({
  role: "assistant",
  content,
  timestamp: Date.now()
});

export const hasUserMessages = (thread: Pick<ChatThread, "messages">): boolean =>
  thread.messages.some((m) => m.role === "user");

export const deriveThreadTitle = (messages: ChatMessage[]): string => {
  const firstUserMsg = messages.find(
    (m) => m.role === "user" && m.content.trim().length > 0
  );
  if (!firstUserMsg) return "New Chat";

  const normalized = firstUserMsg.content.trim().replace(/\s+/g, " ");
  if (normalized.length <= 48) return normalized;
  return `${normalized.slice(0, 45).trimEnd()}...`;
};

export const createChatThread = (
  uid: string,
  initialMessages?: ChatMessage[]
): ChatThread => {
  const now = Date.now();
  const messages =
    initialMessages && initialMessages.length > 0
      ? initialMessages
      : [createWelcomeMessage()];

  return {
    id: `thread_${now}_${Math.random().toString(36).slice(2, 8)}`,
    userId: uid,
    title: deriveThreadTitle(messages),
    createdAt: messages[0]?.timestamp ?? now,
    updatedAt: messages[messages.length - 1]?.timestamp ?? now,
    messages
  };
};

const sanitizeMessages = (raw: unknown): ChatMessage[] => {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (m): m is ChatMessage =>
      Boolean(m) &&
      typeof m === "object" &&
      (m.role === "user" || m.role === "assistant") &&
      typeof m.content === "string" &&
      typeof m.timestamp === "number" &&
      Number.isFinite(m.timestamp)
  );
};

const sortThreadsByUpdatedDesc = (threads: ChatThread[]): ChatThread[] =>
  [...threads].sort((a, b) => b.updatedAt - a.updatedAt);

/**
 * Loads chat threads strictly scoped to the given user UID.
 * Migrates any legacy single-thread history from `nidhi_chat_history_<uid>` on first load.
 */
export const loadUserThreadStore = (uid: string): UserThreadStore => {
  try {
    const rawStore = localStorage.getItem(getThreadsStorageKey(uid));
    if (rawStore) {
      const parsed = JSON.parse(rawStore) as Partial<UserThreadStore>;
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.userId === uid &&
        Array.isArray(parsed.threads)
      ) {
        const validThreads = parsed.threads
          .filter(
            (t): t is ChatThread =>
              Boolean(t) &&
              typeof t === "object" &&
              typeof t.id === "string" &&
              t.userId === uid &&
              Array.isArray(t.messages)
          )
          .map((t) => {
            const messages = sanitizeMessages(t.messages);
            const safeMessages =
              messages.length > 0 ? messages : [createWelcomeMessage()];
            return {
              id: t.id,
              userId: uid,
              title:
                typeof t.title === "string" && t.title.trim()
                  ? t.title
                  : deriveThreadTitle(safeMessages),
              createdAt:
                typeof t.createdAt === "number" && Number.isFinite(t.createdAt)
                  ? t.createdAt
                  : safeMessages[0].timestamp,
              updatedAt:
                typeof t.updatedAt === "number" && Number.isFinite(t.updatedAt)
                  ? t.updatedAt
                  : safeMessages[safeMessages.length - 1].timestamp,
              messages: safeMessages
            };
          });

        if (validThreads.length > 0) {
          const sorted = sortThreadsByUpdatedDesc(validThreads);
          const activeThreadId = sorted.some(
            (t) => t.id === parsed.activeThreadId
          )
            ? (parsed.activeThreadId as string)
            : sorted[0].id;

          return {
            userId: uid,
            activeThreadId,
            threads: sorted
          };
        }
      }
    }
  } catch {
    // Fall through to legacy migration / fresh initialization
  }

  try {
    const rawLegacy = localStorage.getItem(getLegacyHistoryKey(uid));
    if (rawLegacy) {
      const legacyMessages = sanitizeMessages(JSON.parse(rawLegacy));
      if (legacyMessages.length > 0) {
        const migratedThread = createChatThread(uid, legacyMessages);
        return {
          userId: uid,
          activeThreadId: migratedThread.id,
          threads: [migratedThread]
        };
      }
    }
  } catch {
    // Ignore malformed legacy data
  }

  const initialThread = createChatThread(uid);
  return {
    userId: uid,
    activeThreadId: initialThread.id,
    threads: [initialThread]
  };
};

/**
 * Persists user threads only when store ownership matches the active account UID.
 */
export const saveUserThreadStore = (
  uid: string,
  store: UserThreadStore
): void => {
  if (store.userId !== uid) return;
  try {
    const ownedThreads = store.threads.filter((t) => t.userId === uid);
    const sanitizedStore: UserThreadStore = {
      userId: uid,
      activeThreadId: ownedThreads.some((t) => t.id === store.activeThreadId)
        ? store.activeThreadId
        : ownedThreads[0]?.id || "",
      threads: ownedThreads
    };
    localStorage.setItem(
      getThreadsStorageKey(uid),
      JSON.stringify(sanitizedStore)
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
};

/**
 * Moves the user to a fresh new chat thread while retaining all previous threads in history.
 */
export const startOrFocusNewThread = (
  store: UserThreadStore,
  uid: string
): UserThreadStore => {
  if (store.userId !== uid) return store;

  const ownedThreads = store.threads.filter((t) => t.userId === uid);
  const existingBlank = ownedThreads.find((t) => !hasUserMessages(t));

  if (existingBlank) {
    const now = Date.now();
    const isClearedState =
      existingBlank.messages.length === 1 &&
      existingBlank.messages[0].content === CLEARED_MESSAGE_CONTENT;

    const refreshedBlank: ChatThread = {
      ...existingBlank,
      title: "New Chat",
      updatedAt: now,
      messages: isClearedState ? [createWelcomeMessage()] : existingBlank.messages
    };

    const updatedThreads = sortThreadsByUpdatedDesc(
      ownedThreads.map((t) => (t.id === existingBlank.id ? refreshedBlank : t))
    );

    return {
      userId: uid,
      activeThreadId: refreshedBlank.id,
      threads: updatedThreads
    };
  }

  const newThread = createChatThread(uid);
  return {
    userId: uid,
    activeThreadId: newThread.id,
    threads: sortThreadsByUpdatedDesc([newThread, ...ownedThreads])
  };
};

export const appendMessageToThread = (
  store: UserThreadStore,
  uid: string,
  threadId: string,
  message: ChatMessage
): UserThreadStore => {
  if (store.userId !== uid) return store;

  const ownedThreads = store.threads.filter((t) => t.userId === uid);
  const targetExists = ownedThreads.some((t) => t.id === threadId);
  if (!targetExists) return store;

  const updatedThreads = sortThreadsByUpdatedDesc(
    ownedThreads.map((t) => {
      if (t.id !== threadId) return t;
      const updatedMessages = [...t.messages, message];
      const nextTitle =
        t.title === "New Chat" || !hasUserMessages(t)
          ? deriveThreadTitle(updatedMessages)
          : t.title;
      return {
        ...t,
        title: nextTitle,
        updatedAt: message.timestamp,
        messages: updatedMessages
      };
    })
  );

  return {
    userId: uid,
    activeThreadId: store.activeThreadId,
    threads: updatedThreads
  };
};

export const selectUserThread = (
  store: UserThreadStore,
  uid: string,
  threadId: string
): UserThreadStore => {
  if (store.userId !== uid) return store;
  const target = store.threads.find(
    (t) => t.id === threadId && t.userId === uid
  );
  if (!target) return store;
  return {
    ...store,
    activeThreadId: target.id
  };
};

export const clearActiveUserThread = (
  store: UserThreadStore,
  uid: string
): UserThreadStore => {
  if (store.userId !== uid) return store;
  const now = Date.now();
  const ownedThreads = store.threads.filter((t) => t.userId === uid);

  const updatedThreads = sortThreadsByUpdatedDesc(
    ownedThreads.map((t) => {
      if (t.id !== store.activeThreadId) return t;
      return {
        ...t,
        title: "New Chat",
        updatedAt: now,
        messages: [createWelcomeMessage(CLEARED_MESSAGE_CONTENT)]
      };
    })
  );

  return {
    userId: uid,
    activeThreadId: store.activeThreadId,
    threads: updatedThreads
  };
};

export const deleteUserThread = (
  store: UserThreadStore,
  uid: string,
  threadId: string
): UserThreadStore => {
  if (store.userId !== uid) return store;
  const remaining = sortThreadsByUpdatedDesc(
    store.threads.filter((t) => t.userId === uid && t.id !== threadId)
  );

  if (remaining.length === 0) {
    const fresh = createChatThread(uid);
    return {
      userId: uid,
      activeThreadId: fresh.id,
      threads: [fresh]
    };
  }

  const nextActiveId =
    store.activeThreadId === threadId ? remaining[0].id : store.activeThreadId;

  return {
    userId: uid,
    activeThreadId: nextActiveId,
    threads: remaining
  };
};
