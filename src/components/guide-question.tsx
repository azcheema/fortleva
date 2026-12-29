import { Disclosure } from "@/components/semantic";

/** What is said on the screen, as it stands in an answer: `<b>{newInvoice}</b>`. */
export const onScreen = (chunks: React.ReactNode) => <b className="font-medium">{chunks}</b>;

/**
 * ONE QUESTION OF A GUIDE, its answer behind it (slice 157): the agency's Guide
 * and its client's draw the same line of the same list. What is to be done, one
 * thing after another, is numbered; what is merely so stands as it is. What the
 * answer leads to comes last.
 *
 * Nothing in here asks who is reading: the client's is drawn on two planes and
 * compared byte for byte (`e2e/view-as.spec.ts`).
 */
export function GuideQuestion({
  id,
  ask,
  steps,
  numbered,
  children,
}: {
  id: string;
  ask: string;
  steps: readonly React.ReactNode[];
  numbered: boolean;
  children?: React.ReactNode;
}) {
  return (
    <li data-question={id}>
      <Disclosure variant="row" label={ask} contentClassName="flex max-w-prose flex-col items-start gap-3">
        {numbered && steps.length > 1 ? (
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm marker:text-muted-foreground">
            {steps.map((step, i) => (
              <li key={i} className="pl-1">
                {step}
              </li>
            ))}
          </ol>
        ) : (
          steps.map((step, i) => (
            <p key={i} className="text-sm">
              {step}
            </p>
          ))
        )}
        {children}
      </Disclosure>
    </li>
  );
}
