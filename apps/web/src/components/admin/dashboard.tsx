"use client";

import Link from "next/link";
import {
  AlarmClock, AlertTriangle, ArrowRight, Boxes, CheckCircle2, ChevronRight, ClipboardList, Clock, ExternalLink,
  IndianRupee, MessageSquare, PackageOpen, Plus, RotateCcw, RotateCw, Settings2, ShoppingBag, Truck, Wallet,
} from "lucide-react";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { formatINR, formatWeight, type Order } from "@freshbasket/shared";
import { EmptyState, Notice } from "../ui/feedback";
import { cn } from "../ui/cn";
import { useAdminData } from "./use-admin-data";
import { AnalyticsPanel } from "./analytics-panel";
import { Card, CardHeader, LoadError, OrderStatusBadge, PaymentStatusBadge, formatDay, timeAgo } from "./ui";

export interface Stats {
  ordersToday: number;
  revenueToday: number;
  toFulfil: number;
  toConfirm?: number;
  outForDelivery: number;
  awaitingPayment: number;
  refundsPending: number;
  /** UPI orders whose customer reported a UTR: staff must check the bank and confirm (or cancel + refund). */
  upiToCheck?: number;
  lowStockCount: number;
  lateOrders: number;
  openMessages: number;
  recent: Order[];
  newOrders?: number;
  /** Product-level for weight products (variantId/label null, stockGrams set); per pack otherwise. */
  lowStock: { productId: string; productName: string; variantId: string | null; label: string | null; stock: number | null; stockGrams: number | null; out: boolean }[];
  notificationSetup?: { configured: boolean; allEventsReady: boolean; missing: string[]; events: { event: string; ready: boolean }[] };
  supportGaps?: string[];
  legalGaps?: string[];
  areaMismatches?: { id: string; pincode: string; areaName: string; city: string; pinState: string; storeState: string; serviceArea: string }[];
}

type Icon = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

const AUTO_REFRESH_MS = 60_000;
const IST = "Asia/Kolkata";

function greeting(d = new Date()) {
  const h = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: IST }).format(d));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
const clock = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: IST });

