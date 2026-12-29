import { TabLoading } from "@/components/tab-loading";

/**
 * INSIDE the project's frame, so the name, the badges and the tabs the layout has drawn
 * stay on the screen while a tab loads. Without this file `(authed)/loading.tsx` greys
 * out the whole page, what is not being fetched at all with it.
 */
export default function ProjectLoading() {
  return <TabLoading facts={5} />;
}
