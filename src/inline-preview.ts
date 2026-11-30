import { chatIdentity } from './message-state.js';
import type { SplitPreview } from './split-translation.js';

interface Host {
  current: () => any;
  /** Use the host markdown/sanitization pipeline, not raw provider HTML. */
  format: (text: string, message: any, id: number) => string | undefined;
  refresh: (id: number) => void;
}

interface Owner {
  id: number;
  chat: string;
  message: any;
  swipe: number | undefined;
}

interface Live extends Owner {
  text: string;
  pending: SplitPreview['pendingParts'];
  total?: number;
  markers: HTMLElement[];
  element?: HTMLElement;
  start: Comment;
  end: Comment;
  observer?: MutationObserver;
  frame?: number;
  lastPaint?: string;
}

/** DOM-only, per-message preview. Never writes mes or display_text while generating.
 * Comments mark our nodes without inserting a wrapper that breaks theme child selectors.
 * Observe only active message bodies, never the whole chat/document or the host event bus.
 */
export class InlinePreview {
  private live = new Map<number, Live>();
  private finalFrames = new Map<number, number>();
  private disposed = false;

  constructor(private host: Host) {}

  private owner(id: number): Owner | undefined {
    const ctx = this.host.current();
    const message = ctx.chat[id];
    if (message) return { id, message, chat: chatIdentity(ctx), swipe: message.swipe_id };
  }

  private owns(owner: Owner): boolean {
    const ctx = this.host.current();
    return (
      !this.disposed &&
      chatIdentity(ctx) === owner.chat &&
      ctx.chat[owner.id] === owner.message &&
      owner.message.swipe_id === owner.swipe
    );
  }

  private body(id: number): HTMLElement | undefined {
    const message = document.querySelector(`#chat .mes[mesid="${id}"]`);
    // Editing a message temporarily replaces its body with controls owned by ST.
    if (!message || message.querySelector('.mes_edit_textarea, .edit_textarea')) return;
    return message.querySelector<HTMLElement>('.mes_text') ?? undefined;
  }

  update(id: number, text: string, pending: SplitPreview['pendingParts'] = [], total?: number): void {
    if (this.disposed) return;
    const owner = this.owner(id);
    if (!owner || !this.body(id)) return;
    this.cancelFinal(id);
    let state = this.live.get(id);
    if (state && !this.owns(state)) {
      this.clear(id);
      state = undefined;
    }
    if (!state) {
      state = {
        ...owner,
        text,
        pending,
        total,
        markers: [],
        start: document.createComment('magic-translation:start'),
        end: document.createComment('magic-translation:end'),
      };
      this.live.set(id, state);
    }
    state.text = text;
    state.pending = pending;
    state.total = total;
    this.schedule(state);
  }

  private schedule(state: Live): void {
    if (state.frame !== undefined || this.disposed) return;
    state.frame = requestAnimationFrame(() => {
      state.frame = undefined;
      if (this.live.get(state.id) !== state) return;
      if (!this.owns(state)) {
        this.clear(state.id);
        return;
      }
      this.paint(state);
    });
  }

  private paint(state: Live): void {
    const element = this.body(state.id);
    if (!element) return;
    if (state.element !== element) {
      state.observer?.disconnect();
      state.element?.removeAttribute('data-magic-translation-inline');
      state.element = element;
      state.observer = new MutationObserver(() => {
        // Preserve decorations added inside our existing render by other extensions.
        if (state.start.parentNode !== element || state.end.parentNode !== element) this.schedule(state);
      });
    }
    const signature = JSON.stringify([state.text, state.pending, state.total]);
    if (state.lastPaint !== signature || state.start.parentNode !== element || state.end.parentNode !== element) {
      const html = this.host.format(state.text, state.message, state.id);
      const content = document.createElement('template');
      if (html === undefined) content.content.append(document.createTextNode(state.text));
      else content.innerHTML = html;
      state.observer?.disconnect();
      this.removeMarkers(state);
      this.addMarkers(state, content.content);
      element.replaceChildren(state.start, content.content, state.end);
      element.setAttribute('data-magic-translation-inline', 'true');
      state.lastPaint = signature;
    }
    state.observer?.observe(element, { childList: true, subtree: true, characterData: true });
  }

