/**
 * The in-page audit run at every stop of the visual sweep.
 *
 * These are the defects a screenshot alone does not prove and a unit
 * test structurally cannot see: text the same colour as what is behind
 * it, a page that scrolls sideways on a phone, a heading outline with
 * no h1 or two, a translation key rendered as prose, a broken image.
 *
 * It is one function because it runs inside the browser: everything it
 * needs must be serialisable into page.evaluate().
 */

export type ColorClash = {
  selector: string;
  text: string;
  color: string;
  background: string;
};

/**
 * The craft half of the audit: the refinement pass's acceptance
 * criteria, expressed as things the DOM either does or does not
 * contain. A screenshot proves them once; these prove them on all 128
 * stops, every run, so none of the three founder mandates can quietly
 * come back.
 */
export type CraftAudit = {
  /** MANDATE 1 — a text/date/select control visible in a resting row. */
  restingRowControls: string[];
  /** MANDATE 2 — a destructive-weight control inside a table row. */
  destructiveInRows: string[];
  /** MANDATE 2 — a solid --destructive fill outside a confirm group. */
  destructiveFills: string[];
  /** MANDATE 3 — the OS file input, showing. */
  visibleFileInputs: string[];
  /** Rows whose measured height is not the --row-h they promise. */
  rowPitch: { selector: string; expected: number; actual: number }[];
  /** `variant="empty"` with nothing to do — a dead end (§5.8). */
  deadEndEmptyStates: string[];
  /** A scroll region a keyboard cannot enter or AT cannot name. */
  unnamedScrollRegions: string[];
  /** A bordered DataTable inside a padded SectionCard (§10.15.1). */
  doubleHairlines: string[];
  /** An inline-edit trigger that is not a named <button>. */
  badInlineEdits: string[];
  /** Words touching the border of the box they stand in (slice 150). */
  flushText: string[];
  /** A chip cut off by the box it stands in (slice 153). */
  cutOff: string[];
  /** Row actions in a cell — or under a header cell — that is not pinned (sticky). */
  unpinnedRowActions: string[];
  /**
   * aria-current="page" entries in the phone tab bar — exactly one when
   * there IS a bar. `null` means this route has no app shell at all
   * (the root 404 and the auth lockup render outside it).
   */
  tabBarCurrent: number | null;
  /** The current tab's box, and the strip's, at this viewport. */
  /** `null` = this route has no tab strip. `hasCurrent: false` = it has one that marks nothing. */
  tabStrip: { hasCurrent: boolean; current: number; visible: boolean } | null;
};

export type PageAudit = {
  h1: { count: number; texts: string[] };
  /** The tenant name belongs HERE, never in the h1 (§10.7). */
  documentTitle: string;
  craft: CraftAudit;
  /** Elements whose text colour composites to exactly their backdrop. */
  invisibleText: ColorClash[];
  /** Raw next-intl keys rendered as visible prose. */
  rawKeys: string[];
  overflow: { scrollWidth: number; clientWidth: number; offenders: string[] };
  images: { imgs: number; brokenImgs: string[]; svgs: number };
  /** Every visible control, for the "is anything invisible?" report. */
  counts: { buttons: number; links: number; inputs: number };
};

/**
 * A row's verbs must be ON SCREEN, not behind a horizontal scroll the page
 * never advertises. Column priority is what makes room for them; this is
 * the assertion that the priorities are actually enough — one line per
 * table that fails it, named by its scroll region.
 *
 * Its own function rather than a field of `auditPage`, because the sweep
 * asks it at more widths than it photographs: column priority reads the
 * TABLE's box (UI.md §10.12), and the rail makes that box disagree with
 * the viewport, so the two widths a device is shot at say nothing about
 * the band between them. Serialised into the page like `auditPage`, and
 * under the same rules.
 */
export function offscreenRowActions(): string[] {
  const past = new Map<Element, { rows: number; px: number }>();
  for (const actions of Array.from(document.querySelectorAll("[data-slot=row-actions]"))) {
    const box = actions.closest("[data-slot=data-table]");
    if (!box) continue;
    const a = actions.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (a.width === 0) continue;
    if (a.right > b.right + 1 || a.left < b.left - 1) {
      const seen = past.get(box) ?? { rows: 0, px: 0 };
      past.set(box, {
        rows: seen.rows + 1,
        px: Math.max(seen.px, Math.round(Math.max(a.right - b.right, b.left - a.left))),
      });
    }
  }
  return Array.from(past, ([box, { rows, px }]) => {
    const name = box.getAttribute("aria-label") ?? "table";
    return `"${name}" (${box.clientWidth}px box): ${rows} row(s), up to ${px}px outside`;
  });
}

