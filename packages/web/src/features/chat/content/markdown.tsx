import { FileLink } from "@/features/files/file-link";
import { ImageActions } from "@/features/files/image-actions";
import { ImageZoom } from "@/features/files/image-zoom";
import { parseFileRef } from "@/features/files/parse-file-ref";
import { ThreadLink } from "@/features/thread-links/thread-link";
import { parseThreadLinkTarget } from "@/features/thread-links/thread-link-target";
import { Children, type ComponentProps } from "react";
import {
  defaultComponents,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
  type Components,
  type PluginConfig,
} from "streamdown";
import { codePlugin } from "@/lib/code-highlight/code-plugin";
import { markBoldTitles } from "./bold-title";
import { parkSkillRefs, SkillRefChip, skillRefName } from "./skill-ref";

/** The code plugin also supplies the Shiki themes (streamdown asks `getThemes()`). */
const PLUGINS: PluginConfig = { code: codePlugin };

const DefaultLink = defaultComponents.a;

/**
 * Streamdown's sanitizer drops a `thread:<shortId>` href (W12.5) as an unknown protocol, so this
 * remark step parks it under a path the sanitizer keeps, and `MarkdownLink` reads it back.
 */
const SHORT_ID_PATH = "/~thread/";

type MdastNode = { type: string; url?: string; children?: MdastNode[] };

function parkShortIdLinks(node: MdastNode): void {
  if (node.type === "link" && node.url?.startsWith("thread:") === true) {
    node.url = `${SHORT_ID_PATH}${node.url.slice("thread:".length)}`;
  }
  node.children?.forEach(parkShortIdLinks);
}

const REMARK_PLUGINS = [...Object.values(defaultRemarkPlugins), () => parkShortIdLinks];
/** Bold titles are marked after the sanitizer, which strips data attributes set earlier. */
const REHYPE_PLUGINS = [...Object.values(defaultRehypePlugins), () => markBoldTitles];
/** Typed text also shows its `/skill:name` references as chips (F26). */
const TYPED_REMARK_PLUGINS = [...REMARK_PLUGINS, () => parkSkillRefs];

function threadHref(href: string): string {
  return href.startsWith(SHORT_ID_PATH) ? `thread:${href.slice(SHORT_ID_PATH.length)}` : href;
}

/** A link to a thread (W12.5) opens it in the app; any other link keeps streamdown's. */
function MarkdownLink(props: ComponentProps<typeof DefaultLink>) {
  const { href, children } = props;
  const target = typeof href === "string" ? parseThreadLinkTarget(threadHref(href)) : null;
  if (target !== null) return <ThreadLink target={target}>{children}</ThreadLink>;
  return <DefaultLink {...props} />;
}

/**
 * A link GFM found by itself in bare text (`x+y@a.b_c` in an npm store path), not one the writer
 * marked up: its `mailto:` target is exactly its visible text. Typed text keeps those as text.
 */
function TypedTextLink(props: ComponentProps<typeof DefaultLink>) {
  const { href, children } = props;
  if (typeof href === "string" && typeof children === "string" && href === `mailto:${children}`) {
    return children;
  }
  const skill = skillRefName(href);
  if (skill !== undefined) return <SkillRefChip name={skill} />;
  return <MarkdownLink {...props} />;
}

const DefaultImage = defaultComponents.img;

/**
 * A Markdown image with Copy image and Download over its corner (W10 item 8); a click opens it full
 * size. Spans, not divs: the image sits inside a paragraph (the trigger is a button, which may).
 * A half-streamed image keeps streamdown's placeholder.
 */
function MarkdownImage(props: ComponentProps<typeof DefaultImage>) {
  const { src, alt } = props;
  if (typeof src !== "string" || src === "" || src.startsWith("streamdown:")) {
    return <DefaultImage {...props} />;
  }
  const name = alt === undefined || alt.trim() === "" ? "Image" : alt;
  return (
    <span className="group/image relative my-2 inline-block max-w-full align-top">
      <ImageZoom
        src={src}
        name={name}
        index={1}
        triggerClassName="block max-w-full cursor-zoom-in rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <img src={src} alt={alt ?? ""} loading="lazy" className="max-w-full rounded-md" />
      </ImageZoom>
      <ImageActions
        src={src}
        index={1}
        className="absolute top-1 right-1 rounded-md bg-background/85 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within/image:opacity-100 pointer-coarse:opacity-100 pointer-fine:group-hover/image:opacity-100"
      />
    </span>
  );
}

const DefaultTh = defaultComponents.th;
const DefaultTd = defaultComponents.td;

/**
 * A table header cell. Models often leave the top-left cell of a comparison table empty
 * (`| | A | B |`), and an empty `<th>` is a header with no name (axe empty-table-header), so that
 * one renders as a plain cell.
 */
function MarkdownTableHeader(props: ComponentProps<typeof DefaultTh>) {
  const empty = Children.toArray(props.children).every(
    (child) => typeof child === "string" && child.trim() === "",
  );
  return empty ? <DefaultTd {...props} /> : <DefaultTh {...props} />;
}

/** Overrides for what the user typed: bare-text addresses stay text; thread links open in the app. */
const TYPED_COMPONENTS: Components = {
  a: TypedTextLink,
  img: MarkdownImage,
  th: MarkdownTableHeader,
};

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

/**
 * Overrides for model text: thread links open in the app, file paths in inline code are links, and
 * images get copy and download.
 */
const MODEL_COMPONENTS: Components = {
  a: MarkdownLink,
  inlineCode: FileInlineCode,
  img: MarkdownImage,
  th: MarkdownTableHeader,
};

/**
 * Where markdown sits, which sets its size. `card` (14px, the default) is for text inside cards,
 * sheets and collapsibles, so it never outgrows the 14px title above it. `transcript` (15px) is
 * only for message rows. `muted` (13px, muted colour) is for secondary text such as thinking.
 */
export type MarkdownVariant = "card" | "transcript" | "muted";

const VARIANT_CLASS = {
  card: "chat-markdown-card",
  transcript: "chat-markdown-transcript",
  muted: "chat-markdown-muted",
} as const satisfies Record<MarkdownVariant, string>;

/**
 * Markdown with GFM and Shiki (FR-30). `streaming` repairs unclosed syntax as tokens arrive.
 * `typed` marks text the user typed, where GFM's bare-email autolinks are almost always wrong.
 */
export function Markdown({
  text,
  streaming = false,
  typed = false,
  variant = "card",
}: {
  text: string;
  streaming?: boolean;
  typed?: boolean;
  variant?: MarkdownVariant;
}) {
  return (
    <Streamdown
      className={`chat-markdown ${VARIANT_CLASS[variant]} min-w-0 break-words`}
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      parseIncompleteMarkdown={streaming}
      plugins={PLUGINS}
      remarkPlugins={typed ? TYPED_REMARK_PLUGINS : REMARK_PLUGINS}
      rehypePlugins={REHYPE_PLUGINS}
      components={typed ? TYPED_COMPONENTS : MODEL_COMPONENTS}
      controls={{ code: { copy: true, download: false }, table: false, mermaid: false }}
      lineNumbers={false}
    >
      {text}
    </Streamdown>
  );
}
