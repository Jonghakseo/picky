import { describe, expect, it } from "vitest";
import { extractChangedFilesFromExplicitText, extractGithubPullRequestUrls, extractSessionLinkArtifacts, extractSessionLinks, githubPullRequestTitle } from "./artifact-store.js";

const supportedSessionLinks = [
  { label: "GitHub", kind: "github", title: "#42", url: "https://github.com/acme/repo/pull/42" },
  { label: "Slack", kind: "slack", title: "Slack", url: "https://example.slack.com/archives/C0000000000/p1700000000000000" },
  { label: "Jira", kind: "jira", title: "COM-123", url: "https://example.atlassian.net/browse/COM-123" },
  { label: "Sentry", kind: "sentry", title: "Sentry", url: "https://example.sentry.io/issues/1234567890/" },
  { label: "Linear", kind: "linear", title: "ENG-456", url: "https://linear.app/acme/issue/ENG-456/fix-checkout" },
  { label: "Figma", kind: "figma", title: "Figma", url: "https://www.figma.com/design/abc123/Product" },
  { label: "Google Docs", kind: "googleDocs", title: "Docs", url: "https://docs.google.com/document/d/doc123/edit" },
  { label: "Google Sheets", kind: "googleSheets", title: "Sheets", url: "https://docs.google.com/spreadsheets/d/sheet123/edit" },
  { label: "Google Slides", kind: "googleSlides", title: "Slides", url: "https://docs.google.com/presentation/d/slide123/edit" },
  { label: "Google Drive", kind: "googleDrive", title: "Drive", url: "https://drive.google.com/file/d/file123/view" },
  { label: "Notion", kind: "notion", title: "Notion", url: "https://www.notion.so/example/11111111111111111111111111111111" },
  { label: "Generic", kind: "link", title: "example.com", url: "https://example.com/docs?tab=mac#install" },
] as const;

