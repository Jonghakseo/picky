---
name: picky-test-audit
description: Picky 저장소 전체나 일부 경로의 기존 테스트를 일괄 검수해서 불필요한 테스트를 찾아 지울 때 사용한다. searcher가 후보를 찾고, reviewer가 검증하고, worker가 삭제하는 병렬 파이프라인이다.
---

# Picky Test Audit

기존 테스트를 대량으로 검수하고 정리하는 절차다. 판정 기준은 [불필요한 테스트 판정 매뉴얼](../test-writing-guidelines/references/unnecessary-test-audit.md) 하나뿐이다. 이 스킬은 판정을 여러 subagent에 나눠 맡기고, 오판을 걸러 내고, 안전하게 지우는 운영 절차만 담는다.

테스트 한두 개를 판정하는 일이라면 이 스킬을 쓰지 않는다. 매뉴얼을 직접 적용한다.

## 파이프라인

```mermaid
flowchart LR
  B[make-batches.sh] --> S[searcher N개<br/>report-NN.md]
  S --> R[reviewer<br/>verdict-X.md]
  R -->|승인| W[worker<br/>삭제·정리]
  R -->|기각| K[유지]
  W --> V[최종 빌드·diff 확인]
  V --> C[picky-commit]
```

이 스킬 디렉터리에서 `../../..`가 저장소 루트다. 아래 명령은 모두 저장소 루트에서 실행한다.

## 0. 준비

1. `git status --short`로 작업 트리를 확인한다. 이 작업과 무관한 변경이 있으면 기록해 두고, 나중에 stage할 때 빼낸다.
2. 범위를 정한다. 사용자가 경로를 지정하지 않았다면 저장소 전체를 대상으로 한다.
3. 배치를 만든다.

   ```bash
   AUDIT_DIR="/tmp/picky-audit-$(date +%Y%m%d-%H%M)"
   .agents/skills/picky-test-audit/scripts/make-batches.sh "$AUDIT_DIR" 6500 [path-prefix...]
   ```

   - 대상: agentd·web vitest, lint `*.rule-test.ts`, `PickyTests`, `Packages/*/Tests`, `scripts/tests`, `.agents/skills/*/tests`
   - 제외: `agentd/vendor`(외부에서 가져온 코드)와 `Fixtures`
   - 6500줄은 searcher 하나가 끝까지 읽을 수 있는 분량이다. 이보다 큰 파일 하나(예: `session-supervisor.test.ts`)는 그 자체로 한 배치가 된다.

## 1. searcher로 후보 찾기

배치 하나에 searcher를 하나씩 붙인다. subagent batch 한 번에는 **run을 최대 12개**까지만 넣을 수 있으므로 12개씩 나눠서 연속으로 띄운다. 띄운 뒤에는 상태를 폴링하지 않는다.

```text
subagent batch --isolated --agent searcher --task "Read .agents/skills/picky-test-audit/references/searcher-task.md and follow it exactly. AUDIT_DIR=<dir>. Batch NN=01: file list <dir>/batch-01.txt, report <dir>/report-01.md." ...
```

지시문 전문은 [searcher-task.md](references/searcher-task.md)에 있다. 완료 알림을 기다리지 않고, 끝난 배치부터 바로 다음 단계로 넘긴다.

후보는 이렇게 추출한다.

