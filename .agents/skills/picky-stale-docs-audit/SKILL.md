---
name: picky-stale-docs-audit
description: Picky 저장소의 문서·스킬·코드 주석에서 현재 코드와 맞지 않는 낡은 내용을 일괄로 찾아 검증하고 고칠 목록을 만들 때 사용한다.
---

# Picky Stale Docs Audit

문서와 주석이 코드보다 늦게 따라오는 곳을 저장소 단위로 찾는 절차다. 결과물은 **확인된 수정 목록**이다. 이 절차 안에서는 파일을 고치지 않는다. 수정은 마지막에 따로 맡긴다.

한두 문서를 확인하는 일이면 이 스킬을 쓰지 않는다. 직접 읽고 고친다.

```mermaid
flowchart LR
  P[범위·영역 나누기] --> S[searcher N개<br/>후보 + 근거]
  S --> M[메인: 중복 제거<br/>직접 확인할 것 확인]
  M --> V[verifier 3개 안팎<br/>처음부터 재확인]
  V --> R[사용자 보고<br/>우선순위별 목록]
  R -->|사용자가 고르면| F[Pickle 위임<br/>새 워크트리]
```

아래 명령은 저장소 루트에서 실행한다. 이 스킬 디렉터리에서 `../../..`가 저장소 루트다.

## 0. 준비

1. `git status -sb`, `git log -1 --format='%h %ad' --date=short`로 기준 HEAD를 기록한다. 지시문에 이 HEAD를 적는다.
2. 작업 디렉터리를 만든다: `AUDIT_DIR="/tmp/picky-stale-$(date +%Y%m%d-%H%M)"`.
3. [searcher-task.md](references/searcher-task.md)를 `$AUDIT_DIR/common.md`로 복사하고 HEAD만 채운다.

## 1. 영역 나누기

searcher 하나가 끝까지 읽을 수 있게 나눈다. 기본 분할(7개)은 다음과 같다. 사용자가 범위를 좁히면 해당 영역만 띄운다.

| # | 영역 | 특히 볼 것 |
| --- | --- | --- |
| 1 | `AGENTS.md`(Working rules, Validation, Architecture invariants, Checks) | 경로·심볼·명령 존재, 불변식이 지금 코드와 맞는지, 검사 이름이 `scripts/pre-push-checks.sh`에 있는지 |
| 2 | `docs/build-and-test.md`, `scripts/check-architecture-rules.js`의 오류 메시지 | Xcode 핀과 `scripts/lib/pinned-toolchain.sh`, DerivedData 경로, 가드 메시지가 가리키는 파일·심볼이 있는지 |
| 3 | `ARCHITECTURE.md`, `README*`, `CONTRIBUTING*`, `SECURITY.md`, `picky-backend/README.md` | 프로세스 구조, 포트, Host와 primary의 역할, 파일 지도 |
| 4 | `runbook/*.md`, `.agents/skills/**/SKILL.md` | 스크립트·플래그·훅·커밋 해시가 실제로 있는지 |
| 5 | 진행 상태 문서(`docs/host-*`, `per-pickle-daemon-topology`, `multi-platform-plan`, `harness-upgrade-plan`, `test-desktop-isolation`, `perf-profiling`, `release-readiness-checklist` 등) | 상태 표, 헤더의 "상태/갱신", 체크리스트 |
| 6 | 기능 문서(`vault-*`, `meeting-*`, `inbox-plan`, `memory-dreaming`, `connectors`, `remote-*`, `user-manual` 등) | CLI·도구·설정 키·기본값, 이름 변경(예: 우편함→수신함) |
| 7 | `pi-skills/**`, `pi-extensions/**`, `design/*.md`, 코드 주석 | 스킬의 CLI 명령과 `agentd/src/cli*` 등록 명령 비교, 삭제된 파일을 가리키는 주석 |

문서가 크게 늘었으면 영역을 더 쪼갠다. subagent batch 한 번에는 run을 12개까지 넣는다.

## 2. searcher 띄우기

```text
subagent batch --main --agent searcher --task "Read $AUDIT_DIR/common.md and follow it. Your area: <영역 설명과 특히 볼 것>." ...
```

