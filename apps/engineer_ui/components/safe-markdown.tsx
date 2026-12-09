import type { ReactNode } from "react";

export function markdownHref(
  value: string,
  baseUrl: string,
): string | undefined {
  if (/^(?:https?:\/\/|mailto:)/i.test(value) || value.startsWith("#"))
    return value;
  if (
    /^[a-z0-9_./-]+$/i.test(value) &&
    !value.startsWith("/") &&
    value.split("/").every((part) => part && !part.startsWith("."))
  )
    return `${baseUrl}?tab=documents&file=${encodeURIComponent(value)}`;
  return undefined;
}

function inline(content: string, baseUrl: string): ReactNode[] {
  const pieces = content.split(
    /(\[[^\]\n]+\]\([^)]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`)/g,
  );
  return pieces.map((piece, index) => {
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(piece);
    if (link) {
      const href = markdownHref(link[2], baseUrl);
      return href ? (
        <a key={index} href={href} rel="noreferrer">
          {link[1]}
        </a>
      ) : (
        <span key={index}>{link[1]}</span>
      );
    }
    if (piece.startsWith("**") && piece.endsWith("**"))
      return <strong key={index}>{piece.slice(2, -2)}</strong>;
    if (piece.startsWith("`") && piece.endsWith("`"))
      return <code key={index}>{piece.slice(1, -1)}</code>;
    return piece;
  });
}

export function SafeMarkdown({
  content,
  baseUrl,
}: {
  content: string;
  baseUrl: string;
}) {
  const blocks: ReactNode[] = [];
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    if (line.startsWith("```")) {
      const code: string[] = [];
      while (++index < lines.length && !lines[index].startsWith("```"))
        code.push(lines[index]);
      blocks.push(
        <pre key={index}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
    } else if (/^#{1,6} /.test(line)) {
      const heading = inline(line.replace(/^#{1,6} /, ""), baseUrl);
      blocks.push(
        line.startsWith("# ") ? (
          <h2 key={index}>{heading}</h2>
        ) : (
          <h3 key={index}>{heading}</h3>
        ),
      );
    } else if (/^[-*] /.test(line) || /^\d+\. /.test(line)) {
      const ordered = /^\d+\. /.test(line);
      const items: ReactNode[] = [];
      const pattern = ordered ? /^\d+\. / : /^[-*] /;
      do {
        items.push(
          <li key={index}>
            {inline(lines[index].replace(pattern, ""), baseUrl)}
          </li>,
        );
        index++;
      } while (index < lines.length && pattern.test(lines[index]));
      index--;
      blocks.push(
        ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>,
      );
    } else if (line.startsWith("> ")) {
      blocks.push(
        <blockquote key={index}>{inline(line.slice(2), baseUrl)}</blockquote>,
      );
    } else {
      const paragraph = [line];
      while (
        index + 1 < lines.length &&
        lines[index + 1].trim() &&
        !/^(?:#{1,6} |[-*] |\d+\. |```|> )/.test(lines[index + 1])
      )
        paragraph.push(lines[++index]);
      blocks.push(<p key={index}>{inline(paragraph.join("\n"), baseUrl)}</p>);
    }
  }
  return <div className="safe-markdown">{blocks}</div>;
}