describe("session link extraction", () => {
  it("extracts known work links and changed files only from explicit output", () => {
    expect(extractGithubPullRequestUrls("Created https://github.com/acme/repo/pull/42")).toEqual(["https://github.com/acme/repo/pull/42"]);
    expect(githubPullRequestTitle("https://github.com/acme/repo/issues/2777")).toBe("#2777");
    expect(extractSessionLinks([
      "GitHub https://github.com/acme/repo/issues/2777",
      "Slack https://example.slack.com/archives/C0000000000/p1700000000000000",
      "Notion https://www.notion.so/example/11111111111111111111111111111111?source=copy_link",
      "Notion duplicate https://www.notion.so/example/11111111111111111111111111111111",
      "Notion app https://app.notion.com/p/22222222222222222222222222222222",
      "Jira https://example.atlassian.net/browse/COM-123?focusedCommentId=1",
      "Sentry https://example.sentry.io/issues/1234567890/?project=1",
      "Linear https://linear.app/acme/issue/ENG-456/fix-checkout",
      "Figma https://www.figma.com/design/abc123/Product?node-id=1-2",
      "Docs https://docs.google.com/document/d/doc123/edit",
      "Sheets https://docs.google.com/spreadsheets/d/sheet123/edit",
      "Slides https://docs.google.com/presentation/d/slide123/edit",
      "Drive https://drive.google.com/file/d/file123/view",
    ].join("\n"))).toEqual([
      { kind: "github", title: "#2777", url: "https://github.com/acme/repo/issues/2777" },
      { kind: "slack", title: "Slack", url: "https://example.slack.com/archives/C0000000000/p1700000000000000" },
      { kind: "notion", title: "Notion", url: "https://www.notion.so/example/11111111111111111111111111111111" },
      { kind: "notion", title: "Notion", url: "https://app.notion.com/p/22222222222222222222222222222222" },
      { kind: "jira", title: "COM-123", url: "https://example.atlassian.net/browse/COM-123" },
      { kind: "sentry", title: "Sentry", url: "https://example.sentry.io/issues/1234567890/" },
      { kind: "linear", title: "ENG-456", url: "https://linear.app/acme/issue/ENG-456/fix-checkout" },
      { kind: "figma", title: "Figma", url: "https://www.figma.com/design/abc123/Product" },
      { kind: "googleDocs", title: "Docs", url: "https://docs.google.com/document/d/doc123/edit" },
      { kind: "googleSheets", title: "Sheets", url: "https://docs.google.com/spreadsheets/d/sheet123/edit" },
      { kind: "googleSlides", title: "Slides", url: "https://docs.google.com/presentation/d/slide123/edit" },
      { kind: "googleDrive", title: "Drive", url: "https://drive.google.com/file/d/file123/view" },
    ]);
    expect(extractSessionLinkArtifacts("https://github.com/acme/repo/pull/42", "2026-05-01T00:00:00.000Z")[0]).toMatchObject({ kind: "github", title: "#42", url: "https://github.com/acme/repo/pull/42" });
    expect(extractGithubPullRequestUrls("I will open a PR later")).toEqual([]);
    expect(extractChangedFilesFromExplicitText("Changed file: M Picky/App.swift - updated HUD")).toEqual([{ status: "M", path: "Picky/App.swift", summary: "updated HUD" }]);
  });

  it("extracts arbitrary HTTP and HTTPS links while preserving their destinations", () => {
    expect(extractSessionLinks([
      "Website https://example.com/docs/getting-started?tab=mac#install",
      "HTTP mirror http://downloads.example.org/releases/app.zip?source=chat",
      "Uppercase HTTPS://UPPER.example.com/path",
      "Duplicate https://example.com/docs/getting-started?tab=mac#install",
      "Unsupported ftp://example.com/archive.zip",
    ].join("\n"))).toEqual([
      { kind: "link", title: "example.com", url: "https://example.com/docs/getting-started?tab=mac#install" },
      { kind: "link", title: "downloads.example.org", url: "http://downloads.example.org/releases/app.zip?source=chat" },
      { kind: "link", title: "upper.example.com", url: "https://upper.example.com/path" },
    ]);
  });

  it("keeps known link canonicalization when arbitrary links are enabled", () => {
    expect(extractSessionLinks([
      "Known https://example.atlassian.net/browse/COM-123?focusedCommentId=99#comment",
      "Generic https://example.com/issues/123?focusedCommentId=99#comment",
    ].join("\n"))).toEqual([
      { kind: "jira", title: "COM-123", url: "https://example.atlassian.net/browse/COM-123" },
      { kind: "link", title: "example.com", url: "https://example.com/issues/123?focusedCommentId=99#comment" },
    ]);
  });

  it("extracts GitHub issue and pull request links with trailing slashes", () => {
    expect(extractGithubPullRequestUrls("Created https://github.com/acme/repo/pull/42/")).toEqual(["https://github.com/acme/repo/pull/42/"]);
    expect(githubPullRequestTitle("https://github.com/acme/repo/issues/2777/")).toBe("#2777");
    expect(extractSessionLinks("GitHub https://github.com/acme/repo/issues/2777/")).toEqual([
      { kind: "github", title: "#2777", url: "https://github.com/acme/repo/issues/2777/" },
    ]);
  });

  it("stops links before JSON delimiters and escaped newlines", () => {
    expect(extractSessionLinks([
      '{"url":"https://www.notion.so/example/11111111111111111111111111111111","kind":"notion"}',
      'Transcript https://www.notion.so/example/33333333333333333333333333333333\\nnext line',
      '{"url":"https://app.notion.com/p/22222222222222222222222222222222"}',
    ].join("\n"))).toEqual([
      { kind: "notion", title: "Notion", url: "https://www.notion.so/example/11111111111111111111111111111111" },
      { kind: "notion", title: "Notion", url: "https://www.notion.so/example/33333333333333333333333333333333" },
      { kind: "notion", title: "Notion", url: "https://app.notion.com/p/22222222222222222222222222222222" },
    ]);
  });

  it("extracts every supported link kind from common JSON and log wrappers", () => {
    const wrappers = [
      (url: string, kind: string) => `{"url":"${url}","kind":"${kind}"}`,
      (url: string) => url.replaceAll("/", "\\/"),
      (url: string) => `&quot;${url}&quot;`,
      (url: string) => `artifact link=${url}, source=agentd`,
      (url: string) => `artifact link=${url}\nnext line`,
      (url: string) => `artifact link=${url}\\nnext line`,
    ];

    for (const link of supportedSessionLinks) {
      for (const wrap of wrappers) {
        expect(extractSessionLinks(wrap(link.url, link.kind))).toEqual([
          { kind: link.kind, title: link.title, url: link.url },
        ]);
      }
    }
  });

  it("extracts links from a synthetic agentd activity log fixture", () => {
    const log = [
      '[picky-agentd] session:event {"type":"artifact","url":"https://github.com/acme/repo/pull/42","kind":"github"}',
      '[picky-agentd] tool:stdout link=https:\\/\\/example.slack.com\\/archives\\/C0000000000\\/p1700000000000000, status=ok',
      '[picky-agentd] assistant:message &quot;https://example.sentry.io/issues/1234567890/&quot;\\nrendered',
      '[picky-agentd] report:links https://www.figma.com/design/abc123/Product\nnext line',
    ].join("\n");

    expect(extractSessionLinks(log)).toEqual([
      { kind: "github", title: "#42", url: "https://github.com/acme/repo/pull/42" },
      { kind: "slack", title: "Slack", url: "https://example.slack.com/archives/C0000000000/p1700000000000000" },
      { kind: "sentry", title: "Sentry", url: "https://example.sentry.io/issues/1234567890/" },
      { kind: "figma", title: "Figma", url: "https://www.figma.com/design/abc123/Product" },
    ]);
  });

  it("extracts markdown-wrapped links without their closing parentheses", () => {
    expect(extractSessionLinks([
      "PR [#123](https://github.com/creatrip/picky/pull/123)",
      "Slack [thread](https://example.slack.com/archives/C0000000000/p1700000000000000)",
      "Sentry [issue](https://example.sentry.io/issues/1234567890/)",
      "Notion [page](https://www.notion.so/foo(bar))",
      "Prose 근거(https://github.com/acme/repo/pull/5546)에서 설명",
    ].join("\n"))).toEqual([
      { kind: "github", title: "#123", url: "https://github.com/creatrip/picky/pull/123" },
      { kind: "slack", title: "Slack", url: "https://example.slack.com/archives/C0000000000/p1700000000000000" },
      { kind: "sentry", title: "Sentry", url: "https://example.sentry.io/issues/1234567890/" },
      { kind: "notion", title: "Notion", url: "https://www.notion.so/foo(bar)" },
      { kind: "github", title: "#5546", url: "https://github.com/acme/repo/pull/5546" },
    ]);
  });

  it("excludes closing quote and backtick wrappers from links", () => {
    expect(extractSessionLinks([
      "Code `https://github.com/creatrip/picky/pull/123`",
      "Korean suffix `https://github.com/acme/product/pull/1001`를 참고",
      "Quote 'https://github.com/creatrip/picky/pull/124',",
    ].join("\n"))).toEqual([
      { kind: "github", title: "#123", url: "https://github.com/creatrip/picky/pull/123" },
      { kind: "github", title: "#1001", url: "https://github.com/acme/product/pull/1001" },
      { kind: "github", title: "#124", url: "https://github.com/creatrip/picky/pull/124" },
    ]);
  });

  it("excludes markdown emphasis wrappers from links", () => {
    expect(extractSessionLinks([
      "Bold **https://github.com/acme/product/pull/1002**",
      "Italic *https://github.com/creatrip/picky/pull/123*",
      "Strike ~~https://github.com/creatrip/picky/pull/124~~",
      "**PR: https://github.com/creatrip/picky/issues/125**",
    ].join("\n"))).toEqual([
      { kind: "github", title: "#1002", url: "https://github.com/acme/product/pull/1002" },
      { kind: "github", title: "#123", url: "https://github.com/creatrip/picky/pull/123" },
      { kind: "github", title: "#124", url: "https://github.com/creatrip/picky/pull/124" },
      { kind: "github", title: "#125", url: "https://github.com/creatrip/picky/issues/125" },
    ]);
  });

  it("ignores prose placeholders that are not real hosts", () => {
    expect(extractSessionLinks([
      "기형 쿼리 `f=webp 750w, https://...` 가 존재",
      "`f=webp16w,https://...?d=32` 형태",
      "Real https://cdn.example.com/original/blog/1491/b0e.jpg",
    ].join("\n"))).toEqual([
      { kind: "link", title: "cdn.example.com", url: "https://cdn.example.com/original/blog/1491/b0e.jpg" },
    ]);
  });

  it("ignores local and private network addresses", () => {
    expect(extractSessionLinks([
      "http://localhost:3000/health http://app.localhost:5173/ http://printer.local/",
      "http://127.0.0.1:8080/status http://0.0.0.0:4000/ http://[::1]:3000/",
      "http://10.0.0.5/ http://172.30.1.84:3000/en http://192.168.0.10/ http://169.254.169.254/latest/meta-data/",
      "Public http://172.32.0.1/ok",
    ].join("\n"))).toEqual([
      { kind: "link", title: "172.32.0.1", url: "http://172.32.0.1/ok" },
    ]);
  });

  // Cases observed in real Pickle transcripts, anonymized.
  it.each([
    ["paren wrapper before a particle", "임시로 Vercel(https://guides.example.app/business/)에 있습니다", ["https://guides.example.app/business/"]],
    ["double closing paren", "원인(공식 설명(https://docs.example.com/circular-dependency))을 읽음", ["https://docs.example.com/circular-dependency"]],
    ["English possessive after a paren", "See (https://github.com/acme/repo/pull/5745)'s diff", ["https://github.com/acme/repo/pull/5745"]],
    ["closing backtick of a longer code span", "`npm config set registry https://registry.example.org/`로 설정", ["https://registry.example.org/"]],
    ["particle glued to a repo path", "https://github.com/acme/oh-my-pi에 있습니다", ["https://github.com/acme/oh-my-pi"]],
    ["particle glued to a PR number", "https://github.com/acme/repo/pull/5805는 머지됨", ["https://github.com/acme/repo/pull/5805"]],
    ["particle glued to a host", "운영에서는 https://ai.example.com으로 요청", ["https://ai.example.com/"]],
    ["particle-only path segment", "https://example.com/docs/에서 안내합니다", ["https://example.com/docs/"]],
    ["word glued to a Slack channel", "https://acme.slack.com/archives/C0510GQHE0G여기로", ["https://acme.slack.com/archives/C0510GQHE0G"]],
    ["Chinese prose and full-width comma", "https://shop.example.com/spot/15692名額有限，有興趣", ["https://shop.example.com/spot/15692"]],
    ["unpaired quote closing a string literal", "const input = 'app2022://https://example.com/redirect?token=abc';", ["https://example.com/redirect?token=abc"]],
    ["truncated with an ellipsis", "https://docs.example.com/en/managing-access-to-you… 자세히", []],
    ["elided path", "예: https://example.com/... 구조", []],
    ["elided query", "`https://example.com/blog/14520?...` 재스크랩", []],
    ["Korean article slug", "https://medium.com/acme/사내-ai-챗봇-8daa533f9577", ["https://medium.com/acme/사내-ai-챗봇-8daa533f9577"]],
    ["Korean query value", "https://dict.example.kr/search?keyword=절차탁마", ["https://dict.example.kr/search?keyword=절차탁마"]],
    ["Korean path segment", "https://blog.example.com/entry/다이소-보조배터리", ["https://blog.example.com/entry/다이소-보조배터리"]],
    ["Korean after a digit in a Korean token", "https://admin.example.com/reservation?spots=13940_성수1호점", ["https://admin.example.com/reservation?spots=13940_성수1호점"]],
    ["compare range", "https://github.com/acme/repo/compare/0.10.0-beta.2...0.10.0-beta.3", ["https://github.com/acme/repo/compare/0.10.0-beta.2...0.10.0-beta.3"]],
  ])("bounds links in prose: %s", (_label, text, expected) => {
    expect(extractSessionLinks(text).map((link) => decodeURI(link.url))).toEqual(expected);
  });

  it("keeps URL-safe punctuation that can appear inside link paths", () => {
    expect(extractSessionLinks([
      "Notion https://www.notion.so/foo(bar)",
      "Docs https://docs.google.com/document/d/abc'def/edit",
      "Notion https://www.notion.so/foo`bar",
    ].join("\n"))).toEqual([
      { kind: "notion", title: "Notion", url: "https://www.notion.so/foo(bar)" },
      { kind: "googleDocs", title: "Docs", url: "https://docs.google.com/document/d/abc'def/edit" },
      { kind: "notion", title: "Notion", url: "https://www.notion.so/foo%60bar" },
    ]);
  });
});
