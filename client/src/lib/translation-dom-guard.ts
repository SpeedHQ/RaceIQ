/**
 * Keep React working while browser page translation (Chrome/Edge Translate,
 * Google Translate element) rewrites the DOM.
 *
 * Translate inserts a `<font>` with the translated words before each source
 * text node, then detaches the original. React still holds the original
 * nodes, so a later `removeChild`/`insertBefore` throws ("not a child of this
 * node") and text updates land on detached nodes, freezing the page.
 * See facebook/react#11538.
 *
 * The guard records which `<font>` replaced which text node and resolves
 * React's operations against the DOM as it actually is:
 * - removing a replaced text node removes its translation;
 * - inserting before a replaced text node inserts before its translation;
 * - updating a replaced text node puts the original back with the new value,
 *   so live values stay current and Translate re-translates the new text.
 *
 * Operations on nodes that were never under the parent still throw as usual.
 */
const installed = Symbol.for("raceiq.translationDomGuard");

export function installTranslationDomGuard(): void {
  const proto = Node.prototype as Node & { [installed]?: true };
  if (proto[installed]) return;
  proto[installed] = true;

  const translations = new WeakMap<Node, ChildNode[]>();
  const record = (records: MutationRecord[]) => {
    for (const r of records) {
      const source = r.nextSibling;
      if (source?.nodeType !== Node.TEXT_NODE) continue;
      for (const added of r.addedNodes) {
        if (added.nodeName !== "FONT") continue;
        const list = translations.get(source);
        if (list) list.push(added as ChildNode);
        else translations.set(source, [added as ChildNode]);
      }
    }
  };
  const observer = new MutationObserver(record);
  observer.observe(document, { childList: true, subtree: true });

  /** Connected translations that replaced `node`; only called on the slow path. */
  const translationsOf = (node: Node): ChildNode[] => {
    record(observer.takeRecords());
    return translations.get(node)?.filter((t) => t.isConnected) ?? [];
  };

  const removeChild = proto.removeChild;
  const insertBefore = proto.insertBefore;
  const nodeValue = Object.getOwnPropertyDescriptor(Node.prototype, "nodeValue")!;

  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode === this) return removeChild.call(this, child) as T;
    if (child.parentNode && this.contains(child)) return removeChild.call(child.parentNode, child) as T;
    if (!child.parentNode) {
      for (const t of translationsOf(child)) t.remove();
      translations.delete(child);
      return child;
    }
    return removeChild.call(this, child) as T;
  };

  proto.insertBefore = function <T extends Node>(this: Node, node: T, child: Node | null): T {
    if (!child || child.parentNode === this) return insertBefore.call(this, node, child) as T;
    const anchor = child.parentNode ? child : translationsOf(child).find((t) => this.contains(t));
    if (anchor && this.contains(anchor)) {
      let top: Node = anchor;
      while (top.parentNode !== this) top = top.parentNode!;
      return insertBefore.call(this, node, top) as T;
    }
    // Reference node is gone with no translation left; keep the new node visible.
    if (!child.parentNode) return insertBefore.call(this, node, null) as T;
    return insertBefore.call(this, node, child) as T;
  };

  Object.defineProperty(Node.prototype, "nodeValue", {
    ...nodeValue,
    set(this: Node, value: string | null) {
      if (this.nodeType === Node.TEXT_NODE && !this.parentNode) {
        const [first, ...rest] = translationsOf(this);
        if (first) {
          first.replaceWith(this);
          for (const t of rest) t.remove();
          translations.delete(this);
        }
      }
      nodeValue.set!.call(this, value);
    },
  });
}
