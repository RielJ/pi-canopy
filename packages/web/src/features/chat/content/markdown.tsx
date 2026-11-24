import { FileLink } from "@/features/files/file-link";
import { ImageActions } from "@/features/files/image-actions";
import { parseFileRef } from "@/features/files/parse-file-ref";
import type { ComponentProps } from "react";
import { defaultComponents, Streamdown, type Components, type PluginConfig } from "streamdown";
import { codePlugin } from "@/lib/code-highlight/code-plugin";

/** The code plugin also supplies the Shiki themes (streamdown asks `getThemes()`). */
const PLUGINS: PluginConfig = { code: codePlugin };

const DefaultLink = defaultComponents.a;

/**
 * A link GFM found by itself in bare text (`x+y@a.b_c` in an npm store path), not one the writer
 * marked up: its `mailto:` target is exactly its visible text. Typed text keeps those as text.
 */
function TypedTextLink(props: ComponentProps<typeof DefaultLink>) {
  const { href, children } = props;
  if (typeof href === "string" && typeof children === "string" && href === `mailto:${children}`) {
    return children;
  }
  return <DefaultLink {...props} />;
}

const DefaultImage = defaultComponents.img;

/**
 * A Markdown image with Copy image and Download over its corner (W10 item 8). Spans, not divs: the
 * image sits inside a paragraph. A half-streamed image keeps streamdown's placeholder.
 */
function MarkdownImage(props: ComponentProps<typeof DefaultImage>) {
  const { src, alt } = props;
  if (typeof src !== "string" || src === "" || src.startsWith("streamdown:")) {
    return <DefaultImage {...props} />;
  }
  return (
    <span className="group/image relative my-2 inline-block max-w-full align-top">
      <img src={src} alt={alt ?? ""} loading="lazy" className="max-w-full rounded-md" />
      <ImageActions
        src={src}
        index={1}
        className="absolute top-1 right-1 rounded-md bg-background/85 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within/image:opacity-100 pointer-coarse:opacity-100 pointer-fine:group-hover/image:opacity-100"
      />
    </span>
  );
}

/** Overrides for what the user typed: bare-text addresses stay text. */
const TYPED_COMPONENTS: Components = { a: TypedTextLink, img: MarkdownImage };

const DefaultCode = defaultComponents.code;

/**
 * Inline code in model text: a file path (spec W10.7) opens the file viewer; anything else is the
 * usual chip. Streamdown calls this only for inline code, never for a fenced block.
 */
function FileInlineCode(props: ComponentProps<typeof DefaultCode>) {
  const { children } = props;
  const fileRef = typeof children === "string" ? parseFileRef(children) : null;
  const plain = <DefaultCode {...props} />;
  if (fileRef === null) return plain;
  return (
    <FileLink fileRef={fileRef} fallback={plain}>
      {children}
    </FileLink>
  );
}

/** Overrides for model text: file paths in inline code are links; images get copy and download. */
const MODEL_COMPONENTS: Components = { inlineCode: FileInlineCode, img: MarkdownImage };

/**
 * Markdown with GFM and Shiki (FR-30). `streaming` repairs unclosed syntax as tokens arrive.
 * `typed` marks text the user typed, where GFM's bare-email autolinks are almost always wrong.
 */
export function Markdown({
  text,
  streaming = false,
  typed = false,
}: {
  text: string;
  streaming?: boolean;
  typed?: boolean;
}) {
  return (
    <Streamdown
      className="chat-markdown min-w-0 break-words"
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      parseIncompleteMarkdown={streaming}
      plugins={PLUGINS}
      components={typed ? TYPED_COMPONENTS : MODEL_COMPONENTS}
      controls={{ code: { copy: true, download: false }, table: false, mermaid: false }}
      lineNumbers={false}
    >
      {text}
    </Streamdown>
  );
}
