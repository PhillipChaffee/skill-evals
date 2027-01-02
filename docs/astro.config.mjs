// @ts-check
/* global URL */
import fs from "node:fs";
import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { repoMarkdown } from "./repo-markdown.mjs";
import { SITE_URL } from "./site-url.mjs";
import { readableTables } from "./tables.mjs";

const REPO = "https://github.com/PhillipChaffee/skill-evals";
const site = new URL(SITE_URL);
const FONTS =
  "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Inter:wght@400;500;600&display=swap";

// What site/og.png shows. docs/images/make.mjs draws it.
const PREVIEW_ALT =
  "The words: Know what your agent skills actually do. Below, a result: score on main 0.25, with the edit 1.00, verdict helped.";

/**
 * Copies the repository's changelog into the docs as a page, so the site
 * shows it and the repository keeps one copy.
 * @returns {import("astro").AstroIntegration}
 */
const changelogPage = () => ({
  name: "changelog-page",
  hooks: {
    "astro:config:setup": () => {
      const changelog = fs.readFileSync(
        new URL("../CHANGELOG.md", import.meta.url),
        "utf8",
      );
      fs.writeFileSync(
        new URL("src/content/docs/project/changelog.md", import.meta.url),
        `---\ntitle: Changelog\ndescription: What changed in each release of skill-evals.\neditUrl: false\n---\n\n${changelog.replace(/^# .*\n/, "")}`,
      );
    },
  },
});

export default defineConfig({
  site: site.origin,
  base: `${site.pathname}docs`,
  // The docs are built into a folder of their own so that the build script
  // can put the landing page beside them: dist/ is then the whole site.
  outDir: "dist/docs",
  trailingSlash: "always",
  markdown: {
    processor: satteri({
      mdastPlugins: [repoMarkdown],
      hastPlugins: [readableTables],
      // Smart punctuation would turn the two hyphens of a flag into a dash, and
      // the quotes of a config value into curly ones, wherever a page writes
      // them outside backticks. A reader copies both into a shell.
      features: { smartPunctuation: false },
    }),
  },
  integrations: [
    changelogPage(),
    starlight({
      title: "skill-evals",
      description:
        "Run a real coding agent on your own tasks, with and without a skill, and score what it did.",
      favicon: "/favicon.svg",
      // The file src/pages/404.astro is the page for an address that does not exist.
      disable404Route: true,
      customCss: ["./src/styles/theme.css"],
      head: [
        {
          tag: "link",
          attrs: { rel: "preconnect", href: "https://fonts.googleapis.com" },
        },
        {
          tag: "link",
          attrs: {
            rel: "preconnect",
            href: "https://fonts.gstatic.com",
            crossorigin: true,
          },
        },
        { tag: "link", attrs: { rel: "stylesheet", href: FONTS } },
        { tag: "meta", attrs: { name: "theme-color", content: "#0d0f0c" } },
        // The icons and the preview image of the landing page, which is built
        // one level above the docs.
        {
          tag: "link",
          attrs: {
            rel: "icon",
            href: `${site.pathname}favicon.ico`,
            sizes: "32x32",
          },
        },
        {
          tag: "link",
          attrs: {
            rel: "apple-touch-icon",
            href: `${site.pathname}apple-touch-icon.png`,
          },
        },
        ...Object.entries({
          "og:image": `${SITE_URL}og.png`,
          "og:image:type": "image/png",
          "og:image:width": "1200",
          "og:image:height": "630",
          "og:image:alt": PREVIEW_ALT,
        }).map(([property, content]) => ({
          tag: /** @type {const} */ ("meta"),
          attrs: { property, content },
        })),
        ...Object.entries({
          "twitter:image": `${SITE_URL}og.png`,
          "twitter:image:alt": PREVIEW_ALT,
        }).map(([name, content]) => ({
          tag: /** @type {const} */ ("meta"),
          attrs: { name, content },
        })),
      ],
      social: [{ icon: "github", label: "GitHub", href: REPO }],
      editLink: { baseUrl: `${REPO}/edit/main/docs/` },
      components: {
        // The landing page's wordmark, which links back to the landing page.
        SiteTitle: "./src/components/SiteTitle.astro",
        // The site is dark only, like the landing page: nothing reads the
        // visitor's color scheme, and the header has no theme switch.
        ThemeProvider: "./src/components/Empty.astro",
        ThemeSelect: "./src/components/Empty.astro",
      },
      expressiveCode: { themes: ["vitesse-dark"] },
      sidebar: [
        {
          label: "Getting started",
          items: ["index", "quick-start", "results", "safety"],
        },
        {
          label: "Guides",
          items: [
            "guides/write-a-case",
            "guides/read-the-report",
            "guides/ci",
            "guides/organise-a-suite",
            "guides/multi-turn",
            "guides/mock-an-mcp-tool",
            "guides/rules-hooks-preconditions",
            "guides/prose-checks",
            "guides/judged-checks",
            "guides/decision-checks",
            "guides/compare-variants",
            "guides/pass-bars",
            "guides/jobs-resume-plan",
            "guides/rejudge-and-diff",
            "guides/from-code",
            "guides/migrate-from-0-0-1",
          ],
        },
        {
          label: "Concepts",
          items: [
            "concepts/subjects",
            "concepts/one-run",
            "concepts/capabilities",
            "concepts/transcript",
          ],
        },
        {
          label: "Reference",
          items: [
            "reference/commands",
            "reference/exit-codes",
            "reference/case-files",
            "reference/checks",
            "reference/report-files",
            "reference/config",
            "reference/api",
          ],
        },
        {
          label: "Agents",
          items: [
            "agents/harnesses",
            "agents/how-they-run",
            "agents/verified",
            "agents/verify-on-your-machine",
            "agents/add-a-harness",
          ],
        },
        {
          label: "Project",
          items: [
            "project/developing",
            "project/releasing",
            "project/changelog",
          ],
        },
      ],
    }),
  ],
});
