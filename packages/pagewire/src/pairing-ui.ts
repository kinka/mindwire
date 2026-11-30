/**
 * Optional DOM helper for paired mode. Encapsulates the "connect agent" button,
 * the pairing-code display + countdown, and the paired/unpair status — so a host
 * page can wire up paired mode in one call instead of hand-rolling the UI.
 *
 * Kept in its own module (not in the core connector) so it stays tree-shakeable:
 * consumers who render their own UI never pull DOM code into their bundle. It
 * talks to the connector only through the public PageWire API.
 */
import type { PageWire } from "./connector.js";

export type MountPairingUIOptions = {
  /** Button label shown while no code is live and no agent is paired. */
  connectLabel?: string;
  /** Button label shown while a code is live (waiting for the agent to claim it). */
  waitingLabel?: string;
  /** Button label shown while an agent is paired. Clicking it unpairs. */
  pairedLabel?: string;
  /** Prefix for the emitted element class names. Defaults to "pagewire-pairing". */
  classPrefix?: string;
  /** Format the code for display. Defaults to inserting a thin space every 3 digits. */
  formatCode?: (code: string) => string;
  /** Called on unexpected errors (code request / unpair) so hosts can surface them. */
  onError?: (error: unknown) => void;
};

export type PairingUIHandle = {
  /** Detach all listeners, clear timers, and remove the mounted DOM. */
  destroy: () => void;
};

const defaultFormatCode = (code: string): string => code.replace(/(.{3})(?=.)/g, "$1 ");

/**
 * Mount the paired-mode UI into `target`. Returns a handle whose `destroy()`
 * unsubscribes and removes the DOM. Safe to call once per target.
 */
export function mountPairingUI(
  wire: PageWire,
  target: HTMLElement,
  options: MountPairingUIOptions = {},
): PairingUIHandle {
  const prefix = options.classPrefix ?? "pagewire-pairing";
  const formatCode = options.formatCode ?? defaultFormatCode;
  const connectLabel = options.connectLabel ?? "连接 agent";
  const waitingLabel = options.waitingLabel ?? "等待 agent…";
  const pairedLabel = options.pairedLabel ?? "断开 agent";

  const doc = target.ownerDocument;
  const root = doc.createElement("div");
  root.className = `${prefix}`;

  const button = doc.createElement("button");
  button.type = "button";
  button.className = `${prefix}__button`;

  const codeEl = doc.createElement("div");
  codeEl.className = `${prefix}__code`;
  codeEl.hidden = true;

  const countdownEl = doc.createElement("span");
  countdownEl.className = `${prefix}__countdown`;

  root.append(button, codeEl);
  target.append(root);

  let countdownTimer: ReturnType<typeof setInterval> | null = null;
  let expiresAtMs = 0;
  let busy = false;

  const stopCountdown = () => {
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = null;
  };

  const hideCode = () => {
    stopCountdown();
    codeEl.hidden = true;
    codeEl.replaceChildren();
  };

  const render = () => {
    const paired = wire.paired();
    const codeLive = !codeEl.hidden;
    button.disabled = busy;
    if (paired) {
      button.textContent = pairedLabel;
      button.dataset.state = "paired";
      hideCode();
    } else if (codeLive) {
      button.textContent = waitingLabel;
      button.dataset.state = "waiting";
    } else {
      button.textContent = connectLabel;
      button.dataset.state = "idle";
    }
  };

  const tickCountdown = () => {
    const remaining = Math.max(0, Math.round((expiresAtMs - Date.now()) / 1000));
    countdownEl.textContent = `${remaining}s`;
    if (remaining <= 0) hideCode();
  };

  const showCode = (code: string, expiresAt: string) => {
    expiresAtMs = new Date(expiresAt).getTime();
    codeEl.replaceChildren(doc.createTextNode(formatCode(code)), doc.createTextNode(" "), countdownEl);
    codeEl.hidden = false;
    stopCountdown();
    tickCountdown();
    countdownTimer = setInterval(tickCountdown, 1000);
    render();
  };

  const requestCode = async () => {
    busy = true;
    render();
    try {
      const { code, expiresAt } = await wire.createPairingCode();
      showCode(code, expiresAt);
    } catch (error) {
      hideCode();
      options.onError?.(error);
    } finally {
      busy = false;
      render();
    }
  };

  const doUnpair = async () => {
    busy = true;
    render();
    try {
      await wire.unpair();
    } catch (error) {
      options.onError?.(error);
    } finally {
      busy = false;
      render();
    }
  };

  const onClick = () => {
    if (busy) return;
    if (wire.paired()) void doUnpair();
    else void requestCode();
  };

  button.addEventListener("click", onClick);
  const unsubscribePaired = wire.onPaired(() => render());

  render();

  return {
    destroy: () => {
      stopCountdown();
      unsubscribePaired();
      button.removeEventListener("click", onClick);
      root.remove();
    },
  };
}
