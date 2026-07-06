import type { Config } from '../config.ts';
import type { SessionContext, SerializedTurn, ClaudeMessage } from '../types.ts';
import type { AntigravityBackend } from './backend.ts';
import type { Cascade } from 'antigravity-client';

type _Cascade = Cascade;

/**
 * Manages Cascade session lifecycle.
 *
 * Sessions are identified by prefix-matching conversation history hashes.
 * Supports LRU eviction and TTL-based purging.
 */
export class SessionManager {
  private sessions = new Map<string, SessionContext>();
  private toolUseIdIndex = new Map<string, SessionContext>();
  private config: Config;
  private backend: AntigravityBackend;
  private purgeTimer: ReturnType<typeof setInterval> | null = null;

  constructor(config: Config, backend: AntigravityBackend) {
    this.config = config;
    this.backend = backend;

    // Start periodic purge
    this.purgeTimer = setInterval(() => {
      this.purgeExpired();
    }, config.sessionPurgeIntervalMs);

    // Allow timer to not block shutdown
    if (this.purgeTimer && typeof this.purgeTimer === 'object') {
      this.purgeTimer.unref();
    }
  }

  /**
   * Find an existing session by past-turn prefix matching, or create a new one.
   *
   * The last message in the array is the current user message.
   * `pastTurns` = messages.slice(0, -1).
   *
   * If a session has the same pastTurns prefix, the Cascade is reused.
   */
  async findOrCreate(messages: ClaudeMessage[]): Promise<SessionContext> {
    const currentTurns = this.computeFullTurns(messages);

    // Check for matching session: the session's stored history
    // should be a STRICT PREFIX of the new request (there must be new content).
    let bestMatch: SessionContext | null = null;

    for (const session of this.sessions.values()) {
      const sessionHistory = this.hashTurns(session.pastTurns);

      // Session history must be a strict prefix (current turns must be LONGER)
      if (currentTurns.length > session.pastTurns.length) {
        const requestPrefix = this.hashTurns(currentTurns.slice(0, session.pastTurns.length));
        if (sessionHistory === requestPrefix) {
          // Found a strict prefix match — prefer the longest one
          if (!bestMatch || session.pastTurns.length > bestMatch.pastTurns.length) {
            bestMatch = session;
          }
        }
      }
    }

    if (bestMatch !== null) {
      bestMatch.lastUsed = Date.now();
      // Update with the full request history so subsequent turns match
      bestMatch.pastTurns = currentTurns;
      return bestMatch;
    }

    // No match — create new session with the full message history
    return this.createSession(currentTurns);
  }

  /**
   * Find a session by its Cascade's cascadeId.
   */
  findByCascadeId(cascadeId: string): SessionContext | undefined {
    for (const session of this.sessions.values()) {
      const cascade = session.cascade as Cascade;
      if (cascade && typeof cascade === 'object' && 'cascadeId' in cascade) {
        if ((cascade as { cascadeId: string }).cascadeId === cascadeId) {
          session.lastUsed = Date.now();
          return session;
        }
      }
    }
    return undefined;
  }

  /**
   * Remove a session by cascadeId.
   */
  remove(cascadeId: string): void {
    for (const [key, session] of this.sessions.entries()) {
      const cascade = session.cascade as Cascade | null;
      if (cascade && 'cascadeId' in cascade && cascade.cascadeId === cascadeId) {
        (session.cascade as Cascade).dispose();
        this.sessions.delete(key);
        // Clean up tool_use_id index for this session
        for (const [toolUseId, s] of this.toolUseIdIndex) {
          if (s === session) this.toolUseIdIndex.delete(toolUseId);
        }
        return;
      }
    }
  }

  /**
   * Register a tool_use_id → session mapping for tool_result routing.
   */
  registerPendingInteraction(toolCallId: string, session: SessionContext): void {
    this.toolUseIdIndex.set(toolCallId, session);
  }

  /**
   * Find the session that owns a given tool_use_id.
   */
  findByToolUseId(toolCallId: string): SessionContext | undefined {
    return this.toolUseIdIndex.get(toolCallId);
  }

  /**
   * Remove a tool_use_id mapping after tool_result is resolved.
   */
  clearPendingInteraction(toolCallId: string): void {
    this.toolUseIdIndex.delete(toolCallId);
  }

  /**
   * Get the number of active sessions.
   */
  get size(): number {
    return this.sessions.size;
  }

  /**
   * Stop the purge timer. Call on shutdown.
   */
  stop(): void {
    if (this.purgeTimer) {
      clearInterval(this.purgeTimer);
      this.purgeTimer = null;
    }
  }

  /**
   * Dispose all sessions. Call on shutdown.
   */
  dispose(): void {
    this.stop();
    for (const session of this.sessions.values()) {
      try {
        (session.cascade as Cascade).dispose();
      } catch {
        // Ignore
      }
    }
    this.sessions.clear();
  }

  // ── Private helpers ──────────────────────────────────────

  private async createSession(pastTurns: SerializedTurn[]): Promise<SessionContext> {
    const cascade = await this.backend.startCascade();
    const cascadeId = (cascade as Cascade).cascadeId;

    const session: SessionContext = {
      sessionId: cascadeId,
      cascade,
      pastTurns,
      pendingInteraction: null,
      webSearchState: { requests: 0, pendingCitations: [] },
      lastUsed: Date.now(),
      createdAt: Date.now(),
    };

    // Evict if at capacity
    if (this.sessions.size >= this.config.sessionMax) {
      this.evictLRU();
    }

    this.sessions.set(cascadeId, session);
    return session;
  }

  private evictLRU(): void {
    let oldest: string | null = null;
    let oldestTime = Infinity;

    for (const [id, session] of this.sessions.entries()) {
      if (session.lastUsed < oldestTime) {
        oldestTime = session.lastUsed;
        oldest = id;
      }
    }

    if (oldest) {
      const session = this.sessions.get(oldest);
      if (session) {
        try {
          (session.cascade as Cascade).dispose();
        } catch {
          // Ignore
        }
      }
      this.sessions.delete(oldest);
    }
  }

  private purgeExpired(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now - session.lastUsed > this.config.sessionTtlMs) {
        try {
          (session.cascade as Cascade).dispose();
        } catch {
          // Ignore
        }
        this.sessions.delete(id);
      }
    }
  }

  private computePastTurns(messages: ClaudeMessage[]): SerializedTurn[] {
    // The last message is the current user message
    const pastMessages = messages.slice(0, -1);
    return pastMessages.map((msg) => ({
      role: msg.role as 'user' | 'assistant',
      text: typeof msg.content === 'string' ? msg.content : '[structured content]',
    }));
  }

  private computeFullTurns(messages: ClaudeMessage[]): SerializedTurn[] {
    // All messages including the current one
    return messages.map((msg) => ({
      role: msg.role as 'user' | 'assistant',
      text: typeof msg.content === 'string' ? msg.content : '[structured content]',
    }));
  }

  private hashTurns(turns: SerializedTurn[]): string {
    // Simple string-based hash for comparison
    return turns.map((t) => `${t.role}:${t.text}`).join('||');
  }
}
