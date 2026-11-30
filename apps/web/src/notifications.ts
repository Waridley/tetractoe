import { deletePushSubscription, getPushConfig, registerPushSubscription } from "./api";

export interface NotificationState {
  supported: boolean;
  permission: NotificationPermission;
  subscribed: boolean;
}

export const NOTIFICATIONS_CHANGED_EVENT = "tetralattice:notifications-changed";

const FIRST_MOVE_KEY = "tetralattice-sent-remote-move";
const PROMPT_HANDLED_KEY = "tetralattice-notification-prompt-handled";

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // The prompt is a convenience; storage failures only cost us the memory.
  }
}

function notifyChanged(): void {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
}

/**
 * Claim the first remote move sent from this device. Returns true exactly once,
 * so the notification offer appears only after the player's first move to
 * another player.
 */
export function claimFirstRemoteMove(): boolean {
  if (readFlag(FIRST_MOVE_KEY)) {
    return false;
  }
  writeFlag(FIRST_MOVE_KEY);
  return true;
}

export function markNotificationPromptHandled(): void {
  writeFlag(PROMPT_HANDLED_KEY);
}

/** Whether it is worth asking this player to turn on move notifications. */
export async function shouldOfferMoveNotifications(): Promise<boolean> {
  if (readFlag(PROMPT_HANDLED_KEY) || !notificationsSupported()) {
    return false;
  }

  const state = await getNotificationState();
  return state.supported && !state.subscribed && state.permission !== "denied";
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

export function notificationsSupported(): boolean {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!notificationsSupported()) {
    return null;
  }

  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) {
    return existing;
  }

  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2000)),
    ]);
  } catch {
    return null;
  }
}

export async function getNotificationState(): Promise<NotificationState> {
  if (!notificationsSupported()) {
    return { supported: false, permission: "denied", subscribed: false };
  }

  const registration = await getServiceWorkerRegistration();
  let subscribed = false;
  if (registration) {
    try {
      subscribed = Boolean(await registration.pushManager.getSubscription());
    } catch {
      // Treat an unreadable subscription as not subscribed.
    }
  }

  return {
    supported: Boolean(registration),
    permission: Notification.permission,
    subscribed,
  };
}

export async function enableNotifications(): Promise<string> {
  if (!notificationsSupported()) {
    throw new Error("This browser does not support Web Push notifications.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was not granted.");
  }

  const registration = await getServiceWorkerRegistration();
  if (!registration) {
    throw new Error("Notifications are available only in the installed PWA.");
  }

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const config = await getPushConfig();
    if (!config.enabled || !config.publicKey) {
      throw new Error("The relay has not enabled push notifications.");
    }

    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(config.publicKey),
    });
  }

  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new Error("The browser returned an incomplete push subscription.");
  }

  await registerPushSubscription({
    endpoint: json.endpoint,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
  });

  notifyChanged();
  return "Move notifications are enabled on this device.";
}

export async function disableNotifications(): Promise<string> {
  if (!notificationsSupported()) {
    return "Notifications are not supported in this browser.";
  }

  const registration = await getServiceWorkerRegistration();
  if (!registration) {
    return "Notifications are not enabled on this device.";
  }

  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    return "Notifications are not enabled on this device.";
  }

  try {
    await deletePushSubscription(subscription.endpoint);
  } catch {
    // Removing the local subscription still prevents this device from receiving pushes.
  }

  await subscription.unsubscribe();
  notifyChanged();
  return "Move notifications are disabled on this device.";
}
