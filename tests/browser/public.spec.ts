import { type Page, expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

import {
  type Document,
  articleAnchor,
  articles,
  kanji,
  serialize,
} from "../../src/domain/model";
import { validate } from "../../src/domain/validation";

const base = process.env.LAW_BASE_PATH ?? "/";
const publicURL = (path: string) => `http://127.0.0.1:3108${base}${path}`;
const publishedConstitution = (page: Page) =>
  page.evaluate(() =>
    window.__LAW_DATA__.documents.find((doc) => doc.id === "constitution")!,
  );

test("公開HTMLはJSなしで直接閲覧でき、編集APIを含まない", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(publicURL("laws/constitution/#art-member-duties"));
  await expect(
    page.getByRole("heading", {
      name: "コンピュータ研究会・WINC会則",
      level: 1,
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator("#art-member-duties")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "編集する", exact: true }),
  ).toHaveAttribute("href", `${base}edit/constitution/`);
  expect(await page.content()).not.toContain("X-Law-Token");
  await context.close();
});

test("条の固定リンクはJavaScriptなしで条文ごとの共有メタデータを返す", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const doc: Document = JSON.parse(
    await readFile(
      new URL("../../data/constitution.json", import.meta.url),
      "utf8",
    ),
  );
  const purpose = articles(doc).find((a) => a.anchor === "purpose")!;
  const activities = articles(doc).find((a) => a.anchor === "activities")!;
  const cases = [
    [
      purpose,
      `${purpose.paragraphs[0].text}\n2　${purpose.paragraphs[1].text}`,
    ],
    [
      activities,
      [
        activities.paragraphs[0].text,
        ...activities.paragraphs[0].items!.map(
          (item, i) => `${kanji(i + 1)}　${item.text}`,
        ),
      ].join("\n"),
    ],
  ] as const;
  for (const [article, description] of cases) {
    await page.goto(publicURL("laws/constitution/"));
    const anchor = articleAnchor(article);
    const articleUrl = publicURL(`laws/constitution/articles/${article.uuid}/`);
    await page.locator(`#${anchor} .permalink`).first().click();
    await expect(page).toHaveURL(`${articleUrl}#${anchor}`);
    await expect(page.locator(`#${anchor}`)).toBeInViewport();
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      "content",
      `${article.name}（${article.caption}）`,
    );
    await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute(
      "content",
      doc.title,
    );
    await expect(
      page.locator('meta[property="og:description"]'),
    ).toHaveAttribute("content", description);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      description,
    );
  }
  await context.close();
});

test("フラグメントなしの共有URLも該当する条を表示する", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(publicURL("laws/constitution/"));
  const link = await page
    .locator("#art-member-duties .permalink")
    .first()
    .getAttribute("href");
  const sharedURL = new URL(link!, page.url());
  sharedURL.hash = "";
  await page.goto(sharedURL.toString());
  await expect(page.locator("#art-member-duties")).toBeInViewport();
  expect(errors).toEqual([]);
});

test("公開ページのbase path・hydration・Git履歴が動く", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(publicURL("laws/constitution/"));
  await page.getByRole("link", { name: "変更履歴", exact: true }).click();
  await expect(page).toHaveURL(publicURL("history/constitution/"));
  const revisions = await page.evaluate(
    () => window.__LAW_DATA__.histories?.constitution ?? [],
  );
  await expect(page.locator(".revision")).toHaveCount(revisions.length + 1);
  if (revisions.length) {
    await page.locator(".revision").nth(1).click();
    await expect(page.locator(".historic-title")).toBeVisible();
    await page.getByRole("tab", { name: "条文比較", exact: true }).click();
    await expect(page.getByRole("table", { name: "新旧対照表" })).toBeVisible();
  } else {
    await expect(page.getByText("履歴なし", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "条文比較", exact: true }),
    ).toBeDisabled();
  }
  const body = revisions.length
    ? page.getByRole("table", { name: "新旧対照表" })
    : page.locator(".document-text");
  const contents = page.getByRole("navigation", {
    name: "文書の目次",
    exact: true,
  });
  await contents.locator('a[href="#art-amendment"]').click();
  await expect(page).toHaveURL(/#art-amendment$/);
  await expect
    .poll(() => page.locator("#reader-scroll").evaluate((e) => e.scrollTop))
    .toBeGreaterThan(100);
  const amendment = body.locator("#art-amendment");
  await expect(amendment).toBeVisible();
  await contents.getByRole("button", { name: "全非表示", exact: true }).click();
  await expect(amendment).not.toBeVisible();
  await contents.getByRole("button", { name: "全表示", exact: true }).click();
  await expect(amendment).toBeVisible();
  await page.reload();
  await expect(body).toBeVisible();
  expect(errors).toEqual([]);
});

