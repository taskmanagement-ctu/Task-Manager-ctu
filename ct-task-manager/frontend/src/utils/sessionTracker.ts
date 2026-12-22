/**
 * Smart multi-tab session tracker:
 * - Refresh (F5) and active work keep the user logged in indefinitely (never interrupts active work).
 * - Opening a new tab (e.g. from an email notification link) while another tab is already open shares the active session seamlessly via BroadcastChannel.
 * - Closing the last tab or closing the entire browser (even after a crash or Chrome tab restore) invalidates the session and revokes the JWT on the next open.
 * - Logging out in one tab immediately logs out all other open tabs.
 */

const TAB_ALIVE_KEY = 'ctu_tab_session_alive';
const CLOSED_AT_KEY = 'ctu_session_closed_at';
const CHANNEL_NAME = 'ctu_auth_session_channel';
const PING_TIMEOUT_MS = 160;
const RESTORE_CLOSED_THRESHOLD_MS = 15_000;

type SessionMessage =
  | { type: 'SESSION_PING'; senderId: string }
  | { type: 'SESSION_PONG'; senderId: string; targetId: string }
  | { type: 'TAB_CLOSED'; senderId: string }
  | { type: 'LOGOUT'; senderId: string };

const generateTabId = (): string =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const getNavigationType = (): string => {
  try {
    const entries = performance.getEntriesByType?.('navigation') as PerformanceNavigationTiming[] | undefined;
    return entries && entries[0] ? entries[0].type : 'navigate';
  } catch {
    return 'navigate';
  }
};

class SessionTracker {
  private tabId: string = generateTabId();
  private channel: BroadcastChannel | null = null;
  private isVerifiedAlive = false;
  private logoutListeners = new Set<() => void>();
  private initializedListeners = false;
  private activeTabsInMemory = false;

