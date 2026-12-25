import { whenServerAnswers } from "./ask-server";

/** A save can still be waiting for its turn in the database when its answer is already lost. */
const FIRST_MS = 5_000;
/** …and may be tried three times there before it is written. */
const SECOND_MS = 15_000;

/**
 * READS THE PAGE AGAIN, TWICE, EACH TIME AS SOON AS THE SERVER SAYS IT WOULD
 * DRAW ONE. When it would draw the sign-in form instead, the page is left as it
 * is for what is typed on it and the question is put again when somebody comes
 * back to the tab: they may have signed in in another. The function it returns
 * stops it.
 */
export function readAgain(read: () => void, tellUpdated: () => void): () => void {
  let stop = () => {};
  const after = (ms: number, then: () => void) => {
    const timer = setTimeout(then, ms);
    stop = () => clearTimeout(timer);
  };
  const ask = (then?: () => void) => {
    stop = whenServerAnswers((answer) => {
      if (answer === "updated") return tellUpdated();
      if (answer === "elsewhere") {
        stop = whenSomebodyReturns(() => ask(then));
        return;
      }
      read();
      then?.();
    });
  };
  after(FIRST_MS, () => ask(() => after(SECOND_MS, () => ask())));
  return () => stop();
}

/** Once, when the tab is shown or its window gets the focus. */
function whenSomebodyReturns(then: () => void): () => void {
  const back = () => {
    if (document.visibilityState !== "visible") return;
    stop();
    then();
  };
  const stop = () => {
    window.removeEventListener("focus", back);
    document.removeEventListener("visibilitychange", back);
  };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  return stop;
}
