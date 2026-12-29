import { toast } from "sonner";

/**
 * WHAT IS SAID OF A LOGIN BY ITS NAME: one message at a time, and it goes with the list
 * (`<VaultLockTimer>`), not when its own seconds are up.
 *
 * Each has an id of its own. With one id for them all, Sonner lost the second message when
 * it came while the first was on its way out: somebody adding two logins a few seconds
 * apart was told of one.
 *
 * Plain functions round the variable: a component never reads or writes it itself (the
 * React Compiler takes every module-level binding for a constant, AGENTS.md).
 */
let standing: string | number | null = null;

export function forgetNamedLogin(): void {
  if (standing !== null) toast.dismiss(standing);
  standing = null;
}

export function sayOfLogin(kind: "success" | "warning", message: string, options?: { duration?: number }): void {
  forgetNamedLogin();
  standing = toast[kind](message, options);
}