/**
 * HOW FAR a table overflows its own scroll box — the budget the width
 * walk never had, and the reason a column-priority mistake could ship
 * (slice 18's owed (a), PLAN §0).
 *
 * `offscreenRowActions` above proves the PIN holds: that a row's verbs
 * stay in view however far the table scrolls. Since slice 18 that is
 * true even of a table overflowing badly, so it stopped bounding how
 * much a table scrolls sideways — and column priority exists precisely
 * so a table FITS its box at every rung. Anything over the tolerance is
 * a priority that is set too low for its content.
 *
 * ONE PIXEL of tolerance, for sub-pixel layout rounding only — widening
 * it to swallow the smallest findings would blind every other stop.
 *
 * Serialised into the page by both width walks, like the function
 * above and under the same rules: dependency free, side-effect free, and
 * it must not perturb what it measures.
 *
 * What it reports is raw truth. WHICH of those numbers are already known
 * is the harness's policy, not the probe's: `KNOWN_OVERFLOW` in
 * visual.spec.ts holds them, keyed `<stop>@<width>`, with the cause of
 * each, and `KNOWN_OVERFLOW_SV` in zz-swedish-widths.spec.ts the Swedish.
 */
export type TableOverflow = { label: string; box: number; px: number };

export function tableOverflow(): TableOverflow[] {
  const out: TableOverflow[] = [];
  for (const box of Array.from(document.querySelectorAll("[data-slot=data-table]"))) {
    const px = box.scrollWidth - box.clientWidth;
    // A hidden box (a closed tab panel) measures 0/0 and is not a finding.
    if (box.clientWidth === 0 || px <= 1) continue;
    out.push({ label: box.getAttribute("aria-label") ?? "table", box: box.clientWidth, px });
  }
  return out;
}

/**
 * A TABLE'S WORDS STAND WHERE THEY SHOULD, in three ways. A row keeps as far from
 * the table's right edge as from its left one (slice 154). A cell's words stay in
 * their cell: a column with a fixed width does not widen for a longer word, and
 * "Short name" ran into "Project" beside it (slice 155). And a column's values
 * stand where its heading does, left edge under left edge, or a number's right
 * edge under a right one: a value edited in place has a box round it, and until
 * slice 155 that box set each of them 11px to the right. The last of the three is asked
 * of a list with headings over it as well (`list-headings`, a client's people).
 *
 * Its own function, like the two above and for their reason: which columns there
 * are is decided by the table's box, and one that comes at 984px stands in no
 * picture. It was a part of `auditPage` for a day and looked at two widths out of
 * eleven. Serialised into the page: dependency free, and it only reads.
 */
