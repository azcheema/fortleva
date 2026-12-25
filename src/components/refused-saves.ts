"use client";

import { createContext, useContext } from "react";

/**
 * HOW MANY TIMES EACH FIELD OF THIS FORM HAS BEEN REFUSED, by field name —
 * `<AutoForm>` counts, `<InlineEdit>` reads its own and marks its words "Not
 * saved" when the number moves. A count and not a flag, because the same words
 * can be refused twice. Outside a form there is nothing to read: 0.
 */
export const RefusedSaves = createContext<ReadonlyMap<string, number>>(new Map());

export const useRefusals = (name: string): number => useContext(RefusedSaves).get(name) ?? 0;
