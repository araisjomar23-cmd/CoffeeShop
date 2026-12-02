"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function KitchenQueueRefresh() {
  const router = useRouter();
  useEffect(() => {
    const interval = window.setInterval(() => router.refresh(), 8000);
    return () => window.clearInterval(interval);
  }, [router]);
  return <p className="text-sm text-muted">Updates automatically every 8 seconds.</p>;
}