- 읽기 전용 작업이라 `--main`이어도 충돌하지 않는다. searcher에게 파일을 쓰게 하지 않는다. 결과는 답장으로 받는다.
- 띄운 뒤 상태를 폴링하지 않는다.

## 3. 후보 모으기 (메인)

1. 답장에서 후보만 뽑아 중복을 합친다. 여러 searcher가 같은 줄을 짚었으면 하나로 합치고 근거를 모은다.
2. 저장소 밖 사실은 메인이 직접 확인한다. 예: 저장소 공개 여부는 `gh repo view --json visibility`. searcher는 이것을 git만으로 판단할 수 없다.
3. 후보를 영역이 겹치지 않게 3묶음 안팎으로 나눠 `$AUDIT_DIR/candidates-<묶음>.md`에 쓴다. 각 후보에는 ID, 위치, searcher가 든 근거, 확인할 질문을 적는다.

## 4. verifier로 재확인

```text
subagent batch --isolated --agent verifier --task "Read <skill>/references/verifier-task.md and follow it for every candidate in $AUDIT_DIR/candidates-AB.md." ...
```

지시문 전문은 [verifier-task.md](references/verifier-task.md)에 있다. 판정은 CONFIRMED, PARTIAL, REJECTED, NEEDS-USER 네 가지다.

searcher 후보의 상당수는 다시 보면 낡은 것이 아니다. 자주 나오는 기각 사유는 다음과 같다.

- 문서가 날짜 붙은 스냅샷이나 기록 절이라고 스스로 밝힌다(점검 시점 기준 줄 번호, "2026-07-14 기준" 수치).
- 문서 머리말이 옛 이름을 일부러 남긴다고 밝힌다.
- 문장의 범위가 앞 문장에서 이미 좁혀져 있다.
- 다른 절이 다른 단계를 다룬다(1단계 범위와 2단계 구현).
- 헤더 날짜가 실제로는 맞다(마지막 커밋이 날짜만 고친 커밋).

반대로 verifier는 같은 원인으로 낡은 곳을 근처에서 더 찾곤 한다. 그것도 목록에 넣는다.

## 5. 보고

사용자에게 다음 순서로 짧게 보고한다. 파일은 고치지 않았다고 적는다.

1. 집계: 후보 수, 판정별 수, 같은 원인으로 추가로 찾은 수
2. **높음**: 에이전트나 사용자를 반대로 이끄는 내용(기본값, 프로세스 소유, 도구 가능 여부)
3. **중간**: 없는 파일을 가리키는 지도, 없는 로그 이벤트, 지난 절차
4. **낮음**: 날짜, 이름 표기, 주석 경로
5. **결정 필요**: 공개 URL이 바뀌거나 정책이 걸린 것(예: 저장소 공개 여부, 매뉴얼 제목과 앵커)
6. **기각**: 왜 낡지 않았는지 한 줄씩

각 항목에는 `파일:줄`, 무엇으로 바꿀지, 근거(커밋 해시나 코드 위치)를 적는다.

## 6. 수정 맡기기

사용자가 고치라고 하면 `picky-pickle-delegation` 스킬로 Pickle에 맡긴다.

- 지시서에는 CONFIRMED와 PARTIAL 항목을 우선순위별로 번호 매겨 근거와 함께 옮긴다. 결정 필요 항목과 기각 항목은 "하지 말 것"에 따로 적는다.
- 문서만 바뀌면 diff와 링크·경로 존재로 검증하라고 적는다. 사용자 문구나 테스트가 걸린 항목만 해당 테스트를 돌리게 한다.
- 커밋 Origin 문단에 감사 날짜와 절차(searcher fan-out, verifier re-check)를 적게 한다.

## 금지

- searcher와 verifier에게 파일 수정을 맡기지 않는다.
- verifier의 REJECTED를 메인이 근거 없이 뒤집지 않는다.
- 결정 필요 항목을 임의로 고치지 않는다.
- 빌드·전체 테스트를 감사 과정에서 돌리지 않는다.