export function tableLines(): string[] {
  const tables = Array.from(document.querySelectorAll("[data-slot=data-table]"));
  const lists = Array.from(document.querySelectorAll("[data-slot=list-headings]"));
  if (tables.length + lists.length === 0) return [];
  const out = new Set<string>();

  // Whether a colour is seen at all: the tokens are oklch, so a canvas says it (`auditPage`
  // has the long story). It throws where it cannot say.
  const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", {
    willReadFrequently: true,
  });
  const known = new Map<string, boolean>();
  const seen = (colour: string): boolean => {
    const before = known.get(colour);
    if (before !== undefined) return before;
    if (!pen) throw new Error("tableLines: no canvas to read colours with");
    pen.fillStyle = "#010203";
    const rest = pen.fillStyle;
    pen.fillStyle = colour;
    if (pen.fillStyle === rest) throw new Error(`tableLines: the canvas cannot draw "${colour}"`);
    pen.clearRect(0, 0, 1, 1);
    pen.fillRect(0, 0, 1, 1);
    const is = (pen.getImageData(0, 0, 1, 1).data[3] ?? 0) / 255 >= 0.05;
    known.set(colour, is);
    return is;
  };

  const visible = (el: Element, least: number): boolean => {
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || parseFloat(style.opacity) < 0.05) return false;
    const box = el.getBoundingClientRect();
    return box.width >= least && box.height >= least;
  };

  type Span = { left: number; right: number };
  /** A text as it is DRAWN in its cell: what a box in there cuts off, with an ellipsis or without one, is not. */
  const words = (node: Node, cell: Element): Span | null => {
    const range = document.createRange();
    range.selectNodeContents(node);
    let { left, right } = range.getBoundingClientRect();
    for (let box = node.parentElement; box; box = box === cell ? null : box.parentElement) {
      if (getComputedStyle(box).overflowX === "visible") continue;
      const b = box.getBoundingClientRect();
      left = Math.max(left, b.left);
      right = Math.min(right, b.right);
    }
    return right - left >= 2 ? { left, right } : null;
  };

  /** From the first thing drawn in a cell to the last one. */
  const painted = (cell: Element): Span | null => {
    const all: Span[] = [];
    for (const el of [cell, ...Array.from(cell.querySelectorAll("*"))]) {
      // 2 and not 4: a priority's glyph is three bars of 3px.
      if (!visible(el, 2)) continue;
      const style = getComputedStyle(el);
      // A chip, a tile, a bar: its own edge counts, not the words inside it.
      const edged = parseFloat(style.borderLeftWidth) >= 0.5 && seen(style.borderLeftColor);
      if (el !== cell && (edged || seen(style.backgroundColor) || el.matches("svg, img, input, select, textarea"))) {
        const { left, right } = el.getBoundingClientRect();
        all.push({ left, right });
      }
      for (const node of Array.from(el.childNodes)) {
        const drawn = node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() ? words(node, cell) : null;
        if (drawn) all.push(drawn);
      }
    }
    if (all.length === 0) return null;
    return { left: Math.min(...all.map((s) => s.left)), right: Math.max(...all.map((s) => s.right)) };
  };

  type Heading = { says: string; atEnd: boolean; drawn: Span | null };
  const heading = (head: Element): Heading => ({
    says: (head.textContent ?? "").trim() || "a heading without words",
    atEnd: /right|end/.test(getComputedStyle(head).textAlign),
    drawn: painted(head),
  });
  /** Of the rows that have every column: a heading over a group spans them all. Whether this one was such a row. */
  const offHeading = (name: string, heads: readonly Heading[], cells: readonly Element[]): boolean => {
    if (cells.length !== heads.length) return false;
    heads.forEach((head, i) => {
      const value = head.drawn ? painted(cells[i]!) : null;
      if (!head.drawn || !value) return;
      const off = head.atEnd ? value.right - head.drawn.right : value.left - head.drawn.left;
      if (Math.abs(off) > 1.5) out.add(`${name}, ${head.says}: ${Math.round(off)}px off its heading`);
    });
    return true;
  };

  for (const headings of lists) {
    // A phone draws none: each value has its own words there.
    if (!visible(headings, 4)) continue;
    const heads = Array.from(headings.children).map(heading);
    const items = Array.from(headings.nextElementSibling?.children ?? []).slice(0, 30);
    const compared = items.filter((item) => {
      // The row itself, or the form in it that saves it.
      const row = [item, ...Array.from(item.children)].find((el) => getComputedStyle(el).display === "grid");
      const cells = Array.from(row?.children ?? []).filter(
        (el) => visible(el, 4) && getComputedStyle(el).position !== "absolute",
      );
      return offHeading("the list", heads, cells);
    });
    // Headings are drawn over rows only, and every row has a value for each of them. A field more in one,
    // or a box round it, and nobody had looked at it.
    if (items.length === 0 || compared.length < items.length) {
      out.add(`the list: ${items.length - compared.length} of its ${items.length} rows have no value for every heading`);
    }
  }

  for (const table of tables) {
    const name = `"${table.getAttribute("aria-label") ?? "table"}"`;

    // Of the columns a reader sees, whichever step aside at this width (UI.md §10.12).
    for (const row of Array.from(table.querySelectorAll("tr"))) {
      const cells = Array.from(row.children).filter((cell) => visible(cell, 4));
      if (cells.length === 0) continue;
      const left = Math.round(parseFloat(getComputedStyle(cells[0]!).paddingLeft));
      const right = Math.round(parseFloat(getComputedStyle(cells[cells.length - 1]!).paddingRight));
      if (left !== right) out.add(`${name}: ${left}px on the left of a row, ${right}px on its right`);
    }

    // A box inside the cell cuts its words with an ellipsis, and that is fine, unless the box is itself wider than the cell.
    for (const cell of Array.from(table.querySelectorAll("th, td"))) {
      if (!visible(cell, 4)) continue;
      const edge = cell.getBoundingClientRect();
      const inside = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = inside.nextNode(); node; node = inside.nextNode()) {
        const text = (node.textContent ?? "").trim();
        if (!text || !node.parentElement || !visible(node.parentElement, 4)) continue;
        const drawn = words(node, cell);
        const over = drawn ? Math.max(drawn.right - edge.right, edge.left - drawn.left) : 0;
        if (over > 0.5) out.add(`${name}, "${text.slice(0, 40)}": ${Math.round(over)}px out of its cell`);
      }
      // And something of them is left to read: a name yields to the labels beside it, which never
      // shrink, until it is a letter and three dots, or nothing (slices 153 and 155).
      for (const box of Array.from(cell.querySelectorAll("*"))) {
        const style = getComputedStyle(box);
        if (style.textOverflow !== "ellipsis" || style.visibility === "hidden") continue;
        const text = (box.textContent ?? "").trim();
        const { width } = box.getBoundingClientRect();
        if (!text || box.scrollWidth <= box.clientWidth + 1 || width >= 20) continue;
        // A pixel high, itself or a box round it, is read out only (`sr-only`) and not drawn.
        let drawn = true;
        for (let el: Element | null = box; el && el !== cell; el = el.parentElement) {
          if (el.getBoundingClientRect().height < 4) drawn = false;
        }
        if (drawn) out.add(`${name}, "${text.slice(0, 40)}": ${Math.round(width)}px left to read it in`);
      }
    }

    const heads = Array.from(table.querySelectorAll("thead tr:last-child > *")).map(heading);
    for (const row of Array.from(table.querySelectorAll("tbody tr")).slice(0, 30)) offHeading(name, heads, Array.from(row.children));
  }
  return Array.from(out);
}

