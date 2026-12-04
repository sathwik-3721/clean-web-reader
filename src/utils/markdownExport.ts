import { ArticleData } from "../types";

export function buildMarkdownFilename(title: string): string {
  const slug = (title || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 72)
    .replace(/^-|-$/g, "");
  return `${slug || "article"}.md`;
}

function serializeInline(node: Node): string {
  if (node.nodeType === 3) {
    return (node.textContent || "").replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (tag === "br") return "  \n";
  if (tag === "img") {
    const src = el.getAttribute("data-original-src") || el.getAttribute("src") || "";
    if (!src) return "";
    const alt = (el.getAttribute("alt") || "").replace(/[\[\]]/g, "");
    return `![${alt}](${src})`;
  }
  if (tag === "code") {
    const text = el.textContent || "";
    const tick = text.includes("`") ? "``" : "`";
    return `${tick}${text}${tick}`;
  }
  if (tag === "a") {
    const href = el.getAttribute("href") || "";
    const inner = Array.from(el.childNodes).map(serializeInline).join("").trim();
    if (!href) return inner;
    return `[${inner || href}](${href})`;
  }

  const childrenText = Array.from(el.childNodes).map(serializeInline).join("");
  const trimmed = childrenText.trim();
  if (!trimmed) return "";

  if (tag === "strong" || tag === "b") return `**${trimmed}**`;
  if (tag === "em" || tag === "i") return `*${trimmed}*`;
  if (tag === "del" || tag === "s") return `~~${trimmed}~~`;

  return childrenText;
}

function serializeList(el: Element, ordered: boolean, depth: number): string {
  const indent = "  ".repeat(depth);
  const items: string[] = [];
  let index = 1;

  for (const child of Array.from(el.children)) {
    if (child.tagName.toLowerCase() !== "li") continue;
    const prefix = ordered ? `${index}. ` : "- ";
    index += 1;

    const inlineParts: string[] = [];
    const nestedLists: string[] = [];

    for (const liChild of Array.from(child.childNodes)) {
      if (liChild.nodeType === 1) {
        const subTag = (liChild as Element).tagName.toLowerCase();
        if (subTag === "ul" || subTag === "ol") {
          const nested = serializeList(liChild as Element, subTag === "ol", depth + 1);
          if (nested) nestedLists.push(nested);
          continue;
        }
      }
      inlineParts.push(serializeInline(liChild));
    }

    const line = `${indent}${prefix}${inlineParts.join("").trim()}`.trimEnd();
    items.push(nestedLists.length > 0 ? `${line}\n${nestedLists.join("\n")}` : line);
  }

  return items.join("\n");
}

function serializeTable(el: Element): string {
  const rows = Array.from(el.querySelectorAll("tr")).map((row) =>
    Array.from(row.querySelectorAll("th, td")).map((cell) =>
      (cell.textContent || "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim()
    )
  );
  if (rows.length === 0) return "";

  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount === 0) return "";

  const padRow = (cells: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => cells[i] || "").join(" | ")} |`;

  const lines = [padRow(rows[0]), `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`];
  for (let i = 1; i < rows.length; i++) {
    lines.push(padRow(rows[i]));
  }
  return lines.join("\n");
}

function serializeBlock(node: Node): string {
  if (node.nodeType === 3) {
    return (node.textContent || "").replace(/\s+/g, " ").trim();
  }
  if (node.nodeType !== 1) return "";

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6") {
    const level = Number(tag[1]);
    const text = Array.from(el.childNodes).map(serializeInline).join("").trim();
    return text ? `${"#".repeat(level)} ${text}` : "";
  }

  if (tag === "hr") return "---";

  if (tag === "pre") {
    const codeEl = el.querySelector("code");
    const className = codeEl?.getAttribute("class") || el.getAttribute("class") || "";
    const langMatch = className.match(/language-([a-z0-9_-]+)/i);
    const lang = langMatch ? langMatch[1] : "";
    const codeText = (codeEl ? codeEl.textContent : el.textContent) || "";
    const cleanCode = codeText.replace(/\n+$/, "");
    return `\`\`\`${lang}\n${cleanCode}\n\`\`\``;
  }

  if (tag === "blockquote") {
    const innerBlocks = serializeContainer(el);
    if (!innerBlocks) return "";
    return innerBlocks
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
  }

  if (tag === "ul" || tag === "ol") {
    return serializeList(el, tag === "ol", 0);
  }

  if (tag === "table") {
    return serializeTable(el);
  }

  if (tag === "figure") {
    const img = el.querySelector("img");
    const caption = el.querySelector("figcaption")?.textContent?.trim();
    const imgMd = img ? serializeInline(img) : "";
    if (!imgMd && !caption) return "";
    return [imgMd, caption ? `*${caption}*` : ""].filter(Boolean).join("\n\n");
  }

  if (tag === "img") {
    return serializeInline(el);
  }

  if (tag === "p") {
    return Array.from(el.childNodes).map(serializeInline).join("").trim();
  }

  // Generic container (div, section, article, etc.)
  const hasBlockChildren = Array.from(el.children).some((child) =>
    /^(p|h[1-6]|ul|ol|blockquote|pre|table|figure|hr|div|section|article)$/i.test(child.tagName)
  );
  if (hasBlockChildren) {
    return serializeContainer(el);
  }
  return Array.from(el.childNodes).map(serializeInline).join("").trim();
}

function serializeContainer(container: Element): string {
  const blocks: string[] = [];
  for (const child of Array.from(container.childNodes)) {
    const rendered = serializeBlock(child).trim();
    if (rendered) blocks.push(rendered);
  }
  return blocks.join("\n\n");
}

export function articleToMarkdown(
  article: ArticleData,
  ParserCtor?: typeof DOMParser
): string {
  const header: string[] = [`# ${article.title || "Untitled Article"}`];
  const metaParts = [
    article.author ? `By ${article.author}` : "",
    article.sourceName || "",
    article.publishedAt || "",
  ].filter(Boolean);
  if (metaParts.length > 0) {
    header.push(`*${metaParts.join(" · ")}*`);
  }
  if (article.url) {
    header.push(`Source: ${article.url}`);
  }

  const Parser = ParserCtor ?? (typeof DOMParser !== "undefined" ? DOMParser : undefined);
  let bodyMd = "";

  if (Parser && article.contentHtml) {
    const doc = new Parser().parseFromString(article.contentHtml, "text/html");
    bodyMd = serializeContainer(doc.body);
  } else {
    bodyMd = (article.contentHtml || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  return `${header.join("\n\n")}\n\n---\n\n${bodyMd}`.trim() + "\n";
}

export function downloadArticleMarkdown(article: ArticleData): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const markdown = articleToMarkdown(article);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = buildMarkdownFilename(article.title);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
