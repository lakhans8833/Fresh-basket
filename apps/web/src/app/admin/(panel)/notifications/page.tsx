import type { Metadata } from "next";
import { PushComposer } from "@/components/admin/push-composer";

export const metadata: Metadata = { title: "Notifications" };

export default function AdminNotificationsPage() {
  return <PushComposer />;
}