test("公開ページで編集したJSONをダウンロードでき、公開中の本文は変わらない", async ({
  page,
}) => {
  const errors: string[] = [];
  const apiRequests: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      apiRequests.push(request.url());
  });
  await page.goto(publicURL("laws/constitution/"));
  const original = await publishedConstitution(page);
  await page.getByRole("link", { name: "編集する", exact: true }).click();
  await expect(page).toHaveURL(publicURL("edit/constitution/"));
  const text = page.getByRole("textbox", {
    name: "第一条 第1項の本文",
    exact: true,
  });
  const body = await text.inputValue();
  await text.fill(body + "公開版の編集テスト。");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(text).toHaveValue(body);
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(text).toHaveValue(body + "公開版の編集テスト。");
  const downloadButton = page.getByRole("button", {
    name: "JSONをダウンロード",
    exact: true,
  });
  const pendingDownload = page.waitForEvent("download");
  await downloadButton.click();
  const download = await pendingDownload;
  expect(download.suggestedFilename()).toBe("constitution.json");
  const downloaded = await readFile((await download.path())!, "utf8");
  const expected = structuredClone(original);
  articles(expected)[0].paragraphs[0].text = body + "公開版の編集テスト。";
  expect(downloaded).toBe(serialize(expected));
  expect(validate(JSON.parse(downloaded))).toEqual([]);
  await expect(
    page.getByText("ダウンロード済み", { exact: true }),
  ).toBeVisible();
  await expect(downloadButton).toBeDisabled();
  await expect(page.locator(".changes")).toContainText("公開版の編集テスト");
  await page.getByRole("button", { name: "新旧対照表", exact: true }).click();
  await expect(page.getByRole("table", { name: "新旧対照表" })).toContainText(
    "公開版の編集テスト",
  );
  await page.getByRole("link", { name: "閲覧に戻る", exact: true }).click();
  await expect(page.locator("#art-name")).not.toContainText(
    "公開版の編集テスト",
  );
  expect(await publishedConstitution(page)).toEqual(original);
  await page.goto(publicURL("edit/constitution/"));
  await expect(text).toHaveValue(body + "公開版の編集テスト。");
  await expect(
    page.getByText("ダウンロード済み", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(text).toHaveValue(body + "公開版の編集テスト。");
  expect(apiRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test("公開ページで新規作成し、入力の検証後にショートカットでもダウンロードできる", async ({
  page,
}) => {
  const errors: string[] = [];
  const downloads: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("download", (download) =>
    downloads.push(download.suggestedFilename()),
  );
  await page.goto(publicURL("new/"));
  await page.getByLabel("文書ID", { exact: true }).fill("public-notice");
  await page.getByLabel("題名", { exact: true }).fill("公開版の新規公示");
  await page.getByLabel("種別", { exact: true }).selectOption("執行部公示");
  await page.getByRole("radio", { name: /単一の文字列/ }).check();
  await page.getByRole("button", { name: "本文の編集へ", exact: true }).click();
  const downloadButton = page.getByRole("button", {
    name: "JSONをダウンロード",
    exact: true,
  });
  await expect(downloadButton).toBeDisabled();
  await expect(page.locator(".diagnostics")).toContainText(
    "本文を入力してください。",
  );
  await page.keyboard.press("ControlOrMeta+s");
  await page
    .getByRole("textbox", { name: "本文", exact: true })
    .fill("公示本文です。\n改行も保持します。");
  await expect(downloadButton).toBeEnabled();
  const pendingDownload = page.waitForEvent("download");
  await page.keyboard.press("ControlOrMeta+s");
  const download = await pendingDownload;
  const downloaded = JSON.parse(
    await readFile((await download.path())!, "utf8"),
  );
  expect(downloaded).toMatchObject({
    id: "public-notice",
    title: "公開版の新規公示",
    kind: "執行部公示",
    body: "公示本文です。\n改行も保持します。",
  });
  expect(validate(downloaded)).toEqual([]);
  expect(downloads).toEqual(["public-notice.json"]);
  await expect(
    page.getByText("ダウンロード済み", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "本文", exact: true })
    .fill("再編集した本文です。");
  await expect(
    page.getByText("未ダウンロードの変更あり", { exact: true }),
  ).toBeVisible();
  await expect(downloadButton).toBeEnabled();
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "本文", exact: true }),
  ).toHaveValue("再編集した本文です。");
  await expect(downloadButton).toBeEnabled();
  expect(errors).toEqual([]);
});

