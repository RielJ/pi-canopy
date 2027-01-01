/**
 * Icons from `material-icon-theme` (MIT), a chosen subset. Vite inlines each small SVG as a data
 * URI, so nothing is fetched from another site and the rest of the set never reaches the bundle.
 */
import agent from "material-icon-theme/icons/agent.svg";
import audio from "material-icon-theme/icons/audio.svg";
import biome from "material-icon-theme/icons/biome.svg";
import bun from "material-icon-theme/icons/bun.svg";
import bunLight from "material-icon-theme/icons/bun_light.svg";
import c from "material-icon-theme/icons/c.svg";
import changelog from "material-icon-theme/icons/changelog.svg";
import consoleIcon from "material-icon-theme/icons/console.svg";
import contributing from "material-icon-theme/icons/contributing.svg";
import cpp from "material-icon-theme/icons/cpp.svg";
import csharp from "material-icon-theme/icons/csharp.svg";
import css from "material-icon-theme/icons/css.svg";
import database from "material-icon-theme/icons/database.svg";
import diff from "material-icon-theme/icons/diff.svg";
import docker from "material-icon-theme/icons/docker.svg";
import documentIcon from "material-icon-theme/icons/document.svg";
import editorconfig from "material-icon-theme/icons/editorconfig.svg";
import file from "material-icon-theme/icons/file.svg";
import folder from "material-icon-theme/icons/folder.svg";
import folderOpen from "material-icon-theme/icons/folder-open.svg";
import font from "material-icon-theme/icons/font.svg";
import git from "material-icon-theme/icons/git.svg";
import go from "material-icon-theme/icons/go.svg";
import goMod from "material-icon-theme/icons/go-mod.svg";
import graphql from "material-icon-theme/icons/graphql.svg";
import h from "material-icon-theme/icons/h.svg";
import html from "material-icon-theme/icons/html.svg";
import image from "material-icon-theme/icons/image.svg";
import java from "material-icon-theme/icons/java.svg";
import javascript from "material-icon-theme/icons/javascript.svg";
import jsconfig from "material-icon-theme/icons/jsconfig.svg";
import json from "material-icon-theme/icons/json.svg";
import jupyter from "material-icon-theme/icons/jupyter.svg";
import just from "material-icon-theme/icons/just.svg";
import kotlin from "material-icon-theme/icons/kotlin.svg";
import license from "material-icon-theme/icons/license.svg";
import lock from "material-icon-theme/icons/lock.svg";
import log from "material-icon-theme/icons/log.svg";
import lua from "material-icon-theme/icons/lua.svg";
import makefile from "material-icon-theme/icons/makefile.svg";
import markdown from "material-icon-theme/icons/markdown.svg";
import mdx from "material-icon-theme/icons/mdx.svg";
import nodejs from "material-icon-theme/icons/nodejs.svg";
import npm from "material-icon-theme/icons/npm.svg";
import pdf from "material-icon-theme/icons/pdf.svg";
import php from "material-icon-theme/icons/php.svg";
import pnpm from "material-icon-theme/icons/pnpm.svg";
import pnpmLight from "material-icon-theme/icons/pnpm_light.svg";
import powershell from "material-icon-theme/icons/powershell.svg";
import prettier from "material-icon-theme/icons/prettier.svg";
import prisma from "material-icon-theme/icons/prisma.svg";
import python from "material-icon-theme/icons/python.svg";
import pythonMisc from "material-icon-theme/icons/python-misc.svg";
import react from "material-icon-theme/icons/react.svg";
import reactTs from "material-icon-theme/icons/react_ts.svg";
import readme from "material-icon-theme/icons/readme.svg";
import ruby from "material-icon-theme/icons/ruby.svg";
import rust from "material-icon-theme/icons/rust.svg";
import sass from "material-icon-theme/icons/sass.svg";
import svelte from "material-icon-theme/icons/svelte.svg";
import svg from "material-icon-theme/icons/svg.svg";
import swift from "material-icon-theme/icons/swift.svg";
import table from "material-icon-theme/icons/table.svg";
import tailwindcss from "material-icon-theme/icons/tailwindcss.svg";
import terraform from "material-icon-theme/icons/terraform.svg";
import testJs from "material-icon-theme/icons/test-js.svg";
import testJsx from "material-icon-theme/icons/test-jsx.svg";
import testTs from "material-icon-theme/icons/test-ts.svg";
import toml from "material-icon-theme/icons/toml.svg";
import tomlLight from "material-icon-theme/icons/toml_light.svg";
import tsconfig from "material-icon-theme/icons/tsconfig.svg";
import tune from "material-icon-theme/icons/tune.svg";
import typescript from "material-icon-theme/icons/typescript.svg";
import typescriptDef from "material-icon-theme/icons/typescript-def.svg";
import video from "material-icon-theme/icons/video.svg";
import vite from "material-icon-theme/icons/vite.svg";
import vitest from "material-icon-theme/icons/vitest.svg";
import vue from "material-icon-theme/icons/vue.svg";
import xml from "material-icon-theme/icons/xml.svg";
import yaml from "material-icon-theme/icons/yaml.svg";
import yarn from "material-icon-theme/icons/yarn.svg";
import zip from "material-icon-theme/icons/zip.svg";

export const ICON_URLS = {
  agent,
  audio,
  biome,
  bun,
  c,
  changelog,
  console: consoleIcon,
  contributing,
  cpp,
  csharp,
  css,
  database,
  diff,
  docker,
  document: documentIcon,
  editorconfig,
  file,
  folder,
  "folder-open": folderOpen,
  font,
  git,
  go,
  "go-mod": goMod,
  graphql,
  h,
  html,
  image,
  java,
  javascript,
  jsconfig,
  json,
  jupyter,
  just,
  kotlin,
  license,
  lock,
  log,
  lua,
  makefile,
  markdown,
  mdx,
  nodejs,
  npm,
  pdf,
  php,
  pnpm,
  powershell,
  prettier,
  prisma,
  python,
  "python-misc": pythonMisc,
  react,
  react_ts: reactTs,
  readme,
  ruby,
  rust,
  sass,
  svelte,
  svg,
  swift,
  table,
  tailwindcss,
  terraform,
  "test-js": testJs,
  "test-jsx": testJsx,
  "test-ts": testTs,
  toml,
  tsconfig,
  tune,
  typescript,
  "typescript-def": typescriptDef,
  video,
  vite,
  vitest,
  vue,
  xml,
  yaml,
  yarn,
  zip,
} as const;

/** Icons with a variant made for light themes; the plain SVG above is for dark themes. */
export const LIGHT_URLS: Partial<Record<keyof typeof ICON_URLS, string>> = {
  bun: bunLight,
  pnpm: pnpmLight,
  toml: tomlLight,
};
