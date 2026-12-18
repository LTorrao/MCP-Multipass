import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Multipass } from "../../packages/sdk-js/src/index.ts";
import { TokenVault } from "../../packages/token-vault/src/index.ts";
import { customServerPath, startSpawnedServer } from "../scripts/support/servers.ts";

test("custom MCP server exposes blog posts and todo tasks toolsets", async () => {
  const custom = await startSpawnedServer(customServerPath);
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-integration-toolsets-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const multipass = new Multipass({ appName: "Integration Toolsets", vault, env: {} });
    const connectionId = await multipass.connect({ url: `${custom.baseUrl}/mcp` });

    const toolNames = (await multipass.tools.list(connectionId)).map((tool) => tool.name);
    for (const expected of ["posts_list", "posts_get", "tasks_list", "tasks_create", "tasks_update", "tasks_delete"]) {
      assert.ok(toolNames.includes(expected), `missing tool ${expected}`);
    }

    const postsResult = await multipass.tools.call(connectionId, "posts_list", {});
    assert.equal(postsResult.isError, undefined);
    const posts = JSON.parse(String(postsResult.content?.[0]?.text));
    assert.ok(Array.isArray(posts) && posts.length >= 3, "expected at least 3 posts");
    for (const post of posts) {
      assert.equal(typeof post.id, "string");
      assert.equal(typeof post.title, "string");
      assert.equal(typeof post.date, "string");
      assert.equal(typeof post.summary, "string");
    }
    const postId = posts[0].id;
    const postResult = await multipass.tools.call(connectionId, "posts_get", { id: postId });
    assert.equal(postResult.isError, undefined);
    const post = JSON.parse(String(postResult.content?.[0]?.text));
    assert.equal(post.id, postId);
    assert.ok(typeof post.body === "string" && post.body.length > 0, "post body missing");
    const missingPost = await multipass.tools.call(connectionId, "posts_get", { id: "no-such-post" });
    assert.equal(missingPost.isError, true);

    const emptyList = await multipass.tools.call(connectionId, "tasks_list", {});
    assert.deepEqual(JSON.parse(String(emptyList.content?.[0]?.text)), []);

    const invalidCreate = await multipass.tools.call(connectionId, "tasks_create", { title: "   " });
    assert.equal(invalidCreate.isError, true);

    const created = await multipass.tools.call(connectionId, "tasks_create", { title: "Buy milk", notes: "2 liters" });
    assert.equal(created.isError, undefined);
    const task = JSON.parse(String(created.content?.[0]?.text));
    assert.equal(typeof task.id, "string");
    assert.equal(task.title, "Buy milk");
    assert.equal(task.notes, "2 liters");
    assert.equal(task.done, false);

    const listed = await multipass.tools.call(connectionId, "tasks_list", {});
    assert.equal(JSON.parse(String(listed.content?.[0]?.text)).length, 1);

    const updated = await multipass.tools.call(connectionId, "tasks_update", { id: task.id, done: true });
    assert.equal(updated.isError, undefined);
    const doneTask = JSON.parse(String(updated.content?.[0]?.text));
    assert.equal(doneTask.done, true);
    assert.equal(doneTask.title, "Buy milk");

    const doneOnly = await multipass.tools.call(connectionId, "tasks_list", { status: "done" });
    assert.equal(JSON.parse(String(doneOnly.content?.[0]?.text)).length, 1);
    const openOnly = await multipass.tools.call(connectionId, "tasks_list", { status: "open" });
    assert.equal(JSON.parse(String(openOnly.content?.[0]?.text)).length, 0);

    const missingUpdate = await multipass.tools.call(connectionId, "tasks_update", { id: "no-such-task", done: true });
    assert.equal(missingUpdate.isError, true);

    const deleted = await multipass.tools.call(connectionId, "tasks_delete", { id: task.id });
    assert.equal(deleted.isError, undefined);
    const afterDelete = await multipass.tools.call(connectionId, "tasks_list", {});
    assert.equal(JSON.parse(String(afterDelete.content?.[0]?.text)).length, 0);
    const missingDelete = await multipass.tools.call(connectionId, "tasks_delete", { id: task.id });
    assert.equal(missingDelete.isError, true);
  } finally {
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