  /** Locate boundaries in the already formatted DOM. Never insert status syntax into markdown,
   * HTML, prompts or saved text, and never format individual chunks as separate message bodies.
   */
  private addMarkers(state: Live, content: DocumentFragment): void {
    const rendered = this.visibleText(content);
    const anchors = state.pending.map((part) => {
      const prefix = state.text.slice(0, part.end);
      const html = this.host.format(prefix, state.message, state.id);
      const template = document.createElement('template');
      if (html === undefined) template.content.append(document.createTextNode(prefix));
      else template.innerHTML = html;
      return {
        index: part.index,
        offset: this.renderedOffset(rendered, this.visibleText(template.content).trimEnd()),
      };
    });
    // Reverse insertion keeps earlier text offsets independent of the status nodes.
    for (const anchor of anchors.reverse()) {
      const marker = document.createElement('span');
      marker.className = 'magic_translation_part_status';
      marker.textContent = `ˋ°•*⁀➷ 📨 ${anchor.index}/${state.total ?? '…'}`;
      marker.setAttribute('aria-label', `Translating part ${anchor.index} of ${state.total ?? 'unknown total'}`);
      marker.setAttribute('contenteditable', 'false');
      const walker = this.textNodes(content);
      let offset = anchor.offset;
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (offset > (node.textContent?.length ?? 0)) {
          offset -= node.textContent?.length ?? 0;
          continue;
        }
        const range = document.createRange();
        range.setStart(node, offset);
        // At a block end, put the marker after the block instead of inside its last inline style.
        let end = node;
        if (offset === node.textContent?.length) {
          while (!end.nextSibling && end.parentNode && end.parentNode !== content) end = end.parentNode;
          range.setStartAfter(end);
        }
        range.collapse(true);
        range.insertNode(marker);
        break;
      }
      if (!marker.parentNode) content.append(marker);
      state.markers.push(marker);
    }
  }

  private textNodes(root: Node): TreeWalker {
    return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest('script, style, textarea, svg, math, [hidden], .magic_translation_part_status')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
  }

  private visibleText(root: Node): string {
    const walker = this.textNodes(root);
    let text = '';
    let node: Node | null;
    while ((node = walker.nextNode())) text += node.textContent ?? '';
    return text;
  }

  private renderedOffset(full: string, prefix: string): number {
    let common = 0;
    while (common < prefix.length && full[common] === prefix[common]) common++;
    if (common === prefix.length) return common;
    // An unfinished markdown construct in a prefix can render literal delimiters. Match its
    // longest rendered suffix against the whole message rather than splitting that construct.
    let low = 0;
    let high = prefix.length;
    let end = common;
    while (low < high) {
      const length = Math.ceil((low + high) / 2);
      const start = full.indexOf(prefix.slice(-length), Math.max(0, common - length));
      if (start < 0) high = length - 1;
      else {
        low = length;
        end = Math.max(common, start + length);
      }
    }
    return end;
  }

  private removeMarkers(state: Live): void {
    for (const marker of state.markers) marker.remove();
    state.markers = [];
  }

  /** Successful save: re-render once on the next paint using ST's official updater.
   * This is identity guarded and does not leave an observer fighting future renders.
   */
  commit(id: number, text: string): void {
    this.clear(id, false);
    const owner = this.owner(id);
    if (!owner || this.disposed || !this.body(id)) return;
    this.cancelFinal(id);
    const frame = requestAnimationFrame(() => {
      if (this.finalFrames.get(id) !== frame) return;
      this.finalFrames.delete(id);
      if (this.owns(owner) && owner.message.extra?.display_text === text && this.body(id)) this.host.refresh(id);
    });
    this.finalFrames.set(id, frame);
  }

  clear(id: number, restore = true): void {
    const state = this.live.get(id);
    if (!state) return;
    this.live.delete(id);
    state.observer?.disconnect();
    this.removeMarkers(state);
    if (state.frame !== undefined) cancelAnimationFrame(state.frame);
    const hadOurRender = state.start.parentNode === state.element && state.end.parentNode === state.element;
    state.element?.removeAttribute('data-magic-translation-inline');
    if (restore && hadOurRender && this.owns(state) && this.body(id)) this.host.refresh(id);
  }

  private cancelFinal(id: number): void {
    const frame = this.finalFrames.get(id);
    if (frame !== undefined) cancelAnimationFrame(frame);
    this.finalFrames.delete(id);
  }

  dispose(): void {
    for (const id of [...this.live.keys()]) this.clear(id);
    for (const id of [...this.finalFrames.keys()]) this.cancelFinal(id);
    this.disposed = true;
  }
}
