const installed = Symbol.for("skillset.translation-guard");

/**
 * Browser translators (Chrome's is the common one) swap text nodes for their own <font> elements.
 * React still holds the original nodes, so the next conditional icon or message asks the DOM to
 * insert before, or remove, a node that has left its parent. That throws, and the whole page is
 * replaced by the error screen. The platform ships in English and Spanish only, so translated
 * pages are the normal case for everyone else.
 *
 * ponytail: this keeps the page alive; text React changes later can still show the old translation.
 * A label that changes in place needs an element of its own, as in <Button>.
 * https://github.com/facebook/react/issues/11538
 */
export function installTranslationGuard() {
  if (typeof Node === "undefined") return;
  const proto = Node.prototype as Node & { [installed]?: true };
  if (proto[installed]) return;
  proto[installed] = true;

  const { insertBefore, removeChild } = proto;

  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    // Already taken out by the translator: what was asked for is done.
    if (child && child.parentNode !== this) return child;
    return removeChild.call(this, child) as T;
  };

  proto.insertBefore = function <T extends Node>(this: Node, node: T, reference: Node | null): T {
    let anchor = reference;
    // The translator may have wrapped the reference: insert before the wrapper.
    while (anchor && anchor.parentNode !== this) anchor = anchor.parentNode;
    return insertBefore.call(this, node, anchor) as T;
  };
}
