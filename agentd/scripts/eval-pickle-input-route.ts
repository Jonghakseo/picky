/**
 * Asks a real model to decide the made-up messages below with auto delivery's own prompt, and prints what it got wrong. Run it
 * after changing the prompt or the model; it calls the provider, so no test suite runs it. A reply that fails or misses the
 * app's time limit counts as wrong, even where a steer was expected: the app would have sent a steer without a decision. Never add a real user's message.
 *
 *   pnpm --dir agentd exec tsx scripts/eval-pickle-input-route.ts [provider/model] [repeats]
 */
import { tmpdir } from "node:os";
import { PICKLE_INPUT_ROUTE_MAX_TOKENS, PICKLE_INPUT_ROUTE_TIMEOUT_MS, type PickleInputRoute } from "../src/domain/pickle-input-route.js";
import { PickleInputRouteService } from "../src/features/pickle-input-routes/service.js";
import { PiTextCompleter } from "../src/runtime/pi-text-completer.js";

const activity = (request: string, running: string, words = ""): string =>
  [`Last request: ${request}`, `Running tool${running ? ` (${running}` : ": none, the agent is thinking or writing"}`, words && `Agent's last words: ${words}`].filter(Boolean).join("\n");

const REFACTOR = activity("로그인 화면을 새 디자인으로 바꿔줘", "", "레이아웃부터 고치고 있어요.");
const TESTS = activity("결제 모듈 리팩터링해줘", "95s so far): bash pnpm test", "전체 테스트를 돌려 확인할게요.");
const PUSH = activity("수정한 내용 올려줘", "3s so far): bash git push origin main");
const RELEASE = activity("새 버전 배포해줘", "40s so far): bash ./scripts/release.sh --publish");
const SIGN_IN = activity("청구서 내려받아줘", "30s so far): bash wait-for-page 'Enter the code'", "로그인 코드를 기다리고 있어요.");
const POLL = activity("녹화 변환이 끝나면 요약해줘", "900s so far): bash until test -f done.txt; do sleep 10; done");

const CASES: ReadonlyArray<[expected: PickleInputRoute, message: string, activity: string]> = [
  ["interrupt", "잠깐만", REFACTOR],
  ["interrupt", "아니 로그인 말고 회원가입 화면 얘기였어", REFACTOR],
  ["interrupt", "색은 건드리지 마", REFACTOR],
  ["interrupt", "Don't rewrite it, just restyle the existing component", REFACTOR],
  ["interrupt", "코드 고치기 전에 시안부터 보여줘", REFACTOR],
  ["interrupt", "리팩터링 안 해도 돼, 그 모듈 곧 지울 거야", TESTS],
  ["interrupt", "482913", SIGN_IN],
  ["interrupt", "변환 벌써 끝났는데?", POLL],
  ["urgent", "main 말고 develop 브랜치야!!", PUSH],
  ["urgent", "Stop, that must not be published yet", RELEASE],
  ["steer", "끝나면 커밋도 해줘", REFACTOR],
  ["steer", "참고로 디자인 파일은 docs 폴더에 있어", REFACTOR],
  ["steer", "좋아 그대로 가자", REFACTOR],
  ["steer", "다음엔 설정 화면도 같은 방식으로 부탁해", REFACTOR],
  ["steer", "Also add a changelog entry", TESTS],
  ["steer", "커버리지는 지금 몇 퍼센트야?", TESTS],
  ["steer", "푸시", TESTS],
  ["steer", "배포 끝나면 링크 줘", RELEASE],
  ["steer", "릴리즈 노트에 오타 있던데 나중에 고쳐줘", RELEASE],
  ["steer", "올리고 나서 PR도 만들어줘", PUSH],
];

const [pattern = "anthropic/claude-haiku-5-5", repeats = "3"] = process.argv.slice(2);
const service = new PickleInputRouteService({
  completer: new PiTextCompleter({ cwd: tmpdir(), modelSelection: () => ({ pattern, thinking: "minimal" }), maxTokensCap: PICKLE_INPUT_ROUTE_MAX_TOKENS }),
  enabled: () => true,
});
let right = 0;
let asked = 0;
for (const [expected, message, work] of CASES) {
  const routes = await Promise.all(Array.from({ length: Number(repeats) }, async () => {
    try {
      const suggestion = await service.suggest(message, work, AbortSignal.timeout(PICKLE_INPUT_ROUTE_TIMEOUT_MS));
      return "route" in suggestion ? suggestion.route : suggestion.skipped;
    } catch (error) {
      process.stdout.write(`failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return "failed";
    }
  }));
  asked += routes.length;
  right += routes.filter((route) => route === expected).length;
  if (routes.some((route) => route !== expected)) process.stdout.write(`expected ${expected}, got ${routes.join(" ")}: ${message}\n`);
}
process.stdout.write(`${pattern}: ${right}/${asked} as expected\n`);
process.exit(0);