```bash
for f in "$AUDIT_DIR"/report-*.md; do echo "== $f"; awk '/^## 삭제/{p=1} /^## 보강/{p=0} p' "$f" | grep -E '^- `'; done
```

## 2. reviewer로 검증하기

후보가 있는 report를 묶어서 reviewer에게 맡긴다. 한 reviewer에게는 후보 3~7건 정도를 준다. report마다 verdict ID(A, B, ...)를 붙인다.

```text
subagent batch --isolated --agent reviewer --task "Read .agents/skills/picky-test-audit/references/reviewer-task.md and follow it exactly. AUDIT_DIR=<dir>. Verdict ID A. Reports: <dir>/report-01.md <dir>/report-02.md. Write <dir>/verdict-A.md." ...
```

지시문 전문은 [reviewer-task.md](references/reviewer-task.md)에 있다.

- 기각된 항목은 다시 다투지 않는다. 의심스러우면 기각하는 것이 매뉴얼의 기본값이다.
- 조건부로 승인된 항목은 메인 에이전트가 하나를 골라 worker 지시에 명시한다. 예를 들어 타깃을 통째로 제거할지 placeholder를 남길지 같은 선택이다. 고른 쪽은 단순하게 지우는 방향을 우선한다.

## 3. worker로 적용하기

승인된 항목은 추가로 검수하지 않고 worker에게 넘긴다. 지시문 전문은 [worker-task.md](references/worker-task.md)에 있다.

```text
subagent run worker --isolated -- Read .agents/skills/picky-test-audit/references/worker-task.md and follow it. Verdicts: <dir>/verdict-A.md ... xcodebuild: allowed|forbidden.
```

- 파일이 겹치지 않으면 verdict 묶음마다 worker를 병렬로 띄워도 된다. 같은 파일을 두 worker에게 동시에 맡기지 않는다.
- **xcodebuild는 worker 하나만 돌린다.** 나머지 worker에게는 `xcodebuild: forbidden`을 준다. 공유 DerivedData 경로에서 작업이 동시에 돌면 안 된다.

## 4. 최종 확인

worker가 보고한 개수를 그대로 믿지 않는다. 이전 실행에서 18건을 지우고 "19건"이라고 보고한 사례가 있었다. 직접 확인한다.

```bash
git status --short
git diff --shortstat
git diff -U0 -- PickyTests agentd scripts | grep -cE '^-\s*(it|test)\(|^-\s*@Test|^-\s*func test|^-\s*def test_'
```

- 집계는 verdict 승인 수와 맞아야 한다. suite를 통째로 지웠거나 이름만 바꾼 항목이 있으면 그만큼 차이가 난다.
- 마지막 Swift 편집이 worker의 빌드보다 늦게 끝났을 수 있다. 그럴 때는 [worker-task.md](references/worker-task.md)의 `build-for-testing` 명령(Xcode 27.1, 공유 `AgentDD`)을 한 번 더 돌린다. 증분 빌드라서 빠르다.
- `xcodebuild test`는 돌리지 않는다. 테스트를 지우면 커버리지가 줄어들 뿐이어서, 남은 테스트가 통과해도 삭제가 정당하다는 증거가 되지 않는다. 정당성의 근거는 verdict 문장이다.
- 검수 도중 다른 커밋으로 새로 들어온 테스트 파일이 있으면 보고서에 "미검수"로 남긴다.

## 5. 커밋과 보고

`picky-commit` 스킬을 따른다. 매뉴얼 변경이 함께 있으면 매뉴얼 커밋과 테스트 삭제 커밋을 나눈다. 삭제 커밋의 본문에는 다음을 적는다.

- 감사 범위
- 후보 수, 기각 수와 기각 유형
- 삭제 유형(D번호별)
- 실행한 검증과 실행하지 않은 검증

사용자에게는 다음을 짧게 보고한다.

- 삭제 건수와 줄 수
- 기각 건수
- 검증 결과
- 범위 밖이라 남긴 것: report의 "보강 권장", "프로덕션 dead code 의심", 미검수 파일. 위치는 `AUDIT_DIR`이다.

## 금지

- searcher나 reviewer에게 파일 수정 권한이 필요한 일을 맡기지 않는다.
- worker가 판정을 뒤집거나 새 후보를 지우게 하지 않는다.
- 프로덕션 dead code는 이 절차에서 지우지 않는다. 보고만 한다.
- `git add -A`를 쓰지 않는다. push하지 않는다.