test("公開ページで編集途中の空欄も別のタブで復元する", async ({ page }) => {
  await page.goto(publicURL("edit/constitution/"));
  const text = page.getByRole("textbox", {
    name: "第一条 第1項の本文",
    exact: true,
  });
  await text.fill("");
  await expect(
    page.getByText("ブラウザに自動保存済み", { exact: true }),
  ).toBeVisible();
  const next = await page.context().newPage();
  await next.goto(publicURL("edit/constitution/"));
  await expect(
    next.getByRole("textbox", { name: "第一条 第1項の本文", exact: true }),
  ).toHaveValue("");
  await expect(
    next.getByRole("button", { name: "JSONをダウンロード", exact: true }),
  ).toBeDisabled();
  await expect(next.locator(".diagnostics")).toContainText(
    "本文を入力してください。",
  );
  await next.close();
});

test("公開ページでJSONを検証して読み込み、差分を確認しながら編集を続ける", async ({
  page,
}) => {
  const apiRequests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      apiRequests.push(request.url());
  });
  await page.goto(publicURL(""));
  const original = await publishedConstitution(page);
  await page.getByRole("link", { name: "JSONから編集", exact: true }).click();
  const upload = page.getByLabel("編集済みJSON", { exact: true });
  for (const contents of ["{", JSON.stringify({ id: "invalid" })]) {
    await upload.setInputFiles({
      name: "invalid.json",
      mimeType: "application/json",
      buffer: Buffer.from(contents),
    });
    await expect(page.getByRole("alert")).toContainText(
      "JSONを読み込めません。",
    );
    await expect(upload).toBeVisible();
  }
  const edited = structuredClone(original);
  articles(edited)[0].paragraphs[0].text = "アップロードから編集を再開。";
  await upload.setInputFiles({
    name: "renamed.json",
    mimeType: "application/json",
    buffer: Buffer.from(serialize(edited)),
  });
  const text = page.getByRole("textbox", {
    name: "第一条 第1項の本文",
    exact: true,
  });
  await expect(text).toHaveValue("アップロードから編集を再開。");
  await expect(page.locator(".changes")).toContainText("編集を再開");
  await page.reload();
  await expect(text).toHaveValue("アップロードから編集を再開。");
  await text.fill("アップロード後に追加編集。");
  const pending = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "JSONをダウンロード", exact: true })
    .click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe(`${original.id}.json`);
  articles(edited)[0].paragraphs[0].text = "アップロード後に追加編集。";
  expect(await readFile((await download.path())!, "utf8")).toBe(
    serialize(edited),
  );
  await page.getByRole("link", { name: "閲覧に戻る", exact: true }).click();
  expect(await publishedConstitution(page)).toEqual(original);
  expect(apiRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test("公開ページで新規文書のJSONとUUIDなしのJSONも編集できる", async ({
  page,
}) => {
  await page.goto(publicURL("new/?import=1"));
  await page.getByLabel("編集済みJSON", { exact: true }).setInputFiles({
    name: "notice.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        id: "imported-notice",
        title: "読み込んだ公示",
        kind: "執行部公示",
        status: "active",
        body: "新規の公示本文。",
      }),
    ),
  });
  const body = page.getByRole("textbox", { name: "本文", exact: true });
  await expect(body).toHaveValue("新規の公示本文。");
  await expect(page.locator(".diagnostics")).toBeEmpty();
  await body.fill("");
  await page.reload();
  await expect(body).toHaveValue("");
  await page
    .getByRole("link", { name: "別の文書を新規作成", exact: true })
    .click();
  await expect(page.getByLabel("文書ID", { exact: true })).toBeVisible();
});

test("ブラウザの自動保存が使えなくても編集とダウンロードは継続できる", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    };
  });
  await page.goto(publicURL("edit/constitution/"));
  await page
    .getByRole("textbox", { name: "第一条 第1項の本文", exact: true })
    .fill("保存容量不足時の本文。");
  await expect(page.getByRole("alert")).toContainText(
    "ブラウザへの自動保存に失敗しました。",
  );
  const pending = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "JSONをダウンロード", exact: true })
    .click();
  expect((await pending).suggestedFilename()).toBe("constitution.json");
});