/**
 * WORDS THAT LOST THEIR ROOM (slice 158). A line that shortens its words keeps room for some
 * five letters of them, and no page is wider than its window. In a window of 768px a task's
 * title was gone altogether from Tasks and from Home, and with it the day and half the page: what
 * stands beside a title came by the WINDOW's width, of which the menu takes 224px, and not
 * by the list's. A client's people read "A…" there, and on a phone, in Swedish, the list of a
 * project's updates had "#1" left of a title. None of them is a table, so the checks above were
 * silent, and no picture is taken at those widths. What the mend looks like: `@container` on
 * the list, and every part beside the words at a width of ITS (UI.md §10.12).
 *
 * Asked only of what shortens itself with an ellipsis. Of words cut off without one, those in
 * a chip or a control are `cutOff`'s and those in a table `tableLines`'; nobody asks for the
 * others. What is only read out (a pixel wide, clipped) has no room to lose.
 *
 * And a row's MENU that lost its place: alone under the line it ends, at the left edge. In a
 * line that wraps the last thing falls first, and that was the menu of every private task with
 * a priority on the board, in Swedish, at every width a desktop has (UI.md §5.12). A menu that
 * asks its question is wide and may take a line. Serialised into the page: dependency free,
 * and it only reads.
 */
export function lostWords(): string[] {
  const LEAST = 40;
  const out = new Set<string>();
  const onlyHeard = (el: Element): boolean => {
    for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
      const box = node.getBoundingClientRect();
      if (box.width <= 1 && box.height <= 1 && getComputedStyle(node).position === "absolute") return true;
    }
    return false;
  };
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
    const style = getComputedStyle(el);
    if (style.textOverflow !== "ellipsis" || style.visibility === "hidden" || el.getClientRects().length === 0) continue;
    if (el.clientWidth >= LEAST || el.scrollWidth <= el.clientWidth + 1) continue;
    const words = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    if (!words || onlyHeard(el)) continue;
    out.add(`"${words.slice(0, 40)}" has ${el.clientWidth} of the ${el.scrollWidth}px it needs`);
  }
  const MENU = 44;
  for (const menu of Array.from(document.querySelectorAll<HTMLElement>("[data-slot=row-actions]"))) {
    const width = menu.getBoundingClientRect().width;
    if (width === 0 || width > MENU) continue;
    // As far up as there is nothing but the menu.
    let own = menu;
    while (own.parentElement && own.parentElement.getBoundingClientRect().width <= MENU) own = own.parentElement;
    const line = own.parentElement;
    if (!line || getComputedStyle(line).flexWrap !== "wrap") continue;
    const me = own.getBoundingClientRect();
    const others = Array.from(line.children).filter((el) => el !== own);
    const boxes = others.map((el) => el.getBoundingClientRect()).filter((box) => box.width > 1);
    const beside = boxes.some((box) => box.bottom > me.top + 1 && box.top < me.bottom - 1);
    if (!beside && boxes.some((box) => box.bottom <= me.top + 1)) {
      out.add(`the menu of "${(line.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}" stands alone under its line`);
    }
  }
  const { scrollWidth, clientWidth } = document.documentElement;
  if (scrollWidth > clientWidth + 1) out.add(`the page is ${scrollWidth - clientWidth}px wider than its window`);
  return Array.from(out);
}

