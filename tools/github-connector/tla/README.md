# GitHub PR 자동 관리 TLA+ 모델

[`docs/github-connector-plan.md`](../../../docs/github-connector-plan.md) 11.11의 검사 도구다. 제품 코드가 아니다.

```bash
tools/github-connector/tla/run.sh   # TLA_JAR로 tla2tools.jar 위치를 바꿀 수 있다. 결과는 /private/tmp/github-connector-tla
```

두 모델을 `MODE` 상수로 두 번 돈다. `old`는 2026-11-12 이전 코드이고 반례가 나와야 한다. `fixed`는 지금 코드이고 위반이 없어야 한다. TLC는 처음 깨진 불변식에서 멈추므로 `run.sh`가 불변식마다 따로 돌린다.

- `PrAutoPolicy.tla`: `agentd/src/host/github/pr-activity-policy.ts`. 한 PR의 기록과 GitHub의 실제 상태(사람의 리뷰·승인, head 커밋, CI의 실행·통과·실패·재실행), 사용자의 켜기·끄기·GitHub에서 열기·맡기기. 읽기와 넘기기는 한 스텝이다.
  - `InvNoStall`: 자동 관리가 돌고 더 일어날 일이 없으면, Pickle은 사람의 이벤트와 끝난 CI 결과를 모두 본 상태다. `old`는 켜기 전에 온 승인과 통과를 넘기지 않고, 작업이 도는 중에 깨어난 Pickle에게 그 끝을 알리지 않는다.
  - `InvNoBadMsg`: 넘긴 메시지가 "CI 실패"와 "CI 통과"를 함께 말하지 않고, 마지막으로 읽은 CI와 어긋나지 않는다.
  - `InvBatchWindow`: 보낼 것이 없던 상태에서 온 리뷰는 2분 묶음 창을 새로 연다. `old`는 5번 멈춘 CI 실패가 있으면 창 없이 바로 보낸다.
  - `MODE = "standing"`은 "켤 때 서 있는 것을 넘긴다"만 고친 중간 단계다. 나머지 불변식이 여전히 깨지는 것을 보여 준다.
  - `InvNoStallConflict`: 자동 관리가 돌고 더 일어날 일이 없는데 PR이 기준 브랜치와 충돌하면, Pickle은 그 충돌을 안다(메시지로 들었거나, 충돌 중에 깨어나 PR을 읽었다). `conflict1`은 꺼져 있던 사이에 사용자가 닫은 충돌의 기억이 남아, 다시 켠 뒤의 충돌을 넘기지 않는다.
  - `InvNoStaleConflict`: 자동으로 넘긴 "충돌"은 Host가 마지막으로 읽은 head의 것이고, 그 읽기에서 풀린 것이 아니다. `conflict1`은 충돌을 올린 뒤 push된 새 head를 GitHub가 아직 계산하는 동안(`UNKNOWN`) 지난 head의 충돌을 넘긴다.
  - 충돌은 `PrAutoConflict.cfg`로 따로 돈다(`WITH_MERGE = TRUE`, 이벤트 1개, 재실행 없음, 기준 브랜치 이동 2번). 원래 범위에 병합 상태를 더하면 불변식 하나에 상태가 8천7백만 개를 넘어서다. `PrAutoPolicy.cfg`는 병합 상태를 늘 clean으로 두고 CI·리뷰 불변식을 원래 범위로 검사한다.
  - `MODE = "conflict1"`은 충돌을 처음 넣은 커밋(`5f8f725f6`)이다. 나머지는 `fixed`와 같다.
- `PrAutoRaces.tla`: `agentd/src/host/github/follow-service.ts`의 await 사이 경쟁. GitHub 읽기, 자동 넘기기, 사용자가 누른 맡기기, 정리가 각각 "읽고, 기다리고, 저장"으로 나뉘고 그 사이에 켜기·끄기·연결 끊기가 끼어든다. `old`는 기다리기 전에 읽은 기록을 통째로 저장한다.
  - `InvNoResurrect`: 연결을 끊은 PR의 행이 되살아나지 않는다.
  - `InvNoLostToggle`: 사용자가 바꾼 자동 관리 스위치가 되돌아가지 않는다.
  - `InvNoSendAfterOff`, `InvNoResend`: 끄거나 연결을 끊은 PR, 이미 넘긴 활동을 자동으로 또 넘기지 않는다.
  - `InvCursorForward`: 읽은 위치가 뒤로 가지 않는다(같은 코멘트가 새 활동으로 다시 뜨지 않는다).
  - `InvNoLostEvent`: 넘긴 것으로 적힌 이벤트를 Pickle이 못 보는 일은 없다. `old`도 통과한다. 전달 중에 읽힌 이벤트를 "넘김"으로 적는 지금 방식은 안전하다는 확인이다.

## 모델에 넣지 않은 것

- 통합 카드의 "PR 지켜보기" 스위치(항상 켜짐)와 병합·닫힘·다시 열림(항상 열림).
- 시간은 2분 묶음 창 하나만 있다. 24시간 30번 안전망은 횟수만 센다.
- CI 작업은 하나로 본다. 같은 작업이 연달아 실패한 수만 세고, 작업 이름이 바뀌는 경우는 없다.
- Host가 못 본 재실행(두 읽기 사이에 시작해서 끝난 작업)은 알 수 없는 것으로 둔다.
- 두 읽기 사이에 풀렸다 다시 생긴 같은 head의 충돌은 Host가 알 수 없으므로 같은 충돌로 본다. 충돌 중에 push한 head는 GitHub가 CI를 돌리지 않는데, 그 뒤 기준 브랜치 쪽 변경만으로 충돌이 풀리면 그 head에는 CI가 없다. 이 경우는 모델에 넣지 않았다.
- 같은 초에 온 이벤트와 한 번에 20개가 넘는 이벤트(읽기 한 번의 창)는 다루지 않는다.
