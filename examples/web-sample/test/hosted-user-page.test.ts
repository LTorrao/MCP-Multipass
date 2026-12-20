import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("hosted user page is static, neutral, session-scoped and leaves the local app unchanged", async () => {
  const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
  const webSampleDir = fileURLToPath(new URL("../", import.meta.url));

  const userHtml = await readFile(join(publicDir, "user.html"), "utf8");
  const userJs = await readFile(join(publicDir, "user.js"), "utf8");
  const userCss = await readFile(join(publicDir, "user.css"), "utf8");
  const indexHtml = await readFile(join(publicDir, "index.html"), "utf8");
  const appJs = await readFile(join(publicDir, "app.js"), "utf8");
  const stylesCss = await readFile(join(publicDir, "styles.css"), "utf8");

  // The page is served from public/ and loads the shared home stylesheet first,
  // then its own hosted additions.
  assert.ok(userHtml.includes('src="/user.js"'));
  const stylesLink = userHtml.indexOf('href="/styles.css"');
  const userCssLink = userHtml.indexOf('href="/user.css"');
  assert.ok(stylesLink !== -1, "user.html must link /styles.css");
  assert.ok(userCssLink !== -1, "user.html must link /user.css");
  assert.ok(stylesLink < userCssLink, "styles.css must be linked before user.css");

  // The hosted page restores the local home structure: site header with logo and
  // nav, wide main, and the four service cards in the home grid.
  assert.ok(userHtml.includes('<link rel="icon" href="/icon.png" type="image/png" />'));
  assert.ok(userHtml.includes('<body class="blog-body">'));
  assert.ok(userHtml.includes('class="site-header"'));
  assert.ok(userHtml.includes('class="site-logo" src="/icon.png"'));
  assert.ok(userHtml.includes('class="site-nav"'));
  assert.ok(userHtml.includes('<main class="blog-main blog-main-wide">'));
  assert.ok(userHtml.includes('class="service-grid"'));
  for (const sectionClass of ["papers-section", "github-section", "bluesky-section", "hackernews-section"]) {
    assert.ok(userHtml.includes(`section class="${sectionClass}"`), `missing ${sectionClass}`);
  }

  // Every hosted id the user script wires keeps working.
  const hostedIds = [
    "github-sign-in",
    "github-device",
    "github-verification-link",
    "github-user-code",
    "github-device-status",
    "github-message",
    "github-profile",
    "github-login",
    "github-repos",
    "papers-status",
    "papers-list",
    "bluesky-status",
    "bluesky-list",
    "hackernews-status",
    "hackernews-list",
  ];
  for (const id of hostedIds) {
    assert.ok(userHtml.includes(`id="${id}"`), `missing id: ${id}`);
  }
  // The top-right sign-out button is gone; the GitHub button toggles sign-in and sign-out.
  assert.equal(userHtml.includes('id="sign-out"'), false, "hosted page must not render a nav sign-out button");
  assert.ok(userJs.includes("Sign out of GitHub"), "github button must switch to a sign-out label");
  assert.ok(userJs.includes("Sign in with GitHub"), "github button must keep its sign-in label");

  // Papers and Bluesky load public feeds over hosted endpoints and render into
  // their own status + list elements, without interactive controls.
  const papersSection = userHtml.slice(
    userHtml.indexOf('class="papers-section"'),
    userHtml.indexOf('class="github-section"'),
  );
  const blueskySection = userHtml.slice(
    userHtml.indexOf('class="bluesky-section"'),
    userHtml.indexOf('class="hackernews-section"'),
  );
  const hackernewsStart = userHtml.indexOf('class="hackernews-section"');
  const hackernewsSection = userHtml.slice(hackernewsStart, userHtml.indexOf("</section>", hackernewsStart));
  for (const [feedSection, listId] of [
    [papersSection, "papers-list"],
    [blueskySection, "bluesky-list"],
    [hackernewsSection, "hackernews-list"],
  ] as const) {
    assert.ok(feedSection.includes('class="hint"'), "feed card must carry a status hint");
    assert.ok(feedSection.includes(`id="${listId}"`), `feed card must carry ${listId}`);
    assert.equal(feedSection.includes("<button"), false, "feed card must not add controls");
    assert.equal(/local demo/.test(feedSection), false, "feed card must not keep the placeholder copy");
  }

  // The hosted script fetches both public feeds from same-origin endpoints and
  // renders them through the safe href helper without innerHTML.
  assert.ok(userJs.includes('"/api/user/papers"'));
  assert.ok(userJs.includes('"/api/user/bluesky"'));
  assert.ok(userJs.includes('"/api/user/hackernews"'));
  assert.ok(userJs.includes("safeHref"));
  assert.ok(userJs.includes('parsed.protocol === "https:" || parsed.protocol === "http:"'));
  assert.ok(userJs.includes("papers-list") || userJs.includes("papersList"));
  assert.ok(userJs.includes("blueskyList"));
  assert.ok(userJs.includes("hackernewsList"));
  assert.ok(userHtml.includes('id="hackernews-status"'));
  assert.ok(userHtml.includes('id="hackernews-list"'));
  assert.ok(userHtml.includes("Top stories on Hacker News"));

  // The shared home skin (Satin Console grid skin) is untouched and still drives
  // the hosted page through the shared classes.
  assert.ok(stylesCss.includes(".blog-main-wide"));
  assert.ok(stylesCss.includes(".service-grid"));
  assert.ok(stylesCss.includes("body:has(.blog-main-wide > .service-grid)"));
  // Hosted additions must not shrink the wide home layout again.
  assert.equal(userCss.includes("max-width: 60rem"), false);

  // Tokens stay in browser sessionStorage; every API call targets same-origin /api/user/*.
  assert.ok(userJs.includes("sessionStorage"));
  assert.ok(userJs.includes("hosted-user:github-token"));
  assert.equal(/stackoverflow/i.test(userJs), false);
  assert.equal(/stackoverflow/i.test(userHtml), false);
  assert.ok(userJs.includes("removeItem"));
  assert.ok(userJs.includes("Bearer"));
  const apiPaths = [...userJs.matchAll(/["'`](\/api\/[^"'`]*)["'`]/g)].map((match) => match[1] ?? "");
  assert.ok(apiPaths.length >= 4);
  for (const path of apiPaths) assert.ok(path.startsWith("/api/user/"), `unexpected API path: ${path}`);
  assert.equal(/https?:\/\/[^"'`\s]*\/api\//.test(userJs), false);

  // Provider data is rendered as text, never as markup.
  assert.equal(userJs.includes("innerHTML"), false);

  // Hosted Stack Overflow UI and routes are gone from the hosted page and hosted sources.
  const hostedSourceNames = await readdir(join(webSampleDir, "src", "hosted"));
  for (const name of hostedSourceNames) {
    const source = await readFile(join(webSampleDir, "src", "hosted", name), "utf8");
    assert.equal(/stackoverflow/i.test(source), false, `hosted source ${name} still references Stack Overflow`);
  }
  assert.equal(existsSync(join(webSampleDir, "src", "hosted", "stackoverflow-signin.ts")), false);

  // The user script must be valid standalone JavaScript.
  const syntax = spawnSync(process.execPath, ["--check", join(publicDir, "user.js")], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  // The local app page and script keep their original behavior expectations.
  assert.ok(indexHtml.includes('<script type="module" src="/app.js"></script>'));
  assert.ok(indexHtml.includes('href="/styles.css"'));
  assert.ok(indexHtml.includes("Integrations"));
  assert.equal(indexHtml.includes("user.js"), false);
  assert.ok(appJs.includes("/api/connections"));
  assert.ok(appJs.includes("/api/tools/call"));
  assert.equal(appJs.includes("/api/user/"), false);

  // Vercel serves the hosted page at the deployment root and keeps the API rewrite.
  const vercel = JSON.parse(await readFile(join(webSampleDir, "vercel.json"), "utf8")) as {
    routes?: Array<{ src: string; dest: string }>;
  };
  const routes = vercel.routes ?? [];
  assert.ok(routes.some((route) => route.src === "^/$" && route.dest === "/user.html"));
  assert.ok(
    routes.some((route) => route.src === "^/api/user/(.*)$" && route.dest === "/api/user/[...path]"),
  );

  // Neutral naming: the hosted user surface never mentions the excluded role label.
  const forbidden = new RegExp(["ju", "dge"].join(""), "i");
  const hostedSources = await readdir(join(webSampleDir, "src", "hosted"));
  const hostedTests = (await readdir(join(webSampleDir, "test"))).filter(
    (name) => name.startsWith("hosted-") && name.endsWith(".test.ts"),
  );
  const neutralFiles = [
    join(publicDir, "user.html"),
    join(publicDir, "user.js"),
    join(publicDir, "user.css"),
    join(webSampleDir, "src", "vercel", "entry.ts"),
    ...hostedSources.map((name) => join(webSampleDir, "src", "hosted", name)),
    ...hostedTests.map((name) => join(webSampleDir, "test", name)),
  ];
  for (const file of neutralFiles) {
    const content = await readFile(file, "utf8");
    assert.equal(forbidden.test(content), false, `${file} contains the excluded role label`);
  }
});
