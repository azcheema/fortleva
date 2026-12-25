"use client";

import { usePathname } from "next/navigation";

import { PageError } from "@/components/page-error";

/**
 * The error boundary of every page outside the member shell: the client's
 * portal, the operator console, and the pages a mailed link opens. Without it
 * they fell to the framework's own page, in English, with no way on.
 */
export default function RootError(props: { error: Error & { digest?: string }; retry: () => void }) {
  const pathname = usePathname();
  const on = (prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
  if (on("/portal")) return <PageError {...props} home="/portal" login="/portal/login" />;
  if (on("/ops")) return <PageError {...props} home="/ops" login="/ops/login" />;
  return <PageError {...props} home="/" login="/login" />;
}
