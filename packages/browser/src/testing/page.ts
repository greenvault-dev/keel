import type { PageSubject } from "../testing.ts";
/** Small fixture page for plain tag and id lookups. */
export class FakePage implements PageSubject {
  private html = "";
  private closed = false;
  private readonly href: string;
  constructor(url = "about:blank") {
    this.href = url;
  }
  url(): string {
    return this.href;
  }
  async setContent(html: string): Promise<void> {
    this.check();
    this.html = html;
  }
  async title(): Promise<string> {
    this.check();
    return this.find("title") ?? "";
  }
  async textContent(selector: string): Promise<string> {
    this.check();
    const text = this.find(selector);
    if (text === undefined) throw new Error("Missing element");
    return text;
  }
  private find(selector: string): string | undefined {
    if (!/^#?[\w-]+$/.test(selector)) return undefined;
    const tag = selector.startsWith("#")
      ? "([\\w-]+)\\b[^>]*\\bid=[\"']" + selector.slice(1) + "[\"']"
      : "(" + selector + ")\\b";
    return new RegExp("<" + tag + "[^>]*>([\\s\\S]*?)</\\1>", "i")
      .exec(this.html)?.[2]
      ?.replace(/<[^>]+>/g, "");
  }
  private check(): void {
    if (this.closed) throw new Error("Closed page");
  }
  isClosed(): boolean {
    return this.closed;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}
