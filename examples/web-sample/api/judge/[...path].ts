import { createHostedStatelessJudgeHandler } from "../../src/hosted/stateless.ts";

function handlerForEnv(env: Record<string, string | undefined>): ((request: Request) => Promise<Response>) | Response {
  const origin = env.HOSTED_JUDGE_ORIGIN?.trim();
  if (origin === undefined || origin.length === 0) {
    const headers = new Headers();
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: "server_not_configured" }), { status: 500, headers });
  }
  try {
    return createHostedStatelessJudgeHandler({ origin, env });
  } catch {
    const headers = new Headers();
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: "server_not_configured" }), { status: 500, headers });
  }
}

export async function fetch(request: Request): Promise<Response> {
  const handler = handlerForEnv(process.env);
  if (handler instanceof Response) return handler;
  return await handler(request);
}

export default { fetch };
