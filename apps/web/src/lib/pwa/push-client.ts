"use client";

import type { PushCategory } from "./push-rules";

/** Browser support for web push (iOS only inside an installed Home Screen app, 16.4+). */
export function pushSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function pushPermission(): NotificationPermission | "unsupported" {
  return pushSupported() ? Notification.permission : "unsupported";
}

function keyToBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration() {
  // The site registers /sw.js in production (PwaRegister). Wait for it; never register a second worker here.
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("Service worker not ready")), 10_000)),
  ]);
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  try {
    return await (await registration()).pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function save(sub: PushSubscription, categories: PushCategory[]) {
  const j = sub.toJSON();
  const res = await fetch("/api/push/subscriptions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, categories }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Could not save your notification settings.");
}

export type EnableResult = "subscribed" | "denied" | "dismissed" | "unsupported" | "error";

/** MUST be called from a tap: asks permission (once), subscribes (re-using an existing subscription) and saves it. */
export async function enablePush(publicKey: string, categories: PushCategory[]): Promise<EnableResult> {
  if (!pushSupported() || !publicKey) return "unsupported";
  let perm = Notification.permission;
  if (perm === "default") perm = await Notification.requestPermission();
  if (perm === "denied") return "denied";
  if (perm !== "granted") return "dismissed";
  try {
    const reg = await registration();
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(publicKey) }));
    await save(sub, categories);
    return "subscribed";
  } catch {
    return "error";
  }
}

export async function updateCategories(categories: PushCategory[]) {
  const sub = await currentSubscription();
  if (sub) await save(sub, categories);
}

/** Turns notifications off on this device and removes the record on the server. */
export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => false);
  await fetch("/api/push/subscriptions", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint }) }).catch(() => undefined);
}

const CATS_KEY = "rfb_push_categories_v1";
export function savedCategories(): PushCategory[] {
  try {
    const v = JSON.parse(localStorage.getItem(CATS_KEY) ?? "null");
    if (Array.isArray(v) && v.length) return v.filter((c): c is PushCategory => c === "offers" || c === "arrivals");
  } catch {
    /* ignore */
  }
  return ["offers", "arrivals"];
}
export function rememberCategories(c: PushCategory[]) {
  try {
    localStorage.setItem(CATS_KEY, JSON.stringify(c));
  } catch {
    /* ignore */
  }
}
