import { chatIdentity } from './message-state.js';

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
  displaySnapshot: unknown;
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
    if (!message || message.querySelector('.mes_edit_textarea')) return;
    return message.querySelector<HTMLElement>('.mes_text') ?? undefined;
  }

  update(id: number, text: string): void {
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
        displaySnapshot: owner.message.extra?.display_text,
        start: document.createComment('magic-translation:start'),
        end: document.createComment('magic-translation:end'),
      };
      this.live.set(id, state);
    }
    if (state.message.extra?.display_text !== state.displaySnapshot) {
      this.clear(id);
      return;
    }
    state.text = text;
    this.schedule(state);
  }

  private schedule(state: Live): void {
    if (state.frame !== undefined || this.disposed) return;
    state.frame = requestAnimationFrame(() => {
      state.frame = undefined;
      if (this.live.get(state.id) !== state) return;
      if (!this.owns(state) || state.message.extra?.display_text !== state.displaySnapshot) {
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
    if (state.lastPaint !== state.text || state.start.parentNode !== element || state.end.parentNode !== element) {
      const html = this.host.format(state.text, state.message, state.id);
      const content = document.createElement('template');
      if (html === undefined) content.content.append(document.createTextNode(state.text));
      else content.innerHTML = html;
      state.observer?.disconnect();
      element.replaceChildren(state.start, content.content, state.end);
      element.setAttribute('data-magic-translation-inline', 'true');
      state.lastPaint = state.text;
    }
    state.observer?.observe(element, { childList: true, subtree: true, characterData: true });
  }

  /** Successful save: re-render once on the next paint using ST's official updater.
   * This is identity/source guarded and does not leave an observer fighting future renders.
   */
  commit(id: number, text: string): void {
    this.clear(id, false);
    const owner = this.owner(id);
    if (!owner || this.disposed || !this.body(id)) return;
    const source = owner.message.mes;
    this.cancelFinal(id);
    const frame = requestAnimationFrame(() => {
      if (this.finalFrames.get(id) !== frame) return;
      this.finalFrames.delete(id);
      if (
        this.owns(owner) &&
        owner.message.mes === source &&
        owner.message.extra?.display_text === text &&
        this.body(id)
      )
        this.host.refresh(id);
    });
    this.finalFrames.set(id, frame);
  }

  clear(id: number, restore = true): void {
    const state = this.live.get(id);
    if (!state) return;
    this.live.delete(id);
    state.observer?.disconnect();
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