export function Dashboard({ initial }: { initial?: Stats | null }) {
  const { data, error, loading, reload } = useAdminData<Stats>("/api/admin/stats", initial);
  // Keep the alerts current while the dashboard is open and visible (new orders, overdue, stock).
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- stamp when fresh data arrives
  useEffect(() => { if (data) setUpdatedAt(new Date()); }, [data]);
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") reload(); };
    const t = setInterval(tick, AUTO_REFRESH_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [reload]);

  const alerts = data
    ? [
        (data.newOrders ?? 0) > 0 && { tone: "attention" as const, text: `${data.newOrders} new order${data.newOrders === 1 ? "" : "s"} waiting to be packed`, href: "/admin/orders?status=placed", cta: "Open orders" },
        (data.toConfirm ?? 0) > 0 && { tone: "attention" as const, text: `${data.toConfirm} WhatsApp order${data.toConfirm === 1 ? "" : "s"} to confirm`, href: "/admin/orders?status=pending_confirmation", cta: "Confirm" },
        data.lateOrders > 0 && { tone: "warn" as const, text: `${data.lateOrders} overdue deliver${data.lateOrders === 1 ? "y" : "ies"} — the slot has ended and the order isn't delivered`, href: "/admin/orders?status=late", cta: "See overdue" },
        data.lowStockCount > 0 && { tone: "warn" as const, text: `${data.lowStockCount} product${data.lowStockCount === 1 ? "" : "s"} low or out of stock`, href: "/admin/inventory?filter=low", cta: "Inventory" },
      ].filter(Boolean) as { tone: "attention" | "warn"; text: string; href: string; cta: string }[]
    : [];

  const setupCount = data
    ? (data.areaMismatches?.length ? 1 : 0) + (data.supportGaps?.length ? 1 : 0) + (data.legalGaps?.length ? 1 : 0) + (data.notificationSetup && !data.notificationSetup.allEventsReady ? 1 : 0)
    : 0;

  if (error && !data) return <LoadError message={error} onRetry={reload} />;

  return (
    <div className="space-y-6">
      <Hero data={data} updatedAt={updatedAt} loading={loading && !!data} onRefresh={reload} />

      {error && data ? (
        <Notice tone="warning" title="Couldn't refresh">
          {error} Showing the figures from {updatedAt ? clock(updatedAt) : "earlier"}.{" "}
          <button type="button" onClick={reload} className="font-semibold underline">Try again</button>
        </Notice>
      ) : null}

      {/* Needs attention: the only coloured strip on the page, so it's what the eye finds first. */}
      {data ? (
        alerts.length ? (
          <section aria-label="Needs attention" className="grid gap-2 md:grid-cols-2">
            {alerts.map((a) => (
              <Link
                key={a.href + a.text}
                href={a.href}
                className={cn(
                  "group flex items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 text-sm font-medium transition-[box-shadow,transform] hover:-translate-y-px hover:shadow-[var(--shadow-card)]",
                  a.tone === "warn" ? "border-danger/25 bg-danger-bg text-danger" : "border-lime-300 bg-lime-50 text-forest-900",
                )}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", a.tone === "warn" ? "bg-white/70" : "bg-lime-200")}>
                    <AlertTriangle className="size-4" aria-hidden />
                  </span>
                  {a.text}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-semibold">
                  {a.cta} <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
                </span>
              </Link>
            ))}
          </section>
        ) : (
          <p className="flex items-center gap-3 rounded-2xl border border-line bg-white px-4 py-3.5 text-sm text-ink-soft shadow-[0_1px_3px_rgb(20_48_31/0.05)]">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-lime-100 text-forest-700"><CheckCircle2 className="size-4" aria-hidden /></span>
            All clear — no new orders waiting, nothing overdue, stock is fine.
          </p>
        )
      ) : null}

      {/* Today's work, grouped the way the shop runs: orders → money → shelf. */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Group title="Orders" icon={ShoppingBag} accent="bg-forest-800 text-white">
          <Row loading={!data} label="WhatsApp orders to confirm" value={data?.toConfirm ?? 0} icon={MessageSquare} href="/admin/orders?status=pending_confirmation" tone={(data?.toConfirm ?? 0) > 0 ? "attention" : undefined} />
          <Row loading={!data} label="To pack & fulfil" value={data?.toFulfil ?? 0} icon={PackageOpen} href="/admin/orders?status=placed" tone={(data?.toFulfil ?? 0) > 0 ? "attention" : undefined} />
          <Row loading={!data} label="Out for delivery" value={data?.outForDelivery ?? 0} icon={Truck} href="/admin/orders?status=out_for_delivery" />
          <Row loading={!data} label="Overdue deliveries" hint="Slot over, not delivered" value={data?.lateOrders ?? 0} icon={AlarmClock} href="/admin/orders?status=late" tone={(data?.lateOrders ?? 0) > 0 ? "warn" : undefined} />
        </Group>
        <Group title="Payments" icon={Wallet} accent="bg-lime-300 text-forest-950">
          <Row loading={!data} label="Awaiting payment" value={data?.awaitingPayment ?? 0} icon={Clock} href="/admin/orders?status=pending_payment" />
          <Row loading={!data} label="UPI payments to check" hint="Customer sent a UTR" value={data?.upiToCheck ?? 0} icon={IndianRupee} href="/admin/orders?status=pending_payment" tone={(data?.upiToCheck ?? 0) > 0 ? "attention" : undefined} />
          <Row loading={!data} label="Refunds pending" value={data?.refundsPending ?? 0} icon={RotateCcw} href="/admin/orders?status=cancelled" tone={(data?.refundsPending ?? 0) > 0 ? "warn" : undefined} />
        </Group>
        <Group title="Store" icon={Boxes} accent="bg-sage-200 text-forest-900">
          <Row loading={!data} label="Low or out of stock" hint="Products, all sizes together" value={data?.lowStockCount ?? 0} icon={AlertTriangle} href="/admin/inventory?filter=low" tone={(data?.lowStockCount ?? 0) > 0 ? "warn" : undefined} />
          <Row loading={!data} label="Open messages" value={data?.openMessages ?? 0} icon={MessageSquare} href="/admin/messages" tone={(data?.openMessages ?? 0) > 0 ? "attention" : undefined} />
          <Row loading={!data} label="Store setup" hint={setupCount ? "Items to finish below" : "All set"} value={setupCount} icon={Settings2} href="#setup" tone={setupCount ? "attention" : undefined} />
        </Group>
      </div>

      <AnalyticsPanel />

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem] xl:items-start">
        <Card aria-labelledby="recent-orders" className="overflow-hidden rounded-2xl">
          <CardHeader id="recent-orders" title="Recent orders" actions={<Link href="/admin/orders" className="inline-flex items-center gap-1 text-sm font-semibold text-leaf-600 hover:text-forest-800">All orders <ArrowRight className="size-4" aria-hidden /></Link>} />
          {!data ? (
            <div className="space-y-2 p-5"><div className="skeleton h-12" /><div className="skeleton h-12" /><div className="skeleton h-12" /></div>
          ) : data.recent.length === 0 ? (
            <div className="p-5"><EmptyState icon={<ClipboardList className="size-7" aria-hidden />} title="No orders yet">New orders will show up here the moment they&apos;re placed.</EmptyState></div>
          ) : (
            <ul className="divide-y divide-line">
              {data.recent.map((o) => (
                <li key={o.id}>
                  <Link href={`/admin/orders/${o.id}`} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-1.5 px-5 py-3.5 transition-colors hover:bg-sage-50 sm:grid-cols-[auto_1fr_auto_auto] sm:px-6">
                    <span aria-hidden className="grid size-10 place-items-center rounded-full bg-lime-100 text-sm font-bold text-forest-800">
                      {(o.address.fullName || "?").trim().charAt(0).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold text-forest-900">{o.orderNumber}</p>
                      <p className="truncate text-sm text-muted">
                        {o.address.fullName} · {o.items.length} item{o.items.length === 1 ? "" : "s"} · {formatDay(o.deliveryDate)}, {o.slotLabel.split(",")[0]}
                      </p>
                    </div>
                    <div className="col-span-3 col-start-2 row-start-2 flex flex-wrap items-center gap-2 sm:col-span-1 sm:col-start-3 sm:row-start-1">
                      <OrderStatusBadge status={o.status} />
                      <PaymentStatusBadge status={o.paymentStatus} />
                    </div>
                    <div className="col-start-3 row-start-1 w-24 text-right sm:col-start-4">
                      <p className="font-semibold tabular-nums text-ink">{formatINR(o.total)}</p>
                      {/* "x min ago" differs between the server render and the browser when a minute passes in between;
                          the dashboard re-renders right after loading, so the browser's value wins. */}
                      <p className="text-xs text-muted" suppressHydrationWarning>{timeAgo(o.createdAt)}</p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card aria-labelledby="low-stock" className="overflow-hidden rounded-2xl">
          <CardHeader id="low-stock" title="Low stock" description="Weight items share one total; others flag at 5 packs." actions={<Link href="/admin/inventory?filter=low" className="text-sm font-semibold text-leaf-600 hover:text-forest-800">Inventory</Link>} />
          {!data ? (
            <div className="space-y-2 p-5"><div className="skeleton h-10" /><div className="skeleton h-10" /></div>
          ) : data.lowStock.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
              <span className="grid size-12 place-items-center rounded-full bg-lime-100 text-forest-700"><CheckCircle2 className="size-6" aria-hidden /></span>
              <p className="text-sm font-medium text-ink">Everything is well stocked</p>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {data.lowStock.slice(0, 6).map((v) => (
                <li key={v.variantId ?? v.productId}>
                  <Link href={`/admin/inventory?q=${encodeURIComponent(v.productName)}`} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-sage-50 sm:px-6">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink">{v.productName}</span>
                      <span className="text-xs text-muted">{v.label ?? "All sizes (shared stock)"}</span>
                    </span>
                    <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums", v.out ? "bg-danger-bg text-danger" : "bg-[#fdf6e7] text-[#7a5212]")}>
                      {v.stockGrams !== null ? (v.out ? (v.stockGrams > 0 ? `Out · ${formatWeight(v.stockGrams)} left` : "Out of stock") : `${formatWeight(v.stockGrams)} left`) : v.out ? "Out of stock" : `${v.stock} left`}
                    </span>
                  </Link>
                </li>
              ))}
              {data.lowStock.length > 6 ? (
                <li>
                  <Link href="/admin/inventory?filter=low" className="block px-5 py-3 text-sm font-semibold text-leaf-600 hover:bg-sage-50 hover:text-forest-800 sm:px-6">
                    See all {data.lowStock.length} in Inventory
                  </Link>
                </li>
              ) : null}
            </ul>
          )}
        </Card>
      </div>

      {/* Setup reminders: one tidy checklist at the end — they matter, but never before today's orders. */}
      {data && setupCount ? (
        <Card id="setup" aria-labelledby="setup-title" className="scroll-mt-24 overflow-hidden rounded-2xl">
          <CardHeader id="setup-title" title="Finish setting up your store" description={`${setupCount} item${setupCount === 1 ? "" : "s"} left. Orders work normally in the meantime.`} />
          <ul className="divide-y divide-line">
            {data.areaMismatches?.length ? (
              <SetupItem tone="warn" title="Delivery areas outside your service area" href="/admin/delivery" cta="Check delivery areas">
                {data.areaMismatches.length} active area{data.areaMismatches.length === 1 ? "" : "s"} ({data.areaMismatches.slice(0, 4).map((a) => `${a.pincode} ${a.city}`).join(", ")}{data.areaMismatches.length > 4 ? ", …" : ""}) {data.areaMismatches.length === 1 ? "is" : "are"} in {[...new Set(data.areaMismatches.map((a) => a.pinState))].join(" / ")}, but the store serves {data.areaMismatches[0]!.serviceArea} ({data.areaMismatches[0]!.storeState}). Nothing has been changed automatically.
              </SetupItem>
            ) : null}
            {data.legalGaps?.length ? (
              <SetupItem tone="warn" title="Business details for your policy pages" href="/admin/settings#legal" cta="Settings → Legal & policies">
                Indian e-commerce rules expect: {data.legalGaps.join(", ")}. Until added, the Privacy, Terms and Returns pages leave them out.
              </SetupItem>
            ) : null}
            {data.supportGaps?.length ? (
              <SetupItem tone="info" title="Customer support details" href="/admin/settings" cta="Settings → Customer support">
                Not shown to customers until filled in: {data.supportGaps.join(", ")}.
              </SetupItem>
            ) : null}
            {data.notificationSetup && !data.notificationSetup.allEventsReady ? (
              <SetupItem tone="info" title={data.notificationSetup.configured ? "Some WhatsApp order updates are off" : "Automatic WhatsApp order updates are off"}>
                Customers who tick &quot;Send me order updates on WhatsApp&quot; only get messages for events that are set up.
                <details className="mt-1.5">
                  <summary className="cursor-pointer text-sm font-semibold text-forest-800 underline-offset-4 hover:underline">Settings your developer needs to add ({data.notificationSetup.missing.length})</summary>
                  <span className="mt-1.5 flex flex-wrap gap-1">{data.notificationSetup.missing.map((m) => <code key={m} className="break-all rounded bg-sage-100 px-1.5 py-0.5 text-xs">{m}</code>)}</span>
                </details>
              </SetupItem>
            ) : null}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

/** Dark brand banner: greeting, today's two headline numbers and the actions staff reach for most. */
function Hero({ data, updatedAt, loading, onRefresh }: { data: Stats | null | undefined; updatedAt: Date | null; loading: boolean; onRefresh: () => void }) {
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: IST });
  const avg = data && data.ordersToday > 0 ? Math.round(data.revenueToday / data.ordersToday) : 0;
  return (
    <section aria-label="Today" className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-forest-950 via-forest-900 to-forest-700 p-6 text-white shadow-[var(--shadow-lift)] sm:p-8">
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-lime-300/20 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-32 left-1/3 size-80 rounded-full bg-leaf-500/20 blur-3xl" />
      <div className="relative flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-medium text-lime-200" suppressHydrationWarning>{today}</p>
          <h1 className="mt-1 font-display text-2xl font-bold leading-tight sm:text-3xl" suppressHydrationWarning>{greeting()} 👋</h1>
          <p className="mt-1 text-sm text-white/70">
            Here&apos;s your shop today.{updatedAt ? <span suppressHydrationWarning> Updated {clock(updatedAt)} · refreshes every minute.</span> : null}
          </p>

          <dl className="mt-6 grid grid-cols-3 gap-3 sm:max-w-xl sm:gap-4">
            <HeroStat label="Revenue today" value={data ? formatINR(data.revenueToday) : null} sub="Paid + cash on delivery" big />
            <HeroStat label="Orders today" value={data ? String(data.ordersToday) : null} />
            <HeroStat label="Avg. order" value={data ? (avg ? formatINR(avg) : "—") : null} />
          </dl>
        </div>

        <div className="flex flex-wrap gap-2 lg:justify-end">
          <HeroAction href="/admin/orders" icon={ClipboardList} primary>Orders</HeroAction>
          <HeroAction href="/admin/products/new" icon={Plus}>Add product</HeroAction>
          <HeroAction href="/" icon={ExternalLink} external>View store</HeroAction>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh dashboard"
            className="inline-flex h-10 items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-white/20 disabled:opacity-60"
          >
            <RotateCw className={cn("size-4", loading && "animate-spin")} aria-hidden /> Refresh
          </button>
        </div>
      </div>
    </section>
  );
}

function HeroStat({ label, value, sub, big }: { label: string; value: string | null; sub?: string; big?: boolean }) {
  return (
    <div className={cn("rounded-2xl bg-white/10 p-3.5 ring-1 ring-white/15 backdrop-blur sm:p-4", big && "col-span-3 sm:col-span-1")}>
      <dt className="text-xs font-medium text-white/70">{label}</dt>
      <dd className="mt-1 font-display text-2xl font-bold leading-none tabular-nums sm:text-[1.75rem]">
        {value ?? <span className="inline-block h-7 w-20 animate-pulse rounded bg-white/20" />}
      </dd>
      {sub ? <dd className="mt-1.5 text-[0.6875rem] text-white/60">{sub}</dd> : null}
    </div>
  );
}

function HeroAction({ href, icon: I, children, primary, external }: { href: string; icon: Icon; children: ReactNode; primary?: boolean; external?: boolean }) {
  return (
    <Link
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener" : undefined}
      className={cn(
        "inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors",
        primary ? "bg-lime-300 text-forest-950 hover:bg-lime-200" : "border border-white/20 bg-white/10 text-white backdrop-blur hover:bg-white/20",
      )}
    >
      <I className="size-4" aria-hidden /> {children}
    </Link>
  );
}

function Group({ title, icon: I, accent, children }: { title: string; icon: Icon; accent: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-2xl border border-line bg-white p-2 shadow-[0_1px_3px_rgb(20_48_31/0.05)]">
      <h2 className="flex items-center gap-2.5 px-3 pb-2 pt-2.5 font-sans text-sm font-bold text-ink">
        <span className={cn("grid size-7 place-items-center rounded-lg", accent)}><I className="size-4" aria-hidden /></span>
        {title}
      </h2>
      <ul className="space-y-0.5">{children}</ul>
    </section>
  );
}

function Row({ label, hint, value, icon: I, href, tone, loading }: { label: string; hint?: string; value: number; icon: Icon; href: string; tone?: "attention" | "warn"; loading?: boolean }) {
  return (
    <li>
      <Link href={href} className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-sage-50">
        <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", tone === "warn" ? "bg-danger-bg text-danger" : tone === "attention" ? "bg-lime-100 text-forest-800" : "bg-sage-50 text-forest-700")}>
          <I className="size-[1.1rem]" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-ink">{label}</span>
          {hint ? <span className="block truncate text-xs text-muted">{hint}</span> : null}
        </span>
        {loading ? (
          <span className="skeleton h-6 w-8" />
        ) : (
          <span
            className={cn(
              "min-w-8 rounded-full px-2.5 py-0.5 text-center text-sm font-bold tabular-nums",
              value === 0 ? "text-muted" : tone === "warn" ? "bg-danger text-white" : tone === "attention" ? "bg-forest-800 text-white" : "bg-sage-100 text-ink",
            )}
          >
            {value}
          </span>
        )}
        <ChevronRight className="size-4 shrink-0 text-muted/60 transition-transform group-hover:translate-x-0.5" aria-hidden />
      </Link>
    </li>
  );
}

function SetupItem({ tone, title, href, cta, children }: { tone: "warn" | "info"; title: string; href?: string; cta?: string; children: ReactNode }) {
  return (
    <li className="flex gap-4 px-5 py-4 sm:px-6">
      <span className={cn("mt-0.5 grid size-8 shrink-0 place-items-center rounded-full", tone === "warn" ? "bg-[#fdf6e7] text-[#7a5212]" : "bg-sage-100 text-forest-700")}>
        {tone === "warn" ? <AlertTriangle className="size-4" aria-hidden /> : <Settings2 className="size-4" aria-hidden />}
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-ink">{title}</p>
        <div className="mt-0.5 text-muted">{children}</div>
        {href && cta ? (
          <Link href={href} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-leaf-600 hover:text-forest-800">
            {cta} <ArrowRight className="size-4" aria-hidden />
          </Link>
        ) : null}
      </div>
    </li>
  );
}
