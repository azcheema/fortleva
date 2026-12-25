"use client";

import { PageError } from "@/components/page-error";

/** Error boundary for the member plane, inside its shell. */
export default function AuthedError(props: { error: Error & { digest?: string }; retry: () => void }) {
  return <PageError {...props} home="/home" login="/login" />;
}
