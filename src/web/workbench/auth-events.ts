export const WORKBENCH_AUTH_CHANNEL = "changyi-auth";
export const CANVAS_LOGOUT_EVENT = "changyi:canvas-logout";

export function dispatchCanvasLogout(): void {
  window.dispatchEvent(new Event(CANVAS_LOGOUT_EVENT));
}

export function announceCanvasLogout(): void {
  dispatchCanvasLogout();
  if (typeof BroadcastChannel === "undefined") return;

  try {
    const channel = new BroadcastChannel(WORKBENCH_AUTH_CHANNEL);
    try {
      channel.postMessage({ type: "logout" });
    } finally {
      channel.close();
    }
  } catch {
    // Local logout has already been announced; cross-tab support is best effort.
  }
}

export function subscribeToRemoteLogout(onLogout: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;

  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(WORKBENCH_AUTH_CHANNEL);
  } catch {
    return () => undefined;
  }
  channel.onmessage = (event) => {
    if (event.data?.type === "logout") onLogout();
  };
  return () => {
    channel.onmessage = null;
    channel.close();
  };
}