  private ensureChannel(): BroadcastChannel | null {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
      return null;
    }
    if (!this.channel) {
      try {
        this.channel = new BroadcastChannel(CHANNEL_NAME);
        this.channel.onmessage = (event: MessageEvent<SessionMessage>) => {
          const msg = event.data;
          if (!msg || msg.senderId === this.tabId) return;

          if (msg.type === 'SESSION_PING' && this.isVerifiedAlive) {
            this.channel?.postMessage({
              type: 'SESSION_PONG',
              senderId: this.tabId,
              targetId: msg.senderId,
            } satisfies SessionMessage);
          } else if (msg.type === 'TAB_CLOSED' && this.isVerifiedAlive) {
            // Another live tab still exists, so the browser session was NOT closed
            try {
              localStorage.removeItem(CLOSED_AT_KEY);
            } catch {
              // ignore
            }
          } else if (msg.type === 'LOGOUT') {
            this.markTabClosedLocal();
            this.logoutListeners.forEach((cb) => cb());
          }
        };
      } catch {
        this.channel = null;
      }
    }
    return this.channel;
  }

  private attachWindowListeners() {
    if (typeof window === 'undefined' || this.initializedListeners) return;
    this.initializedListeners = true;

    window.addEventListener('pagehide', () => {
      if (this.isVerifiedAlive) {
        try {
          localStorage.setItem(CLOSED_AT_KEY, String(Date.now()));
        } catch {
          // ignore storage errors
        }
        try {
          this.channel?.postMessage({
            type: 'TAB_CLOSED',
            senderId: this.tabId,
          } satisfies SessionMessage);
        } catch {
          // ignore
        }
      }
      this.activeTabsInMemory = false;
    });

    window.addEventListener('pageshow', (event) => {
      if (event.persisted && this.isVerifiedAlive) {
        this.activeTabsInMemory = true;
        try {
          localStorage.removeItem(CLOSED_AT_KEY);
        } catch {
          // ignore
        }
      }
    });

    // Cross-tab logout fallback if token is cleared in another tab
    window.addEventListener('storage', (event) => {
      if (event.key === 'token' && !event.newValue && this.isVerifiedAlive) {
        this.markTabClosedLocal();
        this.logoutListeners.forEach((cb) => cb());
      }
    });
  }

  private markTabClosedLocal() {
    this.isVerifiedAlive = false;
    this.activeTabsInMemory = false;
    try {
      sessionStorage.removeItem(TAB_ALIVE_KEY);
    } catch {
      // ignore
    }
  }

  private pingOtherTabs(): Promise<boolean> {
    const channel = this.ensureChannel();
    if (!channel) return Promise.resolve(false);

    return new Promise((resolve) => {
      let settled = false;
      const done = (found: boolean) => {
        if (settled) return;
        settled = true;
        channel.removeEventListener('message', onPong);
        clearTimeout(timer);
        resolve(found);
      };

      const onPong = (event: MessageEvent<SessionMessage>) => {
        const msg = event.data;
        if (msg && msg.type === 'SESSION_PONG' && msg.targetId === this.tabId) {
          done(true);
        }
      };

      channel.addEventListener('message', onPong);
      const timer = setTimeout(() => done(false), PING_TIMEOUT_MS);

      try {
        channel.postMessage({
          type: 'SESSION_PING',
          senderId: this.tabId,
        } satisfies SessionMessage);
      } catch {
        done(false);
      }
    });
  }

  public init() {
    this.ensureChannel();
    this.attachWindowListeners();
  }

  /**
   * Call on successful login in this tab.
   */
  public markAuthenticated() {
    this.init();
    this.isVerifiedAlive = true;
    this.activeTabsInMemory = true;
    try {
      sessionStorage.setItem(TAB_ALIVE_KEY, '1');
      localStorage.removeItem(CLOSED_AT_KEY);
    } catch {
      // ignore
    }
  }

  /**
   * Call on logout in this tab; notifies all other open tabs.
   */
  public broadcastLogout() {
    this.markTabClosedLocal();
    try {
      localStorage.removeItem(CLOSED_AT_KEY);
    } catch {
      // ignore
    }
    try {
      this.ensureChannel()?.postMessage({
        type: 'LOGOUT',
        senderId: this.tabId,
      } satisfies SessionMessage);
    } catch {
      // ignore
    }
  }

  /**
   * Checks whether an existing token in localStorage belongs to a currently live browser session.
   * Returns true on page reload, in-tab navigation, or when another tab is alive.
   * Returns false if all tabs / browser were closed or crashed.
   */
  public async verifySessionAlive(): Promise<boolean> {
    this.init();

    // If React StrictMode re-ran mount inside this exact same live tab
    if (this.activeTabsInMemory && this.isVerifiedAlive) {
      return true;
    }

    const navType = getNavigationType();
    let hasTabFlag = false;
    let closedAt = 0;

    try {
      hasTabFlag = sessionStorage.getItem(TAB_ALIVE_KEY) === '1';
      closedAt = Number(localStorage.getItem(CLOSED_AT_KEY) || '0');
    } catch {
      hasTabFlag = false;
      closedAt = 0;
    }

    // Explicit page reload (F5 / Ctrl+R) always keeps the active session alive
    if (navType === 'reload' && hasTabFlag) {
      this.markAuthenticated();
      return true;
    }

    // Same tab navigating or going back/forward: keep alive unless browser was closed for a while and restored
    if (hasTabFlag) {
      const closedLongAgo = closedAt > 0 && Date.now() - closedAt > RESTORE_CLOSED_THRESHOLD_MS;
      if (!closedLongAgo) {
        this.markAuthenticated();
        return true;
      }
      // Might be Chrome "Continue where you left off" restore — verify if any other live tab exists
      const otherAlive = await this.pingOtherTabs();
      if (otherAlive) {
        this.markAuthenticated();
        return true;
      }
      this.markTabClosedLocal();
      return false;
    }

    // Brand-new tab (e.g. email link opened in new tab, OR user reopened browser after closing):
    // Keep session ONLY if another live tab responds immediately via BroadcastChannel.
    const anotherTabIsOpen = await this.pingOtherTabs();
    if (anotherTabIsOpen) {
      this.markAuthenticated();
      return true;
    }

    return false;
  }

  public onRemoteLogout(callback: () => void): () => void {
    this.init();
    this.logoutListeners.add(callback);
    return () => {
      this.logoutListeners.delete(callback);
    };
  }
}

export const sessionTracker = new SessionTracker();