/**
 * Serialised into the page by both width walks (the Swedish one reads its
 * `overflow` and `cutOff` alone) and by two of the invoice specs. Keep it
 * dependency free and side-effect free — it must not perturb what it measures.
 */
export function auditPage(): PageAudit {
  type Rgb = { r: number; g: number; b: number; a: number };

  /**
   * What the browser DRAWS for a colour, in whatever notation it reports it. The
   * design tokens are oklch, and a computed style says so: `oklch(…)`, or `lab(…)`
   * for Tailwind's own reds. This used to read `rgb(…)` alone, and answered null
   * for every colour in the product, so the two rules that compare colours (text
   * invisible against its backdrop, a solid red outside a question) passed over
   * every element of every page (found in slice 150). A canvas of one pixel, never
   * attached to the page, knows them all. It THROWS where it cannot say: a rule
   * that cannot see must fail, never pass.
   */
  const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", {
    willReadFrequently: true,
  });
  const drawn = new Map<string, Rgb>();
  const parse = (value: string): Rgb => {
    const known = drawn.get(value);
    if (known !== undefined) return known;
    if (!pen) throw new Error("auditPage: no canvas to read colours with");
    // A value the canvas does not take leaves the one before it standing.
    pen.fillStyle = "#010203";
    const before = pen.fillStyle;
    pen.fillStyle = value;
    if (pen.fillStyle === before) throw new Error(`auditPage: the canvas cannot draw "${value}"`);
    pen.clearRect(0, 0, 1, 1);
    pen.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = pen.getImageData(0, 0, 1, 1).data;
    const colour = { r, g, b, a: a / 255 };
    drawn.set(value, colour);
    return colour;
  };

  /** Composite `top` over `bottom` (both premultiplied-free sRGB). */
  const over = (top: Rgb, bottom: Rgb): Rgb => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  });

  /** What an element's own words stand on once the stack is flattened: its own background first. */
  const backdrop = (el: Element): Rgb => {
    const stack: Rgb[] = [];
    let node: Element | null = el;
    while (node) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c.a > 0) {
        stack.push(c);
        if (c.a >= 0.999) break;
      }
      node = node.parentElement;
    }
    // The canvas under everything: whatever <html> resolved to, else white.
    let base = stack.pop() ?? { r: 255, g: 255, b: 255, a: 1 };
    while (stack.length > 0) base = over(stack.pop()!, base);
    return base;
  };

  /** The same to any eye. A translucent colour comes back from the canvas a step or two off. */
  const near = (a: Rgb, b: Rgb): boolean =>
    Math.abs(a.r - b.r) <= 2 && Math.abs(a.g - b.g) <= 2 && Math.abs(a.b - b.b) <= 2;

  const describe = (el: Element): string => {
    const cls = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean).slice(0, 3).join(".");
    const id = el.id ? `#${el.id}` : "";
    const slot = el.getAttribute("data-slot");
    return `${el.tagName.toLowerCase()}${id}${slot ? `[${slot}]` : ""}${cls ? `.${cls}` : ""}`;
  };

  const visible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    if (parseFloat(style.opacity) < 0.05) return false;
    const rect = el.getBoundingClientRect();
    // Anything smaller than 4px is a screen-reader affordance or a hairline.
    return rect.width >= 4 && rect.height >= 4;
  };

  const ownText = (el: Element): string => {
    let text = "";
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
    }
    return text.trim();
  };

  // ── invisible text ────────────────────────────────────────────────
  const invisibleText: ColorClash[] = [];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    const text = ownText(el);
    if (!text || !visible(el)) continue;
    const style = getComputedStyle(el);
    const fg = parse(style.color);
    if (fg.a < 0.05) {
      invisibleText.push({ selector: describe(el), text: text.slice(0, 40), color: style.color, background: "—" });
      continue;
    }
    const bg = backdrop(el);
    const flat = fg.a >= 0.999 ? fg : over(fg, bg);
    if (near(flat, bg)) {
      invisibleText.push({
        selector: describe(el),
        text: text.slice(0, 40),
        color: style.color,
        background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
      });
    }
  }

  // ── raw i18n keys rendered as prose ───────────────────────────────
  const KEY = /^[a-z]+\.[a-z.]+$/;
  const rawKeys: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? "").trim();
    if (!KEY.test(text)) continue;
    const parent = node.parentElement;
    if (!parent || !visible(parent)) continue;
    // "staging.example.com" looks like one, and is where the link it names leads.
    if (parent.closest("a")?.host === text) continue;
    rawKeys.push(text);
  }

  // ── horizontal overflow ───────────────────────────────────────────
  const clientWidth = document.documentElement.clientWidth;
  const offenders: string[] = [];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (rect.right <= clientWidth + 1 && rect.left >= -1) continue;
    // A wide child of a scroll container is the point of a scroll container.
    let parent: Element | null = el.parentElement;
    let clipped = false;
    while (parent) {
      const ox = getComputedStyle(parent).overflowX;
      if (ox === "auto" || ox === "scroll" || ox === "hidden") {
        clipped = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (!clipped) offenders.push(`${describe(el)} → ${Math.round(rect.right)}px`);
  }

  // ── the craft audit ───────────────────────────────────────────────
  // Founder mandates 1-3 and the pass's acceptance criteria, measured
  // rather than eyeballed. Everything here reads; the one write (the
  // --destructive probe) appends a 0x0 element and removes it in the
  // same synchronous turn, after the screenshot has already been taken.

  /**
   * A solid --destructive fill is for the press that does it: a question's "Yes" or a
   * dialog's last button. By their own marks: a `role="group"` is also a whole card
   * (`<Place>`), a filter bar or a day of the calendar. (One stands in neither, under
   * what a client wants changed in the portal; no stop opens it.)
   */
  const inConfirm = (el: Element): boolean =>
    el.closest('[data-slot="inline-confirm"], [data-slot="dialog-footer"]') !== null;

  // MANDATE 1: a value that should read as text must not sit in a box.
  // Toggles are excluded on purpose — a checkbox IS its value, and the
  // roles permission matrix is a control panel, not content (§3.7).
  const ROW_CONTROL =
    'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea';
  const restingRowControls: string[] = [];
  for (const row of Array.from(document.querySelectorAll("[data-slot=table-row]"))) {
    for (const control of Array.from(row.querySelectorAll(ROW_CONTROL))) {
      if (visible(control)) restingRowControls.push(`${describe(row)} > ${describe(control)}`);
    }
  }

  // MANDATE 2: no destructive WEIGHT in a row — the menu carries it.
  const destructiveInRows: string[] = [];
  for (const el of Array.from(
    document.querySelectorAll('[data-slot=table-row] [data-variant="destructive"]'),
  )) {
    if (!inConfirm(el)) destructiveInRows.push(describe(el));
  }

  // The same rule stated in pixels rather than in attributes, so a
  // hand-rolled red button is caught too.
  const destructiveFills: string[] = [];
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;width:0;height:0;background:var(--destructive)";
  document.body.appendChild(probe);
  const destructive = parse(getComputedStyle(probe).backgroundColor);
  probe.remove();
  // A token that has been renamed leaves the probe see-through, and every button would pass.
  if (destructive.a === 0) throw new Error("auditPage: --destructive draws nothing");
  for (const el of Array.from(document.querySelectorAll("button, a, [role=button]"))) {
    if (!visible(el) || inConfirm(el)) continue;
    const bg = parse(getComputedStyle(el).backgroundColor);
    if (bg.a > 0.5 && near(bg, destructive)) destructiveFills.push(describe(el));
  }

  // MANDATE 3: the OS file input never shows. `.sr-only` keeps it
  // focusable and in the AT tree, which `hidden` would not.
  const visibleFileInputs = Array.from(document.querySelectorAll("input[type=file]"))
    .filter((el) => !el.classList.contains("sr-only") && visible(el))
    .map(describe);

  // Row pitch: --row-h is a promise the row either keeps or breaks.
  const rowPitch: { selector: string; expected: number; actual: number }[] = [];
  for (const row of Array.from(document.querySelectorAll("[data-slot=table-row]"))) {
    const expected = parseFloat(getComputedStyle(row).getPropertyValue("--row-h"));
    if (!Number.isFinite(expected)) continue;
    const actual = Math.round(row.getBoundingClientRect().height * 100) / 100;
    if (Math.abs(actual - expected) > 1) rowPitch.push({ selector: describe(row), expected, actual });
  }

  // §5.8: "nothing here yet" always offers the verb that changes that.
  const deadEndEmptyStates = Array.from(
    document.querySelectorAll('[data-slot=empty-state][data-variant="empty"]'),
  )
    .filter((el) => el.querySelector("button, a[href], select, input, [role=button]") === null)
    .map(describe);

  // A scroll container only a mouse can reach is content a keyboard
  // user cannot read; an unnamed one is announced as "region".
  const unnamedScrollRegions = Array.from(document.querySelectorAll("[data-slot=data-table]"))
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .filter(
      (el) =>
        el.getAttribute("role") !== "region" ||
        el.getAttribute("tabindex") === null ||
        (el.getAttribute("aria-label") ?? "").trim() === "",
    )
    .map(describe);

  // §10.15.1: a bordered table inside a padded card draws two hairlines
  // 16px apart. `contentClassName="p-0"` + <DataTable flush> is the fix.
  const doubleHairlines: string[] = [];
  for (const table of Array.from(document.querySelectorAll("[data-slot=data-table]"))) {
    if (parseFloat(getComputedStyle(table).borderTopWidth) < 0.5) continue;
    const card = table.closest("[data-slot=section-card]");
    if (!card) continue;
    // The card's content box is the ancestor chain between the two.
    let node: Element | null = table;
    let padded = false;
    while (node && node !== card) {
      if (parseFloat(getComputedStyle(node).paddingLeft) > 0.5) {
        padded = true;
        break;
      }
      node = node.parentElement;
    }
    if (padded) doubleHairlines.push(describe(table));
  }

  // The rest state of an inline edit is a real, named button — the only
  // tab stop for its value, and the thing AT announces.
  const badInlineEdits = Array.from(document.querySelectorAll("[data-slot=inline-edit]"))
    .filter((el) => {
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
      return el.tagName !== "BUTTON" || name === "";
    })
    .map(describe);

  // Words keep off the edge of their box. A card whose table runs from border
  // to border has no padding of its own, and whatever stood in it INSTEAD of the
  // table (an empty state, one sentence) stood flush against the border: some
  // four pages, none of them seen, because the walk photographed only a
  // workspace full of data. Asked of the TEXT, not of a class, so whoever ends
  // up in such a card has to bring its own room. Boxes of a card's size only: a
  // key hint and a badge are small on purpose. 8px is half the card's rhythm.
  // Words that stand ON the border or outside it are not its business.
  const flushText = new Set<string>();
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const text = (node.textContent ?? "").trim();
    const parent = node.parentElement;
    if (!text || !parent || !visible(parent) || ["SCRIPT", "STYLE", "NOSCRIPT", "OPTION"].includes(parent.tagName)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const words = range.getBoundingClientRect();
    // Nothing drawn, or only for a screen reader (one pixel, clipped).
    if (words.width < 4 || words.height < 4) continue;
    for (let box: Element | null = parent; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box);
      const edge = parseFloat(style.borderLeftWidth);
      const colour = parse(style.borderLeftColor);
      const b = box.getBoundingClientRect();
      // A scroller that has been scrolled has its content under its own edge, as it should.
      if (box.scrollLeft !== 0) break;
      if (b.width >= 160 && edge >= 0.5 && colour.a >= 0.05) {
        const gap = words.left - b.left - edge;
        if (gap > -1 && gap < 7.5) flushText.add(`"${text.slice(0, 40)}" ${Math.round(gap)}px from the edge of ${describe(box)}`);
        break;
      }
      // A dialog and a side panel lie over the page: what is around them there is not around them here.
      if (style.position === "fixed") break;
    }
  }

  // A chip is drawn whole. It says who can see a file or what a client answered, in a
  // word, a colour and a shape, and one that ends at somebody else's edge has lost its
  // last letters and half its shape: on a phone "Private to team" was 10px short, under
  // a control pulled further left than it was allowed to be wide. A chip is told by what
  // is drawn, a small filled pill with words in it, or by its name, whoever drew it. One
  // that shortens its OWN words is fine: it ends in an ellipsis and in its own border.
  // The same of whatever is pressed or written in (slice 154): the invoice list's client
  // ran out of its card on a phone, and its arrow with it.
  const CONTROL = "button, select, textarea, input, [data-slot=button]";
  const cutOff = new Set<string>();
  for (const el of Array.from(document.querySelectorAll(`span, a, li, [data-slot$=badge], ${CONTROL}`))) {
    const control = el.matches(CONTROL);
    const text = control ? describe(el) : (el.textContent ?? "").trim();
    if (!text || !visible(el)) continue;
    const chip = el.getBoundingClientRect();
    if (!control && !el.matches("[data-slot$=badge]")) {
      const style = getComputedStyle(el);
      const round = parseFloat(style.borderTopRightRadius) >= chip.height / 2 - 1;
      if (chip.height > 28 || !round || parse(style.backgroundColor).a < 0.05) continue;
    }
    for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
      const { overflowX, position } = getComputedStyle(box);
      // What lies past a scroller's edge is a scroll away, and another rule's business.
      if (overflowX === "auto" || overflowX === "scroll" || position === "fixed") break;
      if (overflowX === "visible") continue;
      const b = box.getBoundingClientRect();
      const cut = Math.max(chip.right - b.right, b.left - chip.left);
      if (cut > 1) {
        cutOff.add(`"${text.slice(0, control ? 90 : 40)}" ${Math.round(cut)}px cut off by ${describe(box)}`);
        break;
      }
    }
  }

  // A table's row verbs live in its PINNED column (UI.md §10.12): a cell
  // holding them that is not sticky scrolls them away with the rest of the
  // row, and a pinned body under an unpinned header comes apart the moment
  // the table scrolls. Asked of the COMPUTED position, so a lost class fails
  // as surely as a forgotten `pinned` — and on every stop, whether or not
  // the table happens to overflow at this width.
  // Named by the table's scroll region: every cell's own description is
  // the same string, so a failure must say WHICH table it is.
  const unpinnedRowActions = new Set<string>();
  for (const actions of Array.from(
    document.querySelectorAll("[data-slot=data-table] [data-slot=row-actions]"),
  )) {
    const region = actions.closest("[data-slot=data-table]")?.getAttribute("aria-label") ?? "table";
    const cell = actions.closest("td");
    if (!cell || getComputedStyle(cell).position !== "sticky") {
      unpinnedRowActions.add(`"${region}": the cell holding a row's actions is not pinned`);
      continue;
    }
    const head = cell.closest("table")?.querySelector("thead tr:last-child")?.lastElementChild;
    if (!head) {
      unpinnedRowActions.add(`"${region}": a pinned column with no header row over it`);
    } else if (getComputedStyle(head).position !== "sticky") {
      unpinnedRowActions.add(`"${region}": the header over the pinned column is not pinned`);
    }
  }

  const tabBar = document.querySelector("[data-slot=tab-bar]");
  const tabBarCurrent = tabBar ? tabBar.querySelectorAll('[aria-current="page"]').length : null;

  // The current tab must be ON SCREEN inside its own strip — at 390px
  // the project Team tab used to sit past the right edge, which reads as
  // "this page has no tabs".
  // A strip with NO current tab is the same defect seen from the other
  // side, and reporting `null` for it made the assertion vacuous: the
  // item page shipped with seven unlit tabs through a green sweep
  // (2026-09-12 review). Null now means "no strip on this route" and
  // nothing else.
  const strip = document.querySelector("[data-slot=tab-strip]");
  const current = strip?.querySelector('[aria-current="page"]') ?? null;
  const tabStrip = !strip
    ? null
    : current
      ? (() => {
          const s = strip.getBoundingClientRect();
          const c = current.getBoundingClientRect();
          return {
            hasCurrent: true,
            current: Math.round(c.left - s.left),
            visible: c.left >= s.left - 1 && c.right <= s.right + 1,
          };
        })()
      : { hasCurrent: false, current: -1, visible: false };

  // ── images and icons ──────────────────────────────────────────────
  const imgs = Array.from(document.images);
  const h1s = Array.from(document.querySelectorAll("h1"));

  return {
    h1: { count: h1s.length, texts: h1s.map((h) => (h.textContent ?? "").trim().slice(0, 60)) },
    documentTitle: document.title,
    craft: {
      restingRowControls,
      destructiveInRows,
      destructiveFills,
      visibleFileInputs,
      rowPitch,
      deadEndEmptyStates,
      unnamedScrollRegions,
      doubleHairlines,
      badInlineEdits,
      flushText: Array.from(flushText),
      cutOff: Array.from(cutOff),
      unpinnedRowActions: Array.from(unpinnedRowActions),
      tabBarCurrent,
      tabStrip,
    },
    invisibleText,
    rawKeys: Array.from(new Set(rawKeys)),
    overflow: {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth,
      offenders: Array.from(new Set(offenders)).slice(0, 12),
    },
    images: {
      imgs: imgs.length,
      brokenImgs: imgs.filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.currentSrc || i.src),
      svgs: document.querySelectorAll("svg").length,
    },
    counts: {
      buttons: document.querySelectorAll("button").length,
      links: document.querySelectorAll("a").length,
      inputs: document.querySelectorAll("input, select, textarea").length,
    },
  };
}
