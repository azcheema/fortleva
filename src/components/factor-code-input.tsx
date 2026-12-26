import type { ComponentProps } from "react";

import { Input } from "@/components/ui/input";

/**
 * THE FIELD FOR A CODE OF EITHER KIND: six digits from the authenticator app,
 * or one of the backup codes, which are letters too and tell capitals apart.
 *
 * No number pad, therefore. A phone that is asked for digits offers nothing
 * else, and a backup code is what somebody types who has lost the phone their
 * app was on, often on another phone. And nothing that puts a capital first or
 * corrects a word: a code that was changed on the way in is a wrong code.
 *
 * A field that takes only the app's six digits is `<AppCodeInput>`; it keeps the
 * number pad.
 */
export function FactorCodeInput(props: Omit<ComponentProps<typeof Input>, "type" | "inputMode">) {
  return (
    <Input
      autoComplete="one-time-code"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      maxLength={32}
      {...props}
    />
  );
}

/**
 * THE FIELD FOR THE APP'S SIX DIGITS ONLY. Many apps show them in two halves,
 * and a code pasted as "123 456" is that code: the space goes, where a
 * `maxLength` of six would have cut the last digit off before anybody saw it.
 */
export function AppCodeInput({
  onChange,
  ...props
}: Omit<ComponentProps<typeof Input>, "type" | "inputMode" | "pattern" | "maxLength">) {
  return (
    <Input
      autoComplete="one-time-code"
      {...props}
      inputMode="numeric"
      pattern="[0-9]{6}"
      onChange={(e) => {
        const digits = e.target.value.replace(/\s/g, "").slice(0, 6);
        if (digits !== e.target.value) e.target.value = digits;
        onChange?.(e);
      }}
    />
  );
}
