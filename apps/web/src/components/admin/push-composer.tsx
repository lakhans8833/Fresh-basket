"use client";

import { useState } from "react";
import Image from "next/image";
import { Bell, Send, Smartphone } from "lucide-react";
import { api } from "@/lib/client/api";
import { Button } from "../ui/button";
import { useToast } from "../ui/toast";
import { errorMessage, useAdminData } from "./use-admin-data";
import { Badge, Card, CardHeader, LoadError, LoadingRows, PageHeader, formatDateTime } from "./ui";
import { CATEGORY_LABEL, PUSH_CATEGORIES, PUSH_LINKS, type PushCategory } from "@/lib/pwa/push-rules";

interface Overview {
  configured: boolean;
  counts: Record<PushCategory | "total", number>;
  recent: { category: string; ist_day: string; title: string; audience: number; delivered: number; removed: number; failed: number; created_at: string }[];
}
type Stats = { audience: number; delivered: number; removed: number; failed: number };

const field = "mt-1.5 w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-[0.9375rem] text-ink focus:border-forest-700 focus:outline-none focus:ring-2 focus:ring-lime-200";

/** Admin → Notifications: compose, preview, test on your own phone, then send once a day per category. */
export function PushComposer() {
  const toast = useToast();
  const { data, error, reload } = useAdminData<Overview>("/api/admin/push");
  const [category, setCategory] = useState<PushCategory>("arrivals");
  const [title, setTitle] = useState("Fresh picks are here");
  const [body, setBody] = useState("Browse today's available vegetables.");
  const [url, setUrl] = useState<string>("/shop");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<"test" | "campaign" | null>(null);

  async function send(mode: "test" | "campaign") {
    setBusy(mode);
    try {
      const r = await api<Stats>("/api/admin/push", { method: "POST", json: { mode, category, title, body, url, confirm } });
      toast(mode === "test"
        ? r.audience ? `Test sent to ${r.delivered} of your ${r.audience} device(s).` : "No subscribed device found for your account. Enable notifications on your phone while signed in, then try again."
        : `Sent: ${r.delivered} delivered, ${r.removed} expired removed, ${r.failed} failed.`, r.audience ? "success" : "error");
      if (mode === "campaign") {
        setConfirm(false);
        reload();
      }
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <LoadError message={error} onRetry={reload} />;
  if (!data) return <LoadingRows rows={4} />;

  return (
    <>
      <PageHeader title="Notifications" description="Send genuine offers and fresh-arrival alerts to customers who turned notifications on. At most one per category per day, 7 AM–10 PM IST." />
      {!data.configured ? (
        <Card className="p-5 text-[0.9375rem] text-ink-soft">
          Push notifications are switched off because the server has no VAPID keys. Your developer adds <code>VAPID_PUBLIC_KEY</code>, <code>VAPID_PRIVATE_KEY</code> and <code>VAPID_SUBJECT</code> to the server environment and restarts the site.
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
          <Card>
            <CardHeader title="New notification" description="Write it like a short text message. No phone numbers, PIN codes or order details." />
            <div className="space-y-4 px-5 py-5 sm:px-6">
              <div>
                <span className="text-sm font-semibold text-ink">Who gets it</span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {PUSH_CATEGORIES.map((c) => (
                    <button key={c} type="button" onClick={() => setCategory(c)} aria-pressed={category === c} className={`rounded-full border px-4 py-2 text-sm font-medium ${category === c ? "border-forest-800 bg-forest-800 text-white" : "border-line bg-white text-ink-soft hover:bg-sage-50"}`}>
                      {CATEGORY_LABEL[c]} · {data.counts[c]}
                    </button>
                  ))}
                </div>
              </div>
              <label className="block text-sm font-semibold text-ink">
                Title <span className="font-normal text-muted">({title.length}/60)</span>
                <input className={field} value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                Message <span className="font-normal text-muted">({body.length}/140)</span>
                <textarea className={`${field} min-h-24`} value={body} maxLength={140} onChange={(e) => setBody(e.target.value)} />
              </label>
              <label className="block text-sm font-semibold text-ink">
                Opens
                <select className={field} value={url} onChange={(e) => setUrl(e.target.value)}>
                  {PUSH_LINKS.map((p) => <option key={p} value={p}>{p === "/" ? "Home page" : p}</option>)}
                </select>
              </label>
              <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
                <Button variant="outline" disabled={busy !== null} onClick={() => send("test")}><Smartphone className="size-4" aria-hidden /> Send test to my devices</Button>
                <label className="flex items-center gap-2 text-sm text-ink-soft">
                  <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="size-4 accent-forest-800" />
                  I checked the test — send to {data.counts[category]} subscriber{data.counts[category] === 1 ? "" : "s"}
                </label>
                <Button disabled={!confirm || busy !== null} onClick={() => send("campaign")}><Send className="size-4" aria-hidden /> Send now</Button>
              </div>
            </div>
          </Card>

          <div className="space-y-5">
            <Card className="p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">Preview</p>
              <div className="mt-3 rounded-2xl bg-[#1f2a24] p-3">
                <div className="flex gap-3 rounded-xl bg-white/95 p-3">
                  <Image src="/icons/icon-192.png" alt="" width={36} height={36} className="size-9 rounded-lg" />
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-[0.6875rem] text-muted"><Bell className="size-3" aria-hidden /> Rams Fresh Basket · now</p>
                    <p className="truncate text-sm font-semibold text-ink">{title || "Title"}</p>
                    <p className="line-clamp-2 text-sm text-ink-soft">{body || "Message"}</p>
                  </div>
                </div>
              </div>
              <p className="mt-2 text-xs text-muted">Looks differ by phone and browser.</p>
            </Card>
            <Card>
              <CardHeader title="Recent sends" />
              <ul className="divide-y divide-line">
                {data.recent.length ? data.recent.map((r) => (
                  <li key={`${r.category}${r.ist_day}`} className="px-5 py-3 text-sm">
                    <div className="flex items-center justify-between gap-2"><span className="font-medium text-ink">{r.title}</span><Badge tone="green">{CATEGORY_LABEL[r.category as PushCategory] ?? r.category}</Badge></div>
                    <p className="mt-0.5 text-xs text-muted">{formatDateTime(r.created_at)} · {r.delivered}/{r.audience} delivered{r.removed ? ` · ${r.removed} expired` : ""}{r.failed ? ` · ${r.failed} failed` : ""}</p>
                  </li>
                )) : <li className="px-5 py-4 text-sm text-muted">Nothing sent yet.</li>}
              </ul>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
