/** Own only this extension's subscriptions. Never remove other extensions' listeners. */
export class ExtensionResources {
  active = false;
  generation = 0;
  private disposers: Array<() => void> = [];

  begin(): number {
    this.dispose();
    this.active = true;
    return this.generation;
  }

  isCurrent(token: number): boolean {
    return this.active && token === this.generation;
  }

  add(dispose: () => void): void {
    this.disposers.push(dispose);
  }

  listen(bus: any, event: string, callback: (...args: any[]) => any, first = false): void {
    if (!event) return;
    const token = this.generation;
    const listener = (...args: any[]) => {
      if (!this.isCurrent(token)) return;
      try {
        const result = callback(...args);
        return result && typeof result.catch === 'function'
          ? result.catch((error: unknown) => {
              console.error('Magic Translation event failed', event, error);
            })
          : result;
      } catch (error) {
        console.error('Magic Translation event failed', event, error);
      }
    };
    if (first && typeof bus.makeFirst === 'function') bus.makeFirst(event, listener);
    else bus.on(event, listener);
    this.add(() => {
      if (typeof bus.removeListener === 'function') bus.removeListener(event, listener);
      else bus.off?.(event, listener);
    });
  }

  dispose(): void {
    this.active = false;
    this.generation += 1;
    for (const dispose of this.disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch (error) {
        console.error('Magic Translation cleanup failed', error);
      }
    }
  }
}
